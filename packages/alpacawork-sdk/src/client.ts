import type {
  Ai, AutomationGetInput, AutomationGetResult, AutomationListInput, AutomationListResult, AutomationRun,
  AutomationRunGetInput, AutomationRunGetResult, AutomationRunListInput, AutomationRunListResult, AutomationRunStopInput,
  AutomationRunStopResult, AutomationSignalInput, AutomationSignalResult, CoordinatorContext,
  RunGetInput, RunGetResult, SettingsGetResult, SettingsSetInput, SettingsSetResult, TaskAnswerInput, TaskAnswerResult, TaskCommentInput, TaskCommentResult,
  TaskCreateAndRequestInput as GeneratedTaskCreateAndRequestInput, TaskCreateAndRequestResult, TaskCreateInput,
  TaskCreateResult, TaskGetInput, TaskGetResult, TaskListInput, TaskListResult,
  TaskRequestInput as GeneratedTaskRequestInput, TaskRequestResult, TaskStopInput, TaskStopResult,
} from './contract.generated.ts';
import {
  automationInputRenames, automationProjections, automationResponseShapes, automationRoutes, automationSignalDepth,
} from './contract.generated.ts';
import { AlpacaworkError } from './errors.ts';
import { project } from './project.ts';
import {
  budgetForOperation, operateProgram, readJson, requireWaitBudget, resolveCallerAuth, resolveConfigTimeoutMs,
  resolveOpId, sleep, transportTiming, validateServer, writeCommand,
  type Budget, type TransportOptions,
} from './transport.ts';

/** Options for {@link AlpacaworkClient}. */
export interface AlpacaworkClientOptions {
  /**
   * Origin of the alpacawork server, for example `http://127.0.0.1:5499` or `https://work.example.ts.net`.
   * Only an origin is accepted (no path, query, fragment or credentials). A non-loopback host must use HTTPS.
   */
  server: string | URL;
  /** Budget for one method call, retries included, as a positive integer in milliseconds. Defaults to 65000. */
  timeoutMs?: number | undefined;
  /** The fetch implementation to use. Defaults to the global `fetch`. */
  fetch?: typeof globalThis.fetch | undefined;
}

/** Options for one read call. */
export interface RequestOptions {
  /** Cancels the call. */
  abortSignal?: AbortSignal | undefined;
  /** Overrides the client's `timeoutMs` for this call; a positive integer in milliseconds. */
  timeoutMs?: number | undefined;
}

/** Options for one write call. */
export interface WriteOptions extends RequestOptions {
  /**
   * Caller-supplied deduplication key (`X-Alpacawork-Op-Id`, 1 to 256 visible ASCII characters).
   * Resending the same write with the same `opId` and input returns the original result instead of writing twice.
   */
  opId?: string | undefined;
}

/**
 * AI choice for placing a task owner: `{ agent, model?, effort? }` or an ordered fallback list.
 * Inside an automation run with `ALPACAWORK_PROGRAM_TOKEN`, callers may also use a declared `config.uses.ai` name.
 */
export type TaskAiChoice = Ai | readonly Ai[];

/** Input for {@link Tasks.request}. */
export type TaskRequestInput = GeneratedTaskRequestInput;

/** Input for {@link Tasks.createAndRequest}. */
export type TaskCreateAndRequestInput = GeneratedTaskCreateAndRequestInput;

/** Options for {@link Tasks.wait} and {@link AutomationRuns.wait}. `timeoutMs` is required. */
export interface WaitOptions {
  /** Maximum time to wait in milliseconds (positive integer). */
  timeoutMs: number;
  /** Cancels waiting without stopping the task or automation run. */
  abortSignal?: AbortSignal | undefined;
}

/** Input for {@link Tasks.wait}. */
export type TaskWaitInput = TaskGetInput;

/** Result returned by {@link Tasks.wait}. */
export type TaskWaitResult = TaskGetResult;

/** Input for {@link AutomationRuns.wait}. */
export type AutomationWaitInput = AutomationRunGetInput;

