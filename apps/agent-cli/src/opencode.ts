import { readProvider, startProvider } from './provider-process.js';
/** OpenCode 2's headless command settles the prompt and the background work it starts before exiting. */
import { launchModelAndEffort, signedOutAvailability } from '@alpacawork/contract/agent-adapters';
import { platform } from '@alpacawork/core';
import { realpathSync } from 'node:fs';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import { callTokens } from '@alpacawork/contract/agent-context';
import { diagnosticMessage } from '@alpacawork/contract/agent-diagnostics';
import type { AgentUsage, BridgeEvent } from '@alpacawork/contract/agent-bridge';
import { LIMITS_CALL_MS, limitWindow, type LimitsReport } from '@alpacawork/contract/agent-limits';
import { usageLimitAvailability, type RunAvailability } from '@alpacawork/contract/run-failure';
import { toolResultText } from '@alpacawork/contract/run';
import { partialTokenCounters } from '@alpacawork/contract/usage-observations';
import { newTurn, OneProcessRuntime, type Purpose, type Turn, type TurnEnd } from './one-process.js';
import { parseFlags, withUsage } from './options.js';
import type { CompactionResult, RuntimeIO } from './run.js';
import { emitToolEnd, emitToolStart } from './tool-activity.js';
import { CallUsageReports, measuredUsage, ModelOutput, outputSpan, usageRecord as record } from './usage.js';

const USAGE = 'Usage: alpacawork-agent opencode [-o FILE] [--session ID] [--model PROVIDER/MODEL[#VARIANT]] [--instructions FILE] [--compaction-buffer TOKENS] [--no-subagents]';
const permissionRejected = 'This non-interactive run cannot ask the user for permission';
const PERMISSION_HELP = 'Review the tool permission in OpenCode’s configuration.';
const PROMPT_EVENTS = new Set(['step_start', 'step_finish', 'text', 'tool_use', 'retry', 'background_wait']);

type Options = { output?: string; session?: string; model?: string; instructions?: string; compactionBuffer?: number; subagents: boolean };
type Active = Turn & { message: string | null; text: string; finished: Set<string>; stepStarts: Map<string, unknown>;
  error: { message: string; availability?: RunAvailability } | null };

function options(args: string[]): Options {
  return withUsage(USAGE, () => {
    const input: Options = { subagents: true };
    parseFlags(args, new Map([
      ['-o', value => { input.output = value; }],
      ['--session', value => { input.session = value; }],
      ['--model', value => { input.model = value; }],
      ['--instructions', value => { input.instructions = value; }],
      ['--compaction-buffer', value => {
        const tokens = Number(value);
        if (!Number.isSafeInteger(tokens) || tokens <= 0) throw new Error('--compaction-buffer must be a whole number of tokens');
        input.compactionBuffer = tokens;
      }],
    ]), new Map([['--no-subagents', () => { input.subagents = false; }]]));
    return input;
  });
}

const isObject = (value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value);
/**
 * What this launch sets goes into OpenCode's inline configuration, beside what that already holds: the instructions file
 * after any it lists, the room kept free before OpenCode compacts, and a last rule that refuses its own subagents.
 * The inline configuration is JSONC, as OpenCode reads it.
 */
function withConfiguration(env: NodeJS.ProcessEnv, { instructions, compactionBuffer, subagents }: Options): NodeJS.ProcessEnv {
  if (instructions === undefined && compactionBuffer === undefined && subagents) return env;
  const errors: ParseError[] = [];
  const config = env.OPENCODE_CONFIG_CONTENT ? parseJsonc(env.OPENCODE_CONFIG_CONTENT, errors, { allowTrailingComma: true }) : {};
  if (errors.length || !isObject(config) || ['instructions', 'permissions'].some(name => config[name] !== undefined && !Array.isArray(config[name])) ||
      config.compaction !== undefined && !isObject(config.compaction))
    throw new Error('OPENCODE_CONFIG_CONTENT must be an object. Its instructions and permissions, if any, must be lists, and its compaction an object');
  return { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config,
    ...instructions === undefined ? {} : { instructions: [...config.instructions ?? [], instructions] },
    ...compactionBuffer === undefined ? {} : { compaction: { ...config.compaction, buffer: compactionBuffer } },
    ...subagents ? {} : { permissions: [...config.permissions ?? [], { action: 'subagent', resource: '*', effect: 'deny' }] } }) };
}

const helpForPermission = (message: string): string =>
  message.includes(permissionRejected) ? `${message} ${PERMISSION_HELP}` : message;

/** OpenCode's error types for an allowance or a budget that is spent. `provider.rate-limit` is not one: it passes by itself. */
const SPENT = new Set(['go-limit', 'free-limit', 'go-active', 'budget-limit', 'model-budget-limit', 'quota', 'chatgpt-limit',
  'chatgpt-workspace-limit'].map(name => `provider.${name}`));
