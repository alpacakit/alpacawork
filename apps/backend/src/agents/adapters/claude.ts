import { ClaudeUsageObservations } from './claude-usage-observations.js';
import { agentUsageSchema, type AgentUsage } from '@alpacawork/contract/agent-bridge';
import { callTokens, type ContextUpdate } from '@alpacawork/contract/agent-context';
import { limitWindow, limitWindowKind, resetTime, type LimitWindow } from '@alpacawork/contract/agent-limits';
import { RUN_RESULT_LIMIT } from '@alpacawork/contract/run';
import { signedOutAvailability } from '@alpacawork/contract/agent-adapters';
import { usageLimitAvailability, type RunAvailability, type RunFailure } from '@alpacawork/contract/run-failure';
import { claudeActivity, ToolResults } from './activity.js';
import { diagnosticMessage } from '@alpacawork/contract/agent-diagnostics';
import { object, scanOutput } from './output.js';
import type { AgentAdapter, InputProtocol, LimitsProbe, ModelOutputEvent } from './types.js';
import type { CompactionOutcome } from '@alpacawork/contract/run-protocol';
import { resumeIdentitySchema, type ResumeIdentity, type TimedLimit } from '@alpacawork/contract';

/**
 * What Claude said of the `/compact` command `id`: a compact boundary or a successful compact status proves it;
 * the command ending without either fails it with Claude's own words ("No messages to compact"). Null until it ended.
 */
class ClaudeCompaction {
  outcome: CompactionOutcome | null = null;
  private open = false;
  private said: string | null = null;
  constructor(private readonly id: string | null) {}
  observe(row: Record<string, unknown>, session: string | null): void {
    if (this.id === null || row.parent_tool_use_id != null || row.session_id != null && row.session_id !== session) return;
    if (row.type === 'command_lifecycle' && row.command_uuid === this.id) {
      if (row.state === 'started') this.open = true;
      else if (this.open && row.state === 'completed') {
        this.open = false;
        this.outcome ??= { state: 'failed', message: (this.said ?? 'Claude did not compact the conversation').slice(0, 2000) };
      }
      return;
    }
    if (!this.open) return;
    if (row.type === 'system' && (row.subtype === 'compact_boundary' && object(row.compact_metadata).trigger !== 'auto' || row.subtype === 'status' && row.compact_result === 'success'))
      this.outcome = { state: 'compacted', message: null };
    else if (row.type === 'system' && row.subtype === 'status' && row.compact_result === 'failed')
      this.outcome = { state: 'failed', message: typeof row.compact_error === 'string' ? row.compact_error.slice(0, 2000) : null };
    else if (row.type === 'assistant') {
      const content = object(row.message).content;
      const text = Array.isArray(content) ? content.filter(part => object(part).type === 'text').map(part => object(part).text).join('\n') : '';
      if (text) this.said = text;
    }
  }
}

const ownSession = (row: Record<string, unknown>, session: string | null) =>
  row.parent_tool_use_id == null && session !== null && row.session_id === session;
