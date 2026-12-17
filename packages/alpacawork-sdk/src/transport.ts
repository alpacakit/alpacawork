import {
  AlpacaworkError, isAlpacaworkErrorCode, type AlpacaworkErrorCode,
} from './errors.ts';
import {
  PROBLEM_CODES, RETRY_VALUES, automationHookKeyHeader, automationHookPath, automationHookStatus,
  automationRoutes, initialRestoreId, jsonValueDepth, recoveryProtocol, restoreHeader,
  type AutomationSignalResult, type Json, type ProblemCode, type Retry,
} from './contract.generated.ts';
import type { SendHookResult } from './hook.ts';
import { hasAnswerShape } from './project.ts';

export interface TransportOptions {
  server: string;
  fetch: typeof globalThis.fetch;
  timeoutMs: number;
}

export interface CallOptions {
  abortSignal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

export interface WriteCallOptions extends CallOptions {
  opId?: string | undefined;
}

export interface Budget {
  deadline: number;
  abortSignal: AbortSignal | undefined;
}

export type CallerAuth =
  | { readonly mode: 'human'; readonly authorization: null; readonly restoreId: null }
  | { readonly mode: 'run'; readonly authorization: string; readonly restoreId: null }
  | { readonly mode: 'program'; readonly authorization: string; readonly restoreId: string };

/** A single attempt may use at most this long; the call's budget includes retries and waits. */
const ATTEMPT_MS = 30_000;

/** Read at each call so a test can shorten waits without changing the public API. */
export const transportTiming = {
  retryDelaysMs: [250, 1000] as readonly number[],
  waitPollMs: [200, 500, 1000] as readonly number[],
};

const PROBLEM_CODE_MAP: Record<ProblemCode, AlpacaworkErrorCode> = {
  invalid_input: 'invalid',
  invalid_option: 'invalid',
  invalid_path: 'invalid',
  invalid_root: 'invalid',
  invalid_settings: 'invalid',
  invalid_yaml: 'invalid',
  invalid_document: 'invalid',
  voice_too_large: 'invalid',
  voice_empty: 'invalid',
  too_large: 'invalid',
  too_deep: 'invalid',
  unsafe_endpoint: 'invalid',
  unsafe_path: 'invalid',
  unknown_command: 'invalid',
  unsupported_platform: 'invalid',
  urgent_to_user: 'invalid',
  not_found: 'not_found',
  missing_document: 'not_found',
  forbidden: 'forbidden',
  sandboxed_caller: 'forbidden',
  conflict: 'conflict',
  idempotency_conflict: 'conflict',
  restore_changed: 'conflict',
  already_initialized: 'conflict',
  question_closed: 'conflict',
  question_expired: 'conflict',
  question_stopped: 'conflict',
  attachment_request_replaced: 'conflict',
  finished_branch: 'conflict',
  not_resumable: 'conflict',
  responsible_missing: 'conflict',
  conversation_busy: 'conflict',
  coordinator_busy: 'conflict',
  handoff_pending: 'conflict',
  handover_required: 'conflict',
  publication_pending: 'conflict',
  publication_needs_review: 'conflict',
  automatic_limit: 'limit',
  too_many_children: 'limit',
  id_exhausted: 'limit',
  busy: 'temporary',
  database_unavailable: 'temporary',
  runs_unavailable: 'temporary',
  parent_unavailable: 'temporary',
  unavailable: 'temporary',
  unstable: 'temporary',
  io_failure: 'temporary',
  read_failed: 'temporary',
  voice_recognition_failed: 'temporary',
  save_unconfirmed: 'unknown_result',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUN_ID = /^R[1-9][0-9]*$/;
const HEX_64 = /^[a-f0-9]{64}$/;

function readEnv(): Record<string, string | undefined> {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env ?? {};
}

/**
 * Resolves only the two alpacawork credentials (`ALPACAWORK_PROGRAM_TOKEN` and `ALPACAWORK_RUN` +
 * `ALPACAWORK_RUN_TOKEN`). Claude Code and Codex session environment variables are deliberately ignored.
 */
export function resolveCallerAuth(operation: string): CallerAuth {
  const env = readEnv();
  const program = env.ALPACAWORK_PROGRAM_TOKEN;
  const run = env.ALPACAWORK_RUN;
  const runToken = env.ALPACAWORK_RUN_TOKEN;
  if (program !== undefined) {
    if (run !== undefined || runToken !== undefined || !HEX_64.test(program)) {
      throw new AlpacaworkError('forbidden', operation, 'Invalid or ambiguous automation program credential.');
    }
    const restoreId = env.ALPACAWORK_PROGRAM_RESTORE_ID;
    if (restoreId === undefined) {
      throw new AlpacaworkError('forbidden', operation, 'Missing automation program restore identity.');
    }
    if (restoreId !== initialRestoreId && !UUID.test(restoreId)) {
      throw new AlpacaworkError('forbidden', operation, 'Invalid automation program restore identity.');
    }
    return { mode: 'program', authorization: `Alpacawork-Program ${program}`, restoreId };
  }
  if ((run === undefined) !== (runToken === undefined)) {
    throw new AlpacaworkError('forbidden', operation,
      'ALPACAWORK_RUN and ALPACAWORK_RUN_TOKEN must be supplied together.');
  }
  if (run !== undefined && runToken !== undefined) {
    if (!RUN_ID.test(run) || !HEX_64.test(runToken)) {
      throw new AlpacaworkError('forbidden', operation, 'Invalid Run credential.');
    }
    return { mode: 'run', authorization: `Alpacawork-Run ${run}:${runToken}`, restoreId: null };
  }
  return { mode: 'human', authorization: null, restoreId: null };
}

export function validateConfigTimeoutMs(value: number): number {
  if (!Number.isInteger(value) || value <= 0) throw new TypeError('timeoutMs must be a positive integer.');
  return value;
}

export function resolveConfigTimeoutMs(value: number | null | undefined, fallback: number): number {
  if (value === undefined) return validateConfigTimeoutMs(fallback);
  if (value === null) throw new TypeError('timeoutMs must be a positive integer, not null.');
  return validateConfigTimeoutMs(value);
}

function validateOperationTimeoutMs(value: unknown, operation: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new AlpacaworkError('invalid', operation, 'timeoutMs must be a positive integer.');
  }
  return value;
}

function validateAbortSignal(value: unknown, operation: string): AbortSignal | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || typeof (value as AbortSignal).aborted !== 'boolean') {
    throw new AlpacaworkError('invalid', operation, 'abortSignal must be an AbortSignal.');
  }
  return value as AbortSignal;
}