/** Result returned by {@link AutomationRuns.wait}. */
export type AutomationWaitResult = { run: AutomationRun };

/** Task operations on one server. */
export interface Tasks {
  /**
   * Creates a task directly under a project without assigning an AI or requesting work.
   * Returns the created task ID and `preview: false` in a live or trial run; in an automation preview,
   * returns a simulated task ID and `preview: true` without creating the task.
   * Fails with `invalid` for malformed input, `not_found` when the project does not exist or is not visible,
   * `forbidden` when the caller cannot create a task there, and `conflict` when the project's state refuses new tasks.
   */
  create(input: TaskCreateInput, options?: WriteOptions): Promise<TaskCreateResult>;
  /**
   * Requests work on a task, placing an owner first when none is assigned.
   * `ai` selects an AI or ordered fallback list; omit it when the task already has an owner (passing it throws `invalid`).
   * `data` is a JSON value of up to 64 KiB nested at most 64 levels deep.
   * Returns the task ID, created run ID, and `preview: false` in a live or trial run; in an automation preview,
   * returns the task ID, a simulated run ID, and `preview: true` without requesting work.
   * Fails with `invalid` for malformed input or AI choice, `not_found` for a missing or out-of-scope task,
   * `forbidden` when the caller cannot request work, `conflict` when the task is not active or its conversation
   * requires review before another request, `limit` at a run or AI limit, `temporary` when no usable AI is available,
   * and `timeout`/`aborted`/`unknown_result` from transport outcomes.
   * A task awaiting review or with an open user question is reopened by the request instead of being refused.
   */
  request(input: TaskRequestInput, options?: WriteOptions): Promise<TaskRequestResult>;
  /**
   * Atomically creates a task directly under a project, places its owner, and requests work in one save.
   * If the request is refused, no task, owner, or request remains.
   * `data` is a JSON value of up to 64 KiB nested at most 64 levels deep.
   * Returns the created task ID, created run ID, and `preview: false` in a live or trial run; in an automation preview,
   * returns simulated task and run IDs and `preview: true` without saving.
   * Fails with `invalid` for malformed input, `not_found` when the project does not exist or is not visible,
   * `forbidden` when the caller cannot create there, `conflict` when the project's state refuses new tasks,
   * `limit` at a run or AI limit, `temporary` when no usable AI is available, and `timeout`/`aborted`/`unknown_result`
   * from transport outcomes.
   */
  createAndRequest(input: TaskCreateAndRequestInput, options?: WriteOptions): Promise<TaskCreateAndRequestResult>;
  /**
   * Stops a task along with its descendant tasks and active runs.
   * Returns the stopped task ID and `preview: false` in a live or trial run; in an automation preview,
   * returns the task ID and `preview: true` without stopping the task.
   * Fails with `invalid` for malformed input, `not_found` for a missing or out-of-scope task, `forbidden` when the caller
   * cannot stop it, `conflict` when the task is awaiting review or failed with `awaitReview: true` or is otherwise not
   * stoppable, and `unknown_result` when the stop is committed but publication is unconfirmed.
   */
  stop(input: TaskStopInput, options?: WriteOptions): Promise<TaskStopResult>;
  /**
   * Records a comment on a task.
   * Returns the task ID, the recorded `at` timestamp, and `preview: false` in a live or trial run; in an automation preview,
   * returns the task ID, the operation timestamp, and `preview: true` without saving the comment.
   * Fails with `invalid` for malformed input or a project target, `not_found` for a missing or out-of-scope task,
   * `forbidden` when the caller cannot comment there, `conflict` when the task state refuses the comment, and
   * `timeout`/`aborted`/`unknown_result` from transport outcomes.
   */
  comment(input: TaskCommentInput, options?: WriteOptions): Promise<TaskCommentResult>;
  /**
   * Answers an open user-addressed question. Returns the answered task ID.
   * Fails with `invalid` for malformed input, `not_found` when the question or task does not exist or is out of scope,
   * `forbidden` when the caller cannot answer it, `conflict` when the question is no longer open or the task changed,
   * and `timeout`/`aborted`/`unknown_result` from transport outcomes.
   */
  answer(input: TaskAnswerInput, options?: WriteOptions): Promise<TaskAnswerResult>;
  /**
   * Reads one task, its turn state, owner, latest owner run, completion report, open question, values, and recent records.
   * Returns `task` with the full task details.
   * Fails with `invalid` for malformed input and `not_found` when the task does not exist or is outside the caller's scope.
   */
  get(input: TaskGetInput, options?: RequestOptions): Promise<TaskGetResult>;
  /**
   * Lists active tasks newest first with cursor pagination. Without `projectId`, lists tasks across accessible projects.
   * Returns the matching `tasks` and `nextCursor` (or null when no further pages exist).
   * Fails with `invalid` for malformed input such as an empty `state` array or bad cursor, `not_found` when `projectId`
   * does not exist, and `forbidden` when the caller cannot read the requested project.
   */
  list(input?: TaskListInput, options?: RequestOptions): Promise<TaskListResult>;
  /**
   * Waits until `task.waitingFor` is no longer `'ai'` and returns the task details; returns immediately when already
   * not waiting on AI or for a preview task. `options.timeoutMs` is required and caps the wait.
   * Fails with `invalid` for malformed input or options, `not_found` for a missing or out-of-scope task, `timeout` when
   * the wait budget expires, or `aborted` when `options.abortSignal` is aborted. Transient read failures are retried
   * until the timeout.
   */
  wait(input: TaskWaitInput, options: WaitOptions): Promise<TaskWaitResult>;
}