const userLine = (id: string, text: string) => ({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, uuid: id });
export const claudeInput: InputProtocol = {
  // `/compact` is Claude's own command, taken in order before the instruction; its uuid is the compaction's ID.
  encode: (id, text, compaction) => [...compaction ? [userLine(compaction.id,
    compaction.instructions === null ? '/compact' : `/compact ${compaction.instructions}`)] : [], userLine(id, text)],
  receipt(value, session) {
    const row = object(value);
    if (row.type !== 'command_lifecycle' || row.state !== 'started' || typeof row.command_uuid !== 'string' ||
      row.parent_tool_use_id != null || row.session_id != null && row.session_id !== session) return null;
    return { id: row.command_uuid, outcome: 'taken' };
  },
  turnEnded: (value, session) => { const row = object(value); return row.type === 'result' && ownSession(row, session); },
};
/** Native modelUsage is a conversation total of four disjoint classes, summed across models. */
export function claudeUsage(value: unknown): AgentUsage | null {
  const models = Object.values(object(value)).map(object);
  if (!models.length) return null;
  const sum = (key: string): number | null => {
    const counts = models.map(model => model[key]);
    return counts.every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
      ? (counts as number[]).reduce((a, b) => a + b, 0) : null;
  };
  const parsed = agentUsageSchema.safeParse({ scope: 'conversation', counters: {
    input: sum('inputTokens'), cacheRead: sum('cacheReadInputTokens'),
    cacheWrite: sum('cacheCreationInputTokens'), output: sum('outputTokens'),
  } });
  return parsed.success ? parsed.data : null;
}
const CLAUDE_WEEK_MINUTES = 10_080;
const claudeWindows = new Map<string, { minutes: number; model: string | null }>([
  ['five_hour', { minutes: 300, model: null }],
  ['seven_day', { minutes: CLAUDE_WEEK_MINUTES, model: null }],
  ['seven_day_opus', { minutes: CLAUDE_WEEK_MINUTES, model: 'Opus' }],
  ['seven_day_sonnet', { minutes: CLAUDE_WEEK_MINUTES, model: 'Sonnet' }],
]);

/** `/usage`'s windows: the 5-hour session, the week, and a week per model (Fable, Opus…). Utilization is 0-100 here. */
export function claudeLimitWindows(value: unknown): LimitWindow[] {
  const limits = object(value);
  const windows = [...claudeWindows].flatMap(([key, window]) => {
    const entry = object(limits[key]);
    const read = limitWindow({ minutes: window.minutes, model: window.model, usedPercent: entry.utilization, resetsAt: entry.resets_at });
    return read ? [read] : [];
  });
  const scoped = Array.isArray(limits.model_scoped) ? limits.model_scoped.map(object) : [];
  for (const entry of scoped) {
    const model = typeof entry.display_name === 'string' ? entry.display_name : null;
    if (model && !windows.some(window => window.model === model)) {
      const read = limitWindow({ minutes: CLAUDE_WEEK_MINUTES, model, usedPercent: entry.utilization, resetsAt: entry.resets_at });
      if (read) windows.push(read);
    }
  }
  return windows;
}
const control = (id: string, subtype: string, fields: object = {}) =>
  `${JSON.stringify({ type: 'control_request', request_id: id, request: { subtype, ...fields } })}\n`;
const resumeSwitches = new Set(['-p', '--verbose', '--include-partial-messages']);
const resumeOptions = new Set(['--resume', '--session-id', '--model', '--effort', '--input-format', '--output-format', '--permission-mode',
  '--permission-prompts', '--disallowedTools', '--append-system-prompt-file']);

function claudeStreamOptions(argv: readonly string[]): Map<string, string> | null {
  const options = new Map<string, string>();
  for (let i = 1; i < argv.length; i++) {
    const option = argv[i]!;
    if (resumeSwitches.has(option)) { options.set(option, ''); continue; }
    if (!resumeOptions.has(option) || options.has(option)) return null;
    const value = argv[++i];
    if (!value || value.startsWith('-')) return null;
    options.set(option, value);
  }
  return options.has('-p') && options.get('--input-format') === 'stream-json' && options.get('--output-format') === 'stream-json'
    ? options : null;
}

function claudeResumeProbe(argv: readonly string[], session: string, probe: string): string | null {
  const options = claudeStreamOptions(argv);
  // Context usage is available before the first user turn, after the exact --resume has opened. Reject additional
  // arguments that can select a different session, fork it, or submit a prompt as part of launching the process.
  if (!options || options.has('--session-id') || options.get('--resume') !== session ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(session)) return null;
  return control(`${probe}:init`, 'initialize') + control(probe, 'get_context_usage');
}

function claudeResumeReady(folder: string, session: string, probe: string): ResumeIdentity | null {
  let identity: ResumeIdentity | null = null, terminal = false;
  const { rejection } = scanOutput(folder, value => {
    const row = object(value), response = object(row.response);
    if (row.type === 'result') terminal = true;
    if (row.type === 'control_response' && response.request_id === probe && response.subtype === 'success')
      identity = resumeIdentitySchema.safeParse({ session, model: object(response.response).model }).data ?? null;
  });
  return rejection || terminal ? null : identity;
}
/** Two control requests answered without a conversation or a model call (who is signed in, then `/usage`); the process
 * ends when its stdin does. */