const OP_ID_PATTERN = /^[!-~]+$/;

type JsonTask =
  | { kind: 'value'; value: unknown; depth: number; inArray: boolean }
  | { kind: 'raw'; text: string }
  | { kind: 'exit'; object: object };

function jsonText(value: unknown, operation: string, what: string, maxDepth = jsonValueDepth): string | undefined {
  const output: string[] = [];
  const stack: JsonTask[] = [{ kind: 'value', value, depth: 1, inArray: false }];
  const ancestors = new Set<object>();
  while (stack.length) {
    const task = stack.pop()!;
    if (task.kind === 'raw') { output.push(task.text); continue; }
    if (task.kind === 'exit') { ancestors.delete(task.object); continue; }
    const current = task.value;
    if (current === null) { output.push('null'); continue; }
    switch (typeof current) {
      case 'string':
      case 'boolean':
        output.push(JSON.stringify(current));
        continue;
      case 'number':
        if (!Number.isFinite(current)) {
          throw new AlpacaworkError('invalid', operation, `${what} must not contain a non-finite number.`);
        }
        output.push(JSON.stringify(current));
        continue;
      case 'undefined':
        if (task.inArray) {
          throw new AlpacaworkError('invalid', operation, `${what} must not contain undefined values in arrays.`);
        }
        return undefined;
      case 'bigint':
        throw new AlpacaworkError('invalid', operation, `${what} must not contain a BigInt.`);
      case 'function':
      case 'symbol':
        throw new AlpacaworkError('invalid', operation, `${what} must not contain a ${typeof current}.`);
      case 'object':
        break;
    }
    const object = current as object;
    if (ancestors.has(object)) {
      throw new AlpacaworkError('invalid', operation, `${what} must not contain circular references.`);
    }
    if (maxDepth !== undefined && task.depth > maxDepth) {
      throw new AlpacaworkError('invalid', operation, `${what} must not be nested deeper than ${maxDepth} levels.`);
    }
    if (Object.getOwnPropertySymbols(object).length > 0) {
      throw new AlpacaworkError('invalid', operation, `${what} must not contain symbol keys.`);
    }
    ancestors.add(object);
    stack.push({ kind: 'exit', object });
    if (Array.isArray(object)) {
      for (const key of Object.keys(object)) {
        const index = Number(key);
        if (!Number.isInteger(index) || index < 0 || index >= object.length || String(index) !== key) {
          throw new AlpacaworkError('invalid', operation, `${what} must not contain extra array properties.`);
        }
      }
      stack.push({ kind: 'raw', text: ']' });
      for (let index = object.length - 1; index >= 0; index--) {
        stack.push({ kind: 'value', value: object[index], depth: task.depth + 1, inArray: true });
        if (index > 0) stack.push({ kind: 'raw', text: ',' });
      }
      stack.push({ kind: 'raw', text: '[' });
      continue;
    }
    const prototype = Object.getPrototypeOf(object) as object | null;
    if (prototype !== Object.prototype && prototype !== null) {
      throw new AlpacaworkError('invalid', operation, `${what} must contain only plain objects and JSON values.`);
    }
    const entries = Object.entries(object).filter(([, entry]) => entry !== undefined);
    stack.push({ kind: 'raw', text: '}' });
    for (let index = entries.length - 1; index >= 0; index--) {
      const [key, entry] = entries[index]!;
      stack.push({ kind: 'value', value: entry, depth: task.depth + 1, inArray: false });
      stack.push({ kind: 'raw', text: JSON.stringify(key) + ':' });
      if (index > 0) stack.push({ kind: 'raw', text: ',' });
    }
    stack.push({ kind: 'raw', text: '{' });
  }
  return output.join('');
}

