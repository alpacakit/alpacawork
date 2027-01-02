import { readProvider, startProvider } from './provider-process.js';
/** The official Antigravity CLI's headless stream. Each instruction gets a complete native process and result. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { callTokens } from '@alpacawork/contract/agent-context';
import { diagnosticMessage } from '@alpacawork/contract/agent-diagnostics';
import { LIMITS_CALL_MS, limitWindow, type LimitsReport } from '@alpacawork/contract/agent-limits';
import { signedOutAvailability } from '@alpacawork/contract/agent-adapters';
import { usageLimitAvailability } from '@alpacawork/contract/run-failure';
import { OUTPUT_WINDOW_SECONDS, toolResultText } from '@alpacawork/contract/run';
import { partialTokenCounters } from '@alpacawork/contract/usage-observations';
import { bridgeModelOutputSchema, type BridgeEvent } from '@alpacawork/contract/agent-bridge';
import { newTurn, OneProcessRuntime, type Purpose, type Turn, type TurnEnd } from './one-process.js';
import { parseFlags, withUsage } from './options.js';
import { emitToolEnd, emitToolStart } from './tool-activity.js';
import type { CompactionResult, RuntimeIO } from './run.js';
import { CallUsageReports, measuredUsage, ModelOutput, outputSpan, usageRecord } from './usage.js';

type Options = { output: string | null; conversation: string | null; model: string | null; effort: string | null; instructions: string | null };
type Active = Turn & {
  initialized: boolean;
  compactCommand: boolean;
  checkpoint: boolean;
  result: Record<string, unknown> | null;
  startedTools: Set<number>;
  completedSteps: Set<number>;
  output: ResponseTimes;
};
/** How the CLI's rejection of a turn for a spent quota begins. */
const QUOTA_SPENT = 'Individual quota reached.';
const USAGE = 'Usage: alpacawork-agent agy [-o FILE] [--conversation ID] [--model MODEL] [--effort EFFORT] [--instructions FILE]';

function parseOptions(args: string[]): Options {
  const options: Options = { output: null, conversation: null, model: null, effort: null, instructions: null };
  parseFlags(args, new Map([
    ['-o', value => { options.output = value; }],
    ['--conversation', value => { options.conversation = value; }],
    ['--model', value => { options.model = value; }],
    ['--effort', value => { options.effort = value; }],
    ['--instructions', value => { options.instructions = value; }],
  ]));
  return options;
}

/** The CLI counts thinking in output and classifies input as uncached or cache read; it reports no separate cache-write
 * counter. */
function callCounters(usage: Record<string, unknown>) {
  return partialTokenCounters({ input: usage.input_tokens, cacheRead: usage.cache_read_tokens, cacheWrite: 0, output: usage.output_tokens });
}
/** A result's totals include earlier invocations of --conversation. */
const conversationUsage = (value: unknown) => measuredUsage('conversation', callCounters(usageRecord(value)));

export class AgyRuntime extends OneProcessRuntime<Active> {
  private readonly output = new ModelOutput();
  private readonly observations = new CallUsageReports();
  private readonly options: Options;
  private conversation: string | null;

  constructor(args: string[], io: RuntimeIO, private readonly command: string) {
    const options = withUsage(USAGE, () => parseOptions(args));
    super(io, { name: 'Antigravity CLI', output: options.output, lines: 'Antigravity CLI' });
    this.options = options;
    this.conversation = options.conversation;
  }

  override compact(instructions: string | null): Promise<CompactionResult> {
    if (!this.conversation) return Promise.resolve({ compacted: false, message: 'Antigravity compaction needs an existing conversation' });
    return super.compact(instructions);
  }

