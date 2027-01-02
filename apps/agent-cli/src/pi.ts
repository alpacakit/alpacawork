import { partialTokenCounters } from '@alpacawork/contract/usage-observations';
/** Pi RPC 1.5.0 boundary, verified against upstream 136a7b2d7d46a65d047c22c5af92ca214763466b.
 * No prompt markers, extension installation, or admission-as-receipt.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { closeSync, existsSync, openSync, readSync, realpathSync } from 'node:fs';
import { externalGroupEntry } from '../../../scripts/app-root.mjs';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { platform, type ProcessGroup } from '@alpacawork/core';
import { diagnosticMessage } from '@alpacawork/contract/agent-diagnostics';
import { parseSkillToken, PI_SKILL_INVOCATION } from '@alpacawork/contract/coordinator';
import { toolResultText } from '@alpacawork/contract/run';
import { signedOutAvailability } from '@alpacawork/contract/agent-adapters';
import { usageLimitAvailability, type RunFailure } from '@alpacawork/contract/run-failure';
import { saveReply } from './reply.js';
import type { Admission, CompactionResult, Instruction, Runtime, RuntimeIO } from './run.js';
import { parseFlags, withUsage } from './options.js';
import { callTokens, type ContextUpdate } from '@alpacawork/contract/agent-context';
import { CallUsageReports, measuredUsage, ModelOutput, usageRecord as object } from './usage.js';
import { emitToolEnd, emitToolStart } from './tool-activity.js';

type Options = { output: string | null; session: string | null; model: string | null; thinking: string | null; trust: string | null; instructions: string | null };
type Input = { input: Instruction; disposition: string | null; observed: boolean; taken: boolean; ambiguous: boolean; failure: string | null };
// A bridge turn can contain multiple RPC executions when a steer crosses a settled boundary.
// Pending preflight belongs to neither execution until its authoritative disposition arrives.
type Execution = { inputs: Input[]; observations: string[]; assistant: Record<string, unknown> | null;
  settled: Record<string, unknown> | null };
/** Pi reports the loaded skill block and the original arguments as the user message. */
function matchesUserMessage(input: string, observed: string): boolean {
  if (input === observed) return true;
  if (!input.startsWith(PI_SKILL_INVOCATION) || !observed.startsWith('<skill ')) return false;
  const space = input.indexOf(' ');
  const skill = parseSkillToken(space < 0 ? input : input.slice(0, space), undefined, PI_SKILL_INVOCATION);
  if (!skill || !observed.startsWith('<skill name="' + skill.name + '"')) return false;
  const args = space < 0 ? '' : input.slice(space + 1).trim();
  const suffix = observed.trimEnd();
  return suffix.endsWith(args) && suffix.slice(0, suffix.length - args.length).trimEnd().endsWith('</skill>');
}
type Turn = { inputs: Input[]; executions: Execution[]; active: Execution | null };
type Waiter = { command: string; resolve(value: Record<string, unknown>): void; reject(error: Error): void; accept?: (data: Record<string, unknown>) => void; timer: ReturnType<typeof setTimeout> };
/** An ordinary response only admits work; a compaction's response comes when its summary is written. */
const RESPONSE_MS = 10_000, COMPACTION_MS = 15 * 60_000;
const THINKING = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const USAGE = 'Usage: alpacawork-agent pi [-o FILE] [--session ID] [--model PROVIDER/ID] [--thinking LEVEL] [--instructions FILE] [--approve | --no-approve]';
/** The words of a spent allowance, quota or budget that Pi itself does not retry (its `packages/ai/src/utils/retry.ts`),
 * and those of its ChatGPT sign-in. */
const LIMIT_REACHED = new RegExp(['GoUsageLimitError', 'FreeUsageLimitError', 'Monthly usage limit reached', 'available balance',
  'insufficient_quota', 'out of budget', 'quota exceeded', 'billing', 'subscription_sharing_(?:workplace_individual_)?usage_limit_exceeded',
  '"code"\\s*:\\s*"?1308(?![0-9])', "reached (?:your monthly|today's) .*?(?:allowance|limit)", 'Monthly Google AI Ultra allowance reached',
  'You have hit your ChatGPT usage limit'].join('|'), 'i');