/** AI run operations on one server. */
export interface Runs {
  /**
   * Reads one AI run and its final reply, following joined and superseded runs while keeping the requested ID and
   * reporting `actualRunId`. Returns `run`, including reply and reply availability.
   * Fails with `invalid` for malformed input and `not_found` when the run does not exist or is outside the caller's scope.
   */
  get(input: RunGetInput, options?: RequestOptions): Promise<RunGetResult>;
}

/** The automations of one server. */
export interface Automations {
  /**
   * Lists automations, optionally in one project. Returns automation entries with latest/live version summaries.
   * Fails with `invalid` for malformed input and `forbidden` when the requested project is outside the caller's access.
   */
  list(input?: AutomationListInput, options?: RequestOptions): Promise<AutomationListResult>;
  /**
   * Reads one automation with its latest and enabled versions and latest run.
   * Fails with `invalid` for malformed input and `not_found` when the automation does not exist or is outside the caller's scope.
   */
  get(input: AutomationGetInput, options?: RequestOptions): Promise<AutomationGetResult>;
  /**
   * Sends a signal to an enabled automation whose trigger event is `signal`.
   * `key` is an optional retry key (1 to 512 characters); when omitted, the request `opId` is used for deduplication.
   * When the first call had an explicit `key`, resending with the same `key` and `data` while its receipt record
   * remains does not run the automation twice; it returns `duplicate: true`. Returns the automation and receipt
   * (status `accepted`, `coalesced`, or `skipped`, plus a reason code when skipped). The receipt keeps the run number
   * first returned even if that run is later folded into an earlier skipped run.
   * Fails with `invalid` for malformed input, signal `data` over 64 KiB or deeper than the contract nesting limit, or a bad `key`; `not_found`
   * for a missing or out-of-scope automation; `conflict` when the automation is not enabled or is not a `signal`
   * automation, or when the key was used with different data; `forbidden` when the caller cannot signal it; and
   * `limit`/`temporary`/`timeout`/`aborted`/`unknown_result` from limits or transport outcomes.
   */
  signal(input: AutomationSignalInput, options?: WriteOptions): Promise<AutomationSignalResult>;
  /** Run operations for automations on this server. */
  readonly runs: AutomationRuns;
}