/**
 * Validates that a value is representable as JSON and serializes it without silently changing values.
 * Containers deeper than `maxDepth` (default: the contract's JSON value depth) are rejected.
 */
export function toJsonText(value: unknown, operation: string, what = 'input', maxDepth = jsonValueDepth): string {
  const text = jsonText(value, operation, what, maxDepth);
  if (text === undefined) {
    throw new AlpacaworkError('invalid', operation, `${what} must be a JSON value.`);
  }
  return text;
}

/** Serializes a command input record, applying each field's contract depth limit when it has one; other fields use the JSON value depth. */
export function toJsonRecordText(input: Record<string, unknown>, operation: string, what = 'input',
  fieldMaxDepth: Readonly<Record<string, number | undefined>> = {}): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    const text = jsonText(value, operation, `${what}.${key}`, fieldMaxDepth[key]);
    if (text === undefined) continue;
    parts.push(JSON.stringify(key) + ':' + text);
  }
  return '{' + parts.join(',') + '}';
}

export function resolveOpId(options: WriteCallOptions | undefined, operation: string): string {
  if (options === undefined || options.opId === undefined) return globalThis.crypto.randomUUID();
  const value = options.opId;
  if (typeof value !== 'string' || value.length < 1 || value.length > 256 || !OP_ID_PATTERN.test(value)) {
    throw new AlpacaworkError('invalid', operation,
      'opId must be 1 to 256 visible ASCII characters.');
  }
  return value;
}