  protected spawnTurn(purpose: Purpose): Active {
    // Bare /compact in print mode produces a checkpoint without a follow-up instruction.
    // Instructions after /compact would also run as a prompt.
    const args = purpose.kind === 'compaction' ? ['--print', '/compact'] :
      ['--input-format', 'stream-json', '--dangerously-skip-permissions'];
    args.push('--output-format', 'stream-json');
    if (this.options.model) args.push('--model', this.options.model);
    if (this.options.effort) args.push('--effort', this.options.effort);
    if (this.conversation) args.push('--conversation', this.conversation);
    // An `AGENTS.md`: Antigravity reads the one in a folder it is given into its system instructions.
    if (this.options.instructions) args.push('--add-dir', dirname(this.options.instructions));
    const child = startProvider(this.command, args, { stdio: ['pipe', 'pipe', 'inherit'] });
    if (purpose.kind === 'compaction') child.stdin.end();
    return { ...newTurn(purpose, child), initialized: false, compactCommand: false, checkpoint: false, result: null,
      startedTools: new Set(), completedSteps: new Set(), output: new ResponseTimes() };
  }

  protected override stdinLine(purpose: Purpose): string | null {
    return purpose.kind === 'instruction'
      ? `${JSON.stringify({ event: 'user', message: { content: purpose.input.text } })}\n` : null;
  }

  protected receive(active: Active, value: unknown): void {
    const event = usageRecord(value);
    if (typeof event.event !== 'string') throw new Error('Antigravity CLI returned an invalid event');
    if (active.result) throw new Error('Antigravity CLI sent an event after its result');
    if (event.event === 'init') {
      const id = event.conversation_id;
      if (active.initialized || typeof id !== 'string' || !id) throw new Error('Antigravity CLI returned an invalid conversation');
      if (this.conversation && id !== this.conversation) throw new Error('Antigravity CLI returned a different conversation');
      this.conversation = id;
      active.initialized = true;
      this.announce(id);
      const init = usageRecord(event.init);
      const commands = init.expanded_commands;
      active.compactCommand = Array.isArray(commands) && commands.some(value => {
        const { name, type } = usageRecord(value);
        return name === 'compact' && type === 'system';
      });
      const { model } = init;
      if (typeof model === 'string' && model)
        this.emit(active, { type: 'item.completed', item: { type: 'agent_configuration', model } });
    } else if (event.event === 'step_update') {
      this.step(active, usageRecord(event.step_update));
    } else if (event.event === 'result') {
      const result = usageRecord(event.result);
      if (typeof result.status !== 'string' || !result.status ||
          result.error !== undefined && typeof result.error !== 'string')
        throw new Error('Antigravity CLI returned an invalid result');
      if (active.initialized || result.conversation_id) this.sameConversation(result.conversation_id);
      if (result.status === 'SUCCESS' && (!active.initialized || typeof result.response !== 'string'))
        throw new Error('Antigravity CLI completed without its conversation or response');
      active.result = result;
      if (result.status === 'SUCCESS' && !result.error) this.started(active);
    }
  }

  private sameConversation(id: unknown): void {
    if (typeof id !== 'string' || !id || id !== this.conversation) throw new Error('Antigravity CLI returned a different conversation');
  }

