import { usageObservationSchema, type UsageObservation } from '@alpacawork/contract/usage-observations';
import { MAX_USAGE_OBSERVATIONS, UsageEvidence } from './usage-evidence.js';
import { AGENT_ADAPTERS, type BridgeAdapterId } from '@alpacawork/contract/agent-adapters';
import { contextUpdateSchema, type ContextUpdate } from '@alpacawork/contract/agent-context';
import { agentUsageSchema, bridgeModelOutputSchema, type AgentUsage, type BridgeInstruction } from '@alpacawork/contract/agent-bridge';
import { RUN_FILES } from '@alpacawork/contract/run';
import { runAvailabilitySchema, type RunFailure } from '@alpacawork/contract/run-failure';
import { bridgeActivity, ToolResults } from './activity.js';
import { readRunFile } from '../../runs/files.js';
import { JsonlReader, MAX_LINE } from '../../runs/readers/jsonl.js';
import { diagnosticMessage } from '@alpacawork/contract/agent-diagnostics';
import { object, resultFile, scanOutput } from './output.js';
import type { AgentAdapter, InputProtocol, LimitsProbe, ModelOutputEvent } from './types.js';
import type { CompactionOutcome } from '@alpacawork/contract/run-protocol';
import { resumeIdentitySchema, timedLimitSchema, type ResumeIdentity, type TimedLimit } from '@alpacawork/contract';

function openedIdentity(row: Record<string, unknown>): ResumeIdentity | undefined {
  return row.type === 'thread.started' ? resumeIdentitySchema.safeParse({ session: row.thread_id, model: row.model }).data : undefined;
}

function readyToResume(folder: string): ResumeIdentity | null {
  let identity: ResumeIdentity | undefined;
  const { rejection } = scanOutput(folder, value => { identity ??= openedIdentity(object(value)); });
  return rejection ? null : identity ?? null;
}

// Non-tool items do not attest to external work. Unknown item kinds with a lifecycle require a completion.
const textItems = new Set(['agent_message', 'agent_configuration', 'reasoning', 'plan']);

function bridgeFailure(error: Record<string, unknown>): RunFailure | undefined {
  const message = diagnosticMessage(error.message);
  // Each field is read by itself: one that does not fit is left out, and only a cause that does not leaves the message alone.
  const fields = Object.entries(runAvailabilitySchema.shape).flatMap(([name, schema]) => {
    const { data } = schema.safeParse(error[name]);
    return data === undefined ? [] : [[name, data]];
  });
  const { data: availability } = runAvailabilitySchema.safeParse(Object.fromEntries(fields));
  if (availability) return { message: message ?? 'Agent unavailable', ...availability };
  return message !== undefined ? { message } : undefined;
}

