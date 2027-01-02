import { startProvider, stopProvider } from './provider-process.js';
import { partialTokenCounters } from '@alpacawork/contract/usage-observations';
import { CodexUsageObservations } from './codex-usage-observations.js';
import { measuredUsage, ModelOutput, usageRecord } from './usage.js';
import { boundaryItem, type AgentUsage } from '@alpacawork/contract/agent-bridge';
import { isLimitWindowHolding, limitWindow, type LimitWindow, type LimitsReport } from '@alpacawork/contract/agent-limits';
import { callTokens, type ContextUpdate } from '@alpacawork/contract/agent-context';
import { signedOutAvailability } from '@alpacawork/contract/agent-adapters';
import { usageLimitAvailability, type RunFailure } from '@alpacawork/contract/run-failure';
/** Codex-specific exec options and app-server protocol. */
import { type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { platform } from '@alpacawork/core';
import { saveReply } from './reply.js';
import { timedLimitSchema, type ResumeIdentity, type TimedLimit } from '@alpacawork/contract';
import type { Admission, CompactionResult, Instruction, Runtime, RuntimeIO } from './run.js';
import { StartRefused } from './start-refused.js';
import { unknownOption, withUsage } from './options.js';
import { readJsonRpc } from './json-rpc.js';
import { defaultCodexHome, originalCodexThread, prepareCodexHome, syncCodexAuth, type CodexHome } from './codex-home.js';

const INITIALIZE = { clientInfo: { name: 'alpacawork-agent', title: null, version: '0.1.15' },
  capabilities: { experimentalApi: false, requestAttestation: false } };
const DEFAULT_LIMIT_ID = 'codex';

type Options = { model: string | null; config: string[]; features: string[]; sandbox: string | null;
  output: string | null; resume: string | null; instructions: string | null };
const USAGE = 'Usage: alpacawork-agent codex [-m MODEL] [-c KEY=VALUE]... [-s SANDBOX] [--skip-git-repo-check] [--json] ' +
  '[-o FILE] [--instructions FILE] [resume [options] [--] SESSION]';

function parseOptions(argv: readonly string[]): Options {
  const options: Options = { model: null, config: [], features: [], sandbox: null, output: null, resume: null, instructions: null };
  let resuming = false, positional = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    const value = () => {
      const next = argv[++index];
      if (next === undefined) throw new Error(`${arg} needs a value`);
      return next;
    };
    if (positional || !arg.startsWith('-') && resuming) {
      if (!resuming || options.resume !== null) throw new Error(`Unexpected argument: ${arg}`);
      options.resume = arg;
    } else if (arg === 'resume' && !resuming) resuming = true;
    else if (arg === '--') positional = true;
    else if (arg === '-m' || arg === '--model') options.model = value();
    else if (arg === '-c' || arg === '--config') options.config.push('-c', value());
    else if (arg === '--enable' || arg === '--disable') options.features.push(arg, value());
    else if (arg === '-s' || arg === '--sandbox') options.sandbox = value();
    else if (arg === '-o' || arg === '--output-last-message') options.output = value();
    // alpacawork's system instructions, given to the thread as its developer instructions.
    else if (arg === '--instructions') options.instructions = value();
    else if (arg === '--skip-git-repo-check' || arg === '--json') continue;
    else unknownOption(arg);
  }
  if (resuming && options.resume === null) throw new Error('resume needs a SESSION');
  return options;
}

type Message = { id?: number | string; method?: string; params?: any; result?: any; error?: { message?: string } };
type Pending = { resolve: (value: any) => void; reject: (error: Error) => void };
/** A compaction Codex runs as a turn of its own (thread/compact/start), which is no turn of the Run. */
type Compaction = { settle(result: CompactionResult): void; error: string | null };
const snake = (name: string) => name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
const text = (value: string) => [{ type: 'text', text: value, text_elements: [] }];
const imageInput = (value: string) => {
  const images = [...value.matchAll(/^!\[[^\]\n]*\]\(((?:\/|[A-Za-z]:[\\/])[^)\n]+\.(?:png|jpe?g|webp))\)$/gim)]
    .map(match => match[1]!).filter(path => platform.paths.isAbsolute(path) && existsSync(path));
  return [...text(value), ...[...new Set(images)].map(path => ({ type: 'localImage', path }))];
};