  private step(active: Active, step: Record<string, unknown>): void {
    if (!active.initialized) throw new Error('Antigravity CLI sent a step before its init');
    this.sameConversation(step.conversation_id);
    const { step_index: index, state, step_type: type } = step;
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 ||
        typeof state !== 'string' || typeof type !== 'string')
      throw new Error('Antigravity CLI returned an invalid step update');
    if (type === 'user_input' || type === 'agent_response' || type === 'tool') this.started(active);
    if (active.completedSteps.has(index)) return;
    // Only DONE and ERROR end a step. Every other state, ACTIVE included, leaves it unfinished: a tool first seen in a
    // state this adapter does not know is still reported started, so a failed turn never counts its tools settled.
    const end = state === 'DONE' || state === 'ERROR' ? state : null;
    if (end !== null) active.completedSteps.add(index);
    if (type === 'tool') this.tool(active, index, end, step);
    if (end === null) return;
    // A checkpoint in a regular turn does not establish that the conversation compacted, and one that ended in error
    // is not a successful compaction either.
    if (type === 'checkpoint' && end === 'DONE' && active.purpose.kind === 'compaction') active.checkpoint = true;
    const usage = usageRecord(step.usage);
    const tokens = callTokens(usage.output_tokens), seconds = step.duration_seconds;
    const placed = tokens !== null && typeof seconds === 'number' ? active.output.place(`agy-output-${index}`, tokens, seconds) : null;
    if (placed) this.emit(active, ...placed);
    else this.output.report(event => this.emit(active, event), tokens);
    if (step.usage !== undefined) this.observations.report(event => this.io.emit(event), callCounters(usage),
      { outsideTurn: active.purpose.kind === 'compaction' });
    if (type === 'agent_response') {
      const used = callTokens(usage.input_tokens, usage.cache_read_tokens, usage.output_tokens);
      if (used !== null) this.emit(active, { type: 'context.updated', context: { usedTokens: used, compacted: false } });
    }
  }

  private tool(active: Active, index: number, end: 'DONE' | 'ERROR' | null, step: Record<string, unknown>): void {
    const info = usageRecord(step.tool_info);
    const given = info.name ?? step.tool_name;
    // A call without a name is still a call: whether it finished decides if another AI may take over a failed turn.
    const name = typeof given === 'string' ? given : 'tool';
    const id = `agy-${index}`, io = { emit: (...events: BridgeEvent[]) => this.emit(active, ...events) };
    if (!active.startedTools.has(index)) {
      active.startedTools.add(index);
      emitToolStart(io, id, name, info.parameters);
    }
    if (end !== null) {
      const output = info.output;
      // run_command may report a shell failure in its status header with no tool_info.error.
      const exit = name === 'run_command' && typeof output === 'string' &&
        /^Created At: [^\r\n]+\r?\nCompleted At: [^\r\n]+\r?\nCommand exited with code (-?\d+)\./.exec(output)?.[1];
      const exitCode = typeof exit === 'string' ? Number(exit) : undefined;
      const failed = end === 'ERROR' || Boolean(info.error) || (exitCode !== undefined && exitCode !== 0);
      emitToolEnd(io, id, toolResultText(output) || usageRecord(info.error).message, failed);
    }
  }

  protected conclude(active: Active, code: number | null, signal: NodeJS.Signals | null): TurnEnd {
    const result = active.result;
    const failure = diagnosticMessage(result?.error);
    if (code !== 0 || result?.status !== 'SUCCESS' || result.error) return {
      failed: failure ?? `Antigravity CLI ${result?.status ?? 'stopped without a result'} (${signal ?? `exit ${code}`})`,
      // The rejection names no window, and its countdown is not taken as the time work can resume.
      ...(result?.status !== 'ERROR' || !failure ? {} : failure.startsWith(QUOTA_SPENT) ? { availability: usageLimitAvailability() }
        : SIGN_IN_FAILED.test(failure) ? { availability: signedOutAvailability('agy') } : {}),
      ...(result?.status === 'SUCCESS' ? { answered: true as const } : {}) };
    if (active.purpose.kind === 'compaction') return active.compactCommand && active.checkpoint ? { output: '', events: [] } :
      { failed: 'Antigravity CLI did not report a compaction checkpoint' };
    const response = result.response as string;
    return { output: response, events: [
      ...(response ? [{ type: 'item.completed' as const, item: { type: 'agent_message', text: response } }] : []),
      { type: 'turn.completed', usage: conversationUsage(result.usage) }] };
  }
}

/** What a turn's result says when the CLI has no sign-in, or it was refused. */
const SIGN_IN_FAILED = /^authentication (?:required|failed)\b/i;
/** Signed out, the CLI prints a sign-in address under this line and waits for the browser. */
const SIGN_IN_ASKED = /^Authentication required\b/m;

/**
 * Ask the official CLI for quota without running a turn or reading its credentials. The CLI names the signed-in account
 * only in its log (`applyAuthResult: email=…`), so the same call writes its log into a folder of its own that only the
 * user can open, read and removed after it; without the folder or that line, the quota comes alone.
 */