export const bridgeInput: InputProtocol = {
  encode: (id, text, compaction, resumeIdentity): BridgeInstruction[] =>
    [{ id, text, ...compaction ? { compact: { instructions: compaction.instructions } } : {}, ...(resumeIdentity && { resumeIdentity }) }],
  receipt(value) {
    const row = object(value);
    if (typeof row.id !== 'string') return null;
    if (row.type === 'input.taken') return { id: row.id, outcome: 'taken' };
    if (row.type === 'input.not_sent') return { id: row.id,
      outcome: row.evidence === 'transfer_not_started' ? 'not_sent' : 'uncertain' };
    if (row.type === 'input.uncertain') return { id: row.id, outcome: 'uncertain' };
    return null; // Admission and a name such as input.refused are never processing evidence.
  },
  turnEnded: value => ['turn.completed', 'turn.failed'].includes(String(object(value).type)),
};
/** A bridge prints its account's limits already translated (agent-cli `--limits`). */
export const bridgeLimits: LimitsProbe = {
  args: ['--limits'], input: null,
  read(stdout) {
    try { return JSON.parse(stdout.trim().split('\n').at(-1) ?? ''); } catch { return null; }
  },
};
/** A bridge says the context already translated and marks the end of its turn. */
export function bridgeContext(value: unknown): ContextUpdate | null {
  const row = object(value);
  if (row.type === 'turn.completed' || row.type === 'turn.failed') return { turnEnded: true };
  if (row.type !== 'context.updated') return null;
  const parsed = contextUpdateSchema.safeParse(row.context);
  return parsed.success ? parsed.data : null;
}
function bridgeModelOutput(value: unknown, followsTools: boolean): ModelOutputEvent | null {
  const row = object(value);
  if (row.type === 'turn.started') return { kind: 'turn_started' };
  if (row.type === 'turn.completed' || row.type === 'turn.failed') return { kind: 'turn_ended' };
  if (row.type !== 'model.output') return null;
  const parsed = bridgeModelOutputSchema.safeParse(row);
  if (!parsed.success) return null;
  const { tokens, id, span } = parsed.data;
  const startedSecond = span === undefined ? undefined : Math.floor(Date.parse(span.startedAt) / 1000);
  const endedSecond = span === undefined ? undefined : Math.floor(Date.parse(span.endedAt) / 1000);
  return { kind: 'call', tokens, followsTools, ...(id === undefined ? {} : { id }),
    ...(startedSecond === undefined ? {} : { startedSecond, endedSecond }) };
}
/** All bridge built-ins speak this boundary; only codex's known writer-lock exit has a special meaning. */
export function bridgeAdapter(id: BridgeAdapterId): AgentAdapter {
  // These bridges report every tool call's start as it begins and its end, so a failed turn shows whether one was left
  // unfinished: Codex and Antigravity as items, Copilot, Pi and Grok as tool events. OpenCode reports a tool only once done.
  const toolEvents = id === 'codex' || id === 'agy' ? 'item' : id === 'copilot' || id === 'pi' || id === 'grok' ? 'tool' : null;
  // Codex and OpenCode say a call's output count after the call's tools have run, so a tool that just ended is the call's own.
  const countsFollowTools = id === 'codex' || id === 'opencode';
  return {
    input: bridgeInput, acceptsLiveInput: id === 'codex' || id === 'copilot' || id === 'pi',
    activity: bridgeActivity, modelOutputReader: () => value => bridgeModelOutput(value, countsFollowTools),
    contextReader: () => bridgeContext, limits: AGENT_ADAPTERS[id].limits ? bridgeLimits : null,
    ...(id === 'copilot' ? { readyToResume } : {}),
    earlySession(invocation, folder) {
      try {
        let session: string | null = null;
        new JsonlReader().read(folder, value => {
          const row = object(value);
          if (!session && row.type === 'thread.started' && typeof row.thread_id === 'string' && row.thread_id) session = row.thread_id;
        });
        return invocation.session && invocation.session !== session ? null : session;
      } catch { return null; }
    },
    read(invocation, folder, exit, collect) {
      let session: string | null = null, ended: 'completed' | 'failed' | null = null, turnCompleted = false, unsettled = false;
      let usage: AgentUsage | null = null, failure: RunFailure | undefined, runFailure: RunFailure | undefined;
      let identity: ResumeIdentity | undefined, timedLimit: TimedLimit | undefined, answered = false;
      let invalid = false, invalidDiagnostic = false;
      let diagnosticSession: string | null = null, diagnosticTurnEnded = false, compaction: CompactionOutcome | null = null;
      const tools = new ToolResults();
      const evidence = collect && (id === 'codex' || id === 'grok' || id === 'copilot' || id === 'pi') ? new UsageEvidence() : null;
      const pending: UsageObservation[] = [];
      const settleUsage = (completed: boolean) => {
        if (!evidence) return;
        for (const row of pending) evidence.add(completed || row.scope === 'outside' ? row : { ...row, scope: 'outside', reason: 'interrupted' });
        pending.length = 0;
      };
      const { rejection, outcomeRejection } = scanOutput(folder, value => {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) invalidDiagnostic = true;
        const row = object(value);
        if (evidence && row.type === 'usage.observed') {
          const parsed = usageObservationSchema.safeParse(row.observation);
          if (!parsed.success) evidence.issue('output_unreadable');
          else if (id !== 'codex') evidence.add(parsed.data);
          else if (pending.length < MAX_USAGE_OBSERVATIONS) pending.push(parsed.data);
          else evidence.issue('limit');
          return;
        }
        // A cut-off belongs to the Run, not to a conversation or a turn: keep it without waiting for either.
        if (row.type === 'run.cut_off') {
          const message = diagnosticMessage(row.message);
          if (message !== undefined) runFailure ??= { message };
          return;
        }
        // A bridge says how the compaction its first instruction carried ended, before that instruction's turn.
        if (invocation.compaction !== null && row.type === 'compaction.completed') compaction = { state: 'compacted', message: null };
        if (invocation.compaction !== null && row.type === 'compaction.failed')
          compaction = { state: 'failed', message: typeof row.message === 'string' ? row.message.slice(0, 2000) : null };
        // A diagnostic event must belong to the root and to the selected conversation.
        const diagnosticOwner = row.parent_tool_use_id == null && (row.session_id == null ||
          row.session_id === (invocation.session ?? (row.type === 'thread.started' ? row.thread_id : diagnosticSession)));
        if (diagnosticOwner && row.type === 'thread.started') {
          diagnosticSession = typeof row.thread_id === 'string' ? row.thread_id : null;
          failure = undefined;
          diagnosticTurnEnded = false;
          identity = openedIdentity(row);
        } else if (diagnosticOwner && diagnosticSession && (!invocation.session || invocation.session === diagnosticSession) &&
          (row.thread_id == null || row.thread_id === diagnosticSession)) {
          // A terminal event owns the failure. Standalone errors have no identity linking them to it.
          if (row.type === 'turn.started') { failure = undefined; timedLimit = undefined; diagnosticTurnEnded = false; }
          if (row.type === 'turn.completed') { failure = undefined; timedLimit = undefined; diagnosticTurnEnded = true; }
          if (row.type === 'turn.failed') {
            failure = bridgeFailure(object(row.error));
            timedLimit = timedLimitSchema.safeParse(row.timedLimit).data;
            diagnosticTurnEnded = true;
          }
          if (row.type === 'error' && !diagnosticTurnEnded) failure = bridgeFailure(row);
          const item = object(row.item);
          if (row.type === 'response.started' || row.type === 'item.completed' && item.type === 'agent_message' &&
            typeof item.text === 'string' && item.text.length > 0) answered = true;
          if (row.type === 'model.changed') identity = undefined;
        } else if (row.type === 'turn.failed' && row.parent_tool_use_id == null && !diagnosticSession) {
          // Refused before a conversation opened: a recognized cause is the Run's own, while other words stay unread.
          const refused = bridgeFailure(object(row.error));
          if (refused?.cause) runFailure ??= refused;
        }
        if (!session && row.type === 'thread.started' && typeof row.thread_id === 'string' && row.thread_id) session = row.thread_id;
        if (row.type === 'thread.started' && row.thread_id !== session) invalid = true;
        if (row.thread_id != null && (!session || row.thread_id !== session)) return;
        if (toolEvents === 'item' && (row.type === 'item.started' || row.type === 'item.completed')) {
          const item = object(row.item);
          if (!textItems.has(String(item.type)))
            tools.observe([{ kind: row.type === 'item.started' ? 'tool_start' : 'tool_end', id: item.id }]);
        }
        if (toolEvents === 'tool' && (row.type === 'tool.started' || row.type === 'tool.completed'))
          tools.observe([{ kind: row.type === 'tool.started' ? 'tool_start' : 'tool_end', id: row.id }]);
        if (!session) return;
        if (row.type === 'turn.started') { settleUsage(false); ended = null; usage = null; }
        if (row.type === 'turn.failed') { settleUsage(false); ended = 'failed'; usage = null; if (row.answered === true) turnCompleted = true;
          if (row.unsettled === true) unsettled = true; }
        if (row.type === 'turn.completed') {
          settleUsage(true);
          ended = 'completed';
          turnCompleted = true;
          const parsed = agentUsageSchema.safeParse(row.usage);
          usage = parsed.success ? parsed.data : null;
          return diagnosticOwner && (!invocation.session || invocation.session === session);
        }
      });
      settleUsage(false);
      const sameSession = !invalid && (!invocation.session || invocation.session === session);
      const trusted = !rejection && !invalidDiagnostic;
      const base = { session: sameSession ? session : null, usage: sameSession ? usage : null, usageEvidence: sameSession ? evidence?.finish(rejection) : evidence ? { observations: [], issues: ['session_mismatch' as const] } : undefined, compaction,
        ...(trusted && diagnosticSession && (!invocation.session || invocation.session === diagnosticSession) && failure
          ? { failure } : {}),
        // A Run's own cut-off or refusal explains it when no conversation owns a failure. A session-less Run shows only this.
        ...(trusted && runFailure ? { runFailure } : {}),
        // Only a bridge that reports each tool call's start can tell that none was cut off.
        ...(trusted && sameSession ? { turnCompleted, answered, identity, timedLimit,
          ...toolEvents ? { toolsSettled: tools.complete && !unsettled, toolsUsed: tools.used || unsettled } : {} } : {}) };
      if (id === 'codex' && invocation.mode === 'resume' && exit.code === 1 && exit.signal === null) {
        try {
          if (readRunFile(folder, RUN_FILES.stderr, MAX_LINE).toString('utf8').includes('already has an active writer'))
            return { ...base, outcome: { state: 'needs_review', reason: 'conversation_busy' } };
        } catch { /* The existing special-case evidence is unproved. */ }
      }
      // The reply file is the agent's own last reply whatever the outcome. Keeping every readable reply lets
      // completion commit exactly what the file holds, so run-file cleanup finds it identical and removes it.
      const reply = resultFile(folder);
      const replied = reply.result !== null ? { result: reply.result } : { resultState: reply.rejection! };
      if (exit.code !== 0 || exit.signal !== null) return { ...base, outcome: { state: 'failed', reason: 'exit', ...replied } };
      if (outcomeRejection || !sameSession || !session || ended !== 'completed' || reply.result === null)
        return { ...base, outcome: { state: 'failed', reason: 'output', ...replied } };
      return { ...base, outcome: { state: 'succeeded', session, result: reply.result } };
    },
  };
}