export class CodexRuntime implements Runtime {
  private readonly options: Options;
  private server: ChildProcessByStdio<Writable, Readable, null> | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buffered = '';
  private threadId = '';
  /** The model Codex opened the thread with. */
  private model: string | null = null;
  private turnId: string | null = null;
  private compaction: Compaction | null = null;
  /**
   * While Codex compacts (a turn of its own, or its automatic compaction inside a turn), the fill it tells is the
   * compacted conversation's: it is held here and told with the compaction, so the fill read before stays its "before".
   */
  private compactedFill: { context: ContextUpdate | null } | null = null;
  private endedTurns = new Set<string>();
  private lastMessage = '';
  private usage: AgentUsage | null = null;
  private defaultRateLimits: unknown;
  private previousOutput: number | null;
  private readonly usageObservations: CodexUsageObservations;
  private readonly output = new ModelOutput();
  private turnCount = 0;
  private lastFailed = false;
  private closing = false;
  private closed = false;
  private isolatedHome: CodexHome | null = null;

  constructor(args: string[], private readonly io: RuntimeIO, private readonly command: string) {
    this.options = withUsage(USAGE, () => parseOptions(args));
    this.previousOutput = this.options.resume === null ? 0 : null;
    this.usageObservations = new CodexUsageObservations(this.options.resume !== null);
  }

  idle(): boolean { return this.turnId === null; }
  turns(): number { return this.turnCount; }
  failed(): boolean { return this.lastFailed; }
  close(): void {
    this.closed = true;
    this.closing = true;
    if (this.server) stopProvider(this.server);
    this.syncAuth();
    this.rejectPending(new Error('codex app-server closed'));
  }
  private syncAuth(): void {
    if (!this.isolatedHome) return;
    try { syncCodexAuth(this.isolatedHome); } catch { /* next start recovers any refreshed copy */ }
  }
  /** Resolves when Codex's compaction turn ends. Only called between turns, so every turn notification meanwhile is its. */
  compact(): Promise<CompactionResult> {
    return new Promise(settle => {
      this.compaction = { settle, error: null };
      this.compactedFill = { context: null };
      this.request('thread/compact/start', { threadId: this.threadId })
        .catch(error => this.settleCompaction({ compacted: false, message: error instanceof Error ? error.message : String(error) }));
    });
  }
  private settleCompaction(result: CompactionResult): void {
    const compaction = this.compaction;
    this.compaction = null;
    // The compaction turn's own items are not the Run's; that it compacted is, once, as an automatic one says it.
    if (compaction) this.endCompaction(result.compacted);
    compaction?.settle(result);
  }
  /** Tells the fill held during a compaction: as the compaction's result when it compacted, else as an ordinary fill. */
  private endCompaction(compacted: boolean): void {
    const held = this.compactedFill?.context ?? null;
    this.compactedFill = null;
    if (compacted) this.io.emit({ type: 'context.updated', context: { ...held, usedTokens: held?.usedTokens ?? null, compacted: true } });
    else if (held) this.io.emit({ type: 'context.updated', context: held });
  }

