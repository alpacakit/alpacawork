import { readProvider, startProvider } from './provider-process.js';
/** The official Antigravity CLI's headless stream. Each instruction gets a complete native process and result. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { callTokens } from '@alpacawork/contract/agent-context';
import { diagnosticMessage } from '@alpacawork/contract/agent-diagnostics';
import { LIMITS_CALL_MS, limitWindow, type LimitsReport } from '@alpacawork/contract/agent-limits';
import { usageLimitAvailability } from '@alpacawork/contract/run-failure';
import { newTurn, OneProcessRuntime, type Purpose, type Turn, type TurnEnd } from './one-process.js';
import { parseFlags, withUsage } from './options.js';
import type { CompactionResult, RuntimeIO } from './run.js';
import { measuredUsage, ModelOutput, outputSpan, usageRecord, type OutputSpan } from './usage.js';

type Options = { output: string | null; conversation: string | null; model: string | null; effort: string | null; instructions: string | null };
type Active = Turn & {
  initialized: boolean;
  compactCommand: boolean;
  checkpoint: boolean;
  result: Record<string, unknown> | null;
  startedTools: Set<number>;
  completedSteps: Set<number>;
  steps: StepOutput;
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

function conversationUsage(value: unknown) {
  const usage = usageRecord(value);
  // These totals include earlier invocations of --conversation. The CLI counts thinking in output
  // and classifies input as uncached or cache read; it reports no separate cache-write counter.
  return measuredUsage('conversation', { input: usage.input_tokens, cacheRead: usage.cache_read_tokens,
    cacheWrite: 0, output: usage.output_tokens });
}

export class AgyRuntime extends OneProcessRuntime<Active> {
  private readonly output = new ModelOutput();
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

  override close(): void {
    // A count already received is the Run's, also when the bridge stops before its time comes.
    this.active?.steps.flush();
    super.close();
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
    const turn: Active = { ...newTurn(purpose, child), initialized: false, compactCommand: false, checkpoint: false,
      result: null, startedTools: new Set(), completedSteps: new Set(),
      steps: new StepOutput((tokens, span) => this.output.report(event => this.emit(turn, event), tokens, null, span)) };
    return turn;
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
    if (tokens !== null) active.steps.add(tokens, typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? seconds : null);
    if (type === 'agent_response') {
      const used = callTokens(usage.input_tokens, usage.cache_read_tokens, usage.output_tokens);
      if (used !== null) this.emit(active, { type: 'context.updated', context: { usedTokens: used, compacted: false } });
    }
  }

  private tool(active: Active, index: number, end: 'DONE' | 'ERROR' | null, step: Record<string, unknown>): void {
    const info = usageRecord(step.tool_info), parameters = usageRecord(info.parameters);
    const given = info.name ?? step.tool_name;
    // A call without a name is still a call: whether it finished decides if another AI may take over a failed turn.
    const name = typeof given === 'string' ? given : 'tool';
    const command = name === 'run_command';
    const item = command ? { type: 'command_execution', command: parameters.CommandLine, cwd: parameters.Cwd } :
      { type: 'dynamic_tool_call', arguments: info.parameters };
    const identity = { ...item, id: `agy-${index}`, name };
    if (!active.startedTools.has(index)) {
      active.startedTools.add(index);
      this.emit(active, { type: 'item.started', item: identity });
    }
    if (end !== null) {
      const output = info.output;
      // run_command may report a shell failure in its status header with no tool_info.error.
      const exit = command && typeof output === 'string' &&
        /^Created At: [^\r\n]+\r?\nCompleted At: [^\r\n]+\r?\nCommand exited with code (-?\d+)\./.exec(output)?.[1];
      const exitCode = typeof exit === 'string' ? Number(exit) : undefined;
      const failed = end === 'ERROR' || Boolean(info.error) || (exitCode !== undefined && exitCode !== 0);
      this.emit(active, { type: 'item.completed', item: { ...identity,
        ...command ? { aggregatedOutput: output, exitCode } : { result: output },
        status: failed ? 'failed' : 'completed', error: usageRecord(info.error).message } });
    }
  }

  protected conclude(active: Active, code: number | null, signal: NodeJS.Signals | null): TurnEnd {
    // What the turn said before it ended stands, also when its output broke off after it.
    active.steps.flush();
    const result = active.result;
    const failure = diagnosticMessage(result?.error);
    if (code !== 0 || result?.status !== 'SUCCESS' || result.error) return {
      failed: failure ?? `Antigravity CLI ${result?.status ?? 'stopped without a result'} (${signal ?? `exit ${code}`})`,
      // The rejection names no window, and its countdown is not taken as the time work can resume.
      ...(result?.status === 'ERROR' && failure?.startsWith(QUOTA_SPENT) ? { availability: usageLimitAvailability() } : {}),
      ...(result?.status === 'SUCCESS' ? { answered: true as const } : {}) };
    if (active.purpose.kind === 'compaction') return active.compactCommand && active.checkpoint ? { output: '', events: [] } :
      { failed: 'Antigravity CLI did not report a compaction checkpoint' };
    const response = result.response as string;
    return { output: response, events: [
      ...(response ? [{ type: 'item.completed' as const, item: { type: 'agent_message', text: response } }] : []),
      { type: 'turn.completed', usage: conversationUsage(result.usage) }] };
  }
}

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
    ], { timeout: LIMITS_CALL_MS });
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

/**
 * How long the counts that came with a count are still arriving. The CLI writes a held-back run of steps at once, and
 * it reaches the pipe in pieces within milliseconds; the backend reads the Run's output twice a second.
 */