export function budgetForOperation(base: TransportOptions, operation: string, options: CallOptions = {}): Budget {
  if (options !== undefined && !isRecord(options)) {
    throw new AlpacaworkError('invalid', operation, 'options must be an object.');
  }
  const timeoutMs = options.timeoutMs === undefined
    ? base.timeoutMs
    : validateOperationTimeoutMs(options.timeoutMs, operation);
  const abortSignal = validateAbortSignal(options.abortSignal, operation);
  return { deadline: Date.now() + timeoutMs, abortSignal };
}

export function requireWaitBudget(operation: string, options: unknown): Budget {
  if (!isRecord(options)) {
    throw new AlpacaworkError('invalid', operation, 'options with a positive integer timeoutMs are required.');
  }
  const timeoutMs = validateOperationTimeoutMs(options.timeoutMs, operation);
  const abortSignal = validateAbortSignal(options.abortSignal, operation);
  return { deadline: Date.now() + timeoutMs, abortSignal };
}

type ProblemError = {
  code: ProblemCode; message: string; retry: Retry; reason?: unknown; issues?: unknown; detail?: unknown;
};
type ProblemBody = { error: ProblemError };

type RawAnswer =
  | { state: 'response'; status: number; body: unknown; empty: boolean }
  | { state: 'problem'; status: number; problem: ProblemBody }
  | { state: 'invalid'; status: number; error: AlpacaworkError; reason: string }
  | { state: 'lost'; error: AlpacaworkError; reason: string }
  | { state: 'not_sent'; error: AlpacaworkError }
  | { state: 'unreachable'; error: AlpacaworkError }
  | { state: 'redirected'; error: AlpacaworkError };

type Settled<T> =
  | { kind: 'done'; value: T }
  | { kind: 'disabled'; value: T }
  | { kind: 'refused'; error: AlpacaworkError }
  | { kind: 'unknown'; error: AlpacaworkError; reason: string };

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
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) url.searchParams.append(key, String(item));
    } else {
      url.searchParams.append(key, String(value));
    }
  }
  return url.href;
}

function readProblem(body: unknown): ProblemBody | undefined {
  if (!isRecord(body) || !isRecord(body.error)) return;
  const error = body.error;
  if (typeof error.code !== 'string' || !(PROBLEM_CODES as readonly string[]).includes(error.code)) return;
  if (typeof error.retry !== 'string' || !(RETRY_VALUES as readonly string[]).includes(error.retry)) return;
  if (typeof error.message !== 'string') return;
  return body as unknown as ProblemBody;
}

function isOperateProblemDetail(
  rawDetail: unknown,
): rawDetail is { code: AlpacaworkErrorCode; operation: string; detail?: Json } {
  if (!isRecord(rawDetail)) return false;
  if (!isAlpacaworkErrorCode(rawDetail.code) || typeof rawDetail.operation !== 'string') return false;
  for (const key of Object.keys(rawDetail)) {
    if (key !== 'code' && key !== 'operation' && key !== 'detail') return false;
  }
  return true;
}