  async start(): Promise<void> {
    const home = defaultCodexHome();
    const original = home && this.options.resume ? originalCodexThread(home, this.options.resume) : null;
    if (home && !original) {
      // Let Codex resolve its own configuration paths. No thread is opened in the source home.
      await this.launch({ ...process.env, CODEX_HOME: home.source });
      const { config } = await this.request('config/read', { includeLayers: false });
      prepareCodexHome(home, config);
      await this.stopServer();
    }
    const isolated = home && !original;
    this.isolatedHome = isolated ? home : null;
    await this.launch(isolated ? { ...process.env, CODEX_HOME: home.target, CODEX_SQLITE_HOME: home.target }
      : original ? { ...process.env, CODEX_HOME: home!.source } : process.env,
      isolated ? ['-c', `sqlite_home=${JSON.stringify(home.target)}`, '-c', `log_dir=${JSON.stringify(join(home.target, 'log'))}`] : []);
    if (isolated) {
      const account = await this.request('account/read', { refreshToken: false });
      if (!account.account) throw new StartRefused('Shared Codex file authentication did not load; configure a dedicated CODEX_HOME explicitly',
        signedOutAvailability('codex'));
    }
    if (original) process.stderr.write('alpacawork-agent: resuming the existing conversation in its original Codex home\n');
    const thread = { model: this.options.model, sandbox: this.options.sandbox, approvalPolicy: 'never', cwd: process.cwd(),
      ...(this.options.instructions ? { developerInstructions: await this.developerInstructions(this.options.instructions) } : {}) };
    // The restored token count may share the same stdout chunk as the resume response.
    if (this.options.resume !== null) this.threadId = this.options.resume;
    const opened = this.options.resume === null ? await this.request('thread/start', thread)
      : await this.request('thread/resume', { ...thread, threadId: this.options.resume });
    if (this.options.resume && opened.thread.id !== this.options.resume) throw new Error('Codex resumed a different thread than requested');
    this.threadId = opened.thread.id;
    if (typeof opened.model === 'string') this.model = opened.model;
    this.io.emit({ type: 'thread.started', thread_id: this.threadId, ...this.model !== null && { model: this.model } });
  }

  async verifyResume(identity: ResumeIdentity): Promise<boolean> {
    return this.options.resume === identity.session && this.threadId === identity.session && this.model === identity.model &&
      this.turnId === null && this.turnCount === 0;
  }

  /** The thread's developer instructions replace the configured ones (the project's included), so alpacawork's follow them. */
  private async developerInstructions(file: string): Promise<string> {
    const { config } = await this.request('config/read', { includeLayers: false, cwd: process.cwd() });
    const own: unknown = config?.developer_instructions;
    return [typeof own === 'string' ? own : '', readFileSync(file, 'utf8')].filter(Boolean).join('\n\n');
  }

  private async stopServer(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.closing = true;
    await new Promise<void>(resolve => {
      server.once('close', () => resolve());
      stopProvider(server);
    });
    this.server = null;
    this.buffered = '';
    this.closing = false;
    this.syncAuth();
  }

  private async launch(env: NodeJS.ProcessEnv, storageConfig: string[] = []): Promise<void> {
    // Input is read during start, so close can land between the two servers.
    if (this.closed) throw new Error('codex app-server closed');
    const server = startProvider(this.command, ['app-server', ...this.options.config, ...this.options.features, ...storageConfig],
      { env, stdio: ['pipe', 'pipe', 'inherit'] });
    this.server = server;
    server.once('error', error => this.io.fatal(new Error(`cannot start codex app-server: ${error.message}`)));
    server.once('exit', (code, signal) => {
      if (!this.closing) this.io.fatal(new Error(`codex app-server ended (${signal ?? code})`));
      this.rejectPending(new Error(`codex app-server ended (${signal ?? code})`));
    });
    server.stdin.on('error', error => this.io.fatal(new Error(`codex app-server stdin: ${error.message}`)));
    server.stdout.setEncoding('utf8');
    server.stdout.on('data', (chunk: string) => {
      try { this.receive(chunk); }
      catch (error) { this.io.fatal(error instanceof Error ? error : new Error(String(error))); }
    });
    await this.request('initialize', INITIALIZE);
    this.write({ method: 'initialized', params: {} });
  }

