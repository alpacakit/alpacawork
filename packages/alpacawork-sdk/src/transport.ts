import {
  AlpacaworkApiError, AlpacaworkConnectionError, AlpacaworkUnconfirmedWriteError,
  type AlpacaworkConnectionErrorKind,
} from './errors.ts';
import {
  PROBLEM_CODES, RETRY_VALUES, automationHookKeyHeader, automationHookPath, automationHookStatus, initialRestoreId,
  recoveryProtocol, restoreHeader,
  type AutomationSignalResult, type Issue, type Json, type ProblemCode, type Retry,
} from './contract.generated.ts';
import type { SendHookResult } from './hook.ts';
import { hasAnswerShape } from './project.ts';

export interface TransportOptions {
  server: string;
  fetch: typeof globalThis.fetch;
  timeoutMs: number;
}

export interface CallOptions {
  abortSignal?: AbortSignal;
  timeoutMs?: number;
}

export interface Budget {
  deadline: number;
  abortSignal: AbortSignal | undefined;
}

/** A single attempt may use at most this long; the call's budget includes retries and waits. */
const ATTEMPT_MS = 30_000;

/** Read at each call so a test can shorten the wait without changing the public API. */
export const transportTiming = { retryDelaysMs: [250, 1000] as readonly number[] };

export function validateTimeoutMs(value: number): number {
  if (!Number.isInteger(value) || value <= 0) throw new TypeError('timeoutMs must be a positive integer.');
  return value;
}

export function resolveTimeoutMs(value: number | null | undefined, fallback: number): number {
  if (value === undefined) return validateTimeoutMs(fallback);
  if (value === null) throw new TypeError('timeoutMs must be a positive integer, not null.');
  return validateTimeoutMs(value);
}

export function budget(base: TransportOptions, options: CallOptions = {}): Budget {
  return {
    deadline: Date.now() + resolveTimeoutMs(options.timeoutMs, base.timeoutMs),
    abortSignal: options.abortSignal,
  };
}

type ProblemError = {
  code: ProblemCode; message: string; retry: Retry; reason?: unknown; issues?: unknown; detail?: unknown;
};
type ProblemBody = { error: ProblemError };

type RawAnswer =
  | { state: 'response'; status: number; body: unknown; empty: boolean }
  | { state: 'problem'; status: number; problem: ProblemBody }
  | { state: 'invalid'; status: number; error: AlpacaworkConnectionError }
  | { state: 'lost'; error: AlpacaworkConnectionError }
  | { state: 'not_sent'; error: AlpacaworkConnectionError }
  | { state: 'unreachable'; error: AlpacaworkConnectionError }
  | { state: 'redirected'; error: AlpacaworkConnectionError };

type Settled<T> =
  | { kind: 'done'; value: T }
  | { kind: 'disabled'; value: T }
  | { kind: 'refused'; error: AlpacaworkApiError | AlpacaworkConnectionError }
  | { kind: 'unknown'; error: AlpacaworkApiError | AlpacaworkConnectionError };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isLoopback(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '[::1]') return true;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return false;
  const parts = match.slice(1).map(Number);
  return parts.every(part => part <= 255) && parts[0] === 127;
}

function validateHttpUrl(url: URL): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new TypeError('The URL must use http or https.');
  if (url.username || url.password) throw new TypeError('The URL must not contain credentials.');
  if (!isLoopback(url.hostname) && url.protocol !== 'https:') {
    throw new TypeError('A non-loopback server must use https.');
  }
}

/** The validated server origin (scheme, host and port only). */
export function validateServer(value: string | URL): string {
  let url: URL;
  try { url = new URL(String(value)); }
  catch { throw new TypeError('The server must be an HTTP origin.'); }
  validateHttpUrl(url);
  if (url.pathname !== '/' || url.search || url.hash) throw new TypeError('The server must be an HTTP origin.');
  return url.origin;
}

/** The validated hook URL, whose path is exactly `/hooks/<43-character token>`. */
export function validateHookUrl(value: string | URL): URL {
  let url: URL;
  try { url = new URL(String(value)); }
  catch { throw new TypeError('The hook URL must have the form <origin>/hooks/<token>.'); }
  validateHttpUrl(url);
  if (url.search || url.hash || !automationHookPath.test(url.pathname)) {
    throw new TypeError('The hook URL must have the form <origin>/hooks/<token>.');
  }
  return url;
}

