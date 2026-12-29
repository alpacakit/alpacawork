import { z } from 'zod';
import { Problem, PROBLEM_CODE, redactSecrets } from '@alpacawork/core';
import {
  automationOperationErrorCodes, automationOperations, automationConditionResultSchema, jsonRecord,
  type AutomationOperation, type AutomationOperationRecordCode, type AutomationProgramError, type AutomationProgramErrorCode, type AutomationRunResult,
  type ProgramAutomationEvent,
} from '@alpacawork/contract/automation-program';

export const BUNDLE_CONDITION_MS = 60_000;
export const BUNDLE_STOP_GRACE_MS = 5_000;
export const BUNDLE_PHASE_MARGIN_MS = 5_000;
export const AGENT_RUN_PER_RUN_PARALLEL = 2;

export type AutomationTimingOptions = {
  conditionMs?: number;
  phaseMarginMs?: number;
};

export type OperationCallOptions = { id?: string; timeoutMs?: number };
export type ClockState = 'paused' | 'running';
export type ClockSnapshot = { state: ClockState; remainingMs: number };
export type PhaseClockHandle = {
  hold(): () => void;
  remainingMs(): number;
};

/**
 * Single authoritative pausable phase clock shared by parent (`bundle-process.ts`) and child (`bundle-entry.ts`).
 * The parent owns transitions via `hold()`/`release()` and mirrors snapshots to the child via `sync()`.
 */
export class PhaseClock {
  private timer: NodeJS.Timeout | undefined;
  private state: ClockState = 'running';
  private remaining = 0;
  private startedAt: number | null = null;
  private active = false;
  private holds = 0;
  private onExpire: (() => void) | undefined;
  private onSync: ((snapshot: ClockSnapshot) => void) | undefined;

  constructor(onExpire?: () => void, private readonly now: () => number = Date.now) {
    this.onExpire = onExpire;
  }

  attach(handlers: { onExpire: () => void; onSync?: (snapshot: ClockSnapshot) => void }): void {
    this.onExpire = handlers.onExpire;
    this.onSync = handlers.onSync;
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private arm(ms: number): void {
    this.clearTimer();
    this.remaining = Math.max(0, ms);
    this.startedAt = this.now();
    this.timer = setTimeout(() => {
      this.clearTimer();
      this.remaining = 0;
      this.startedAt = null;
      this.active = false;
      this.onExpire?.();
    }, this.remaining);
  }

  reset(durationMs: number): ClockSnapshot {
    this.clearTimer();
    this.active = true;
    this.remaining = Math.max(0, durationMs);
    if (this.holds > 0) {
      this.state = 'paused';
      this.startedAt = null;
    } else {
      this.state = 'running';
      this.arm(this.remaining);
    }
    return { state: this.state, remainingMs: this.remaining };
  }

  remainingMs(): number {
    if (!this.active) return 0;
    if (this.state === 'running' && this.startedAt !== null) {
      return Math.max(0, this.remaining - (this.now() - this.startedAt));
    }
    return this.remaining;
  }

  snapshot(): ClockSnapshot {
    return { state: this.state, remainingMs: this.remainingMs() };
  }

  hold(): ClockSnapshot | null {
    this.holds++;
    if (!this.active || this.state === 'paused') return null;
    this.remaining = this.remainingMs();
    this.clearTimer();
    this.startedAt = null;
    this.state = 'paused';
    const next: ClockSnapshot = { state: 'paused', remainingMs: this.remaining };
    this.onSync?.(next);
    return next;
  }

  release(): ClockSnapshot | null {
    if (this.holds === 0) return null;
    this.holds--;
    if (this.holds > 0 || !this.active || this.state === 'running') return null;
    this.state = 'running';
    this.arm(this.remaining);
    const next: ClockSnapshot = { state: 'running', remainingMs: this.remaining };
    this.onSync?.(next);
    return next;
  }

  handle(): PhaseClockHandle {
    return {
      hold: () => {
        let released = false;
        this.hold();
        return () => {
          if (released) return;
          released = true;
          this.release();
        };
      },
      remainingMs: () => this.remainingMs(),
    };
  }

  sync(state: ClockState, remainingMs: number): void {
    if (!this.active) return;
    this.clearTimer();
    this.remaining = Math.max(0, remainingMs);
    this.state = state;
    if (state === 'running') this.arm(this.remaining);
    else this.startedAt = null;
  }

  stop(): void {
    this.clearTimer();
    this.active = false;
    this.startedAt = null;
    this.onSync = undefined;
  }
}

export type BundlePhase = 'condition' | 'run';
export type ConditionResult = z.infer<typeof automationConditionResultSchema>;
export type BundleOperationErrorCode = typeof automationOperationErrorCodes[number];
export type BundleError = AutomationProgramError;
export type BundleOutput = { stream: 'stdout' | 'stderr'; text: string };

export type BundleJson = z.infer<typeof jsonRecord>;

export class AlpacaworkError extends Error {
  readonly name = 'AlpacaworkError';
  constructor(
    readonly code: BundleOperationErrorCode,
    readonly operation: string,
    message: string,
    readonly recordCode: AutomationOperationRecordCode = code,
    readonly detail: BundleJson | null = null,
    readonly opId: string | null = null,
  ) {
    super(message);
  }
}

/** Single owner for pre-launch input validation detail (`agent.run` distinguishes input vs output validation). */
export function inputInvalidDetail(operation: AutomationOperation): BundleJson | null {
  return operation === 'agent.run' ? { phase: 'input' } : null;
}

export function inputInvalidError(operation: AutomationOperation, message: string): AlpacaworkError {
  return new AlpacaworkError('invalid', operation, message, 'invalid', inputInvalidDetail(operation));
}

/** Single owner for `timeoutMs` validation shared across child (`bundle-entry.ts`) and host (`bundle-operations.ts`). */
export function validateOperationTimeout(operation: AutomationOperation, timeoutMs: unknown): number | undefined {
  if (timeoutMs === undefined) return undefined;
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw inputInvalidError(operation, 'timeoutMs must be a positive finite number');
  }
  return timeoutMs;
}
export class FolderSnapshotConflict extends Problem {
  constructor(options?: ErrorOptions) {
    super(PROBLEM_CODE.conflict, 'The automation folder changed; run the preview again', undefined, options);
  }
}

