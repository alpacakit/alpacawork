import type { DatabaseSync } from 'node:sqlite';
import { compileAgentSetting, type AiRow } from '@alpacawork/contract';
import type { CoordinatorContext } from '@alpacawork/contract/automation-program';
import { contextPercent, conversationBoundary, type ContextView, type ConversationBoundaryPolicy } from '@alpacawork/contract/agent-context';
import { type CoordinatorResetReason } from '@alpacawork/contract/coordinator';
import { coordinatorRunRecordSchema, type CoordinatorRunRecord, type RuntimeRunRecord } from '@alpacawork/contract/run';
import { PROTOCOL_LIMITS } from '@alpacawork/contract/run-protocol';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { conversationInUse, currentRequestRun, type RunTransaction } from '@alpacawork/runs';
import { assignedSession, coordinatorLaunchSnapshot, readAgentsSettings, type AgentsSettings } from '../agents-settings.js';
import { aiLaunchIdentity, defaultCoordinatorAiStack, distinctAiRows, sameAiLaunch } from '../ai-stack.js';
import { z } from 'zod';
import { languageLine, savedReplyLanguage } from '../receiver/person-state.js';
import { coordinatorBoundary, pendingCoordinatorReset, reserveCoordinatorReset, startCoordinatorReset } from './resets.js';
import { conversationBoundaryPolicy, readRunActivityView } from '../agents/context-limits.js';
import { assertSkillInvocations } from './skill-invocations.js';
import { visible } from './requests.js';
import { aiHolds, rowsToTry, type AiHold } from '../runs/ai-holds.js';

const HANDOVER_BYTES = 8 * 1024;
const COORDINATOR_CONTEXT_MESSAGES = 8;

type CoordinatorAi = { agent: string; launch: Pick<CoordinatorRunRecord['launch'], 'adapter' | 'values'> };
const rowOf = (run: CoordinatorAi) => ({ agent: run.agent, values: run.launch.values,
  ...(run.agent !== run.launch.adapter && { adapter: run.launch.adapter }) });

function sameCoordinatorAi(config: AgentsSettings, left: CoordinatorAi, right: CoordinatorAi): boolean {
  return left.launch.adapter === right.launch.adapter &&
    sameAiLaunch(aiLaunchIdentity(config, rowOf(left)), aiLaunchIdentity(config, rowOf(right)));
}

/** A resume command can change invocation options, but a different model owns a new session. */
function sameCoordinatorSessionAi(left: CoordinatorAi, right: CoordinatorAi): boolean {
  return left.launch.adapter === right.launch.adapter && sameAiLaunch(
    { agent: left.agent, effective: { model: left.launch.values.model ?? null } },
    { agent: right.agent, effective: { model: right.launch.values.model ?? null } });
}

function configuredAi(config: AgentsSettings, row: AiRow): CoordinatorAi {
  return { agent: row.agent, launch: { adapter: compileAgentSetting(row.agent, config.agents[row.agent]).adapter, values: row.values } };
}

function resetReason(config: AgentsSettings, rows: readonly AiRow[], head: CoordinatorRunRecord,
  selected: AiRow, same: boolean): CoordinatorResetReason {
  const from = rowOf(head), to = rowOf(configuredAi(config, selected));
  if (same) return { kind: 'unresumable', from, to };
  const previousIndex = rows.findIndex(row => sameCoordinatorAi(config, head, configuredAi(config, row)));
  const selectedIndex = rows.indexOf(selected);
  if (previousIndex === 0 && selectedIndex > 0) return { kind: 'fallback', from, to };
  if (previousIndex > 0 && selectedIndex === 0) return { kind: 'recovered', from, to };
  return { kind: 'another_ai', from, to };
}

