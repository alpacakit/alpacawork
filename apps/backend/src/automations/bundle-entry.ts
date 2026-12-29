import { dirname, isAbsolute, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { z } from 'zod';
import { platform, redactSecrets } from '@alpacawork/core';
import {
  automationOperations, automationRunResult, automationConditionResultSchema, isBeforeEvent, isNoInputAutomationOperation, AUTOMATION_REJECT_REASON_CHARS,
  type AutomationOperation,
} from '@alpacawork/contract/automation-program';
import {
  AlpacaworkError, BUNDLE_STOP_GRACE_MS, BUNDLE_CONDITION_MS, PhaseClock, bundleError, bundleReply,
  inputInvalidError, validateOperationTimeout,
  type BackgroundEnd, type BundleControl, type BundleError, type BundleLaunch, type BundleMessage, type BundleOutcome, type BundlePhase, type RunPermission,
} from './bundle-ipc.js';

function describe(error: unknown, entry: string): BundleError {
  const code = error instanceof AlpacaworkError ? error.recordCode : null;
  const message = code === null
    ? Buffer.from(redactSecrets(error instanceof Error ? error.message : String(error))).subarray(0, 1024).toString('utf8')
    : null;
  let file: string | null = null, line: number | null = null;
  if (error instanceof Error && error.stack) {
    for (const frame of error.stack.split('\n').slice(1)) {
      const location = /(?:\(|\s)((?:file:\/\/|\/)[^)]+):(\d+):(\d+)\)?$/.exec(frame);
      if (!location) continue;
      const path = location[1]!.startsWith('file://') ? fileURLToPath(location[1]!) : location[1]!;
      const candidate = relative(dirname(entry), path);
      if (candidate === '..' || candidate.startsWith('..' + sep) || isAbsolute(candidate)) continue;
      file = candidate.split(sep).join('/');
      line = Number(location[2]);
      break;
    }
  }
  return { code, message, file, line };
}

/** How long a returned program may take to exit before its unawaited work counts as going on. */
const EXIT_GRACE_MS = 100;

function programResult<T>(phase: BundlePhase, parsed: z.ZodSafeParseResult<T>): T {
  if (!parsed.success) throw new AlpacaworkError('invalid', phase, 'The automation result did not match its schema');
  return parsed.data;
}

/** What aw.reject() returns. Only this class refuses a value: an object of the same shape is a value like any other. */
class Rejection {
  constructor(readonly rejected: string) { Object.freeze(this); }
}
function reject(reason: unknown): Rejection {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (!text) throw new AlpacaworkError('invalid', 'reject', 'Give aw.reject() the reason the AI is told');
  return new Rejection([...text].slice(0, AUTOMATION_REJECT_REASON_CHARS).join(''));
}
/** What a value's program handed back, as plain JSON. */
function returnedValue(output: unknown): NonNullable<BundleOutcome['returned']> {
  if (output instanceof Rejection) return { rejected: output.rejected };
  let text: string | undefined;
  try { text = JSON.stringify(output); } catch { /* Neither a cycle nor a BigInt is a value. */ }
  if (text !== undefined && Buffer.byteLength(text) > MAX_RETURNED_BYTES)
    throw new AlpacaworkError('invalid', 'run', 'The returned value is too large');
  return { value: text === undefined ? undefined : JSON.parse(text) };
}
const MAX_RETURNED_BYTES = 1024 * 1024;

type CallOptions = {
  timeoutMs?: number;
  abortSignal?: AbortSignal;
};

function parseCallOptions(operation: AutomationOperation, options: unknown): CallOptions {
  if (options === undefined) return {};
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw inputInvalidError(operation, 'Pass an options object as the second argument');
  }
  const record = options as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'timeoutMs' && key !== 'abortSignal') {
      throw inputInvalidError(operation, `Unknown option "${key}"`);
    }
  }
  const timeoutMs = validateOperationTimeout(operation, record.timeoutMs);
  let abortSignal: AbortSignal | undefined;
  if (record.abortSignal !== undefined) {
    const candidate = record.abortSignal as Partial<AbortSignal>;
    if (typeof candidate !== 'object' || candidate === null || typeof candidate.aborted !== 'boolean' || typeof candidate.addEventListener !== 'function') {
      throw inputInvalidError(operation, 'abortSignal must be an AbortSignal');
    }
    abortSignal = record.abortSignal as AbortSignal;
  }
  return { timeoutMs, abortSignal };
}