/** The Go window that refused the request, as its envelope or OpenCode's message names it. */
const goWindow = (error: Record<string, unknown>) => {
  const name = /"limitName"\s*:\s*"([^"]+)"/.exec(String(record(error.response).body ?? ''))?.[1] ?? String(error.message);
  return /\b5 hour\b/i.test(name) ? 'session' : /\bweekly\b/i.test(name) ? 'weekly' : /\bmonthly\b/i.test(name) ? 'monthly' : 'other';
};
/** Why a provider refused the request, from OpenCode's own type for the error. */
export function openCodeAvailability(error: Record<string, unknown>): RunAvailability | undefined {
  const type = String(error.type);
  if (type === 'provider.auth') return signedOutAvailability('opencode');
  if (!SPENT.has(type)) return;
  return usageLimitAvailability({ kind: type === 'provider.go-limit' ? goWindow(error) : 'other',
    modelScoped: type === 'provider.model-budget-limit', resetsAt: null });
}

const GO_WINDOWS = [['rolling', 'session'], ['weekly', 'weekly'], ['monthly', 'monthly']] as const;

/** The OpenCode Go allowance of the signed-in workspace (https://opencode.ai/docs/api/#usage). Signed out, without Go,
 * on a CLI without the endpoint, or with a meter missing or out of range, the limits are unknown. The answer also names
 * the workspace, so a failure repeats neither the answer nor the CLI's diagnostics.
 *
 * The account stays unnamed on purpose: the only official answer that names it (`credential.list`) returns every
 * sign-in's tokens with it, and alpacawork does not take OpenCode's tokens into its processes to show an email. */
export async function openCodeLimits(command: string): Promise<LimitsReport> {
  let go: Record<string, unknown>;
  try {
    const stdout = await readProvider(command, ['api', '--standalone', 'experimental.usage.limits'], { timeout: LIMITS_CALL_MS });
    go = record(record(record(JSON.parse(stdout)).data).go);
  } catch { throw new Error('Cannot read OpenCode usage limits'); }
  const windows = GO_WINDOWS.map(([name, kind]) => {
    const { percent, limited, resetsAt } = record(go[name]);
    const window = typeof percent === 'number' && percent >= 0 && percent <= 100 && typeof limited === 'boolean' &&
      typeof resetsAt === 'number' ? limitWindow({ kind, usedPercent: limited ? 100 : percent, resetsAt: resetsAt / 1000 }) : null;
    if (!window) throw new Error('OpenCode did not report the Go usage limits');
    return window;
  });
  return { windows, account: null };
}

export class OpenCodeRuntime extends OneProcessRuntime<Active> {
  private readonly output = new ModelOutput();
  private readonly observations = new CallUsageReports();
  private readonly options: Options;
  private readonly opening = new AbortController();
  private session: string | undefined;
  private usage: AgentUsage | null = measuredUsage('run', { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });

  constructor(args: string[], io: RuntimeIO, private readonly command: string) {
    const parsed = options(args);
    super(io, { name: 'OpenCode', output: parsed.output ?? null, lines: 'OpenCode' });
    this.options = parsed;
    this.session = parsed.session;
  }

  override async start(): Promise<void> {
    if (!this.session) return;
    // --session also creates a session when the ID is absent. Check the saved identity before sending an instruction.
    // alpacawork serializes its own writers for the conversation.
    let stdout: string;
    try {
      stdout = await readProvider(this.command,
        ['api', '--standalone', 'session.get', '--param', `sessionID=${this.session}`],
        { signal: this.opening.signal, timeout: 15_000 });
    } catch (error) {
      const detail = diagnosticMessage(record(error).stderr);
      throw new Error(detail ? `Cannot resume OpenCode session: ${detail}` : 'Cannot read the OpenCode session. Check that OpenCode 2 is installed and the session exists.');
    }
    const session = record(record(JSON.parse(stdout)).data);
    const { directory } = record(session.location);
    if (session.id !== this.session || typeof directory !== 'string' || !platform.paths.same(realpathSync(directory), realpathSync(process.cwd())))
      throw new Error('OpenCode session ID or working directory does not match');
  }

  override close(): void {
    this.opening.abort();
    super.close();
  }

  override compact(): Promise<CompactionResult> {
    return Promise.resolve({ compacted: false, message: 'OpenCode handles compaction automatically' });
  }

  protected spawnTurn(purpose: Purpose): Active {
    const child = startProvider(this.command, [
      'run', '--standalone', '--format', 'json',
      ...(this.options.model ? ['--model', this.options.model] : []),
      ...(this.session ? ['--session', this.session] : []),
    ], { stdio: ['pipe', 'pipe', 'inherit'], env: withConfiguration(process.env, this.options) });
    return { ...newTurn(purpose, child), text: '', message: null, finished: new Set(), stepStarts: new Map(), error: null };
  }

