import { startProvider } from './provider-process.js';
/** OpenCode 2's headless command settles the prompt and the background work it starts before exiting. */
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { platform } from '@alpacawork/core';
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { promisify } from 'node:util';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import { callTokens } from '@alpacawork/contract/agent-context';
import { diagnosticMessage } from '@alpacawork/contract/agent-diagnostics';
import type { AgentUsage } from '@alpacawork/contract/agent-bridge';
import { LIMITS_CALL_MS, limitWindow, type LimitsReport } from '@alpacawork/contract/agent-limits';
import { newTurn, OneProcessRuntime, type Purpose, type Turn, type TurnEnd } from './one-process.js';
import { parseFlags, withUsage } from './options.js';
import type { CompactionResult, RuntimeIO } from './run.js';
import { measuredUsage, ModelOutput, outputSpan, usageRecord as record } from './usage.js';

const USAGE = 'Usage: alpacawork-agent opencode [-o FILE] [--session ID] [--model PROVIDER/MODEL[#VARIANT]] [--instructions FILE]';
const permissionRejected = 'This non-interactive run cannot ask the user for permission';
const PERMISSION_HELP = 'Review the tool permission in OpenCode’s configuration.';
const PROMPT_EVENTS = new Set(['step_start', 'step_finish', 'text', 'tool_use', 'retry', 'background_wait']);

type Options = { output?: string; session?: string; model?: string; instructions?: string };
type Active = Turn & { message: string | null; text: string; finished: Set<string>; stepStarts: Map<string, unknown>; error: string | null };

function options(args: string[]): Options {
  return withUsage(USAGE, () => {
    const input: Options = {};
    parseFlags(args, new Map([
      ['-o', value => { input.output = value; }],
      ['--session', value => { input.session = value; }],
      ['--model', value => { input.model = value; }],
      ['--instructions', value => { input.instructions = value; }],
    ]));
    return input;
  });
}

/**
 * OpenCode reads the instructions file through its inline configuration's `instructions`, after any it already lists.
 * The inline configuration is JSONC, as OpenCode reads it.
 */
function withInstructions(env: NodeJS.ProcessEnv, file: string): NodeJS.ProcessEnv {
  const errors: ParseError[] = [];
  const config = env.OPENCODE_CONFIG_CONTENT ? parseJsonc(env.OPENCODE_CONFIG_CONTENT, errors, { allowTrailingComma: true }) : {};
  if (errors.length || !config || typeof config !== 'object' || Array.isArray(config) ||
      config.instructions !== undefined && !Array.isArray(config.instructions))
    throw new Error('OPENCODE_CONFIG_CONTENT must be an object whose instructions, if any, are a list');
  return { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, instructions: [...config.instructions ?? [], file] }) };
}

const helpForPermission = (message: string): string =>
  message.includes(permissionRejected) ? `${message} ${PERMISSION_HELP}` : message;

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
    const { command: executable, args, ...plan } = platform.commands.plan(command, ['api', '--standalone', 'experimental.usage.limits']);
    const { stdout } = await promisify(execFile)(executable, args,
      { ...plan, timeout: LIMITS_CALL_MS, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 });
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
      const { command, args, ...plan } = platform.commands.plan(this.command,
        ['api', '--standalone', 'session.get', '--param', `sessionID=${this.session}`]);
      ({ stdout } = await promisify(execFile)(command, args,
        { ...plan, signal: this.opening.signal, timeout: 15_000, maxBuffer: 256 * 1024 }));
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
    ], { stdio: ['pipe', 'pipe', 'inherit'], env: this.options.instructions ? withInstructions(process.env, this.options.instructions) : process.env });
    return { ...newTurn(purpose, child), text: '', message: null, finished: new Set(), stepStarts: new Map(), error: null };
  }

  protected override stdinLine(purpose: Purpose): string | null {
    return purpose.kind === 'instruction' ? purpose.input.text : null;
  }

  protected receive(active: Active, value: unknown): void {
    const event = record(value);
    if (typeof event.type !== 'string') throw new Error('OpenCode returned an invalid event');
    if (event.type === 'error') {
      const message = diagnosticMessage(record(event.error).message) ?? 'OpenCode reported an error';
      active.error = helpForPermission(message);
      return;
    }
    if (!PROMPT_EVENTS.has(event.type)) return;
    const { sessionID } = event;
    if (typeof sessionID !== 'string' || !sessionID || (this.session && sessionID !== this.session))
      throw new Error('OpenCode returned a different or missing session ID');
    if (!this.session || !active.started) {
      this.session = sessionID;
      this.announce(sessionID);
      this.started(active);
      const { modelId: model } = launchModelAndEffort({ adapter: 'opencode', values: this.options });
      if (model) this.emit(active, { type: 'item.completed', item: { type: 'agent_configuration', model } });
    }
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
      this.measure(active, record(part.tokens), active.stepStarts.get(messageId), event.timestamp);
      active.stepStarts.delete(messageId);
    } else if (event.type === 'tool_use') this.tool(active, part);
  }

  private measure(active: Active, tokens: Record<string, unknown>, startedAt: unknown, endedAt: unknown): void {
    const cache = record(tokens.cache);
    const step = measuredUsage('run', { input: tokens.input, cacheRead: cache.read, cacheWrite: cache.write,
      output: callTokens(tokens.output, tokens.reasoning) });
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
    const { command, cwd, workdir } = record(state.input);
    const item = { id, name, ...(name === 'shell' ? { type: 'command_execution', command, cwd: cwd ?? workdir } :
      { type: 'dynamic_tool_call', arguments: state.input }) };
    const exitCode = record(state.metadata).exitCode;
    const result = typeof state.error === 'string' ? helpForPermission(state.error) : state.output;
    this.emit(active, { type: 'item.started', item });
    this.emit(active, { type: 'item.completed', item: { ...item, status: state.status === 'error' ? 'failed' : 'completed', result,
      ...(typeof exitCode === 'number' ? { exitCode } : {}) } });
  }

  protected conclude(active: Active, code: number | null, signal: NodeJS.Signals | null): TurnEnd {
    if (code !== 0 || active.error || !active.finished.size)
      return { failed: active.error ?? `OpenCode stopped without a completed reply (${signal ?? `exit ${code}`})` };
    return { output: active.text, events: [{ type: 'turn.completed', usage: this.usage }] };
  }
}