  private write(message: object): void {
    if (!this.server?.stdin.writable) throw new Error('codex app-server stdin is closed');
    this.server.stdin.write(`${JSON.stringify(message)}\n`);
  }
  private request(method: string, params: object): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.write({ id, method, params }); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }
  private rejectPending(error: Error): void {
    this.settleCompaction({ compacted: false, message: error.message });
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }
  private receive(chunk: string): void {
    this.buffered += chunk;
    for (let end = this.buffered.indexOf('\n'); end !== -1; end = this.buffered.indexOf('\n')) {
      const line = this.buffered.slice(0, end);
      this.buffered = this.buffered.slice(end + 1);
      if (!line.trim()) continue;
      let message: Message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.method === undefined && typeof message.id === 'number' && this.pending.has(message.id)) {
        const waiter = this.pending.get(message.id)!;
        this.pending.delete(message.id);
        if (message.error) waiter.reject(new Error(message.error.message ?? 'app-server error'));
        else waiter.resolve(message.result);
      } else if (message.method !== undefined && message.id !== undefined) {
        // Approval policy is never. Refuse unexpected requests from app-server.
        this.write({ id: message.id, error: { code: -32601, message: 'not supported' } });
      } else this.notify(message);
    }
  }
  private notify(message: Message): void {
    const params = message.params ?? {};
    if (message.method === 'account/updated') {
      this.syncAuth();
      return;
    }
    if (message.method === 'account/rateLimits/updated') {
      const limits = usageRecord(params.rateLimits);
      if (limits.limitId === DEFAULT_LIMIT_ID) this.defaultRateLimits = limits;
      return;
    }
    // Capture the notification's time before the Run's output is read, including observations excluded from its cost.
    if (message.method === 'thread/tokenUsage/updated' && typeof params.threadId === 'string') {
      const scope = params.threadId !== this.threadId ? 'child_thread'
        : this.compaction ? 'outside_turn'
        : this.turnId !== null && params.turnId === this.turnId ? 'active'
        : this.turnCount === 0 && this.options.resume !== null && this.turnId === null ? 'restored' : 'outside_turn';
      this.io.emit({ type: 'usage.observed', observation: this.usageObservations.observe(
        codexTokenCounters(params.tokenUsage?.total), scope, params.threadId, new Date().toISOString()) });
    }
    // app-server also reports the threads of sub-agents this thread spawns; only this thread's turn is the Run's.
    if (params.threadId !== this.threadId) return;
    if (this.compaction && this.compacting(message.method, params)) return;
    if (message.method === 'turn/started') {
      if (this.endedTurns.has(params.turn?.id)) return;
      this.turnId = params.turn?.id ?? this.turnId;
      this.lastMessage = '';
      this.usage = null; // No fresh observation means unknown, never the previous turn's counters.
      this.usageObservations.start(new Date().toISOString());
      this.io.emit({ type: 'turn.started' });
    } else if (message.method === 'item/agentMessage/delta' && typeof params.delta === 'string' && params.delta.length) {
      if (!this.lastMessage) this.io.emit({ type: 'response.started' });
      this.lastMessage += params.delta;
    } else if (message.method === 'item/started' || message.method === 'item/completed') {
      const item = params.item ?? {};
      if (item.type === 'userMessage') {
        if (message.method === 'item/started' && typeof item.clientId === 'string') this.io.started(item.clientId);
        return;
      }
      if (message.method === 'item/completed' && item.type === 'agentMessage' && typeof item.text === 'string') this.lastMessage = item.text;
      if (item.type === 'contextCompaction') {
        if (message.method === 'item/started') this.compactedFill = { context: null };
        else this.endCompaction(true);
      }
      this.io.emit({ type: message.method === 'item/started' ? 'item.started' : 'item.completed', item: boundaryItem(snake(String(item.type)), item) });
    } else if (message.method === 'thread/tokenUsage/updated') {
      this.usage = codexUsage(params.tokenUsage?.total);
      const total = callTokens(params.tokenUsage?.total?.outputTokens);
      if (total !== null) {
        const previous = this.previousOutput;
        this.previousOutput = total;
        if (this.turnId !== null && !this.compaction && previous !== null && total > previous)
          this.output.report(event => this.io.emit(event), total - previous);
      }
      const context = codexContext(params.tokenUsage);
      if (context && this.compactedFill) this.compactedFill.context = context;
      else if (context) this.io.emit({ type: 'context.updated', context });
    } else if (message.method === 'turn/completed') {
      const turn = params.turn ?? {};
      this.endedTurns.add(turn.id);
      // A turn that ends inside its automatic compaction did not compact.
      if (this.compactedFill) this.endCompaction(false);
      this.turnId = null;
      this.turnCount++;
      this.syncAuth();
      if (turn.status === 'completed') {
        this.lastFailed = false;
        saveReply(this.options.output, this.lastMessage, false);
        this.io.emit({ type: 'turn.completed', usage: this.usage });
      } else {
        this.lastFailed = true;
        saveReply(this.options.output, this.lastMessage, true);
        const timedLimit = codexTimedLimit(turn.error, this.defaultRateLimits);
        this.io.emit({ type: 'turn.failed', error: codexFailure(turn.error, this.defaultRateLimits, `turn ${turn.status}`),
          ...timedLimit && { timedLimit } });
      }
      this.io.idle();
    } else if (message.method === 'error') {
      if (this.endedTurns.has(params.turnId) || (this.turnId !== null && params.turnId !== this.turnId)) return;
      const fallback = typeof params.message === 'string' ? params.message : 'error';
      const error = codexFailure(params.error, this.defaultRateLimits, fallback);
      this.io.emit(params.willRetry === true ? { type: 'error', message: error.message } : { type: 'error', ...error });
    }
  }

  /** Whether a notification belongs to the compaction turn: it starts no Run turn, shows no items and ends in the compaction's result. */
  private compacting(method: string | undefined, params: any): boolean {
    const compaction = this.compaction!;
    if (method === 'error') compaction.error = params.error?.message ?? params.message ?? compaction.error;
    else if (method === 'turn/completed') {
      const turn = params.turn ?? {};
      this.endedTurns.add(turn.id);
      this.settleCompaction(turn.status === 'completed' ? { compacted: true }
        : { compacted: false, message: turn.error?.message ?? compaction.error ?? `Codex compaction ${turn.status}` });
    } else if (method !== 'turn/started' && method !== 'item/started' && method !== 'item/completed') return false;
    return true;
  }

  async deliver(input: Instruction): Promise<Admission> {
    try {
      if (this.turnId !== null) await this.request('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId,
        clientUserMessageId: input.id, input: imageInput(input.text) });
      else {
        const started = await this.request('turn/start', { threadId: this.threadId, clientUserMessageId: input.id,
          input: imageInput(input.text) });
        // The response and turn notifications may arrive in either order.
        if (!this.endedTurns.has(started?.turn?.id)) this.turnId ??= started?.turn?.id ?? null;
      }
      return { state: 'transferred' };
    } catch (error) {
      return { state: 'uncertain', message: error instanceof Error ? error.message : String(error) };
    }
  }
}