/** The runs of automations. */
export interface AutomationRuns {
  /**
   * Lists automation runs newest first with optional filters and cursor pagination.
   * Returns matching run summaries and `nextCursor` (or null when no further pages exist).
   * Fails with `invalid` for malformed input or an invalid cursor, `not_found` when the automation does not exist
   * or is outside the caller's scope, and `forbidden` when the project is outside access.
   */
  list(input?: AutomationRunListInput, options?: RequestOptions): Promise<AutomationRunListResult>;
  /**
   * Reads one automation run and its retained event. A folded skipped run number resolves to the run it was folded
   * into (same day and same skip reason), so the returned `run.number` can differ from the requested number.
   * Returns `run` (including `run.event`, the compact event reference) and top-level `event` with the retained full event
   * data when available, or null when it was not retained.
   * Fails with `invalid` for malformed input and `not_found` when the run or its automation does not exist or is outside scope.
   */
  get(input: AutomationRunGetInput, options?: RequestOptions): Promise<AutomationRunGetResult>;
  /**
   * Waits until the automation run is no longer `waiting` or `running` and returns `{ run }`; returns immediately when
   * the run has already finished. A folded skipped run number resolves to the run it was folded into, so the returned
   * `run.number` can differ from the requested number. `options.timeoutMs` is required and caps the wait.
   * Fails with `invalid` for malformed input or options, `not_found` when the automation or run does not exist or is
   * out of scope, `timeout` when the wait budget expires, or `aborted` when `options.abortSignal` is aborted.
   * Transient read failures are retried until the timeout.
   */
  wait(input: AutomationWaitInput, options: WaitOptions): Promise<AutomationWaitResult>;
  /**
   * Stops a waiting or running automation run. `expectedRunVersion` is the `version` of the run you read; a run that
   * changed since is refused with `conflict`.
   * Returns `{ automation: { id, project }, run }`; `run` is the run after the request, which may still be stopping if it
   * was running, or skipped/stopped when it had not started or was settled.
   * Fails with `invalid` for malformed input, `not_found` when the automation or run does not exist or is out of scope,
   * `conflict` when the run finished or changed since `expectedRunVersion`, `forbidden` when the caller cannot stop it,
   * and `timeout`/`aborted`/`unknown_result` from transport outcomes.
   */
  stop(input: AutomationRunStopInput, options?: WriteOptions): Promise<AutomationRunStopResult>;
}

/** The coordinator context of one server. */
export interface Coordinator {
  /**
   * Reads the open coordinator conversation's memo and subsequent user messages (up to 8 messages and 8 KiB).
   * There is no input object: `options` is the first argument. Returns `{ memo, messages, truncated }`, with
   * `memo: null` and `messages: []` when no conversation is open.
   * Fails with `invalid` for malformed options and `forbidden` when the caller has no coordinator read access.
   */
  getContext(options?: RequestOptions): Promise<CoordinatorContext>;
}

/** The user's settings an automation can read and change. */
export interface Settings {
  /**
   * Reads the user's time zone and display language, as chosen in the settings.
   * There is no input object: `options` is the first argument.
   * Fails with `invalid` for malformed options and `forbidden` when the caller has no read access.
   */
  get(options?: RequestOptions): Promise<SettingsGetResult>;
  /**
   * Changes the given settings, leaves the others as they are, and returns both as saved.
   * Automations that name no `timezone` in their config follow the new time zone from then on.
   * Fails with `invalid` for an unknown setting or value and `forbidden` when the caller cannot change settings.
   */
  set(input: SettingsSetInput, options?: WriteOptions): Promise<SettingsSetResult>;
}

const DEFAULT_TIMEOUT_MS = 65_000;

function requireInputObject(input: unknown, operation: string): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new AlpacaworkError('invalid', operation, 'input must be an object.');
  }
  return input as Record<string, unknown>;
}

function optionalInputObject(input: unknown, operation: string): Record<string, unknown> {
  if (input === undefined) return {};
  return requireInputObject(input, operation);
}