export const claudeLimits: LimitsProbe = {
  args: ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
  input: control('account', 'initialize') + control('limits', 'get_usage', { skip_behaviors: true }),
  read(stdout) {
    const answers = new Map<unknown, Record<string, unknown>>();
    for (const line of stdout.split('\n')) {
      let row: Record<string, unknown>;
      try { row = object(JSON.parse(line)); } catch { continue; }
      const response = object(row.response);
      if (row.type === 'control_response' && response.subtype === 'success') answers.set(response.request_id, object(response.response));
    }
    const usage = answers.get('limits'), email = object(answers.get('account')?.account).email;
    if (!usage) return null;
    // An API key has no plan, so no limits: an answer, not a failure.
    return { windows: usage.rate_limits_available === true ? claudeLimitWindows(usage.rate_limits) : [],
      account: typeof email === 'string' && email ? email : null };
  },
};
/** Read the main conversation's usage and match it to the same model in the turn's per-model usage report. */
function claudeContextReader(): (value: unknown) => ContextUpdate | null {
  let model: string | null = null;
  const observeModel = (candidate: unknown): ContextUpdate => {
    if (typeof candidate !== 'string' || candidate === '<synthetic>' || candidate === model) return {};
    const changed = model !== null;
    model = candidate;
    return changed ? { windowTokens: null, windowPending: true } : {};
  };
  return value => {
    const row = object(value);
    if (row.parent_tool_use_id != null) return null;
    if (row.type === 'system' && row.subtype === 'init') return { windowPending: true, ...observeModel(row.model) };
    if (row.type === 'command_lifecycle' && row.state === 'started') return { windowPending: true };
    if (row.type === 'assistant') {
      const message = object(row.message), usage = object(message.usage);
      if (message.model === '<synthetic>') return null;
      const used = callTokens(usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens, usage.output_tokens);
      if (used === null) return null;
      return { usedTokens: used, compacted: false, ...observeModel(message.model) };
    }
    if (row.type === 'result') {
      const window = model === null ? null : callTokens(object(object(row.modelUsage)[model]).contextWindow);
      return { turnEnded: true, ...(window ? { windowTokens: window } : {}) };
    }
    if (row.type === 'system' && row.subtype === 'compact_boundary') {
      const meta = object(row.compact_metadata);
      const from = callTokens(meta.pre_tokens), durationMs = callTokens(meta.duration_ms);
      const cumulativeDroppedTokens = callTokens(meta.cumulative_dropped_tokens), messagesSummarized = callTokens(meta.messages_summarized);
      return { usedTokens: callTokens(meta.post_tokens), compacted: true, ...from === null ? {} : { compactedFrom: from },
        compactionDetails: {
          ...(meta.trigger === 'auto' || meta.trigger === 'manual' ? { automatic: meta.trigger === 'auto' } : {}),
          ...(durationMs === null ? {} : { durationMs }),
          ...(cumulativeDroppedTokens === null ? {} : { cumulativeDroppedTokens }),
          ...(messagesSummarized === null ? {} : { messagesSummarized }),
        } };
    }
    return null;
  };
}
const streamPrefix = '{"type":"stream_event","event":';
const streamLine = Buffer.from(streamPrefix);
const blockLines = ['content_block_delta', 'content_block_start', 'content_block_stop']
  .map(type => Buffer.from(`${streamPrefix}{"type":"${type}",`));
const startsWith = (line: Buffer, prefix: Buffer) => line.length > prefix.length &&
  line[line.length - 1] === 0x7d && line.compare(prefix, 0, prefix.length, 0, prefix.length) === 0;