/** The only decision about which coordinator invocation can take the next input. */
function coordinatorNextLaunch(config: AgentsSettings, head: CoordinatorRunRecord | null,
  holds: readonly AiHold[], reset: CoordinatorResetReason | null, path: string) {
  const rows = distinctAiRows(config, defaultCoordinatorAiStack(config));
  const candidates = rowsToTry(rows, holds);
  let refusal: Problem | undefined;
  for (const row of candidates) {
    try {
      const start = coordinatorLaunchSnapshot(config, row.agent, 'start', path, row.values);
      if (!start.ok) continue;
      // Its reserves keep their order, held ones included: which of them is held is judged when it fails over.
      const following = rows.slice(rows.indexOf(row) + 1);
      const same = head !== null && sameCoordinatorSessionAi(head, { agent: row.agent, launch: start.launch });
      if (!reset && head && same && head.session && (head.state === 'running' || head.state === 'succeeded' || head.reason === 'conversation_busy' && head.resumes)) {
        try {
          const resume = coordinatorLaunchSnapshot(config, row.agent, 'resume', path, row.values, head.launch);
          if (resume.ok) return { kind: 'resume' as const, row, launch: resume.launch,
            appliedValues: resume.appliedValues, continued: head, following };
        } catch (error) {
          if (!(error instanceof Problem) ||
            (error.reason?.kind !== 'selection_required' && error.reason?.kind !== 'new_conversation_required')) throw error;
        }
      }
      return { kind: 'start' as const, row, launch: start.launch, appliedValues: start.appliedValues, continued: null, following,
        reset: reset ?? (head && resetReason(config, rows, head, row, same)) };
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      refusal ??= error;
    }
  }
  return { kind: 'unavailable' as const, row: null, error: refusal ?? new Problem(PROBLEM_CODE.invalidSettings,
    'Configure an AI for the coordinator in Settings → AI', undefined, { reason: { kind: 'no_configured_agents' } }) };
}

const records = (rows: { record?: unknown }[]) => rows.map(row => coordinatorRunRecordSchema.parse(JSON.parse(String(row.record))));

/** Only the last non-queued invocation in the current reset segment can be a resume predecessor. */
export function coordinatorLaunchFor(db: DatabaseSync, config: AgentsSettings, conversation: string, before: number | null = null,
  path = process.env.PATH ?? '', now = Date.now()) {
  const pending = pendingCoordinatorReset(db, conversation);
  const boundary = coordinatorBoundary(db, conversation);
  const head = records(db.prepare(`SELECT r.record FROM requests q JOIN runs r ON r.id=(${currentRequestRun('q.id')})
    WHERE q.conversation_id=? AND ${visible}
      AND q.coordinator_turn_no>=? AND q.coordinator_turn_no<?
      AND r.state NOT IN ('joined','queued','cancelled') ORDER BY q.coordinator_turn_no DESC LIMIT 1`)
    .all(conversation, boundary, before ?? Number.MAX_SAFE_INTEGER))[0] ?? null;
  return coordinatorNextLaunch(config, head, aiHolds(db, now), pending?.reason ?? null, path);
}

/** A live invocation cannot change its choices, even when a later resume command could. */
export function coordinatorInputSession(db: DatabaseSync, config: AgentsSettings, working: CoordinatorRunRecord, pending: CoordinatorRunRecord) {
  if (!sameCoordinatorSessionAi(working, pending) || !sameCoordinatorAi(config, working, pending)) return null;
  const next = coordinatorLaunchFor(db, config, working.conversationId, coordinatorTurnNumber(db, pending.requestId), pending.launch.path);
  if (next.kind !== 'resume' || next.continued.id !== working.id ||
      !sameCoordinatorAi(config, working, { agent: next.row.agent, launch: next.launch })) return null;
  return working.session;
}

export function coordinatorTurnNumber(db: DatabaseSync, request: string): number {
  const row = db.prepare('SELECT coordinator_turn_no FROM requests WHERE id=?').get(request);
  if (typeof row?.coordinator_turn_no !== 'number') throw new Error('Coordinator Request has no turn number');
  return row.coordinator_turn_no;
}

/** The captured input can also be delivered to an existing invocation or included in a fallback once. */
const capturedInput = z.object({ text: z.string(), language: z.string() }).strict();
type CapturedInput = z.infer<typeof capturedInput>;
export function coordinatorInput(db: DatabaseSync, request: string): CapturedInput {
  const row = db.prepare('SELECT coordinator_input FROM requests WHERE id=?').get(request);
  if (typeof row?.coordinator_input !== 'string') throw new Error('Coordinator Request has no captured input');
  return capturedInput.parse(JSON.parse(row.coordinator_input));
}

export function coordinatorInputText(input: CapturedInput): string {
  return [input.language, input.text].filter(Boolean).join('\n');
}