export async function agyLimits(command: string): Promise<LimitsReport> {
  const folder = await mkdtemp(join(tmpdir(), 'alpacawork-agy-limits-')).catch(() => null);
  const log = folder && join(folder, 'agy.log');
  try {
    const stdout = await readProvider(command, [
      ...(log ? ['--log-file', log] : []),
      '--print', '/usage', '--output-format', 'json', '--settings', '{"disableSlashCommands":false,"useG1Credits":false}',
    ], { timeout: LIMITS_CALL_MS, waitsForPerson: SIGN_IN_ASKED });
    return agyLimitsReport(stdout, log ? await readFile(log, 'utf8').catch(() => '') : '');
  } finally { if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {}); }
}

/** A model group's display names as model IDs: "Gemini 4 Neon" is `gemini-4-neon`. */
const groupModels = (group: Record<string, unknown>): string[] => typeof group.description === 'string'
  ? group.description.split(/[:,]/).map(name => name.trim().toLowerCase().replace(/[\s.]+/g, '-')) : [];

/**
 * The quota of the Gemini models: the account splits its models into groups with quotas of their own (Gemini, and the
 * Claude and GPT models). Its windows name Gemini, so they hold only the stack rows on a Gemini model; the other group's
 * are not read, and its models' limits stay unknown.
 */
export function agyLimitsReport(stdout: string, log: string): LimitsReport {
  const result = usageRecord(JSON.parse(stdout));
  const report = usageRecord(result.command);
  const groups = usageRecord(report.data).groups;
  if (result.status !== 'SUCCESS' || report.name !== 'usage' || !Array.isArray(groups))
    throw new Error('Antigravity did not report its quota');
  const gemini = groups.filter(group => groupModels(usageRecord(group)).some(model => model.startsWith('gemini-')));
  if (gemini.length !== 1) throw new Error('Antigravity did not report one quota for its Gemini models');
  const buckets = usageRecord(gemini[0]).buckets;
  const windows = (Array.isArray(buckets) ? buckets : []).flatMap(value => {
    const bucket = usageRecord(value);
    const fraction = bucket.remaining_fraction;
    if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) return [];
    const kind = bucket.window === 'weekly' ? 'weekly' : bucket.window === '5h' ? 'session' : 'other';
    const window = limitWindow({ kind, model: 'Gemini', usedPercent: (1 - fraction) * 100, resetsAt: bucket.reset_time });
    return window ? [window] : [];
  });
  if (!windows.length) throw new Error('Antigravity did not report quota windows');
  return { windows, account: /applyAuthResult: email=([^,\s]+)/.exec(log)?.[1] ?? null };
}

type Placed = { id: string; tokens: number; ms: number; end: number };
/**
 * When a turn's responses were made. The CLI says how long a step took, not when, and writes its updates in step order:
 * a long tool holds back the steps that finished after it, and they arrive together. Steps run one after another, so a
 * response is placed to end where it was read, and the ones placed before it that it would overlap move earlier, back to
 * back, and are said again under their own ID with the new one, in one write. What has left the output window no longer
 * moves. A duration that gives a span the bridge cannot say moves nothing, and its count is sent as one without it.
 */
class ResponseTimes {
  private placed: Placed[] = [];

  place(id: string, tokens: number, seconds: number, now = Date.now()): BridgeEvent[] | null {
    const placed = this.placed.filter(({ end }) => end > now - OUTPUT_WINDOW_SECONDS * 1000);
    // Whole milliseconds, as a span says them: a placed response keeps its length when it moves.
    const sent: Placed[] = [{ id, tokens, ms: Math.round(seconds * 1000), end: now }];
    let start = now - sent[0]!.ms;
    for (let i = placed.length - 1; i >= 0 && placed[i]!.end > start; i--) {
      placed[i] = { ...placed[i]!, end: start };
      start -= placed[i]!.ms;
      sent.unshift(placed[i]!);
    }
    const events = sent.map(({ id, tokens, ms, end }) =>
      bridgeModelOutputSchema.safeParse({ type: 'model.output', tokens, id, span: outputSpan(end - ms, end) }));
    if (!events.every(event => event.success)) return null;
    this.placed = [...placed, sent.at(-1)!];
    return events.map(event => event.data!);
  }
}