function mapWireInput(
  renames: Readonly<Record<string, string>>,
  raw: Record<string, unknown>,
  operation: string,
): Record<string, unknown> {
  const renamedServerKeys = new Set(Object.values(renames));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (!Object.hasOwn(renames, key) && renamedServerKeys.has(key)) {
      throw new AlpacaworkError('invalid', operation, `Unknown input field "${key}".`);
    }
    out[Object.hasOwn(renames, key) ? renames[key]! : key] = value;
  }
  return out;
}

function validateTaskAiForAuth(ai: unknown, mode: 'program' | 'run' | 'human', operation: string): void {
  if (ai === undefined) return;
  const isStringChoice = typeof ai === 'string' || (Array.isArray(ai) && ai.length > 0 && ai.every(item => typeof item === 'string'));
  if (mode === 'program') {
    if (!isStringChoice) {
      throw new AlpacaworkError(
        'invalid',
        operation,
        'In automation runs, ai must be a declared AI name (string or string[]) from config.uses.ai, not an { agent } object.',
      );
    }
    return;
  }
  if (typeof ai === 'string' || (Array.isArray(ai) && ai.some(item => typeof item === 'string'))) {
    throw new AlpacaworkError(
      'invalid',
      operation,
      'Outside automation runs, ai must be an { agent, model?, effort? } object or array of objects, not an automation AI name.',
    );
  }
}

type SharedWriteRoute = 'taskCreate' | 'taskRequest' | 'taskCreateAndRequest' | 'taskStop' | 'taskComment' | 'settingsSet';
type SharedReadRoute = 'taskGet' | 'taskList' | 'runGetById' | 'coordinatorGetContext' | 'settingsGet';

async function callSharedWrite<T>(
  base: TransportOptions,
  operation: string,
  route: SharedWriteRoute,
  input: unknown,
  options: WriteOptions | undefined,
  checkAi = false,
): Promise<T> {
  const body = { ...requireInputObject(input, operation) };
  const call = budgetForOperation(base, operation, options);
  const opId = resolveOpId(options, operation);
  const auth = resolveCallerAuth(operation);
  if (checkAi) validateTaskAiForAuth(body.ai, auth.mode, operation);
  const shape = automationResponseShapes[route];
  if (auth.mode === 'program') {
    return operateProgram<T>(base, operation, body, call, shape, auth, { write: true, opId });
  }
  return writeCommand<T>(base, automationRoutes[route].path, body, call, opId, shape, operation, auth);
}

async function waitUntil<T>(
  operation: string,
  call: Budget,
  timeoutMessage: string,
  read: (remainingMs: number) => Promise<T>,
  settled: (value: T) => boolean,
  retryAttemptTimeouts: boolean,
): Promise<T> {
  if (call.abortSignal?.aborted) {
    throw new AlpacaworkError('aborted', operation, 'The call was cancelled.', null, null,
      { cause: call.abortSignal.reason });
  }
  let poll = 0;
  let lastTransient: AlpacaworkError | undefined;
  for (;;) {
    try {
      const value = await read(Math.max(1, call.deadline - Date.now()));
      if (settled(value)) return value;
      lastTransient = undefined;
    } catch (error) {
      const retryable = error instanceof AlpacaworkError && (
        error.code === 'temporary' ||
        (retryAttemptTimeouts && error.code === 'timeout' && Date.now() < call.deadline)
      );
      if (!retryable) {
        throw error;
      }
      lastTransient = error;
    }
    const remaining = call.deadline - Date.now();
    if (remaining <= 0) {
      throw new AlpacaworkError('timeout', operation, timeoutMessage, null, null,
        lastTransient ? { cause: lastTransient } : undefined);
    }
    const step = transportTiming.waitPollMs[Math.min(poll, transportTiming.waitPollMs.length - 1)] ?? 1000;
    poll++;
    try { await sleep(Math.min(step, remaining), call.abortSignal); }
    catch {
      throw new AlpacaworkError('aborted', operation, 'The call was cancelled.', null, null,
        { cause: call.abortSignal?.reason });
    }
    if (Date.now() >= call.deadline) {
      throw new AlpacaworkError('timeout', operation, timeoutMessage, null, null,
        lastTransient ? { cause: lastTransient } : undefined);
    }
  }
}