export function coordinatorReplyLanguage(root: string): string {
  const language = savedReplyLanguage(root);
  return language === null ? '' : languageLine(language).trimEnd();
}

/**
 * Single owner for reading the coordinator memo and subsequent visible user messages within
 * the 8-message and byte bounds. Both `coordinator.getContext` and `prepareCoordinatorStart`
 * read through this boundary so visibility, ordering, and truncation never drift.
 */
function readBoundedCoordinatorContext(
  db: DatabaseSync,
  options: {
    conversationId?: string;
    beforeTurnNo?: number;
    maxBytes: number | ((memo: CoordinatorContext['memo']) => number);
    format?: (text: string) => string;
    separatorBytes?: number;
  },
): CoordinatorContext {
  const conversation = options.conversationId !== undefined
    ? db.prepare('SELECT id,memo_text,memo_updated_at,memo_through_turn_no FROM coordinator_conversations WHERE id=?').get(options.conversationId)
    : db.prepare('SELECT id,memo_text,memo_updated_at,memo_through_turn_no FROM coordinator_conversations WHERE cleared_at IS NULL').get();
  if (!conversation) return { memo: null, messages: [], truncated: false };
  const memo = conversation.memo_text === null || conversation.memo_updated_at === null
    ? null
    : { text: String(conversation.memo_text), updatedAt: String(conversation.memo_updated_at) };
  let budget = typeof options.maxBytes === 'function' ? options.maxBytes(memo) : options.maxBytes;
  const memoThrough = Number(conversation.memo_through_turn_no ?? 0);
  const rows = options.beforeTurnNo !== undefined
    ? db.prepare(`SELECT q.body,q.submitted_at FROM requests q WHERE q.conversation_id=?
        AND ${visible}
        AND q.coordinator_turn_no>? AND q.coordinator_turn_no<?
        ORDER BY q.coordinator_turn_no DESC LIMIT ?`)
        .all(String(conversation.id), memoThrough, options.beforeTurnNo, COORDINATOR_CONTEXT_MESSAGES + 1)
    : db.prepare(`SELECT q.body,q.submitted_at FROM requests q WHERE q.conversation_id=?
        AND ${visible}
        AND q.coordinator_turn_no>?
        ORDER BY q.coordinator_turn_no DESC LIMIT ?`)
        .all(String(conversation.id), memoThrough, COORDINATOR_CONTEXT_MESSAGES + 1);
  if (budget <= 0) return { memo, messages: [], truncated: rows.length > 0 };
  let truncated = rows.length > COORDINATOR_CONTEXT_MESSAGES;
  const messages: CoordinatorContext['messages'] = [];
  const separatorBytes = options.separatorBytes ?? 0;
  for (const row of rows.slice(0, COORDINATOR_CONTEXT_MESSAGES)) {
    const text = options.format ? options.format(String(row.body)) : String(row.body);
    const bytes = Buffer.byteLength(text, 'utf8') + separatorBytes;
    if (bytes <= budget) {
      messages.unshift({ at: String(row.submitted_at), text });
      budget -= bytes;
    } else {
      truncated = true;
      break;
    }
  }
  return { memo, messages, truncated };
}

/** Read the open coordinator conversation's memo and up to 8 subsequent user messages (within 8 KiB). */
export function readCoordinatorContext(db: DatabaseSync): CoordinatorContext {
  return readBoundedCoordinatorContext(db, { maxBytes: HANDOVER_BYTES });
}