function problemDetail(problem: ProblemBody): Json | null {
  const error = problem.error;
  const rawDetail = error.detail;
  if (isOperateProblemDetail(rawDetail)) {
    return rawDetail.detail === undefined ? null : rawDetail.detail;
  }
  if (rawDetail !== undefined && rawDetail !== null && !isRecord(rawDetail)) {
    return rawDetail as Json;
  }
  const out: Record<string, Json> = {};
  if (isRecord(rawDetail)) {
    for (const [key, value] of Object.entries(rawDetail)) {
      if (key === 'code' && isAlpacaworkErrorCode(value)) continue;
      if (value !== undefined) out[key] = value as Json;
    }
  }
  if (out.reason === undefined) {
    if (isRecord(error.reason) && typeof error.reason.kind === 'string') {
      out.reason = error.reason.kind;
    } else {
      out.reason = error.code;
    }
  }
  if (Array.isArray(error.issues) && error.issues.length > 0 && out.issues === undefined) {
    out.issues = error.issues as Json;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function problemToError(problem: ProblemBody, operation: string, opId: string | null): AlpacaworkError {
  const error = problem.error;
  const code: AlpacaworkErrorCode =
    isRecord(error.detail) && isAlpacaworkErrorCode(error.detail.code)
      ? error.detail.code
      : PROBLEM_CODE_MAP[error.code];
  return new AlpacaworkError(code, operation, error.message, opId, problemDetail(problem));
}

function invalidAnswer(operation: string, opId: string | null, message: string, cause?: unknown): AlpacaworkError {
  return new AlpacaworkError('temporary', operation, message, opId, { reason: 'invalid_answer' },
    cause === undefined ? undefined : { cause });
}

function unconfirmedWrite(operation: string, opId: string | null, reason: string, attempts: number,
  cause: AlpacaworkError): AlpacaworkError {
  return new AlpacaworkError(
    'unknown_result',
    operation,
    'The write was sent but its result is not confirmed. Retry with the same opId and input, or check the result before writing again.',
    opId,
    { reason, attempts },
    { cause },
  );
}

interface AttemptRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Headers;
  body?: string;
}

function classifyAttemptFault(
  error: unknown,
  call: Budget,
  timeout: AbortSignal,
  operation: string,
  opId: string | null,
  checkUnreachable: boolean,
): RawAnswer {
  if (call.abortSignal?.aborted) {
    return {
      state: 'lost',
      reason: 'aborted',
      error: new AlpacaworkError('aborted', operation, 'The call was cancelled.', opId, null,
        { cause: call.abortSignal.reason }),
    };
  }
  if (timeout.aborted) {
    return {
      state: 'lost',
      reason: 'timeout',
      error: new AlpacaworkError('timeout', operation, 'The call budget ran out.', opId),
    };
  }
  if (checkUnreachable) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') {
      return {
        state: 'unreachable',
        error: new AlpacaworkError('temporary', operation, 'The server was not reached.', opId,
          { reason: 'unreachable' }, { cause: error }),
      };
    }
  }
  return {
    state: 'lost',
    reason: 'no_answer',
    error: new AlpacaworkError('temporary', operation, 'No whole answer came back.', opId,
      { reason: 'no_answer' }, { cause: error }),
  };
}

async function attempt(
  base: TransportOptions,
  request: AttemptRequest,
  call: Budget,
  operation: string,
  opId: string | null,
  capAttempt = true,
): Promise<RawAnswer> {
  if (call.abortSignal?.aborted) {
    return {
      state: 'not_sent',
      error: new AlpacaworkError('aborted', operation, 'The call was cancelled.', null, null,
        { cause: call.abortSignal.reason }),
    };
  }
  const remaining = call.deadline - Date.now();
  if (remaining <= 0) {
    return {
      state: 'not_sent',
      error: new AlpacaworkError('timeout', operation, 'The call budget ran out.', null),
    };
  }
  // Passing only the timeout signal when no caller signal exists keeps `AbortSignal.any` out of the common path.
  const timeoutMs = capAttempt ? Math.min(ATTEMPT_MS, remaining) : remaining;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = call.abortSignal ? AbortSignal.any([call.abortSignal, timeout]) : timeout;
  const init: RequestInit = { method: request.method, headers: request.headers, redirect: 'manual', signal };
  if (request.body !== undefined) init.body = request.body;
  let response: Response;
  try {
    response = await base.fetch(request.url, init);
  } catch (error) {
    return classifyAttemptFault(error, call, timeout, operation, opId, true);
  }
  if (response.status >= 300 && response.status < 400) {
    return {
      state: 'redirected',
      error: new AlpacaworkError('invalid', operation,
        'The server answered with a redirect, which is never followed.', opId,
        { reason: 'redirected', status: response.status }),
    };
  }
  let text: string;
  try { text = await response.text(); }
  catch (error) {
    return classifyAttemptFault(error, call, timeout, operation, opId, false);
  }
  if (text.length === 0) {
    return { state: 'response', status: response.status, body: undefined, empty: true };
  }
  let body: unknown;
  try { body = JSON.parse(text); }
  catch (error) {
    return {
      state: 'invalid',
      status: response.status,
      reason: 'invalid_answer',
      error: invalidAnswer(operation, opId, 'The answer was not an alpacawork answer.', error),
    };
  }
  if (!response.ok) {
    const problem = readProblem(body);
    if (problem) return { state: 'problem', status: response.status, problem };
    return {
      state: 'invalid',
      status: response.status,
      reason: 'invalid_answer',
      error: invalidAnswer(operation, opId, 'The answer was not an alpacawork answer.'),
    };
  }
  if (!isRecord(body)) {
    return {
      state: 'invalid',
      status: response.status,
      reason: 'invalid_answer',
      error: invalidAnswer(operation, opId, 'The answer was not an alpacawork answer.'),
    };
  }
  return { state: 'response', status: response.status, body, empty: false };
}

