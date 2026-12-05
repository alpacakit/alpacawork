import { CallUsageReports, ModelOutput, nativeTokenCounters, outputSpan, tokenUsage, usageRecord, type OutputSpan } from './usage.js';
import { callTokens, type ContextUpdate } from '@alpacawork/contract/agent-context';
/** Grok Build's native streaming-json is one prompt per process.
 * https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/14-headless-mode.md
 */
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toolArgumentText, toolResultText } from '@alpacawork/contract/run';
import { LIMITS_CALL_MS, limitWindow, type LimitWindow, type LimitsReport } from '@alpacawork/contract/agent-limits';
import type { RuntimeIO } from './run.js';
import { newTurn, OneProcessRuntime, type Purpose, type Turn, type TurnEnd } from './one-process.js';
import { parseFlags, withUsage } from './options.js';
import { emitToolEnd, emitToolStart } from './tool-activity.js';

type Options = { output: string | null; session: string | null; model: string | null; effort: string | null };
type Active = Turn & { directory: string; text: string; terminal: Record<string, unknown> | null; error: string | null;
  /** Spawn calls still running, by call ID, with the moment the bridge read their start. */
  openSpawns: Map<string, number>;
  /** Spawns have run side by side, and no count has been read since only one was left. */
  spawnsOverlapped: boolean };
const USAGE = 'Usage: alpacawork-agent grok [-o FILE] [--session UUID] [--model MODEL] [--effort EFFORT]';

/**
 * Each model response's own counters (one `usage` row per response, headless-mode docs). streaming-json names no
 * window, so the fill has none. Input and cache counters are disjoint.
 */
export function grokContext(value: unknown): ContextUpdate | null {
  const usage = usageRecord(value);
  const used = callTokens(usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens, usage.output_tokens);
  return used === null ? null : { usedTokens: used, compacted: false };
}

type JsonRpcMessage = { id?: number | string; result?: unknown; error?: { message?: string } };
const INITIALIZE = { protocolVersion: 1, clientCapabilities: {} };
const PERIOD_KINDS: Readonly<Record<string, LimitWindow['kind']>> = {
  USAGE_PERIOD_TYPE_WEEKLY: 'weekly', USAGE_PERIOD_TYPE_MONTHLY: 'monthly',
};

/**
 * The account's credit use and who it is, read over the CLI's JSON-RPC (`agent --no-leader stdio`) without a
 * conversation or a model call. An API key alone has no plan limits to read.
 */
export async function grokLimits(command: string): Promise<LimitsReport> {
  const child = spawn(command, ['agent', '--no-leader', 'stdio'], { stdio: ['pipe', 'pipe', 'ignore'] });
  let timer: NodeJS.Timeout | undefined;
  try {
    const [billing, auth] = await new Promise<[unknown, unknown]>((resolve, reject) => {
      const answers = new Map<number, unknown>();
      let buffered = '';
      const write = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
      // The two answers may come in either order; the billing one is the limits.
      const settle = () => { if (answers.has(2) && answers.has(3)) resolve([answers.get(2), answers.get(3)]); };
      timer = setTimeout(() => reject(new Error('grok did not answer')), LIMITS_CALL_MS);
      child.once('error', reject);
      child.stdin.once('error', reject);
      child.once('exit', code => reject(new Error(`grok agent ended (${code})`)));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        buffered += chunk;
        for (let end = buffered.indexOf('\n'); end !== -1; end = buffered.indexOf('\n')) {
          let message: JsonRpcMessage;
          try { message = JSON.parse(buffered.slice(0, end)); } catch { message = {}; }
          buffered = buffered.slice(end + 1);
          if (message.id === 1) {
            if (message.error) { reject(new Error(message.error.message ?? 'grok did not initialize')); return; }
            if (usageRecord(usageRecord(message.result)._meta).defaultAuthMethodId === 'xai.api_key') {
              resolve([null, null]);
              return;
            }
            write({ jsonrpc: '2.0', id: 2, method: '_x.ai/billing', params: {} });
            write({ jsonrpc: '2.0', id: 3, method: '_x.ai/auth/info', params: {} });
          } else if (message.id === 2) {
            if (message.error) { reject(new Error(message.error.message ?? 'grok did not report billing')); return; }
            answers.set(2, message.result);
            settle();
          } else if (message.id === 3) {
            // Who is signed in is beside the limits: its failure leaves the account unnamed, not the limits unread.
            answers.set(3, message.error ? null : message.result);
            settle();
          }
        }
      });
      write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: INITIALIZE });
    });
    return billing === null ? { windows: [], account: null }
      : { windows: grokLimitWindows(billing), account: grokAccount(auth) };
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    child.kill('SIGTERM');
  }
}