/** Pi says why it stopped in words alone: its own, or those of the model's provider. */
export const piFailure = (message: string): RunFailure => ({ message,
  ...message.includes('No API key found') ? signedOutAvailability('pi')
    : LIMIT_REACHED.test(message) ? usageLimitAvailability()
    : /\boverloaded|model is at capacity/i.test(message) ? { cause: 'model_capacity' as const } : {} });
const INPUT_UNCONFIRMED = 'Pi input processing is unconfirmed';
const sessionId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(value);
/** What an assistant message says, without its thinking. */
const assistantText = (message: Record<string, unknown> | null): string => Array.isArray(message?.content)
  ? message.content.map(object).flatMap(part => part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('') : '';
function options(args: string[]): Options {
  return withUsage(USAGE, () => {
    const result: Options = { output: null, session: null, model: null, thinking: null, trust: null, instructions: null };
    const trust = (flag: string) => () => {
      if (result.trust) throw new Error('Only one project trust override is allowed');
      result.trust = flag;
    };
    parseFlags(args, new Map([
      ['-o', value => { result.output = value; }],
      ['--instructions', value => { result.instructions = value; }],
      ['--session', value => {
        if (!sessionId(value)) throw new Error('--session needs a complete ID, not a path');
        result.session = value;
      }],
      ['--model', value => {
        const slash = value.indexOf('/');
        if (slash <= 0 || slash === value.length - 1) throw new Error('--model needs PROVIDER/ID');
        result.model = value; // Keep everything after the first slash, including further slashes.
      }],
      ['--thinking', value => {
        if (!THINKING.has(value)) throw new Error('Unsupported thinking level');
        result.thinking = value;
      }],
    ]), new Map(['--approve', '--no-approve'].map(flag => [flag, trust(flag)])));
    return result;
  });
}
/** Reads only the bounded header. New sessions are not persisted until the first conversation. */
function verifyHeader(file: string, id: string, allowMissing: boolean): void {
  if (!existsSync(file) && allowMissing) return;
  const fd = openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(64 * 1024), size = readSync(fd, bytes, 0, bytes.length, 0), end = bytes.subarray(0, size).indexOf(10);
    if (end < 0) throw new Error('Pi session header is missing or too large');
    const header = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end))));
    if (header.type !== 'session' || header.id !== id || typeof header.cwd !== 'string' ||
      realpathSync(header.cwd) !== realpathSync(process.cwd())) throw new Error('Pi session ID or cwd does not match');
  } finally { closeSync(fd); }
}
/** A failed or aborted response can carry the provider adapter's initial, empty usage. */
const measuredResponse = (message: Record<string, unknown>) => message.stopReason !== 'error' && message.stopReason !== 'aborted';