function settleRead(raw: RawAnswer, operation: string, shapeName: string): unknown {
  if (raw.state === 'response') {
    if (!hasAnswerShape(shapeName, raw.body)) {
      throw invalidAnswer(operation, null, 'The answer did not have the fields this call returns.');
    }
    return raw.body;
  }
  if (raw.state === 'problem') {
    throw problemToError(raw.problem, operation, null);
  }
  throw raw.error;
}

export async function readJson<T>(
  base: TransportOptions,
  path: string,
  query: Record<string, unknown>,
  call: Budget,
  shapeName: string,
  operation: string,
  auth: CallerAuth,
): Promise<T> {
  const headers = new Headers();
  if (auth.authorization !== null) headers.set('Authorization', auth.authorization);
  const raw = await attempt(base, { url: buildUrl(base.server, path, query), method: 'GET', headers }, call, operation, null);
  return settleRead(raw, operation, shapeName) as T;
}

async function resolveRestoreId(
  base: TransportOptions,
  call: Budget,
  operation: string,
  auth: CallerAuth,
): Promise<string> {
  if (auth.mode === 'program') return auth.restoreId;
  // /api/runtime/recovery is public metadata used by human and Run callers.
  const headers = new Headers();
  if (auth.mode === 'run') headers.set('Authorization', auth.authorization);
  const raw = await attempt(base, {
    url: buildUrl(base.server, '/api/runtime/recovery', {}), method: 'GET', headers,
  }, call, operation, null);
  if (raw.state !== 'response') {
    if (raw.state === 'problem') throw problemToError(raw.problem, operation, null);
    throw raw.error;
  }
  if (!isRecord(raw.body) || raw.body.protocol !== recoveryProtocol || typeof raw.body.restoreId !== 'string' ||
      !(raw.body.restoreId === initialRestoreId || UUID.test(raw.body.restoreId))) {
    throw invalidAnswer(operation, null, 'The recovery identity answer was not an alpacawork answer.');
  }
  return raw.body.restoreId;
}

function settleNonResponse<T>(
  raw: Exclude<RawAnswer, { state: 'response' }>,
  operation: string,
  opId: string | null,
): Settled<T> {
  if (raw.state === 'problem') {
    const error = problemToError(raw.problem, operation, opId);
    if (raw.problem.error.retry === 'check' || error.code === 'unknown_result') {
      return { kind: 'unknown', reason: raw.problem.error.code, error };
    }
    return { kind: 'refused', error };
  }
  if (raw.state === 'not_sent' || raw.state === 'unreachable' || raw.state === 'redirected') {
    return { kind: 'refused', error: raw.error };
  }
  return { kind: 'unknown', reason: raw.reason, error: raw.error };
}

function settleCommandWrite(raw: RawAnswer, operation: string, opId: string | null, shapeName: string): Settled<unknown> {
  if (raw.state === 'response') {
    if (!hasAnswerShape(shapeName, raw.body)) {
      return {
        kind: 'unknown',
        reason: 'invalid_answer',
        error: invalidAnswer(operation, opId, 'The answer did not have the fields this call returns.'),
      };
    }
    return { kind: 'done', value: raw.body };
  }
  return settleNonResponse(raw, operation, opId);
}