/** The one account-wide window: the current period's credit use and its end. A missing config or period is a failed
 * read; an omitted percent inside a period the provider sent is its zero. */
export function grokLimitWindows(value: unknown): LimitWindow[] {
  const config = usageRecord(usageRecord(value).config), period = usageRecord(config.currentPeriod);
  if (!Object.keys(config).length || !Object.keys(period).length)
    throw new Error('grok did not report a billing period');
  const percent = config.creditUsagePercent;
  if (percent !== undefined && (typeof percent !== 'number' || !Number.isFinite(percent)))
    throw new Error('grok reported an unusable credit use');
  const window = limitWindow({ kind: PERIOD_KINDS[String(period.type)] ?? 'other', usedPercent: percent ?? 0, resetsAt: period.end });
  if (!window) throw new Error('grok did not report a usable billing window');
  return [window];
}

/** The signed-in email from the auth answer; a failed answer or another shape names no one. */
export function grokAccount(value: unknown): string | null {
  const email = usageRecord(value).email;
  return typeof email === 'string' && email ? email : null;
}

export class GrokRuntime extends OneProcessRuntime<Active> {
  private readonly output = new ModelOutput();
  private readonly observations = new CallUsageReports();
  private readonly options: Options;
  private readonly session: string;
  private established: boolean;

