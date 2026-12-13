import type { Issue, Json, ProblemCode, Retry } from './contract.generated.ts';

/** Base class of every failure the SDK throws for a call. */
export abstract class AlpacaworkRequestError extends Error {
  abstract readonly retry: Retry;
  /** The `X-Alpacawork-Op-Id` of a command write; null for a read and for `sendHook`. */
  readonly operationId: string | null;
  constructor(message: string, operationId: string | null, options?: ErrorOptions) {
    super(message, options);
    this.operationId = operationId;
  }
}

/** The server answered and refused the call. Nothing was saved by this call. */
export class AlpacaworkApiError extends AlpacaworkRequestError {
  override readonly name = 'AlpacaworkApiError';
  readonly retry: Retry;
  readonly status: number;
  readonly code: ProblemCode;
  readonly reason: { kind: string; [field: string]: Json } | null;
  readonly issues: readonly Issue[];
  readonly detail: Json | null;
  constructor(status: number, code: ProblemCode, reason: { kind: string; [field: string]: Json } | null,
    issues: readonly Issue[], detail: Json | null, retry: Retry, operationId: string | null, message: string) {
    super(message, operationId);
    this.status = status;
    this.code = code;
    this.reason = reason;
    this.issues = issues;
    this.detail = detail;
    this.retry = retry;
  }
}

/**
 * - unreachable: the server was not reached.
 * - no_answer: no whole answer came back.
 * - invalid_answer: the answer was not an alpacawork answer, or lacked a field the SDK returns.
 * - timeout: the call's budget ran out.
 * - aborted: `abortSignal` cancelled the call (`cause` is its reason).
 * - redirected: the server answered with a redirect, which is never followed (`retry: fix`).
 */
export type AlpacaworkConnectionErrorKind =
  | 'unreachable' | 'no_answer' | 'invalid_answer' | 'timeout' | 'aborted' | 'redirected';

/** No usable answer came back, and nothing can have been saved (a read, or a write that was not sent). */
export class AlpacaworkConnectionError extends AlpacaworkRequestError {
  override readonly name = 'AlpacaworkConnectionError';
  readonly retry: Retry;
  readonly kind: AlpacaworkConnectionErrorKind;
  constructor(kind: AlpacaworkConnectionErrorKind, retry: Retry, operationId: string | null, message: string,
    options?: ErrorOptions) {
    super(message, operationId, options);
    this.kind = kind;
    this.retry = retry;
  }
}

/**
 * A write was sent at least once and its result is not known, even if a later attempt was refused.
 * It may have been saved. `retry` is always `check`.
 *
 * While its receipt record remains, send the same write again: for `automations.signal`, only when the first call
 * had an explicit `key` and with the same `key` and `data`; for `runs.stop`, after reading the run; and for
 * `sendHook` with the same `url`, `key` and `data`. A receipt record may be removed before the run history is;
 * after a restore or after the record expires, read the run history first.
 * `alpacawork --server <server> operation get --op-id <operationId>` also shows what a command write saved.
 */
export class AlpacaworkUnconfirmedWriteError extends AlpacaworkRequestError {
  override readonly name = 'AlpacaworkUnconfirmedWriteError';
  override readonly retry = 'check' as const;
  readonly cause: AlpacaworkApiError | AlpacaworkConnectionError;
  constructor(cause: AlpacaworkApiError | AlpacaworkConnectionError, operationId: string | null) {
    super('The write was sent but its result is not confirmed. Check the result before writing again.', operationId, { cause });
    this.cause = cause;
  }
}