function settleHook(raw: RawAnswer, operation: string, _opId: string | null, shapeName: string): Settled<SendHookResult> {
  const status = raw.state === 'response' || raw.state === 'problem' || raw.state === 'invalid' ? raw.status : undefined;
  if (status === 408 || status === 429) {
    return {
      kind: 'refused',
      error: new AlpacaworkError('temporary', operation,
        'The server did not accept the request; try again shortly.', null, { reason: 'busy', status }),
    };
  }
  if (raw.state === 'response') {
    if (raw.status === automationHookStatus.disabled) {
      if (!raw.empty) {
        return {
          kind: 'unknown',
          reason: 'invalid_answer',
          error: invalidAnswer(operation, null, 'The disabled answer had a body.'),
        };
      }
      return { kind: 'disabled', value: { automationEnabled: false, result: null } };
    }
    if (raw.status === automationHookStatus.received || raw.status === automationHookStatus.duplicate) {
      if (raw.empty || !hasAnswerShape(shapeName, raw.body)) {
        return {
          kind: 'unknown',
          reason: 'invalid_answer',
          error: invalidAnswer(operation, null, 'The answer did not have the fields this call returns.'),
        };
      }
      const duplicate = (raw.body as { duplicate: unknown }).duplicate;
      if ((raw.status === automationHookStatus.received && duplicate !== false) ||
          (raw.status === automationHookStatus.duplicate && duplicate !== true)) {
        return {
          kind: 'unknown',
          reason: 'invalid_answer',
          error: invalidAnswer(operation, null, 'The hook status and duplicate field disagree.'),
        };
      }
      return { kind: 'done', value: { automationEnabled: true, result: raw.body as AutomationSignalResult } };
    }
    return {
      kind: 'unknown',
      reason: 'invalid_answer',
      error: invalidAnswer(operation, null, 'The hook answered with an unexpected status.'),
    };
  }
  return settleNonResponse(raw, operation, null);
}

export function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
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
  operation: string;
  opId: string | null;
  shapeName: string;
  settle: (raw: RawAnswer, operation: string, opId: string | null, shapeName: string) => Settled<unknown>;
}

async function writeLoop(base: TransportOptions, request: WriteRequest, call: Budget): Promise<unknown> {
  let unknown: { error: AlpacaworkError; reason: string; attempts: number } | undefined;
  const maxAttempts = transportTiming.retryDelaysMs.length + 1;
  for (let number = 0; number < maxAttempts; number++) {
    if (number > 0) {
      if (call.abortSignal?.aborted && unknown) {
        throw unconfirmedWrite(request.operation, request.opId, 'aborted', unknown.attempts, unknown.error);
      }
      const delay = transportTiming.retryDelaysMs[number - 1] ?? 0;
      if (Date.now() + delay >= call.deadline) break;
      try { await sleep(delay, call.abortSignal); }
      catch {
        if (unknown) throw unconfirmedWrite(request.operation, request.opId, 'aborted', unknown.attempts, unknown.error);
        throw new AlpacaworkError('aborted', request.operation, 'The call was cancelled.', null, null,
          { cause: call.abortSignal?.reason });
      }
    }
    const raw = await attempt(base, request, call, request.operation, request.opId);
    const settled = request.settle(raw, request.operation, request.opId, request.shapeName);
    if (settled.kind === 'done') return settled.value;
    if (settled.kind === 'disabled') {
      if (unknown) throw unconfirmedWrite(request.operation, request.opId, unknown.reason, number + 1, unknown.error);
      return settled.value;
    }
    if (settled.kind === 'refused') {
      // The refusal is the last attempt's failure; the earlier unknown attempt is why it is unconfirmed.
      if (unknown) throw unconfirmedWrite(request.operation, request.opId, unknown.reason, number + 1, settled.error);
      throw settled.error;
    }
    unknown = { error: settled.error, reason: settled.reason, attempts: number + 1 };
    if (call.abortSignal?.aborted) {
      throw unconfirmedWrite(request.operation, request.opId, 'aborted', unknown.attempts, unknown.error);
    }
  }
  const fallback = unknown ?? {
    error: new AlpacaworkError('timeout', request.operation, 'The call budget ran out.', null),
    reason: 'timeout',
    attempts: maxAttempts,
  };
  throw unconfirmedWrite(request.operation, request.opId, fallback.reason, fallback.attempts, fallback.error);
}