async function callSharedRead<T>(
  base: TransportOptions,
  operation: string,
  route: SharedReadRoute,
  query: Record<string, unknown>,
  options: RequestOptions | undefined,
): Promise<T> {
  const call = budgetForOperation(base, operation, options);
  const auth = resolveCallerAuth(operation);
  const shape = automationResponseShapes[route];
  if (auth.mode === 'program') {
    return operateProgram<T>(base, operation, query, call, shape, auth, { write: false });
  }
  return readJson<T>(base, automationRoutes[route].path, query, call, shape, operation, auth);
}

class TasksClient implements Tasks {
  readonly #base: TransportOptions;
  constructor(base: TransportOptions) { this.#base = base; }

  create(input: TaskCreateInput, options?: WriteOptions): Promise<TaskCreateResult> {
    return callSharedWrite(this.#base, 'tasks.create', 'taskCreate', input, options);
  }

  request(input: TaskRequestInput, options?: WriteOptions): Promise<TaskRequestResult> {
    return callSharedWrite(this.#base, 'tasks.request', 'taskRequest', input, options, true);
  }

  createAndRequest(input: TaskCreateAndRequestInput, options?: WriteOptions): Promise<TaskCreateAndRequestResult> {
    return callSharedWrite(this.#base, 'tasks.createAndRequest', 'taskCreateAndRequest', input, options, true);
  }

  stop(input: TaskStopInput, options?: WriteOptions): Promise<TaskStopResult> {
    return callSharedWrite(this.#base, 'tasks.stop', 'taskStop', input, options);
  }

  comment(input: TaskCommentInput, options?: WriteOptions): Promise<TaskCommentResult> {
    return callSharedWrite(this.#base, 'tasks.comment', 'taskComment', input, options);
  }

  async answer(input: TaskAnswerInput, options?: WriteOptions): Promise<TaskAnswerResult> {
    const operation = 'tasks.answer';
    const body = { ...requireInputObject(input, operation) };
    const call = budgetForOperation(this.#base, operation, options);
    const opId = resolveOpId(options, operation);
    const auth = resolveCallerAuth(operation);
    return writeCommand<TaskAnswerResult>(this.#base, automationRoutes.taskAnswer.path, body, call, opId,
      automationResponseShapes.taskAnswer, operation, auth);
  }

  async get(input: TaskGetInput, options?: RequestOptions): Promise<TaskGetResult> {
    const operation = 'tasks.get';
    return callSharedRead(this.#base, operation, 'taskGet', { ...requireInputObject(input, operation) }, options);
  }

  async list(input?: TaskListInput, options?: RequestOptions): Promise<TaskListResult> {
    const operation = 'tasks.list';
    const query = { ...optionalInputObject(input, operation) };
    if (Array.isArray(query.state) && query.state.length === 0) {
      throw new AlpacaworkError('invalid', operation, 'state must contain at least one task state.');
    }
    return callSharedRead(this.#base, operation, 'taskList', query, options);
  }

  async wait(input: TaskWaitInput, options: WaitOptions): Promise<TaskWaitResult> {
    const operation = 'tasks.wait';
    const payload = { ...requireInputObject(input, operation) };
    const call = requireWaitBudget(operation, options);
    const auth = resolveCallerAuth(operation);
    return waitUntil<TaskWaitResult>(operation, call, 'Timed out waiting for the task.', remaining => {
      if (auth.mode === 'program') {
        return operateProgram<TaskWaitResult>(this.#base, operation, payload, call,
          automationResponseShapes.taskGet, auth, { write: false, timeoutMs: remaining, capAttempt: false });
      }
      return readJson<TaskWaitResult>(this.#base, automationRoutes.taskGet.path, payload, call,
        automationResponseShapes.taskGet, operation, auth);
    }, result => result.task.waitingFor !== 'ai', auth.mode !== 'program');
  }
}

class RunsClient implements Runs {
  readonly #base: TransportOptions;
  constructor(base: TransportOptions) { this.#base = base; }

  async get(input: RunGetInput, options?: RequestOptions): Promise<RunGetResult> {
    const operation = 'runs.get';
    return callSharedRead(this.#base, operation, 'runGetById', { ...requireInputObject(input, operation) }, options);
  }
}

class CoordinatorClient implements Coordinator {
  readonly #base: TransportOptions;
  constructor(base: TransportOptions) { this.#base = base; }

  getContext(options?: RequestOptions): Promise<CoordinatorContext> {
    return callSharedRead(this.#base, 'coordinator.getContext', 'coordinatorGetContext', {}, options);
  }
}

class SettingsClient implements Settings {
  readonly #base: TransportOptions;
  constructor(base: TransportOptions) { this.#base = base; }

  get(options?: RequestOptions): Promise<SettingsGetResult> {
    return callSharedRead(this.#base, 'settings.get', 'settingsGet', {}, options);
  }

  async set(input: SettingsSetInput, options?: WriteOptions): Promise<SettingsSetResult> {
    return callSharedWrite(this.#base, 'settings.set', 'settingsSet', input, options);
  }
}

class AutomationRunsClient implements AutomationRuns {
  readonly #base: TransportOptions;
  constructor(base: TransportOptions) { this.#base = base; }

  async list(input?: AutomationRunListInput, options?: RequestOptions): Promise<AutomationRunListResult> {
    const operation = 'automations.runs.list';
    const raw = optionalInputObject(input, operation);
    const call = budgetForOperation(this.#base, operation, options);
    const auth = resolveCallerAuth(operation);
    const query = mapWireInput(automationInputRenames.runList, raw, operation);
    return readJson<AutomationRunListResult>(this.#base, automationRoutes.runList.path, query, call,
      automationResponseShapes.runList, operation, auth);
  }

  async get(input: AutomationRunGetInput, options?: RequestOptions): Promise<AutomationRunGetResult> {
    const operation = 'automations.runs.get';
    const raw = requireInputObject(input, operation);
    const call = budgetForOperation(this.#base, operation, options);
    const auth = resolveCallerAuth(operation);
    const query = mapWireInput(automationInputRenames.runGet, raw, operation);
    return readJson<AutomationRunGetResult>(this.#base, automationRoutes.runGet.path, query, call,
      automationResponseShapes.runGet, operation, auth);
  }

  async wait(input: AutomationWaitInput, options: WaitOptions): Promise<AutomationWaitResult> {
    const operation = 'automations.runs.wait';
    const raw = requireInputObject(input, operation);
    const call = requireWaitBudget(operation, options);
    const auth = resolveCallerAuth(operation);
    const query = mapWireInput(automationInputRenames.runGet, raw, operation);
    const result = await waitUntil<AutomationRunGetResult>(operation, call,
      'Timed out waiting for the automation run.', () => readJson<AutomationRunGetResult>(this.#base,
        automationRoutes.runGet.path, query, call, automationResponseShapes.runGet, operation, auth),
      value => value.run.state !== 'waiting' && value.run.state !== 'running', auth.mode !== 'program');
    return { run: result.run };
  }

  async stop(input: AutomationRunStopInput, options?: WriteOptions): Promise<AutomationRunStopResult> {
    const operation = 'automations.runs.stop';
    const raw = requireInputObject(input, operation);
    const call = budgetForOperation(this.#base, operation, options);
    const opId = resolveOpId(options, operation);
    const auth = resolveCallerAuth(operation);
    const body = mapWireInput(automationInputRenames.runStop, raw, operation);
    return writeCommand<AutomationRunStopResult>(this.#base, automationRoutes.runStop.path, body, call, opId,
      automationResponseShapes.runStop, operation, auth);
  }
}

class AutomationsClient implements Automations {
  readonly #base: TransportOptions;
  readonly runs: AutomationRuns;
  constructor(base: TransportOptions) {
    this.#base = base;
    this.runs = new AutomationRunsClient(base);
  }

  async list(input?: AutomationListInput, options?: RequestOptions): Promise<AutomationListResult> {
    const operation = 'automations.list';
    const raw = optionalInputObject(input, operation);
    const call = budgetForOperation(this.#base, operation, options);
    const auth = resolveCallerAuth(operation);
    const query = mapWireInput(automationInputRenames.list, raw, operation);
    const body = await readJson<unknown>(this.#base, automationRoutes.list.path, query, call,
      automationResponseShapes.list, operation, auth);
    return project<AutomationListResult>(automationProjections.list, body, operation);
  }

  async get(input: AutomationGetInput, options?: RequestOptions): Promise<AutomationGetResult> {
    const operation = 'automations.get';
    const raw = requireInputObject(input, operation);
    const call = budgetForOperation(this.#base, operation, options);
    const auth = resolveCallerAuth(operation);
    const query = mapWireInput(automationInputRenames.get, raw, operation);
    const body = await readJson<unknown>(this.#base, automationRoutes.get.path, query, call,
      automationResponseShapes.get, operation, auth);
    return project<AutomationGetResult>(automationProjections.get, body, operation);
  }

  async signal(input: AutomationSignalInput, options?: WriteOptions): Promise<AutomationSignalResult> {
    const operation = 'automations.signal';
    const raw = requireInputObject(input, operation);
    const call = budgetForOperation(this.#base, operation, options);
    const opId = resolveOpId(options, operation);
    const auth = resolveCallerAuth(operation);
    const body = mapWireInput(automationInputRenames.signal, raw, operation);
    return writeCommand<AutomationSignalResult>(this.#base, automationRoutes.signal.path, body, call, opId,
      automationResponseShapes.signal, operation, auth, { data: automationSignalDepth });
  }
}

/**
 * A client for one alpacawork server.
 * When `ALPACAWORK_PROGRAM_TOKEN` or `ALPACAWORK_RUN` + `ALPACAWORK_RUN_TOKEN` is set in the environment,
 * the client sends that alpacawork credential and acts with its narrower authority; otherwise it acts as the user.
 */
export class AlpacaworkClient {
  /** The validated server origin, for example `https://work.example.ts.net`. */
  readonly server: string;
  /** Task operations on this server. */
  readonly tasks: Tasks;
  /** AI run read operations on this server. */
  readonly runs: Runs;
  /** Automation operations on this server. */
  readonly automations: Automations;
  /** Coordinator context operations on this server. */
  readonly coordinator: Coordinator;
  /** The user's settings on this server. */
  readonly settings: Settings;
  readonly #base: TransportOptions;

  /**
   * Creates a client for one server. Validates the server origin, timeout, and fetch implementation without making a network request.
   * Throws `TypeError` for an invalid server URL, non-positive timeout, or a `fetch` option that is not a function.
   */
  constructor(options: AlpacaworkClientOptions) {
    if (typeof options !== 'object' || options === null) {
      throw new TypeError('AlpacaworkClient options must be an object.');
    }
    this.server = validateServer(options.server);
    if (options.fetch !== undefined && typeof options.fetch !== 'function') {
      throw new TypeError('fetch must be a function.');
    }
    this.#base = {
      server: this.server,
      fetch: options.fetch ?? globalThis.fetch,
      timeoutMs: resolveConfigTimeoutMs(options.timeoutMs, DEFAULT_TIMEOUT_MS),
    };
    this.tasks = new TasksClient(this.#base);
    this.runs = new RunsClient(this.#base);
    this.automations = new AutomationsClient(this.#base);
    this.coordinator = new CoordinatorClient(this.#base);
    this.settings = new SettingsClient(this.#base);
  }
}