export function operationErrorCode(name: AutomationOperation, code: string): BundleOperationErrorCode {
  const operation = automationOperations[name], folder = operation.grant === 'folder';
  if (folder && code === PROBLEM_CODE.tooLarge) return 'limit';
  if (code === PROBLEM_CODE.notFound) return 'not_found';
  if (code === PROBLEM_CODE.forbidden || folder && code === PROBLEM_CODE.unsafePath) return 'forbidden';
  if (code === PROBLEM_CODE.conflict || code === PROBLEM_CODE.handoffPending ||
      code === PROBLEM_CODE.conversationBusy || code === PROBLEM_CODE.notResumable ||
      folder && operation.write && code === PROBLEM_CODE.idempotencyConflict) return 'conflict';
  if (code === PROBLEM_CODE.invalidInput || code === PROBLEM_CODE.tooLarge || code === PROBLEM_CODE.tooDeep) return 'invalid';
  return 'temporary';
}

export function operationError(name: AutomationOperation, error: unknown): AlpacaworkError {
  if (error instanceof AlpacaworkError) return error;
  if (error instanceof FolderSnapshotConflict) return new AlpacaworkError('conflict', name, error.message);
  if (error instanceof Problem) {
    if (error.code === PROBLEM_CODE.unavailable && typeof error.detail === 'object' && error.detail !== null &&
        'state' in error.detail && error.detail.state === 'committed_pending_delivery') {
      return new AlpacaworkError('unknown_result', name, redactSecrets(error.message));
    }
    if (error.code === PROBLEM_CODE.responsibleMissing) {
      return new AlpacaworkError('temporary', name, redactSecrets(error.message), 'ai_unavailable', { reason: 'no_ai' });
    }
    return new AlpacaworkError(operationErrorCode(name, error.code), name, redactSecrets(error.message));
  }
  return new AlpacaworkError('temporary', name, 'The operation could not finish');
}

export type OperationFailure = Pick<AlpacaworkError, 'code' | 'operation' | 'message' | 'recordCode' | 'opId' | 'detail'>;

export function bundleError(code: AutomationProgramErrorCode): BundleError {
  return { code, message: null, file: null, line: null };
}

export type BundleOutcome = {
  state: 'done' | 'skipped' | 'stopped' | 'failed';
  condition: ConditionResult | null;
  result: AutomationRunResult | null;
  /** What run() handed back for a value on its way (config.on.before), before the host checks it. */
  returned?: { value: unknown } | { rejected: string };
  reason?: string;
  error: BundleError | null;
  limit?: string;
};
export type BundleLaunch = {
  entry: string;
  cwd: string;
  event: ProgramAutomationEvent;
  preview: boolean;
  previewRun?: boolean;
  timeoutMinutes: number;
  conditionMs?: number;
  token?: string;
  server?: string;
  restoreId?: string;
};
/** How the work a program did not await came out once nothing of it was left. */
export type BackgroundEnd = { error: BundleError | null };
export type RunPermission = { allowed: boolean; reason?: string };

export type BundleControl =
  | { type: 'launch'; launch: BundleLaunch }
  | { type: 'operate-result'; id: number; value: unknown }
  | { type: 'operate-error'; id: number; error: OperationFailure }
  | { type: 'run-permission'; permission: RunPermission }
  | { type: 'clock'; state: ClockState; remainingMs: number }
  | { type: 'abort' };

export type BundleMessage =
  | { type: 'ready' }
  | { type: 'operate'; id: number; phase: BundlePhase; name: AutomationOperation; input: unknown; timeoutMs?: number }
  | { type: 'operate-cancel'; id: number }
  | { type: 'before-run'; condition: ConditionResult | null }
  /** `ended` is null while work the program did not await is still going on. */
  | { type: 'outcome'; outcome: BundleOutcome; ended: BackgroundEnd | null }
  | { type: 'ended'; ended: BackgroundEnd }
  | { type: 'timeout'; phase: BundlePhase };

export function bundleReply<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}
