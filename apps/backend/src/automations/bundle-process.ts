import type { ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as delay } from 'node:timers/promises';
import { groupIdentity, platform, redactSecrets } from '@alpacawork/core';
import { automationOperations, type AutomationOperation } from '@alpacawork/contract/automation-program';
import { backendEntry } from '../app-paths.js';
import { terminateRecordedGroup } from '../runs/termination.js';
import {
  AlpacaworkError, BUNDLE_STOP_GRACE_MS, BUNDLE_CONDITION_MS, PhaseClock, bundleError, bundleReply,
  type BackgroundEnd, type BundleControl, type BundleLaunch, type BundleMessage, type BundleOutcome, type BundleOutput,
  type BundlePhase, type OperationCallOptions, type OperationFailure, type RunPermission, type ConditionResult,
} from './bundle-ipc.js';

const outputLimit = 16_384;
const environmentKeys = ['PATH', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'TZ', 'HOME', 'USER',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR'] as const;

export type BundleIdentity = ReturnType<typeof groupIdentity>;
type Awaitable<T> = Promise<T> | T;
export type BundleCallbacks = {
  recordIdentity(identity: BundleIdentity): Awaitable<void>;
  beforeImport(): Awaitable<boolean>;
  beforeRun(condition: ConditionResult | null): Awaitable<RunPermission>;
  operate(
    phase: BundlePhase,
    name: AutomationOperation,
    input: unknown,
    signal: AbortSignal,
    number?: number,
    options?: OperationCallOptions,
  ): Awaitable<unknown>;
  /** The program returned while work it did not await goes on. Answers whether that work may continue. */
  returned?: (outcome: BundleOutcome) => Awaitable<boolean>;
  beforeStopping?: (result: ObservedBundleResult) => Promise<void>;
};
export type ObservedBundleResult = Pick<BundleCompletion, 'abortedBySignal' | 'completedAt' | 'timedOut' | 'outcome' | 'ended' | 'outputTail'>;
export type BundleCompletion = {
  stopped: boolean;
  abortedBySignal: boolean;
  completedAt: number;
  timedOut: boolean;
  phase: BundlePhase;
  exitCode: number | null;
  signal: string | null;
  outputTail: BundleOutput[];
  outcome: BundleOutcome | null;
  /** How the work left going on after the outcome ended, or null when it was cut short. */
  ended: BackgroundEnd | null;
};

class OutputTail {
  private readonly chunks: Array<{ stream: BundleOutput['stream']; bytes: Buffer }> = [];
  private readonly decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
  private size = 0;

  append(stream: BundleOutput['stream'], data: Buffer): void {
    this.appendText(stream, this.decoders[stream].write(data));
  }

  private appendText(stream: BundleOutput['stream'], text: string): void {
    if (!text) return;
    const bytes = Buffer.from(text);
    this.chunks.push({ stream, bytes });
    this.size += bytes.length;
    while (this.size > outputLimit) {
      const first = this.chunks[0]!;
      let trim = Math.min(this.size - outputLimit, first.bytes.length);
      while (trim < first.bytes.length && (first.bytes[trim]! & 0xc0) === 0x80) trim++;
      if (trim === first.bytes.length) this.chunks.shift();
      else first.bytes = first.bytes.subarray(trim);
      this.size -= trim;
    }
  }

  result(): BundleOutput[] {
    for (const stream of ['stdout', 'stderr'] as const) this.appendText(stream, this.decoders[stream].end());
    return this.snapshot();
  }

  snapshot(): BundleOutput[] {
    const parts: BundleOutput[] = [];
    let bytes: Buffer[] = [];
    let stream: BundleOutput['stream'] | undefined;
    const flush = () => {
      if (stream !== undefined && bytes.length) parts.push({ stream, text: Buffer.concat(bytes).toString('utf8') });
      bytes = [];
    };
    for (const part of this.chunks) {
      if (part.stream !== stream) { flush(); stream = part.stream; }
      bytes.push(part.bytes);
    }
    flush();
    return parts;
  }
}

function send(child: ChildProcess, message: BundleControl): void {
  if (child.connected) child.send(message, () => {});
}

function failure(name: AutomationOperation, error: unknown): OperationFailure {
  return error instanceof AlpacaworkError
    ? { code: error.code, recordCode: error.recordCode, operation: name, message: redactSecrets(error.message), opId: error.opId ?? null, detail: error.detail ?? null }
    : { code: 'temporary', recordCode: 'temporary', operation: name, message: 'The operation could not finish', opId: null, detail: null };
}

const failedToStart: BundleOutcome =
  { state: 'failed', condition: null, result: null, error: bundleError('program_start_failed') };

/** A missing leader is never permission to signal a process found later with the same numeric group. */
export async function recoverAutomationBundle(identity: BundleIdentity): Promise<boolean> {
  try { return await terminateRecordedGroup(identity, BUNDLE_STOP_GRACE_MS); }
  catch { return false; }
}

/** The callback records the child's identity before any user module can be imported. */
export async function runAutomationBundle(launch: BundleLaunch, callbacks: BundleCallbacks, signal?: AbortSignal,
  runner = backendEntry('automation-bundle'), clock = new PhaseClock()): Promise<BundleCompletion> {
  if (signal?.aborted) return {
    stopped: true, abortedBySignal: true, completedAt: Date.now(), timedOut: false, phase: 'condition', exitCode: null, signal: null, outputTail: [], outcome: null, ended: null,
  };

  const { child, group } = platform.run.spawnGroup(process.execPath, [runner], {
    cwd: launch.cwd,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...Object.fromEntries(environmentKeys.map(key => [key, process.env[key]])),
      ALPACAWORK_PROGRAM_TOKEN: launch.token,
      ALPACAWORK_SERVER: launch.server,
      ALPACAWORK_PROGRAM_RESTORE_ID: launch.restoreId,
    },
  }, { kind: 'owned' });
  const output = new OutputTail();
  child.stdout?.on('data', (chunk: Buffer) => output.append('stdout', chunk));
  child.stderr?.on('data', (chunk: Buffer) => output.append('stderr', chunk));

  let identity: BundleIdentity | undefined;
  let phase: BundlePhase = 'condition';
  let abortedBySignal = false;
  let timedOut = false;
  let ready = false;
  let admitted = false;
  let advancing = false;
  let completedAt: number | null = null;
  let sequence = 0;
  let outcome: BundleOutcome | null = null;
  let ended: BackgroundEnd | null = null;
  const operations = new AbortController();
  const activeOperations = new Map<number, AbortController>();
  const finished = bundleReply<void>();
  const closed = bundleReply<void>();
  const recorded = bundleReply<boolean>();
  const done = () => {
    if (completedAt !== null) return;
    completedAt = Date.now();
    clock.stop();
    operations.abort();
    for (const call of activeOperations.values()) call.abort();
    activeOperations.clear();
    finished.resolve();
  };
  const abort = () => { send(child, { type: 'abort' }); done(); };
  const expire = () => { if (completedAt === null) { timedOut = true; abort(); } };
  const cancel = () => { if (completedAt === null) { abortedBySignal = true; abort(); } };
  clock.attach({
    onExpire: expire,
    onSync: snapshot => {
      if (admitted && completedAt === null) send(child, { type: 'clock', ...snapshot });
    },
  });
  clock.reset(launch.conditionMs ?? BUNDLE_CONDITION_MS);
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();

  child.once('spawn', () => {
    void Promise.resolve().then(async () => {
      if (!group?.started) throw new Error('Could not identify the automation runner');
      identity = groupIdentity(group);
      await callbacks.recordIdentity(identity);
      recorded.resolve(true);
    }).catch(() => {
      recorded.resolve(false);
      if (completedAt === null) { outcome = failedToStart; done(); }
    });
  });
  child.once('error', () => {
    recorded.resolve(false);
    if (completedAt === null) { outcome = failedToStart; done(); }
  });
  child.once('exit', done);
  child.once('close', () => closed.resolve());

  async function onMessage(message: BundleMessage): Promise<void> {
    if (completedAt !== null) return;
    switch (message.type) {
      case 'ready': {
        if (ready) return;
        ready = true;
        if (!await recorded.promise || completedAt !== null) return;
        const allowed = await callbacks.beforeImport();
        if (completedAt !== null) return;
        if (!allowed) {
          outcome = { state: 'skipped', condition: null, result: null, reason: 'The automation stopped before it could start', error: null };
          done();
        }
        else {
          admitted = true;
          send(child, { type: 'launch', launch });
          const currentClock = clock.snapshot();
          if (currentClock.state === 'paused') send(child, { type: 'clock', ...currentClock });
        }
        return;
      }
      case 'before-run': {
        if (!admitted || advancing || phase !== 'condition') return;
        advancing = true;
        const permission = await callbacks.beforeRun(message.condition);
        if (completedAt !== null) return;
        if (permission.allowed) {
          phase = 'run';
          const nextClock = clock.reset(launch.timeoutMinutes * 60_000);
          send(child, { type: 'run-permission', permission });
          if (nextClock.state === 'paused') send(child, { type: 'clock', ...nextClock });
        } else {
          send(child, { type: 'run-permission', permission });
        }
        return;
      }
      case 'operate': {
        const { name, id } = message;
        if (!admitted || !Object.hasOwn(automationOperations, name) || !Number.isSafeInteger(id) || id <= sequence) return;
        sequence = id;
        const callAbort = new AbortController();
        activeOperations.set(id, callAbort);
        const callSignal = AbortSignal.any([operations.signal, callAbort.signal]);
        try {
          if (phase !== message.phase)
            throw new AlpacaworkError('forbidden', name, 'This operation is unavailable in the current phase');
          const options: OperationCallOptions | undefined =
            message.timeoutMs !== undefined ? { timeoutMs: message.timeoutMs } : undefined;
          const value = await callbacks.operate(phase, name, message.input, callSignal, id, options);
          if (completedAt === null) send(child, { type: 'operate-result', id, value });
        } catch (error) {
          if (completedAt === null) send(child, { type: 'operate-error', id, error: failure(name, error) });
        } finally {
          activeOperations.delete(id);
        }
        return;
      }
      case 'operate-cancel': {
        activeOperations.get(message.id)?.abort();
        return;
      }
      case 'outcome':
        if (!admitted || outcome) return;
        outcome = message.outcome;
        ended = message.ended;
        if (ended || callbacks.returned && !await callbacks.returned(outcome)) done();
        return;
      case 'ended':
        if (outcome) { ended = message.ended; done(); }
        return;
      case 'timeout':
        if (admitted && message.phase === phase) expire();
    }
  }

  const handling = new Set<Promise<void>>();
  child.on('message', message => {
    if (!message || typeof message !== 'object' || !('type' in message)) return;
    const work = onMessage(message as BundleMessage).catch(() => {
      if (completedAt === null) { outcome = failedToStart; done(); }
    }).finally(() => handling.delete(work));
    handling.add(work);
  });

  await finished.promise;
  clock.stop();
  signal?.removeEventListener('abort', cancel);
  try {
    await callbacks.beforeStopping?.({ abortedBySignal, completedAt: completedAt!, timedOut, outcome, ended, outputTail: output.snapshot() });
  } catch (error) {
    console.error('Could not save the automation outcome before stopping', error);
  }
  let stopped = true;
  if (identity?.started) stopped = await recoverAutomationBundle(identity);
  else if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    // A child without a recorded identity has not been permitted to load the bundle.
    child.kill('SIGKILL');
    await Promise.race([closed.promise, delay(1_000)]);
    stopped = child.exitCode !== null || child.signalCode !== null;
  }

  if (stopped) await Promise.race([closed.promise, delay(100, undefined, { ref: false })]);
  await Promise.allSettled([...handling, recorded.promise]);
  if (child.connected) child.disconnect();
  child.stdout?.destroy();
  child.stderr?.destroy();
  return { stopped, abortedBySignal, completedAt: completedAt!, timedOut, phase, exitCode: child.exitCode, signal: child.signalCode, outcome, ended, outputTail: output.result() };
}