/** Each measured model call's own total; a compaction leaves the fill unknown until the next call. */
export function piContext(value: unknown): ContextUpdate | null {
  const row = object(value), message = object(row.message);
  if (row.type === 'message_end' && message.role === 'assistant') {
    if (!measuredResponse(message)) return null;
    const usage = object(message.usage);
    const used = callTokens(usage.totalTokens) ?? callTokens(usage.input, usage.output, usage.cacheRead, usage.cacheWrite);
    return used === null ? null : { usedTokens: used, compacted: false };
  }
  // Its end also comes when a compaction failed or was cut short: then it has no result, and nothing was compacted.
  if (row.type !== 'compaction_end' || !row.result || row.aborted) return null;
  const from = callTokens(object(row.result).tokensBefore);
  return { usedTokens: null, compacted: true, windowPending: true, ...(from === null ? {} : { compactedFrom: from }) };
}
/** pi's own reckoning of the fill and its window, read when a turn ends. */
export function piStatsContext(value: unknown): ContextUpdate {
  const context = object(object(value).contextUsage), window = callTokens(context.contextWindow);
  const used = callTokens(context.tokens);
  return { windowPending: false, ...(window ? { windowTokens: window } : {}), ...(used === null ? {} : { usedTokens: used }) };
}
export function piUsage(value: unknown) {
  return measuredUsage('conversation', piTokenCounters(object(value).tokens));
}
function piTokenCounters(value: unknown) {
  const tokens = object(value);
  return partialTokenCounters({ input: tokens.input, cacheRead: tokens.cacheRead, cacheWrite: tokens.cacheWrite, output: tokens.output });
}
export class PiRuntime implements Runtime {
  private readonly options: Options;
  private readonly output = new ModelOutput();
  private readonly observations = new CallUsageReports();
  private child: ChildProcessWithoutNullStreams | null = null;
  private ended: Promise<void> = Promise.resolve();
  private closing: Promise<void> | null = null;
  private group: ProcessGroup | null = null;
  private closed = false;
  private turn: Turn | null = null;
  private transportFailure: Error | null = null;
  private finishing: Promise<void> | null = null;
  private turnCount = 0;
  private lastFailed = false;
  private id = '';
  private file = '';
  private nextId = 0;
  private waiters = new Map<string, Waiter>();
  private writes: Promise<void> = Promise.resolve();
  constructor(args: string[], private readonly io: RuntimeIO, private readonly command: string) { this.options = options(args); }
  idle(): boolean { return this.turn === null && this.finishing === null; }
  turns(): number { return this.turnCount; }
  failed(): boolean { return this.lastFailed; }
  async start(): Promise<void> {
    if (this.closed) throw new Error('Pi bridge is closed');
    const o = this.options;
    const launched = platform.run.spawnGroup(this.command, ['--mode', 'rpc', ...(o.model ? ['--model', o.model] : []),
      ...(o.thinking !== null ? ['--thinking', o.thinking] : []), ...(o.session ? ['--session', o.session] : []),
      ...(o.trust ? [o.trust] : []), ...(o.instructions ? ['--append-system-prompt', o.instructions] : [])],
      { stdio: ['pipe', 'pipe', 'pipe'] }, { ...externalGroupEntry(import.meta.url), withinParent: true });
    const child = launched.child as ChildProcessWithoutNullStreams;
    this.group = launched.group;
    this.child = child;
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }); let buffered = '';
    this.ended = new Promise(resolve => child.once('close', () => resolve()));
    child.stderr.pipe(process.stderr, { end: false });
    const fault = (error: Error) => this.rpcFault(error);
    child.once('error', fault);
    child.stdin.on('error', fault); child.stdout.on('error', fault);
    child.once('exit', (code, signal) => {
      if (!this.closed) fault(new Error(`Pi RPC ended before bridge shutdown (${signal ?? code})`));
    });
    child.stdout.on('data', (chunk: Buffer) => {
      try {
        buffered += decoder.decode(chunk, { stream: true });
        for (let end = buffered.indexOf('\n'); end !== -1; end = buffered.indexOf('\n')) {
          const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
          if (Buffer.byteLength(line) > 16 * 1024 * 1024) throw new Error('Pi RPC line exceeds 16 MiB');
          if (line.trim()) {
            let row: unknown;
            try { row = JSON.parse(line); } catch { throw new Error('Pi RPC contains invalid JSON'); }
            this.receive(object(row));
          }
        }
        if (Buffer.byteLength(buffered) > 16 * 1024 * 1024) throw new Error('Pi RPC line exceeds 16 MiB');
      } catch (error) { fault(error instanceof Error ? error : new Error(String(error))); }
    });
    child.stdout.once('end', () => {
      try {
        buffered += decoder.decode();
        if (buffered.length) throw new Error('Pi RPC ended with an incomplete LF-framed line');
      } catch (error) { fault(new Error('Pi RPC invalid EOF: ' + (error instanceof Error ? error.message : String(error)))); }
    });
    try {
      this.checkState(await this.request('get_state'), true);
      this.io.emit({ type: 'thread.started', thread_id: this.id });
    } catch (error) {
      // No thread.started until identity/model/cwd verification succeeds. Readers retain their session guard.
      this.io.emit({ type: 'error', message: diagnosticMessage(error instanceof Error ? error.message : String(error)) ?? 'Pi could not start' });
      throw error;
    }
  }
  private rpcFault(error: Error): void {
    this.transportFailure ??= error;
    this.reject(error);
    this.io.emit({ type: 'error', message: diagnosticMessage(error.message) ?? 'Pi RPC failed' });
    if (!this.closed) this.io.fatal(error);
  }
  private checkState(state: Record<string, unknown>, initial: boolean): void {
    if (!sessionId(state.sessionId) || typeof state.sessionFile !== 'string' || !isAbsolute(state.sessionFile))
      throw new Error('Pi returned no complete session ID or session file');
    if (this.options.session && state.sessionId !== this.options.session || this.id && state.sessionId !== this.id)
      throw new Error('Pi resumed a different session');
    const model = object(state.model);
    if (typeof model.provider !== 'string' || !model.provider || typeof model.id !== 'string' || !model.id)
      throw new Error('Pi returned no effective model');
    const actual = `${model.provider}/${model.id}`;
    if (this.options.model !== null && actual !== this.options.model) throw new Error('Pi resolved a different model');
    if (typeof state.thinkingLevel !== 'string' || !THINKING.has(state.thinkingLevel)) throw new Error('Pi returned no effective thinking level');
    if (state.isStreaming !== false || state.isCompacting !== false || state.pendingMessageCount !== 0)
      throw new Error('Pi session is already busy');
    verifyHeader(state.sessionFile, state.sessionId, initial && this.options.session === null);
    if (this.file && realpathSync(state.sessionFile) !== realpathSync(this.file)) throw new Error('Pi changed its session file');
    this.id = state.sessionId; this.file = state.sessionFile;
    this.io.emit({ type: 'item.completed', item: { type: 'agent_configuration', model: actual,
      requested_effort: this.options.thinking, effective_effort: state.thinkingLevel } });
    if (this.options.thinking !== null && this.options.thinking !== state.thinkingLevel)
      process.stderr.write(`alpacawork-agent: Pi thinking requested=${this.options.thinking}, effective=${state.thinkingLevel}\n`);
  }
  private write(value: object): Promise<void> {
    const line = JSON.stringify(value) + '\n';
    const write = this.writes.then(() => new Promise<void>((resolve, reject) => {
      const stdin = this.child?.stdin;
      if (!stdin || stdin.destroyed || stdin.writableEnded) { reject(new Error('Pi RPC stdin is closed')); return; }
      // The callback waits for the write even under backpressure; JSON framing is always LF-only.
      stdin.write(line, error => error ? reject(error) : resolve());
    }));
    this.writes = write.catch(() => {});
    return write;
  }
  private request(command: string, fields: object = {}, accept?: (data: Record<string, unknown>) => void,
    timeout = RESPONSE_MS): Promise<Record<string, unknown>> {
    const id = `pi-${++this.nextId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters.delete(id); reject(new Error(`Pi ${command} response timed out`)); }, timeout);
      this.waiters.set(id, { command, resolve, reject, timer, accept });
      void this.write({ id, type: command, ...fields }).catch(error => {
        this.waiters.delete(id); clearTimeout(timer); reject(error);
      });
    });
  }
  private reject(error: Error): void {
    for (const waiter of this.waiters.values()) { clearTimeout(waiter.timer); waiter.reject(error); }
    this.waiters.clear();
  }
  private execution(): Execution {
    const turn = this.turn;
    if (!turn) throw new Error('Pi RPC started an execution without an instruction');
    if (!turn.active) {
      turn.active = { inputs: [], observations: [], assistant: null, settled: null };
      turn.executions.push(turn.active);
    }
    return turn.active;
  }
  private correlate(execution: Execution): void {
    while (execution.observations.length) {
      const input = execution.inputs.find(input => !input.observed);
      if (!input) return;
      const text = execution.observations.shift()!; input.observed = true;
      if (input.ambiguous || !matchesUserMessage(input.input.text, text) ||
          execution.inputs.some(row => row !== input && matchesUserMessage(row.input.text, text))) continue;
      input.taken = true; this.io.started(input.input.id);
    }
  }
  private receive(row: Record<string, unknown>): void {
    if (row.type === 'response' && typeof row.id === 'string') {
      const waiter = this.waiters.get(row.id);
      if (!waiter) return;
      this.waiters.delete(row.id); clearTimeout(waiter.timer);
      if (row.command !== waiter.command || row.success !== true) waiter.reject(new Error(`Pi ${waiter.command} failed: ${diagnosticMessage(String(row.error ?? '')) ?? 'invalid response'}`));
      else {
        const data = object(row.data);
        try { waiter.accept?.(data); waiter.resolve(data); }
        catch (error) { waiter.reject(error instanceof Error ? error : new Error(String(error))); }
      }
      return;
    }
    if (this.closed) return;
    if (row.type === 'extension_ui_request' && !['notify', 'setStatus', 'setWidget', 'setTitle', 'set_editor_text'].includes(String(row.method))) {
      void this.write({ type: 'extension_ui_response', id: row.id, cancelled: true })
        .finally(() => this.io.fatal(new Error('Pi extension requested unsupported interaction'))).catch(() => {});
    }
    if (row.type === 'agent_start') this.execution().assistant = null;
    const message = object(row.message);
    if (row.type === 'message_start' && message.role === 'user') {
      const content = message.content;
      const text = typeof content === 'string' ? content : Array.isArray(content) && content.every(part => object(part).type === 'text' && typeof object(part).text === 'string')
        ? content.map(part => object(part).text).join('') : null;
      if (text !== null) { const execution = this.execution(); execution.observations.push(text); this.correlate(execution); }
    }
    if (row.type === 'message_start' && message.role === 'assistant') this.execution().assistant = null;
    if (row.type === 'message_end' && message.role === 'assistant') {
      const execution = this.execution();
      const tokens = measuredResponse(message) ? callTokens(object(message.usage).output) : null;
      const response = typeof message.responseId === 'string' && message.responseId ? message.responseId : null;
      // Without a provider ID, message_start establishes the next call by clearing the prior reply.
      if (response || execution.assistant === null) {
        this.output.report(event => this.io.emit(event), tokens, response);
        const final = measuredResponse(message);
        this.observations.report(event => this.io.emit(event), piTokenCounters(final ? message.usage : null),
          { id: response, at: message.timestamp, final });
      }
      execution.assistant = message;
      const text = assistantText(message);
      if (text) this.io.emit({ type: 'item.completed', item: { type: 'agent_message', text } });
    }
    const context = piContext(row);
    if (context) this.io.emit({ type: 'context.updated', context });
    if (row.type === 'tool_execution_start') {
      emitToolStart(this.io, row.toolCallId, row.toolName, row.args);
    } else if (row.type === 'tool_execution_end') {
      emitToolEnd(this.io, row.toolCallId, toolResultText(object(row.result).content), row.isError === true);
    }
    if (row.type === 'agent_settled' && this.turn?.active) {
      this.turn.active.settled = row;
      this.turn.active = null;
      this.maybeFinish();
    }
  }
  /** Pi's compaction is one RPC answered when it ends; its compaction_start/compaction_end events meanwhile are no turn's. */
  async compact(instructions: string | null): Promise<CompactionResult> {
    try {
      await this.request('compact', instructions === null ? {} : { customInstructions: instructions }, undefined, COMPACTION_MS);
    } catch (error) { return { compacted: false, message: error instanceof Error ? error.message : String(error) }; }
    // The effective window is already known here, even if the next instruction never reaches the model.
    try { await this.readSessionStats(); }
    catch (error) { process.stderr.write(`alpacawork-agent: Pi context after compaction: ${error instanceof Error ? error.message : String(error)}\n`); }
    return { compacted: true };
  }

  private async readSessionStats(): Promise<ReturnType<typeof piUsage>> {
    const stats = await this.request('get_session_stats');
    if (stats.sessionId !== this.id || stats.sessionFile !== this.file) throw new Error('Pi stats belong to another session');
    this.io.emit({ type: 'context.updated', context: piStatsContext(stats) });
    return piUsage(stats);
  }
  async deliver(input: Instruction): Promise<Admission> {
    if (this.finishing) await this.finishing;
    if (this.closed) return { state: 'uncertain', message: 'Pi bridge is closed' };
    const wasBusy = this.turn !== null;
    if (!this.turn) {
      this.turn = { inputs: [], executions: [], active: null };
      this.io.emit({ type: 'turn.started' });
    }
    const turn = this.turn, submitted = turn.active;
    const record: Input = { input, disposition: null, observed: false, taken: false, ambiguous: false, failure: null };
    turn.inputs.push(record);
    try {
      await this.request('prompt', { message: input.text, ...(wasBusy ? { streamingBehavior: 'steer' } : {}) }, result => {
        if (!['started', 'queued', 'handled'].includes(String(result.disposition))) throw new Error('Pi prompt returned no disposition');
        record.disposition = String(result.disposition);
        if (record.disposition === 'handled') throw new Error('Pi extension handled input without a processing receipt');
        const execution = record.disposition === 'started' ? this.execution() : submitted;
        if (!execution) throw new Error('Pi queued input without an active execution');
        execution.inputs.push(record);
        const same = execution.inputs.filter(prior => prior.input.text === input.text);
        if (same.length > 1) for (const prior of same) prior.ambiguous = true;
        this.correlate(execution);
      });
      return { state: 'transferred' };
    } catch (error) {
      record.disposition = 'failed'; record.ambiguous = true;
      const detail = error instanceof Error ? error.message : String(error);
      record.failure = diagnosticMessage(`${INPUT_UNCONFIRMED}: ${detail}`) ?? INPUT_UNCONFIRMED;
      // Failed preflight has no promised settled event (handled extensions may return immediately).
      // End this bridge through the common failure/receipt/cleanup owner instead of waiting indefinitely.
      this.io.emit({ type: 'turn.failed', error: piFailure(record.failure) });
      this.io.fatal(new Error(record.failure));
      return { state: 'uncertain', message: record.failure };
    } finally { this.maybeFinish(); }
  }
  private maybeFinish(): void {
    const turn = this.turn;
    // Admission response order is interpreted in receive(), before later RPC events in the same LF batch.
    if (this.closed || !turn || turn.active || turn.inputs.some(input => input.disposition === null) || this.finishing) return;
    this.finishing = Promise.resolve().then(() => this.finish(turn))
      .catch(error => this.io.fatal(error instanceof Error ? error : new Error(String(error))))
      .finally(() => { this.finishing = null; this.io.idle(); });
  }
  private async finish(turn: Turn): Promise<void> {
    const replies: string[] = [];
    let failure: string | null = null;
    for (const execution of turn.executions) {
      const final = execution.assistant, reply = assistantText(final);
      if (reply) replies.push(reply);
      if (execution.settled?.aborted !== false || final?.stopReason === 'aborted') failure ??= 'Pi execution was aborted';
      else if (final?.stopReason === 'error') failure ??= diagnosticMessage(final.errorMessage) ?? 'Pi assistant stopped with an error';
      else if (final?.stopReason === 'length') failure ??= 'Pi assistant reached its output length limit';
      else if (final?.stopReason !== 'stop') failure ??= 'Pi execution has no normally stopped final assistant message';
      else if (!reply) failure ??= 'Pi execution has no normal final text';
    }
    failure ??= turn.inputs.find(input => input.failure)?.failure ?? null;
    if (!failure && (!turn.executions.length || turn.inputs.some(input => !input.taken || input.ambiguous)))
      failure = INPUT_UNCONFIRMED;
    let usage = null;
    if (!failure) {
      this.checkState(await this.request('get_state'), false);
      usage = await this.readSessionStats();
    }
    this.turnCount++; this.lastFailed = failure !== null;
    saveReply(this.options.output, replies.join('\n\n'), this.lastFailed);
    if (failure) this.io.emit({ type: 'turn.failed', error: piFailure(diagnosticMessage(failure) ?? 'Pi turn failed') });
    else this.io.emit({ type: 'turn.completed', usage });
    this.turn = null;
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.reject(new Error('Pi bridge closed'));
    const child = this.child;
    this.closing = (async () => {
      if (!child?.pid) { if (this.transportFailure) throw this.transportFailure; return; }
      const group = this.group;
      if (group) platform.run.groupAlive(group); // Capture descendants before closing the RPC input.
      const waitForExit = () => new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 300);
        void this.ended.then(() => { clearTimeout(timer); resolve(); });
      });
      if (!child.stdin.destroyed) child.stdin.end();
      await waitForExit();
      if (group && platform.run.requestStop(group) === 'requested') await waitForExit();
      if (group) platform.run.forceStop(group);
      await this.ended;
      const deadline = Date.now() + 3000;
      while (group && platform.run.groupAlive(group)) {
        if (Date.now() >= deadline) throw new Error('Pi descendants did not stop');
        await delay(20);
      }
      if (this.transportFailure) throw this.transportFailure;
    })();
    return this.closing;
  }
}