function skipClaudeOutputLine(line: Buffer): boolean {
  return startsWith(line, streamLine);
}
function skipClaudeActivityLine(line: Buffer): boolean {
  // Only the exact compact serialization takes the fast path. Parsed checks also handle key order and whitespace.
  return startsWith(line, streamLine) && blockLines.some(prefix => startsWith(line, prefix));
}

function claudeModelOutputReader() {
  const open = new Map<string, { id: string; startedSecond: number }>();
  return (value: unknown, observedSecond: number): ModelOutputEvent | null => {
    const row = object(value);
    if (row.parent_tool_use_id == null) {
      if (row.type === 'command_lifecycle' && row.state === 'started') return { kind: 'turn_started' };
      if (row.type === 'result') { open.clear(); return { kind: 'turn_ended' }; }
    }
    if (row.type !== 'stream_event') return null;
    const event = object(row.event);
    if (event.type !== 'message_start' && event.type !== 'message_delta' && event.type !== 'message_stop') return null;
    // This CLI can interleave root and nested streams. Older envelope shapes can still be matched within their lane.
    const key = JSON.stringify([row.session_id, row.parent_tool_use_id, row.api_message_id]
      .map(field => typeof field === 'string' ? field : null));
    if (event.type === 'message_start') {
      const id = object(event.message).id;
      if (typeof id === 'string' && id && open.get(key)?.id !== id) {
        const timestamp = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
        const startedSecond = Number.isFinite(timestamp) ? Math.floor(timestamp / 1000) : observedSecond;
        open.set(key, { id, startedSecond });
      }
    } else if (event.type === 'message_stop') {
      open.delete(key);
    } else {
      const call = open.get(key), tokens = callTokens(object(event.usage).output_tokens);
      if (call && tokens !== null) return { kind: 'call', ...call, tokens };
    }
    return null;
  };
}

export function claudeLimit(apiError: unknown, { rateLimitType, resetsAt }: Record<string, unknown>): RunAvailability | undefined {
  if (apiError === 'model_requires_usage_credits' || apiError === 'usage_limit_reached' && rateLimitType === 'seven_day_overage_included')
    return usageLimitAvailability({ kind: 'other', modelScoped: true, resetsAt: resetTime(resetsAt) });
  if (apiError !== 'usage_limit_reached') return;
  const window = typeof rateLimitType === 'string' ? claudeWindows.get(rateLimitType) : undefined;
  return usageLimitAvailability({ kind: limitWindowKind(window?.minutes ?? null), modelScoped: window != null && window.model !== null,
    resetsAt: resetTime(resetsAt) });
}

function claudeRateLimitInfo(row: Record<string, unknown>, rejected: Record<string, unknown>) {
  const info = object(object(row.api_error_params).rate_limit_info);
  return row.api_error === 'usage_limit_reached' && info.rateLimitType == null
    ? { rateLimitType: rejected.rateLimitType, resetsAt: info.resetsAt ?? rejected.resetsAt } : info;
}

function claudeTimedLimit(row: Record<string, unknown>): TimedLimit | undefined {
  const { rateLimitType, resetsAt } = object(object(row.api_error_params).rate_limit_info);
  if (row.api_error === 'usage_limit_reached' && typeof rateLimitType === 'string' && claudeWindows.has(rateLimitType))
    return { window: rateLimitType, resetsAt: resetTime(resetsAt) ?? null };
}

const answerText = (content: unknown) => Array.isArray(content)
  ? content.filter(part => object(part).type === 'text').map(part => object(part).text).join('\n') : '';

const claudeErrorText = (apiError: unknown) =>
  typeof apiError === 'string' && apiError ? `Claude reported an error: ${apiError.slice(0, 200)}` : 'Claude reported an error';

/** Combine the assistant's error and a result already matched to it by the reader. */
function mergeTurnFailure(previous: RunFailure | undefined, next: RunFailure | undefined): RunFailure | undefined {
  if (!next || !next.cause && previous?.cause) return previous;
  return next.cause && next.cause === previous?.cause && !next.resetsAt && previous.resetsAt
    ? { ...next, resetsAt: previous.resetsAt } : next;
}

