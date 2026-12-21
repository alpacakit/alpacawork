import { dirname, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { z } from 'zod';
import { platform, redactSecrets } from '@alpacawork/core';
import {
  automationOperations, automationRunResultSchema, automationConditionResultSchema, isNoInputAutomationOperation,
  type AutomationOperation,
} from '@alpacawork/contract/automation-program';
import {
  AlpacaworkError, BUNDLE_STOP_GRACE_MS, BUNDLE_CONDITION_MS, PhaseClock, bundleError, bundleReply,
  inputInvalidError, validateOperationTimeout,
  type BundleControl, type BundleError, type BundleLaunch, type BundleMessage, type BundleOutcome, type BundlePhase, type RunPermission,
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

function programResult<Schema extends z.ZodType>(phase: BundlePhase, schema: Schema, value: unknown): z.infer<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AlpacaworkError('invalid', phase, 'The automation result did not match its schema');
  return parsed.data;
}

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
  meta: { preview: boolean; abortSignal: AbortSignal; conditionData?: unknown; automationId?: string; runNumber?: number },
) {
  const groups: Record<string, unknown> = {};
  const members: Record<string, unknown> = {
    z,
    abortSignal: meta.abortSignal,
    preview: meta.preview,
    ...(phase === 'run' ? {
      conditionData: meta.conditionData ?? null,
      automationId: meta.automationId ?? null,
      runNumber: meta.runNumber ?? null,
    } : {}),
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
    const parts = operation.split('.');
    const method = parts.pop();
    if (!method || !parts.length) throw new Error(`Automation operations must use group.method form: ${operation}`);
    let holder = groups;
    for (const group of parts) {
      if (typeof holder[group] !== 'object' || holder[group] === null) holder[group] = {};
      holder = holder[group] as Record<string, unknown>;
    }
    holder[method] = call;
  }
  const freezeGroups = (group: Record<string, unknown>) => {
    for (const child of Object.values(group)) if (typeof child === 'object' && child !== null) freezeGroups(child as Record<string, unknown>);
    Object.freeze(group);
  };
  // Freeze only the context surface and operation groups; keep live AbortSignal and zod mutable.
  for (const [group, groupMembers] of Object.entries(groups)) {
    freezeGroups(groupMembers as Record<string, unknown>);
    members[group] = groupMembers;
  }
  return Object.freeze(members);
}

type BundleWorkerInput = { launch: BundleLaunch; programStarted: Int32Array };

async function evaluate({ launch, programStarted }: BundleWorkerInput): Promise<void> {
  const channel = parentPort!;
  const controller = new AbortController();
  const allowed = bundleReply<RunPermission>();
  const pending = new Map<number, { reply: ReturnType<typeof bundleReply<unknown>>; name: AutomationOperation }>();
  let id = 0;
  let phase: BundlePhase = 'condition';
  const send = (message: BundleMessage) => channel.postMessage(message);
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
  }, { once: true });

  let condition: BundleOutcome['condition'] = null;
  let outcome: BundleOutcome;
  const meta = { preview: launch.preview, abortSignal: controller.signal, automationId: launch.automationId, runNumber: launch.runNumber };
  try {
    // An uncaught program error may have no stack. Mark the boundary before entering user code.
    Atomics.store(programStarted, 0, 1);
    const entry = await import(/* @vite-ignore */ pathToFileURL(launch.entry).href);
    controller.signal.throwIfAborted();
    if (typeof entry.condition === 'function') {
      const output: unknown = await entry.condition(launch.event, buildContext('condition', operate, meta));
      condition = programResult('condition', automationConditionResultSchema, output);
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
        const result = programResult('run', automationRunResultSchema, output);
        outcome = { state: 'done', condition, result, error: null };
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
  send({ type: 'outcome', outcome });
}

/** The IPC and deadline watchdog remains live while the worker executes the bundle, even in a synchronous loop. */
function supervise(): void {
  const group = platform.run.enterGroup(() => stop(false));
  if (!process.connected || !process.send) { process.exitCode = 1; return; }
  let worker: Worker | undefined;
  let phase: BundlePhase = 'condition';
  let timeoutMinutes = 10;
  let finished = false;
  let stopping = false;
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
    const poll = () => {
      try {
        // The snapshot's ps process shares this group but has exited by the time we inspect its rows.
        if (platform.run.groupProcesses(group).some(pid => pid !== process.pid && platform.run.started(pid) !== null)) return;
      } catch { return; }
      if (worker && !finished) return;
      clearInterval(polling);
      clearTimeout(kill);
      void Promise.all([process.stdout, process.stderr].map(stream =>
        new Promise<void>(resolve => stream.write('', () => resolve())))).then(() => process.exit(0));
    };
    const polling = setInterval(poll, 100);
    poll();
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
      worker.on('message', (reply: BundleMessage) => {
        if (reply.type === 'outcome') { finished = true; clock.stop(); }
        if (!stopping) send(reply);
      });
      worker.once('error', error => {
        if (finished || stopping) return;
        finished = true;
        clock.stop();
        send({ type: 'outcome', outcome: { state: 'failed', condition: null, result: null,
          error: Atomics.load(programStarted, 0) === 1 ? describe(error, message.launch.entry) : bundleError('program_start_failed') } });
      });
      worker.once('exit', () => {
        if (finished) return;
        finished = true;
        clock.stop();
        if (!stopping)
          send({ type: 'outcome', outcome: { state: 'failed', condition: null, result: null,
            error: bundleError('program_no_result') } });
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