/** The fill is the last model call's tokens (`total` is the whole conversation's bill), against the window Codex uses. */
export function codexContext(value: unknown): ContextUpdate | null {
  const usage = usageRecord(value), last = usageRecord(usage.last).totalTokens, window = usage.modelContextWindow;
  const used = callTokens(last);
  if (used === null) return null;
  return { usedTokens: used, compacted: false,
    ...typeof window === 'number' && Number.isSafeInteger(window) && window > 0 ? { windowTokens: window } : {} };
}

/** App-server total includes cache reads/writes; output already includes reasoning. */
export function codexUsage(value: unknown): AgentUsage | null {
  return measuredUsage('conversation', codexTokenCounters(value));
}

function codexTokenCounters(value: unknown) {
  const total = usageRecord(value);
  const input = total.inputTokens, read = total.cachedInputTokens, write = total.cacheWriteInputTokens;
  const known = [input, read, write].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);
  return partialTokenCounters({ input: known ? (input as number) - (read as number) - (write as number) : null,
    cacheRead: read, cacheWrite: write, output: total.outputTokens });
}

/** The account's own limit windows (`account/rateLimits/read`) and who it is (`account/read`); no thread is opened and
 * no model is called. */
export async function codexLimits(command: string): Promise<LimitsReport> {
  return readJsonRpc({
    command, args: ['app-server'], initialize: INITIALIZE,
    async exchange(peer) {
      peer.notify('initialized', {});
      // Who is signed in is beside the limits: its failure leaves the account unnamed, not the limits unread.
      const [limits, account] = await Promise.all([
        peer.request('account/rateLimits/read', {}),
        peer.request('account/read', { refreshToken: false }).catch(() => null),
      ]);
      const email = usageRecord(usageRecord(account).account).email;
      return { windows: codexLimitWindows(limits), account: typeof email === 'string' && email ? email : null };
    },
  });
}