export function prepareCoordinatorStart(db: DatabaseSync, conversation: string, before: number,
  inputs: readonly [CapturedInput, ...CapturedInput[]], recovery?: { run: string; cause: string }): string | undefined {
  const quote = (text: string) => JSON.stringify(text).replaceAll('<', '\\u003c');
  const current = inputs.map(input => input.text).join('\n\n');
  const opening = 'Earlier user messages are quoted for background.\n<earlier-user-messages>';
  const closing = '</earlier-user-messages>\n\n';
  const buildIntro = (memo: CoordinatorContext['memo']) => [inputs[0].language, 'You are the workspace coordinator.',
    'Read the alpacawork skill and its coordinator reference before handling the current input.',
    ...(memo?.text ? ['The coordinator memo gives background.', '<coordinator-memo>', quote(memo.text), '</coordinator-memo>'] : []),
    ...(recovery ? [`The previous Run ${recovery.run} stopped because of ${recovery.cause}.`,
      'Check recorded progress before continuing. Do not repeat completed operations or retry operations whose results are unknown.'] : []),
  ].filter(Boolean).join('\n');
  let intro: string | undefined;
  let overflowed = false;
  const context = readBoundedCoordinatorContext(db, {
    conversationId: conversation,
    beforeTurnNo: before,
    format: quote,
    separatorBytes: 1,
    maxBytes: memo => {
      intro = buildIntro(memo);
      const remaining = PROTOCOL_LIMITS.prompt - Buffer.byteLength(intro + '\n\n' + current);
      if (remaining < 0) { overflowed = true; return 0; }
      return Math.min(remaining, HANDOVER_BYTES) - Buffer.byteLength(opening + closing) - 2;
    },
  });
  if (overflowed) return undefined;
  if (intro === undefined) {
    intro = buildIntro(null);
    if (PROTOCOL_LIMITS.prompt - Buffer.byteLength(intro + '\n\n' + current) < 0) return undefined;
  }
  const history = context.messages.length ? [opening, ...context.messages.map(message => message.text), closing.trimEnd()].join('\n') : '';
  return [intro, history, current].filter(Boolean).join('\n\n');
}

export function automaticCoordinatorReset(context: ContextView | null, policy: ConversationBoundaryPolicy): CoordinatorResetReason | null {
  if (!context || context.usedTokens === null) return null;
  const boundary = conversationBoundary(policy, context.windowTokens, context.usedTokens);
  if (!boundary?.reached) return null;
  const percent = boundary.source === 'percent' ? contextPercent(context) : null;
  return { kind: 'context', over: percent === null ? { tokens: context.usedTokens } : { percent } };
}


/** Rebind an admitted turn at launch, including any reset it starts in the same transaction. */
export function bindCoordinatorLaunch(db: DatabaseSync, tx: RunTransaction, config: AgentsSettings, run: CoordinatorRunRecord,
  runs: readonly RuntimeRunRecord[]) {
  const turn = coordinatorTurnNumber(db, run.requestId);
  const next = coordinatorLaunchFor(db, config, run.conversationId, turn, run.launch.path);
  if (next.kind === 'unavailable') return { kind: 'skipped' as const, reason: next.error.message };
  const session = next.continued ? next.continued.session : assignedSession(next.launch, next.row.agent);
  if (session && conversationInUse(runs, session.id)) return { kind: 'waiting' as const };
  const current = coordinatorInput(db, run.requestId);
  const prompt = next.kind === 'start' ? prepareCoordinatorStart(db, run.conversationId, turn, [current]) : coordinatorInputText(current);
  if (prompt === undefined) return { kind: 'failed' as const };
  if (run.message.skills?.length) {
    const row = db.prepare('SELECT body FROM requests WHERE id=?').get(run.requestId);
    try { assertSkillInvocations(next.launch.adapter, String(row?.body), run.message.skills); }
    catch (error) {
      if (!(error instanceof Problem)) throw error;
      return { kind: 'failed' as const };
    }
  }
  const bound = { ...run, agent: next.row.agent, launch: next.launch, resumes: next.continued?.id ?? null, session };
  tx.rebindQueued(bound, { aiStack: [next.row, ...next.following], prompt });
  if (next.kind === 'start' && next.reset) {
    const reset = reserveCoordinatorReset(db, run.conversationId, next.reset, new Date().toISOString());
    startCoordinatorReset(db, reset, bound);
  }
  return { kind: 'bound' as const, run: bound };
}

export function reserveAutomaticCoordinatorReset(db: DatabaseSync, root: string, run: CoordinatorRunRecord, at: string): void {
  if (!db.prepare('SELECT 1 FROM coordinator_conversations WHERE id=? AND cleared_at IS NULL').get(run.conversationId)) return;
  const settings = readAgentsSettings(root);
  if (!settings.ok) return;
  const reason = automaticCoordinatorReset(readRunActivityView(root, run, settings)?.context ?? null, conversationBoundaryPolicy(settings));
  if (reason) reserveCoordinatorReset(db, run.conversationId, reason, at);
}