export async function writeCommand<T>(
  base: TransportOptions,
  path: string,
  input: Record<string, unknown>,
  call: Budget,
  opId: string,
  shapeName: string,
  operation: string,
  auth: CallerAuth,
  fieldMaxDepth: Readonly<Record<string, number | undefined>> = {},
): Promise<T> {
  const body = toJsonRecordText(input, operation, 'input', fieldMaxDepth);
  const restoreId = await resolveRestoreId(base, call, operation, auth);
  const headers = new Headers();
  headers.set('Content-Type', 'application/json');
  headers.set('X-Alpacawork-Op-Id', opId);
  headers.set(restoreHeader, restoreId);
  if (auth.authorization !== null) headers.set('Authorization', auth.authorization);
  return writeLoop(base, {
    url: buildUrl(base.server, path, {}),
    method: 'POST',
    headers,
    body,
    operation,
    opId,
    shapeName,
    settle: settleCommandWrite,
  }, call) as Promise<T>;
}

/** Routes a read or write operation through `automation/operate` when running with `ALPACAWORK_PROGRAM_TOKEN`. */
export async function operateProgram<T>(
  base: TransportOptions,
  operation: string,
  input: Record<string, unknown>,
  call: Budget,
  shapeName: string,
  auth: CallerAuth & { readonly mode: 'program' },
  options: { readonly write: boolean; readonly opId?: string; readonly timeoutMs?: number; readonly capAttempt?: boolean },
): Promise<T> {
  const wireOpId = options.write ? (options.opId ?? globalThis.crypto.randomUUID()) : globalThis.crypto.randomUUID();
  const inputText = toJsonRecordText(input, operation, 'input');
  const parts = [`"operation":${JSON.stringify(operation)}`, `"input":${inputText}`];
  if (options.timeoutMs !== undefined) parts.push(`"timeoutMs":${toJsonText(options.timeoutMs, operation, 'timeoutMs')}`);
  const body = `{${parts.join(',')}}`;
  const restoreId = await resolveRestoreId(base, call, operation, auth);
  const headers = new Headers();
  headers.set('Content-Type', 'application/json');
  headers.set('Authorization', auth.authorization);
  headers.set('X-Alpacawork-Op-Id', wireOpId);
  headers.set(restoreHeader, restoreId);
  const url = buildUrl(base.server, automationRoutes.automationOperate.path, {});
  if (options.write) {
    return writeLoop(base, {
      url, method: 'POST', headers, body, operation, opId: wireOpId, shapeName, settle: settleCommandWrite,
    }, call) as Promise<T>;
  }
  const raw = await attempt(base, { url, method: 'POST', headers, body }, call, operation, null, options.capAttempt ?? true);
  return settleRead(raw, operation, shapeName) as T;
}

export async function writeHook(
  base: TransportOptions,
  url: URL,
  key: string,
  body: string,
  call: Budget,
  shapeName: string,
): Promise<SendHookResult> {
  const headers = new Headers();
  headers.set('Content-Type', 'application/json');
  headers.set(automationHookKeyHeader, key);
  const result = await writeLoop(base, {
    url: url.href,
    method: 'POST',
    headers,
    body,
    operation: 'sendHook',
    opId: null,
    shapeName,
    settle: settleHook,
  }, call);
  return result as SendHookResult;
}