  constructor(args: string[], io: RuntimeIO, private readonly command: string) {
    const options = withUsage(USAGE, () => {
      const options: Options = { output: null, session: null, model: null, effort: null };
      parseFlags(args, new Map([
        ['-o', value => { options.output = value; }],
        ['--session', value => { options.session = value; }],
        ['--model', value => { options.model = value; }],
        ['--effort', value => { options.effort = value; }],
      ]));
      if (options.session && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(options.session))
        throw new Error('--session needs a Grok session UUID');
      return options;
    });
    super(io, { name: 'Grok Build', output: options.output, lines: 'Grok' });
    this.options = options;
    this.session = options.session ?? randomUUID();
    this.established = options.session !== null;
  }
  override close(): void {
    const directory = this.active?.directory;
    super.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
  protected spawnTurn(purpose: Purpose): Active {
    // A private prompt file avoids argv size limits and does not expose the instruction in ps.
    const directory = mkdtempSync(join(tmpdir(), 'alpacawork-grok-'));
    const prompt = join(directory, 'prompt');
    let child: Active['child'];
    try {
      // Grok's built-in /compact takes no words on what to keep. Unverified against a signed-in Grok: that a headless
      // prompt runs it like the interactive slash command, and how its streaming-json reports the result.
      writeFileSync(prompt, purpose.kind === 'instruction' ? purpose.input.text : '/compact', { mode: 0o600 });
      child = spawn(this.command, ['--output-format', 'streaming-json', '--always-approve',
        ...(this.options.model ? ['--model', this.options.model] : []),
        ...(this.options.effort ? ['--reasoning-effort', this.options.effort] : []),
        this.established ? '--resume' : '--session-id', this.session, '--prompt-file', prompt],
      { stdio: ['ignore', 'pipe', 'inherit'] });
    } catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
    child.once('close', () => rmSync(directory, { recursive: true, force: true }));
    return { ...newTurn(purpose, child), directory, text: '', terminal: null, error: null,
      openSpawns: new Map(), spawnsOverlapped: false };
  }
  private begin(active: Active): void {
    // Native streams are projected from the root session. Fresh IDs are assigned before launch.
    this.established = true;
    this.announce(this.session);
    this.started(active);
  }
  /**
   * Counts do not say which subagent they are from. While spawns run side by side, the call before a count may belong
   * to another one, so the count covers the time since the earliest open spawn. A spawn running alone reports its calls
   * in turn, and so needs no interval: only its first count after others ran beside it does.
   */
  private sharedSpawnSpan(active: Active): OutputSpan | null {
    const { openSpawns, spawnsOverlapped } = active;
    active.spawnsOverlapped = openSpawns.size > 1;
    return spawnsOverlapped && openSpawns.size > 0 ? outputSpan(Math.min(...openSpawns.values()), Date.now()) : null;
  }
  protected receive(active: Active, value: unknown): void {
    const event = value as Record<string, unknown>;
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') throw new Error('Invalid Grok event');
    if (active.terminal) throw new Error('Grok sent an event after its terminal result');
    if (event.sessionId !== undefined && event.sessionId !== this.session) throw new Error('Grok returned a different session');
    if (event.type === 'end') {
      if (event.sessionId !== this.session || typeof event.stopReason !== 'string') throw new Error('Invalid Grok terminal result');
      active.terminal = event;
    } else if (event.type === 'error') {
      active.error = typeof event.message === 'string' ? event.message : 'Grok Build error';
      this.emit(active, { type: 'error', message: active.error });
    } else if (event.type === 'text' || event.type === 'thought') {
      if (typeof event.data !== 'string') throw new Error('Invalid Grok text event');
      this.begin(active);
      if (event.type === 'text') {
        active.text += event.data;
        this.emit(active, { type: 'item.completed', item: { type: 'agent_message', text: event.data } });
      }
    } else if (event.type === 'usage') {
      const usage = usageRecord(event.usage);
      this.observations.report(value => this.io.emit(value), nativeTokenCounters(usage), {
        id: event.messageId, outsideTurn: active.purpose.kind === 'compaction',
      });
      this.output.report(output => this.emit(active, output), callTokens(usage.output_tokens),
        typeof event.messageId === 'string' && event.messageId ? event.messageId : null, this.sharedSpawnSpan(active));
      const context = grokContext(usage);
      if (context) this.emit(active, { type: 'context.updated', context });
    } else if (event.type === 'auto_compact_completed' && active.purpose.kind === 'instruction') {
      // The native stream confirms success without reporting counts. The Run uses the readings around it.
      this.io.emit({ type: 'context.updated', context: { usedTokens: null, compacted: true, compactionDetails: { automatic: true } } });
    } else if (event.type === 'tool_call') {
      if (typeof event.toolCallId !== 'string') throw new Error('Invalid Grok tool call');
      this.begin(active);
      if (event.toolName === 'spawn_subagent') {
        active.openSpawns.set(event.toolCallId, Date.now());
        active.spawnsOverlapped ||= active.openSpawns.size > 1;
      }
      // Through the turn's own emit, so a compaction's turn says nothing of its tools.
      emitToolStart({ emit: value => this.emit(active, value) }, 'command_execution', event.toolCallId, event.toolName, event.rawInput);
    } else if (event.type === 'tool_call_update' && (event.status === 'completed' || event.status === 'failed')) {
      if (typeof event.toolCallId === 'string') active.openSpawns.delete(event.toolCallId);
      const output = event.rawOutput, data = usageRecord(output);
      const content = Array.isArray(event.content) ? event.content.map(part => usageRecord(part).content) : [];
      const result = toolResultText(output) || toolResultText(data.output) || toolResultText(data.text) ||
        toolResultText(content) || toolArgumentText(output);
      emitToolEnd({ emit: value => this.emit(active, value) }, 'command_execution', event.toolCallId, event.toolName, result, event.status === 'failed');
    }
  }
  protected conclude(active: Active, code: number | null, signal: NodeJS.Signals | null): TurnEnd {
    // A compaction asks for no reply: a clean exit without an error is its success.
    if (active.purpose.kind === 'compaction') return code === 0 && active.error === null ? { output: '', events: [] }
      : { failed: active.error ?? `Grok Build compaction stopped (${signal ?? `exit ${code}`})` };
    if (code !== 0 || active.terminal?.stopReason !== 'end_turn' || active.error !== null) return { failed: active.error ??
      `Grok Build stopped: ${active.terminal?.stopReason ?? 'missing terminal result'} (${signal ?? `exit ${code}`}). Run grok login or set XAI_API_KEY if authentication is missing.`,
      ...(active.terminal?.stopReason === 'end_turn' ? { answered: true as const } : {}) };
    this.begin(active);
    return { output: active.text, events: [{ type: 'turn.completed', usage: tokenUsage(active.terminal?.usage) }] };
  }
}