/** Primary and secondary are positions, not lengths: each window says its own length. */
export function codexLimitWindows(value: unknown): LimitWindow[] {
  return codexWindows(usageRecord(value).rateLimits).map(codexWindow).filter(window => window !== null);
}

function codexWindows(value: unknown) {
  const { primary, secondary } = usageRecord(value);
  return [usageRecord(primary), usageRecord(secondary)];
}

function codexWindow(window: Record<string, unknown>) {
  return limitWindow({ minutes: typeof window.windowDurationMins === 'number' ? window.windowDurationMins : null,
    usedPercent: window.usedPercent, resetsAt: window.resetsAt });
}

/** The window a proven exhaustion is of: only when a single current one accounts for it. */
function exhaustedWindow(rateLimits: unknown, now: number): LimitWindow | undefined {
  const { rateLimitReachedType } = usageRecord(rateLimits);
  if (rateLimitReachedType != null && rateLimitReachedType !== 'rate_limit_reached') return;
  const windows = codexWindows(rateLimits).map(codexWindow).filter(window => window !== null)
    .filter(window => isLimitWindowHolding(window, now));
  return windows.length === 1 ? windows[0] : undefined;
}

/** The limit that ended a turn, when it lifts by itself with its window. */
export function codexTimedLimit(error: unknown, rateLimits: unknown, now = Date.now()): TimedLimit | undefined {
  if (usageRecord(error).codexErrorInfo !== 'usageLimitExceeded') return;
  const window = exhaustedWindow(rateLimits, now);
  return window && timedLimitSchema.safeParse({ window: window.kind, resetsAt: window.resetsAt }).data;
}

export function codexFailure(value: unknown, rateLimits: unknown, fallback: string, now = Date.now()): RunFailure {
  const error = usageRecord(value);
  const message = typeof error.message === 'string' ? error.message : fallback;
  if (error.codexErrorInfo === 'serverOverloaded') return { message, cause: 'model_capacity' };
  // Codex names a refused sign-in by its own word, or by the HTTP status of the connection the provider refused.
  if (error.codexErrorInfo === 'unauthorized' || Object.values(usageRecord(error.codexErrorInfo)).some(detail => usageRecord(detail).httpStatusCode === 401))
    return { message, ...signedOutAvailability('codex') };
  if (error.codexErrorInfo !== 'usageLimitExceeded') return { message };

  const window = exhaustedWindow(rateLimits, now);
  return { message, ...usageLimitAvailability(window && { kind: window.kind, modelScoped: window.model !== null, resetsAt: window.resetsAt }) };
}