function buildContext(
  phase: BundlePhase,
  operate: (phase: BundlePhase, name: AutomationOperation, input: unknown, options: CallOptions) => Promise<unknown>,
  meta: { preview: boolean; abortSignal: AbortSignal; conditionData?: unknown },
) {
  const groups: Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>> = {};
  const members: Record<string, unknown> = {
    z,
    abortSignal: meta.abortSignal,
    preview: meta.preview,
    ...(phase === 'run' ? { conditionData: meta.conditionData ?? null, reject } : {}),
  };
  for (const [operation, definition] of Object.entries(automationOperations) as [AutomationOperation, (typeof automationOperations)[AutomationOperation]][]) {
    if (definition.phase !== 'both' && definition.phase !== phase) continue;
    const noInput = isNoInputAutomationOperation(operation);
    const call = async (first?: unknown, second?: unknown) => {
      const input = noInput ? {} : (first ?? {});
      const options = parseCallOptions(operation, noInput ? first : second);
      if (operation === 'agent.run' && input && typeof input === 'object' && 'schema' in input && input.schema !== undefined) {
        const { schema, ...rest } = input;
        if (!(schema instanceof z.ZodType))
          throw new AlpacaworkError('invalid', operation, 'Use a schema created with context.z', 'invalid', { phase: 'input' });
        let encoded;
        try { encoded = z.toJSONSchema(schema); }
        catch {
          throw new AlpacaworkError('invalid', operation, 'Use a schema that can be represented as JSON', 'invalid', { phase: 'input' });
        }
        const output = await operate(phase, operation, { ...rest, schema: encoded }, options) as { reply: unknown; runId: string };
        const parsed = schema.safeParse(output.reply);
        if (!parsed.success)
          throw new AlpacaworkError('invalid', operation, 'The AI answer did not match the supplied schema', 'invalid',
            { phase: 'output', runId: output.runId });
        return { reply: parsed.data, runId: output.runId };
      }
      return operate(phase, operation, input, options);
    };
    const [group, method] = operation.split('.');
    if (!group || !method) throw new Error(`Automation operations must use group.method form: ${operation}`);
    (groups[group] ??= {})[method] = call;
  }
  // Freeze only the context surface and operation groups; keep live AbortSignal and zod mutable.
  for (const [group, groupMembers] of Object.entries(groups)) members[group] = Object.freeze(groupMembers);
  return Object.freeze(members);
}

/** The worker's messages to the supervisor, which alone knows when the program has ended. */
type WorkerMessage = Exclude<BundleMessage, { type: 'outcome' | 'ended' }>
  | { type: 'outcome'; outcome: BundleOutcome } | { type: 'stray-error'; error: BundleError };
type BundleWorkerInput = { launch: BundleLaunch; programStarted: Int32Array };

