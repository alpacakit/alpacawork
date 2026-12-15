import type { Json } from './contract.generated.ts';

/** All error codes thrown by {@link AlpacaworkError}. */
export const ALPACAWORK_ERROR_CODES = [
  'invalid',
  'not_found',
  'forbidden',
  'conflict',
  'limit',
  'temporary',
  'unknown_result',
  'timeout',
  'aborted',
] as const;

/** Machine-readable failure category for {@link AlpacaworkError}. */
export type AlpacaworkErrorCode = (typeof ALPACAWORK_ERROR_CODES)[number];

export function isAlpacaworkErrorCode(value: unknown): value is AlpacaworkErrorCode {
  return typeof value === 'string' && (ALPACAWORK_ERROR_CODES as readonly string[]).includes(value);
}

/**
 * The single error class thrown by SDK operations.
 *
 * - `invalid`: arguments were rejected or a redirect (3xx) was returned; nothing was saved.
 * - `not_found`: the target does not exist or is not visible to this caller.
 * - `forbidden`: the caller cannot perform this operation.
 * - `conflict`: the target's current state or version prevents the operation, or an `opId` collided with different input.
 * - `limit`: an automation or workspace limit was reached.
 * - `temporary`: the server is unreachable, no usable AI is available, or the server returned a transient failure; nothing was saved.
 * - `unknown_result`: a write was sent and its outcome is unconfirmed (including post-send timeout, abort, or exhausted retries).
 *   Retry with the same `opId` and input, or inspect the server state before writing again.
 * - `timeout`: the call's `timeoutMs` budget expired before a read completed or before a write was sent.
 * - `aborted`: `abortSignal` cancelled a read or cancelled a write before it was sent (`cause` is its reason).
 */
export class AlpacaworkError extends Error {
  override readonly name = 'AlpacaworkError';
  readonly code: AlpacaworkErrorCode;
  readonly operation: string;
  /** The `X-Alpacawork-Op-Id` sent for a write operation, or null for reads and `sendHook`. */
  readonly opId: string | null;
  /** Structured server or transport reason detail, for example `{ reason: 'task_held' }` or `{ reason: 'no_ai' }`. */
  readonly detail: Json | null;

  constructor(
    code: AlpacaworkErrorCode,
    operation: string,
    message: string,
    opId: string | null = null,
    detail: Json | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.code = code;
    this.operation = operation;
    this.opId = opId;
    this.detail = detail;
  }
}