function buildUrl(server: string, path: string, query: Record<string, unknown>): string {
  const url = new URL(path, server);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.append(key, String(value));
  }
  return url.href;
}

function connection(kind: AlpacaworkConnectionErrorKind, retry: Retry, operationId: string | null,
  message: string, cause?: unknown): AlpacaworkConnectionError {
  return new AlpacaworkConnectionError(kind, retry, operationId, message, cause === undefined ? undefined : { cause });
}

function invalidAnswer(operationId: string | null, message: string, cause?: unknown): AlpacaworkConnectionError {
  return connection('invalid_answer', 'later', operationId, message, cause);
}

function readProblem(body: unknown): ProblemBody | undefined {
  if (!isRecord(body) || !isRecord(body.error)) return;
  const error = body.error;
  if (typeof error.code !== 'string' || !(PROBLEM_CODES as readonly string[]).includes(error.code)) return;
  if (typeof error.retry !== 'string' || !(RETRY_VALUES as readonly string[]).includes(error.retry)) return;
  if (typeof error.message !== 'string') return;
  return body as unknown as ProblemBody;
}

function apiError(status: number, problem: ProblemBody, operationId: string | null, retry?: Retry): AlpacaworkApiError {
  const error = problem.error;
  const reason = isRecord(error.reason) && typeof error.reason.kind === 'string'
    ? error.reason as { kind: string; [field: string]: Json } : null;
  const issues = Array.isArray(error.issues) ? error.issues as Issue[] : [];
  const detail = error.detail === undefined ? null : error.detail as Json;
  return new AlpacaworkApiError(status, error.code, reason, issues, detail, retry ?? error.retry, operationId, error.message);
}

interface AttemptRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Headers;
  body?: string;
}

async function attempt(base: TransportOptions, request: AttemptRequest, call: Budget,
  operationId: string | null): Promise<RawAnswer> {
  if (call.abortSignal?.aborted) {
    return { state: 'not_sent', error: connection('aborted', 'later', operationId, 'The call was cancelled.',
      call.abortSignal.reason) };
  }
  const remaining = call.deadline - Date.now();
  if (remaining <= 0) return { state: 'not_sent', error: connection('timeout', 'later', operationId, 'The call budget ran out.') };
  // Passing only the timeout signal when no caller signal exists keeps `AbortSignal.any` out of the common path.
  const timeout = AbortSignal.timeout(Math.min(ATTEMPT_MS, remaining));
  const signal = call.abortSignal ? AbortSignal.any([call.abortSignal, timeout]) : timeout;
  const init: RequestInit = { method: request.method, headers: request.headers, redirect: 'manual', signal };
  if (request.body !== undefined) init.body = request.body;
  let response: Response;
  try {
    response = await base.fetch(request.url, init);
  } catch (error) {
    if (call.abortSignal?.aborted) {
      return { state: 'lost', error: connection('aborted', 'later', operationId, 'The call was cancelled.',
        call.abortSignal.reason) };
    }
    if (timeout.aborted) return { state: 'lost', error: connection('timeout', 'later', operationId, 'The call budget ran out.') };
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') {
      return { state: 'unreachable', error: connection('unreachable', 'later', operationId, 'The server was not reached.', error) };
    }
    return { state: 'lost', error: connection('no_answer', 'later', operationId, 'No whole answer came back.', error) };
  }
  if (response.status >= 300 && response.status < 400) {
    return { state: 'redirected', error: connection('redirected', 'fix', operationId,
      'The server answered with a redirect, which is never followed.') };
  }
  let text: string;
  try { text = await response.text(); }
  catch (error) {
    if (call.abortSignal?.aborted) {
      return { state: 'lost', error: connection('aborted', 'later', operationId, 'The call was cancelled.',
        call.abortSignal.reason) };
    }
    if (timeout.aborted) return { state: 'lost', error: connection('timeout', 'later', operationId, 'The call budget ran out.') };
    return { state: 'lost', error: connection('no_answer', 'later', operationId, 'No whole answer came back.', error) };
  }
  if (text.length === 0) {
    return { state: 'response', status: response.status, body: undefined, empty: true };
  }
  let body: unknown;
  try { body = JSON.parse(text); }
  catch (error) { return { state: 'invalid', status: response.status, error: invalidAnswer(operationId,
    'The answer was not an alpacawork answer.', error) }; }
  if (!response.ok) {
    const problem = readProblem(body);
    if (problem) return { state: 'problem', status: response.status, problem };
    return { state: 'invalid', status: response.status, error: invalidAnswer(operationId,
      'The answer was not an alpacawork answer.') };
  }
  if (!isRecord(body)) {
    return { state: 'invalid', status: response.status, error: invalidAnswer(operationId,
      'The answer was not an alpacawork answer.') };
  }
  return { state: 'response', status: response.status, body, empty: false };
}