async function evaluate({ launch, programStarted }: BundleWorkerInput): Promise<void> {
  const channel = parentPort!;
  const controller = new AbortController();
  const allowed = bundleReply<RunPermission>();
  const pending = new Map<number, { reply: ReturnType<typeof bundleReply<unknown>>; name: AutomationOperation }>();
  let id = 0;
  let phase: BundlePhase = 'condition';
  let condition: BundleOutcome['condition'] = null;
  let returned = false;
  const send = (message: WorkerMessage) => channel.postMessage(message);
  const settle = (outcome: BundleOutcome) => {
    if (returned) return;
    returned = true;
    send({ type: 'outcome', outcome });
    // From here only the program's own work keeps this thread alive: its timers, its sockets, and the operations it started.
    if (!pending.size) channel.unref();
  };
  const stray = (error: unknown) => send({ type: 'stray-error', error: describe(error, launch.entry) });
  // Work nobody awaited fails by itself. Before the result, a thrown error may leave run() waiting forever, so it fails the run.
  process.on('unhandledRejection', stray);
  process.on('uncaughtException', error => {
    if (returned) stray(error);
    else settle({ state: 'failed', condition, result: null, error: describe(error, launch.entry) });
  });
  const operate = async (phase: BundlePhase, name: AutomationOperation, input: unknown, options: CallOptions): Promise<unknown> => {
    if (controller.signal.aborted) {
      throw new AlpacaworkError('aborted', name, 'The automation was stopped');
    }
    if (options.abortSignal?.aborted) {
      throw new AlpacaworkError('aborted', name, 'The operation was aborted');
    }
    const number = ++id;
    const reply = bundleReply<unknown>();
    pending.set(number, { reply, name });
    channel.ref();
    // Forward cancellation to the parent and wait for its answer so a committed write still reports success.
    const onAbort = () => {
      if (!pending.has(number)) return;
      send({ type: 'operate-cancel', id: number });
    };
    options.abortSignal?.addEventListener('abort', onAbort, { once: true });
    try {
      send({
        type: 'operate',
        id: number,
        phase,
        name,
        input,
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      });
      const data = await reply.promise;
      return automationOperations[name].output.parse(data);
    } finally {
      options.abortSignal?.removeEventListener('abort', onAbort);
    }
  };
  channel.on('message', (message: BundleControl) => {
    if (message.type === 'abort') controller.abort();
    if (message.type === 'run-permission') allowed.resolve(message.permission);
    if (message.type === 'operate-error' || message.type === 'operate-result') {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (returned && !pending.size) channel.unref();
      if (message.type === 'operate-result') entry.reply.resolve(message.value);
      else entry.reply.reject(new AlpacaworkError(
        message.error.code, message.error.operation, message.error.message, message.error.recordCode,
        message.error.detail ?? null, message.error.opId ?? null,
      ));
    }
  });
  controller.signal.addEventListener('abort', () => {
    allowed.resolve({ allowed: false, reason: 'The automation was stopped' });
    for (const { reply, name } of pending.values()) {
      reply.reject(new AlpacaworkError('aborted', name, 'The automation was stopped'));
    }
    pending.clear();
    if (returned) channel.unref();
  }, { once: true });

  let outcome: BundleOutcome;
  const meta = { preview: launch.preview, abortSignal: controller.signal };
  try {
    // An uncaught program error may have no stack. Mark the boundary before entering user code.
    Atomics.store(programStarted, 0, 1);
    const entry = await import(/* @vite-ignore */ pathToFileURL(launch.entry).href);
    controller.signal.throwIfAborted();
    if (typeof entry.condition === 'function') {
      const output: unknown = await entry.condition(launch.event, buildContext('condition', operate, meta));
      condition = programResult('condition', automationConditionResultSchema.safeParse(output));
    }
    if (condition?.run === false) outcome = { state: 'skipped', condition, reason: condition.reason, result: null, error: null };
    else if (launch.preview && !launch.previewRun) outcome = { state: 'done', condition, result: null, error: null };
    else {
      send({ type: 'before-run', condition });
      const permit = await allowed.promise;
      if (!permit.allowed) outcome = { state: 'skipped', condition, result: null, reason: permit.reason, error: null };
      else {
        phase = 'run';
        controller.signal.throwIfAborted();
        if (typeof entry.run !== 'function') throw new AlpacaworkError('invalid', 'run', 'Export run as a function');
        const output: unknown = await entry.run(launch.event, buildContext('run', operate, { ...meta, conditionData: condition?.data ?? null }));
        outcome = isBeforeEvent(launch.event) ? { state: 'done', condition, result: null, returned: returnedValue(output), error: null }
          : { state: 'done', condition, result: programResult('run', automationRunResult(output)), error: null };
      }
    }
  } catch (error) {
    if (error instanceof AlpacaworkError && error.code === 'limit') {
      outcome = { state: phase === 'condition' ? 'skipped' : 'stopped', limit: error.operation,
        reason: error.message, condition, result: null, error: null };
    } else {
      outcome = { state: 'failed', condition, result: null, error: describe(error, launch.entry) };
    }
  }
  settle(outcome);
}