const ARRIVAL_MS = 200;

/**
 * When a turn's output was made. The CLI says how long a step took, not when, and writes its updates in step order: a
 * long tool holds back the steps that finished after it, and they arrive at once. Steps run one after another, so the
 * counts of one arrival are placed back to back, the last ending where it was read, and never before what was placed
 * earlier ended. A count that then ends after now is sent when its end comes, so the backend counts it over its own
 * time. Counts keep the order they came in; one without a duration is placed by the backend when it reads it. What still
 * waits goes out when the turn ends or the bridge closes.
 */
class StepOutput {
  private arriving: { tokens: number; seconds: number | null; readAt: number }[] = [];
  private placed: { tokens: number; span: OutputSpan | null; due: number }[] = [];
  private placedUntil = -Infinity;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly send: (tokens: number, span: OutputSpan | null) => void) {}

  add(tokens: number, seconds: number | null): void {
    this.arriving.push({ tokens, seconds, readAt: Date.now() });
    this.settle();
  }

  flush(): void {
    this.settle(Infinity);
  }

  private settle(now = Date.now()): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.arriving[0] && this.arriving[0].readAt + ARRIVAL_MS <= now) this.place();
    while (this.placed[0] && this.placed[0].due <= now) {
      const { tokens, span } = this.placed.shift()!;
      this.send(tokens, span);
    }
    const next = Math.min(this.arriving[0] ? this.arriving[0].readAt + ARRIVAL_MS : Infinity, this.placed[0]?.due ?? Infinity);
    if (next === Infinity) return;
    this.timer = setTimeout(() => this.settle(), next - now);
    this.timer.unref();
  }

  private place(): void {
    const timed = this.arriving.filter(count => count.seconds !== null);
    const lasting = timed.reduce((sum, count) => sum + count.seconds! * 1000, 0);
    let start = timed.length ? Math.max(this.placedUntil, timed.at(-1)!.readAt - lasting) : -Infinity;
    for (const { tokens, seconds } of this.arriving) {
      if (seconds === null) { this.placed.push({ tokens, span: null, due: -Infinity }); continue; }
      const end = start + seconds * 1000;
      this.placed.push({ tokens, span: outputSpan(start, end), due: end });
      start = end;
    }
    if (timed.length) this.placedUntil = start;
    this.arriving = [];
  }
}
