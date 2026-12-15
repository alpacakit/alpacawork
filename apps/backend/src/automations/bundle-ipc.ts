import { z } from 'zod';
import { Problem, PROBLEM_CODE, redactSecrets } from '@alpacawork/core';
import {
  automationJson, automationOperationErrorCodes, automationOperations, automationRunResultSchema, automationTriggerResultSchema,
  type AutomationOperation, type AutomationOperationRecordCode, type AutomationProgramError, type AutomationProgramErrorCode,
  type ProgramAutomationEvent,
} from '@alpacawork/contract/automation-program';

export const BUNDLE_TRIGGER_MS = 60_000;
export const BUNDLE_STOP_GRACE_MS = 5_000;
export const BUNDLE_PHASE_MARGIN_MS = 5_000;

export type OperationCallOptions = { id?: string; timeoutMs?: number };
export type PhaseClockHandle = { hold(): () => void; remainingMs(): number };

export type BundlePhase = 'trigger' | 'run';
export type TriggerResult = z.infer<typeof automationTriggerResultSchema>;
export type RunResult = z.infer<typeof automationRunResultSchema>;
export type BundleOperationErrorCode = typeof automationOperationErrorCodes[number];
export type BundleError = AutomationProgramError;
export type BundleOutput = { stream: 'stdout' | 'stderr'; text: string };

export type BundleJson = z.infer<typeof automationJson>;

export class AlpacaworkError extends Error {
  readonly name = 'AlpacaworkError';
  readonly opId: string | null = null;
  constructor(
    readonly code: BundleOperationErrorCode,
    readonly operation: string,
    message: string,
    readonly recordCode: AutomationOperationRecordCode = code,
    readonly detail: BundleJson | null = null,
  ) {
    super(message);
  }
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
  trigger: TriggerResult | null;
  result: RunResult | null;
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
  token?: string;
  server?: string;
  restoreId?: string;
};
export type RunPermission = { allowed: boolean; reason?: string };

export type BundleControl =
  | { type: 'launch'; launch: BundleLaunch }
  | { type: 'operate-result'; id: number; value: unknown }
  | { type: 'operate-error'; id: number; error: OperationFailure }
  | { type: 'run-permission'; permission: RunPermission }
  | { type: 'abort' };

export type BundleMessage =
  | { type: 'ready' }
  | { type: 'operate'; id: number; phase: BundlePhase; name: AutomationOperation; input: unknown; timeoutMs?: number }
  | { type: 'operate-cancel'; id: number }
  | { type: 'before-run'; trigger: TriggerResult | null }
  | { type: 'outcome'; outcome: BundleOutcome }
  | { type: 'timeout'; phase: BundlePhase };

export function bundleReply<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}