export const claudeAdapter: AgentAdapter = {
  // Claude applies its own minimum window and response headroom to this per-process override.
  launch: { instructions: '--append-system-prompt-file', compactionEnv: ({ tokens }) => ({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(tokens) }) },
  input: claudeInput, acceptsLiveInput: true, activity: claudeActivity, modelOutputReader: claudeModelOutputReader,
  skipOutputLine: skipClaudeOutputLine, skipActivityLine: skipClaudeActivityLine, contextReader: claudeContextReader, limits: claudeLimits,
  earlySession: invocation => invocation.session,
  resumeProbe: claudeResumeProbe,
  readyToResume: claudeResumeReady,
  read(invocation, folder, exit, collect) {
    let completion: { result: string; is_error: boolean } | null = null;
    let usage: AgentUsage | null = null, failure: RunFailure | undefined, turnCompleted = false;
    let rejected: Record<string, unknown> = {};
    let assistantError: { apiError: unknown; rateLimitType: unknown; timedLimit?: TimedLimit } | undefined;
    let timedLimit: TimedLimit | undefined, model: string | undefined, modelChanged = false, answered = false;
    let reply = '', partial = '', partialTooLarge = false;
    const rememberModel = (value: unknown) => {
      if (typeof value !== 'string' || !value || value === '<synthetic>') return;
      modelChanged ||= model !== undefined && value !== model;
      model = value;
    };
    const rememberText = (value: unknown, streamed: boolean) => {
      if (typeof value !== 'string' || !value) return;
      answered = true;
      if (partialTooLarge) return;
      if (streamed) partial += value;
      else { reply += reply ? `\n${value}` : value; partial = ''; }
      partialTooLarge = reply.length + partial.length > RUN_RESULT_LIMIT;
    };
    const tools = new ToolResults(), compaction = new ClaudeCompaction(invocation.compaction);
    const calls = collect && invocation.session ? new ClaudeUsageObservations(invocation.session, collect) : null;
    const { rejection, outcomeRejection } = scanOutput(folder, value => {
      const row = object(value);
      if (row.type === 'stream_event') {
        if (!ownSession(row, invocation.session)) return;
        const event = object(row.event), block = object(event.content_block), delta = object(event.delta);
        if (event.type === 'message_start') rememberModel(object(event.message).model);
        if (event.type === 'content_block_start' && block.type === 'text') rememberText(block.text, true);
        if (event.type === 'content_block_delta' && delta.type === 'text_delta') rememberText(delta.text, true);
        return;
      }
      compaction.observe(row, invocation.session);
      if (row.type === 'command_lifecycle' && row.state === 'started' && row.parent_tool_use_id == null &&
        (row.session_id == null || row.session_id === invocation.session)) {
        completion = null; usage = null; failure = undefined; rejected = {}; assistantError = undefined;
        timedLimit = undefined; reply = ''; partial = ''; partialTooLarge = false;
      }
      if (invocation.session !== null && (row.session_id == null || row.session_id === invocation.session))
        tools.observe(claudeActivity(row, ''));
      if (!ownSession(row, invocation.session)) return;
      if (row.type === 'system' && row.subtype === 'init') {
        completion = null; usage = null; failure = undefined; rejected = {}; assistantError = undefined;
        timedLimit = undefined; rememberModel(row.model);
      }
      if (row.type === 'rate_limit_event') {
        const info = object(row.rate_limit_info);
        if (info.status === 'rejected') rejected = info;
      }
      if (row.type === 'assistant' && row.is_api_error_message === true) {
        completion = null;
        const info = claudeRateLimitInfo(row, rejected);
        assistantError = { apiError: row.api_error, rateLimitType: info.rateLimitType, timedLimit: claudeTimedLimit(row) };
        rejected = {};
        const content = object(row.message).content;
        const message = diagnosticMessage(answerText(content));
        const limit = claudeLimit(row.api_error, info) ??
          (row.error === 'authentication_failed' ? signedOutAvailability('claude') : undefined);
        // An API error is the AI's own failure even when it carries no text.
        failure = limit ? { ...limit, message: message ?? 'Claude usage limit reached' } : { message: message ?? claudeErrorText(row.api_error) };
      }
      if (row.type === 'assistant' && row.is_api_error_message !== true) {
        const message = object(row.message);
        rememberModel(message.model);
        rememberText(answerText(message.content), false);
      }
      if (row.type !== 'result') return;
      usage = claudeUsage(row.modelUsage);
      if (typeof row.is_error !== 'boolean') return;
      completion = typeof row.result === 'string' ? { result: row.result, is_error: row.is_error } : null;
      if (!row.is_error) { failure = undefined; timedLimit = undefined; turnCompleted = true; }
      else {
        const info = claudeRateLimitInfo(row, rejected);
        // An unqualified failed result can close the assistant error. Explicit codes or windows can identify a different one.
        const summary = row.api_error == null && (row.terminal_reason == null || row.terminal_reason === 'api_error');
        const sameError = assistantError !== undefined && (summary || row.api_error === assistantError.apiError) &&
          (info.rateLimitType == null || info.rateLimitType === assistantError.rateLimitType);
        const terminalLimit = claudeTimedLimit(row), priorLimit = sameError ? assistantError?.timedLimit : undefined;
        timedLimit = terminalLimit && priorLimit && (terminalLimit.window !== priorLimit.window ||
          terminalLimit.resetsAt !== null && priorLimit.resetsAt !== null && terminalLimit.resetsAt !== priorLimit.resetsAt)
          ? undefined : terminalLimit?.resetsAt ? terminalLimit : priorLimit ?? terminalLimit;
        const prior = sameError ? failure : undefined;
        const limit = claudeLimit(row.api_error, { ...info, rateLimitType: info.rateLimitType ?? (sameError ? assistantError?.rateLimitType : undefined) });
        const message = diagnosticMessage(row.result);
        const next = limit ? { ...limit, message: message ?? prior?.message ?? 'Claude usage limit reached' }
          : { message: message ?? prior?.message ?? claudeErrorText(row.api_error) };
        failure = sameError ? mergeTurnFailure(prior, next) : next;
      }
      rejected = {};
      assistantError = undefined;
      return completion !== null;
    });
    const usageScan = calls ? scanOutput(folder, value => calls.observe(value), skipClaudeActivityLine) : null;
    const usageEvidence = calls?.finish(usageScan?.rejection ?? null);
    const result = completion as { result: string; is_error: boolean } | null;
    const identity = modelChanged ? undefined : resumeIdentitySchema.safeParse({ session: invocation.session, model }).data;
    const partials = invocation.argv && claudeStreamOptions(invocation.argv)?.has('--include-partial-messages');
    const base = { session: invocation.session, usage, usageEvidence, compaction: compaction.outcome,
      ...(!rejection && invocation.session !== null ? { toolsSettled: tools.complete, toolsUsed: tools.used, turnCompleted,
        timedLimit, identity, answered: answered ? true : partials ? false : undefined,
        ...failure ? { failure } : {} } : {}) };
    const text = result?.is_error === false ? result.result : (reply + partial || result?.result);
    const tooLarge = result?.is_error !== false && partialTooLarge || text !== undefined && Buffer.byteLength(text) > RUN_RESULT_LIMIT;
    if (exit.code !== 0 || exit.signal !== null) return { ...base, outcome: { state: 'failed', reason: 'exit',
      ...(tooLarge ? { resultState: 'too_large' } : text !== undefined ? { result: text } : {}) } };
    if (outcomeRejection || tooLarge || !invocation.session || !result) return { ...base, outcome: { state: 'failed', reason: 'output',
      ...(outcomeRejection || tooLarge ? { resultState: tooLarge ? 'too_large' : outcomeRejection! } : text !== undefined ? { result: text } : {}) } };
    return { ...base, outcome: result.is_error ? { state: 'failed', reason: 'output', result: text! }
      : { state: 'succeeded', session: invocation.session, result: result.result } };
  },
};