/** The IPC and deadline watchdog remains live while the worker executes the bundle, even in a synchronous loop. */
function supervise(): void {
  const group = platform.run.enterGroup(() => stop(false));
  if (!process.connected || !process.send) { process.exitCode = 1; return; }
  let worker: Worker | undefined;
  let phase: BundlePhase = 'condition';
  let timeoutMinutes = 10;
  // The program returned or failed; it may still have work going on until `exited`.
  let finished = false;
  let exited = false;
  let stopping = false;
  let strayError: BundleError | null = null;
  const send = (message: BundleMessage) => {
    if (process.connected) process.send!(message, undefined, {}, (error: Error | null) => { if (error) stop(true); });
  };
  const expire = () => { send({ type: 'timeout', phase }); stop(true); };
  const clock = new PhaseClock(expire);
  function stop(requestGroup: boolean): void {
    if (stopping) return;
    stopping = true;
    clock.stop();
    worker?.postMessage({ type: 'abort' } satisfies BundleControl);
    if (finished) void worker?.terminate();
    const kill = setTimeout(() => platform.run.forceStop(group), BUNDLE_STOP_GRACE_MS);
    if (requestGroup) platform.run.requestStop(group);
    let looking = false;
    const poll = async () => {
      if (looking) return;
      looking = true;
      try {
        // The snapshot's ps process shares this group but has exited by the time we inspect its rows.
        if ((await platform.run.groupProcesses(group)).some(pid => pid !== process.pid && platform.run.started(pid) !== null)) return;
      } catch { return; } finally { looking = false; }
      if (worker && !finished && !exited) return;
      clearInterval(polling);
      clearTimeout(kill);
      void Promise.all([process.stdout, process.stderr].map(stream =>
        new Promise<void>(resolve => stream.write('', () => resolve())))).then(() => process.exit(0));
    };
    const polling = setInterval(() => void poll(), 100);
    void poll();
  }
  process.on('SIGTERM', () => stop(false));
  process.on('SIGINT', () => stop(true));
  process.on('disconnect', () => stop(true));

  process.on('message', (message: BundleControl) => {
    if (stopping) return;
    if (message.type === 'abort') { worker?.postMessage(message); return; }
    if (message.type === 'clock') { clock.sync(message.state, message.remainingMs); return; }
    if (message.type === 'launch') {
      if (worker) return;
      timeoutMinutes = message.launch.timeoutMinutes;
      clock.reset(message.launch.conditionMs ?? BUNDLE_CONDITION_MS);
      const programStarted = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
      const input: BundleWorkerInput = { launch: message.launch, programStarted };
      worker = new Worker(fileURLToPath(import.meta.url), { workerData: input });
      const exit = bundleReply<void>();
      const ended = (): BackgroundEnd => ({ error: strayError });
      const finish = async (outcome: BundleOutcome) => {
        if (finished) return;
        finished = true;
        if (outcome.state !== 'done') clock.stop();
        else if (!exited) await Promise.race([exit.promise, delay(EXIT_GRACE_MS)]);
        if (stopping) return;
        const over = exited || outcome.state !== 'done';
        send({ type: 'outcome', outcome, ended: over ? ended() : null });
        if (over) return;
        await exit.promise;
        if (!stopping) send({ type: 'ended', ended: ended() });
      };
      worker.on('message', (reply: WorkerMessage) => {
        if (reply.type === 'outcome') void finish(reply.outcome);
        else if (reply.type === 'stray-error') strayError ??= reply.error;
        else if (!stopping) send(reply);
      });
      worker.once('error', error => {
        if (finished) strayError ??= describe(error, message.launch.entry);
        else void finish({ state: 'failed', condition: null, result: null,
          error: Atomics.load(programStarted, 0) === 1 ? describe(error, message.launch.entry) : bundleError('program_start_failed') });
      });
      worker.once('exit', () => {
        exited = true;
        exit.resolve();
        void finish({ state: 'failed', condition: null, result: null, error: strayError ?? bundleError('program_no_result') });
      });
      return;
    }
    if (message.type === 'run-permission' && message.permission.allowed) {
      phase = 'run';
      clock.reset(timeoutMinutes * 60_000);
    }
    worker?.postMessage(message);
  });
  send({ type: 'ready' });
}

if (isMainThread) supervise();
else await evaluate(workerData as BundleWorkerInput);