function settleRead(raw: RawAnswer, shapeName: string): unknown {
  if (raw.state === 'response') {
    if (!hasAnswerShape(shapeName, raw.body)) {
      throw invalidAnswer(null, 'The answer did not have the fields this call returns.');
    }
    return raw.body;
  }
  if (raw.state === 'problem') {
    // A read has nothing to save, so an unconfirmed `check` becomes `later` for the caller.
    const retry = raw.problem.error.retry === 'check' ? 'later' : raw.problem.error.retry;
    throw apiError(raw.status, raw.problem, null, retry);
  }
  throw raw.error;
}

export async function readJson<T>(base: TransportOptions, path: string, query: Record<string, unknown>,
  call: Budget, shapeName: string): Promise<T> {
  const raw = await attempt(base, { url: buildUrl(base.server, path, query), method: 'GET', headers: new Headers() }, call, null);
  return settleRead(raw, shapeName) as T;
}

async function readRecovery(base: TransportOptions, call: Budget, operationId: string): Promise<string> {
  const raw = await attempt(base, { url: buildUrl(base.server, '/api/runtime/recovery', {}), method: 'GET',
    headers: new Headers() }, call, operationId);
  if (raw.state !== 'response') {
    if (raw.state === 'problem') {
      const retry = raw.problem.error.retry === 'check' ? 'later' : raw.problem.error.retry;
      throw apiError(raw.status, raw.problem, operationId, retry);
    }
    if (raw.error.kind === 'invalid_answer') {
      throw connection('invalid_answer', 'fix', operationId, 'The recovery identity answer was not an alpacawork answer.',
        raw.error);
    }
    throw raw.error;
  }
  if (!isRecord(raw.body) || raw.body.protocol !== recoveryProtocol || typeof raw.body.restoreId !== 'string' ||
      !(raw.body.restoreId === initialRestoreId || UUID.test(raw.body.restoreId))) {
    throw connection('invalid_answer', 'fix', operationId, 'The recovery identity answer was not an alpacawork answer.');
  }
  return raw.body.restoreId;
}

function settleCommandWrite(raw: RawAnswer, operationId: string | null, shapeName: string): Settled<unknown> {
  if (raw.state === 'response') {
    if (!hasAnswerShape(shapeName, raw.body)) {
      return { kind: 'unknown', error: invalidAnswer(operationId, 'The answer did not have the fields this call returns.') };
    }
    return { kind: 'done', value: raw.body };
  }
  if (raw.state === 'problem') {
    const error = apiError(raw.status, raw.problem, operationId);
    return error.retry === 'check' ? { kind: 'unknown', error } : { kind: 'refused', error };
  }
  if (raw.state === 'not_sent' || raw.state === 'unreachable' || raw.state === 'redirected') {
    return { kind: 'refused', error: raw.error };
  }
  return { kind: 'unknown', error: raw.error };
}

function busyError(status: number, operationId: string | null): AlpacaworkApiError {
  return new AlpacaworkApiError(status, 'busy', null, [], null, 'later', operationId,
    'The server did not accept the request; try again shortly.');
}