  protected override stdinLine(purpose: Purpose): string | null {
    return purpose.kind === 'instruction' ? purpose.input.text : null;
  }

  protected receive(active: Active, value: unknown): void {
    const event = record(value);
    if (typeof event.type !== 'string') throw new Error('OpenCode returned an invalid event');
    if (event.type === 'error') {
      const error = record(event.error), availability = openCodeAvailability(error);
      active.error = { message: helpForPermission(diagnosticMessage(error.message) ?? 'OpenCode reported an error'), ...availability && { availability } };
      // Only a request that reached its provider is refused so. When it is the turn's first, this line alone names the session.
      if (availability) this.opened(active, event.sessionID);
      return;
    }
    if (!PROMPT_EVENTS.has(event.type)) return;
    this.opened(active, event.sessionID);
    const part = record(event.part), messageId = part.messageID;
    if (event.type === 'text' && typeof messageId === 'string' && typeof part.text === 'string') {
      if (active.message !== messageId) { active.message = messageId; active.text = ''; }
      active.text += part.text;
      this.emit(active, { type: 'item.completed', item: { type: 'agent_message', text: part.text } });
    } else if (event.type === 'step_start' && typeof messageId === 'string') {
      // A step not printed live is printed at the end with the time it began: keep that for the count's span.
      active.stepStarts.set(messageId, event.timestamp);
    } else if (event.type === 'step_finish' && typeof messageId === 'string' && !active.finished.has(messageId)) {
      active.finished.add(messageId);
      this.measure(active, messageId, record(part.tokens), active.stepStarts.get(messageId), event.timestamp);
      active.stepStarts.delete(messageId);
    } else if (event.type === 'tool_use') this.tool(active, part);
  }

  /** OpenCode has begun the turn in this session. */
  private opened(active: Active, sessionID: unknown): void {
    if (typeof sessionID !== 'string' || !sessionID || (this.session && sessionID !== this.session))
      throw new Error('OpenCode returned a different or missing session ID');
    if (!this.session || !active.started) {
      this.session = sessionID;
      this.announce(sessionID);
      this.started(active);
      const { modelId: model } = launchModelAndEffort({ adapter: 'opencode', values: this.options });
      if (model) this.emit(active, { type: 'item.completed', item: { type: 'agent_configuration', model } });
    }
  }

  private measure(active: Active, id: string, tokens: Record<string, unknown>, startedAt: unknown, endedAt: unknown): void {
    const cache = record(tokens.cache);
    const counters = partialTokenCounters({ input: tokens.input, cacheRead: cache.read, cacheWrite: cache.write,
      output: callTokens(tokens.output, tokens.reasoning) });
    this.observations.report(event => this.emit(active, event), counters, { id, at: endedAt });
    const step = measuredUsage('run', counters);
    if (this.usage && step) {
      const previous = this.usage.counters, next = step.counters;
      this.usage = measuredUsage('run', { input: previous.input + next.input, cacheRead: previous.cacheRead + next.cacheRead,
        cacheWrite: previous.cacheWrite + next.cacheWrite, output: previous.output + next.output });
    } else this.usage = null;
    if (step) {
      const { input, cacheRead, cacheWrite, output } = step.counters;
      this.output.report(event => this.emit(active, event), output, null, outputSpan(startedAt, endedAt));
      this.emit(active, { type: 'context.updated', context: { usedTokens: input + cacheRead + cacheWrite + output, compacted: false } });
    }
  }

  private tool(active: Active, part: Record<string, unknown>): void {
    const { id, tool: name } = part, state = record(part.state);
    if (typeof id !== 'string' || typeof name !== 'string') return;
    const exitCode = record(state.metadata).exitCode;
    const result = typeof state.error === 'string' ? helpForPermission(state.error) : state.output;
    const io = { emit: (...events: BridgeEvent[]) => this.emit(active, ...events) };
    emitToolStart(io, id, name, state.input);
    emitToolEnd(io, id, toolResultText(result), state.status === 'error' || typeof exitCode === 'number' && exitCode !== 0);
  }

  protected conclude(active: Active, code: number | null, signal: NodeJS.Signals | null): TurnEnd {
    if (code !== 0 || active.error || !active.finished.size) return {
      failed: active.error?.message ?? `OpenCode stopped without a completed reply (${signal ?? `exit ${code}`})`, reply: active.text,
      ...active.error?.availability && { availability: active.error.availability,
        // The refusal answers a model request, sent once the tools before it ended, and OpenCode settled the rest before exiting.
        ...signal === null ? { unsettled: false } : {} } };
    return { output: active.text, events: [{ type: 'turn.completed', usage: this.usage }] };
  }
}