function settleHook(raw: RawAnswer, _operationId: string | null, shapeName: string): Settled<SendHookResult> {
  const status = raw.state === 'response' || raw.state === 'problem' || raw.state === 'invalid' ? raw.status : undefined;
  if (status === 408 || status === 429) return { kind: 'refused', error: busyError(status, null) };
  if (raw.state === 'response') {
    if (raw.status === automationHookStatus.disabled) {
      if (!raw.empty) return { kind: 'unknown', error: invalidAnswer(null, 'The disabled answer had a body.') };
      return { kind: 'disabled', value: { automationEnabled: false, result: null } };
    }
    if (raw.status === automationHookStatus.received || raw.status === automationHookStatus.duplicate) {
      if (raw.empty || !hasAnswerShape(shapeName, raw.body)) {
        return { kind: 'unknown', error: invalidAnswer(null, 'The answer did not have the fields this call returns.') };
      }
      const duplicate = (raw.body as { duplicate: unknown }).duplicate;
      if ((raw.status === automationHookStatus.received && duplicate !== false) ||
          (raw.status === automationHookStatus.duplicate && duplicate !== true)) {
        return { kind: 'unknown', error: invalidAnswer(null, 'The hook status and duplicate field disagree.') };
      }
      return { kind: 'done', value: { automationEnabled: true, result: raw.body as AutomationSignalResult } };
    }
    return { kind: 'unknown', error: invalidAnswer(null, 'The hook answered with an unexpected status.') };
  }
  if (raw.state === 'problem') {
    const error = apiError(raw.status, raw.problem, null);
    return error.retry === 'check' ? { kind: 'unknown', error } : { kind: 'refused', error };
  }
  if (raw.state === 'invalid') return { kind: 'unknown', error: raw.error };
  if (raw.state === 'not_sent' || raw.state === 'unreachable' || raw.state === 'redirected') {
    return { kind: 'refused', error: raw.error };
  }
  return { kind: 'unknown', error: raw.error };
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    let timer: ReturnType<typeof setTimeout>;
    const onAbort = () => { clearTimeout(timer); reject(signal!.reason); };
    timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface WriteRequest {
  url: string;
  method: 'POST';
  headers: Headers;
  body: string;
  operationId: string | null;
  shapeName: string;
  settle: (raw: RawAnswer, operationId: string | null, shapeName: string) => Settled<unknown>;
}

async function writeLoop(base: TransportOptions, request: WriteRequest, call: Budget): Promise<unknown> {
  let unknown: AlpacaworkApiError | AlpacaworkConnectionError | undefined;
  for (let number = 0; number < 3; number++) {
    if (number > 0) {
      const delay = transportTiming.retryDelaysMs[number - 1] ?? 0;
      if (Date.now() + delay >= call.deadline) break;
      try { await sleep(delay, call.abortSignal); }
      catch {
        if (unknown) throw new AlpacaworkUnconfirmedWriteError(unknown, request.operationId);
        throw connection('aborted', 'later', request.operationId, 'The call was cancelled.');
      }
    }
    const raw = await attempt(base, request, call, request.operationId);
    const settled = request.settle(raw, request.operationId, request.shapeName);
    if (settled.kind === 'done') return settled.value;
    if (settled.kind === 'disabled') {
      if (unknown) throw new AlpacaworkUnconfirmedWriteError(unknown, request.operationId);
      return settled.value;
    }
    if (settled.kind === 'refused') {
      // The refusal is the last attempt's failure; the earlier unknown attempt is why it is unconfirmed.
      if (unknown) throw new AlpacaworkUnconfirmedWriteError(settled.error, request.operationId);
      throw settled.error;
    }
    unknown = settled.error;
  }
  throw new AlpacaworkUnconfirmedWriteError(unknown ?? connection('timeout', 'later', request.operationId,
    'The call budget ran out.'), request.operationId);
}

export async function writeCommand<T>(base: TransportOptions, path: string, input: Record<string, unknown>,
  call: Budget, operationId: string, shapeName: string): Promise<T> {
  const restoreId = await readRecovery(base, call, operationId);
  const headers = new Headers();
  headers.set('Content-Type', 'application/json');
  headers.set('X-Alpacawork-Op-Id', operationId);
  headers.set(restoreHeader, restoreId);
  return writeLoop(base, { url: buildUrl(base.server, path, {}), method: 'POST', headers,
    body: JSON.stringify(input), operationId, shapeName, settle: settleCommandWrite }, call) as Promise<T>;
}

export async function writeHook(base: TransportOptions, url: URL, key: string, body: string,
  call: Budget, shapeName: string): Promise<SendHookResult> {
  const headers = new Headers();
  headers.set('Content-Type', 'application/json');
  headers.set(automationHookKeyHeader, key);
  const result = await writeLoop(base, { url: url.href, method: 'POST', headers, body, operationId: null, shapeName,
    settle: settleHook }, call);
  return result as SendHookResult;
}
