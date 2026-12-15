import type {
  Ai, AutomationGetInput, AutomationGetResult, AutomationListInput, AutomationListResult,
  AutomationRunGetInput, AutomationRunGetResult, AutomationRunListInput, AutomationRunListResult, AutomationRunStopInput,
  AutomationRunStopResult, AutomationSignalInput, AutomationSignalResult, CoordinatorContext,
  RunGetInput, RunGetResult, TaskAnswerInput, TaskAnswerResult, TaskCommentInput, TaskCommentResult,
  TaskCreateAndRequestInput as GeneratedTaskCreateAndRequestInput, TaskCreateAndRequestResult, TaskCreateInput,
  TaskCreateResult, TaskGetInput, TaskGetResult, TaskListInput, TaskListResult,
  TaskRequestInput as GeneratedTaskRequestInput, TaskRequestResult, TaskStopInput, TaskStopResult,
} from './contract.generated.ts';
import {
  automationInputRenames, automationProjections, automationResponseShapes, automationRoutes,
} from './contract.generated.ts';
import { AlpacaworkError } from './errors.ts';
import { project } from './project.ts';
import {
  budgetForOperation, operateProgram, readJson, requireWaitBudget, resolveCallerAuth, resolveConfigTimeoutMs,
  resolveOpId, sleep, transportTiming, validateServer, writeCommand,
  type TransportOptions,
} from './transport.ts';

/** Options for {@link AlpacaworkClient}. */
export interface AlpacaworkClientOptions {
  /**
   * Origin of the alpacawork server, for example `http://127.0.0.1:5499` or `https://work.example.ts.net`.
   * Only an origin is accepted (no path, query, fragment or credentials). A non-loopback host must use HTTPS.
   */
  server: string | URL;
  /** Budget for one method call, retries included, as a positive integer in milliseconds. Defaults to 65000. */
  timeoutMs?: number;
  /** The fetch implementation to use. Defaults to the global `fetch`. */
  fetch?: typeof globalThis.fetch;
}

/** Options for one read call. */
export interface RequestOptions {
  /** Cancels the call. */
  abortSignal?: AbortSignal;
  /** Overrides the client's `timeoutMs` for this call; a positive integer in milliseconds. */
  timeoutMs?: number;
}

/** Options for one write call. */
export interface WriteOptions extends RequestOptions {
  /**
   * Caller-supplied deduplication key (`X-Alpacawork-Op-Id`, 1 to 256 visible ASCII characters).
   * Resending the same write with the same `opId` and input returns the original result instead of writing twice.
   */
  opId?: string;
}

/**
 * AI choice for placing a task owner: `{ agent, model?, effort? }` (or fallback list) outside automations,
 * or a declared `config.uses.ai` name (or fallback list) when called with `ALPACAWORK_PROGRAM_TOKEN`.
 */
export type TaskAiChoice = Ai | Ai[] | string | string[];

/** Input for {@link Tasks.request}. */
export type TaskRequestInput = Omit<GeneratedTaskRequestInput, 'ai'> & {
  ai?: TaskAiChoice;
};

/** Input for {@link Tasks.createAndRequest}. */
export type TaskCreateAndRequestInput = Omit<GeneratedTaskCreateAndRequestInput, 'ai'> & {
  ai?: TaskAiChoice;
};

/** Options for {@link Tasks.wait}. `timeoutMs` is required. */
export interface WaitOptions {
  /** Maximum time to wait in milliseconds (positive integer). */
  timeoutMs: number;
  /** Cancels waiting without stopping the task's AI run. */
  abortSignal?: AbortSignal;
}

/** Input for {@link Tasks.wait}. */
export type TaskWaitInput = TaskGetInput;

/** Result returned by {@link Tasks.wait}. */
export type TaskWaitResult = TaskGetResult;

/** Task operations on one server. */
export interface Tasks {
  /** Creates a task without assigning an AI or requesting work. */
  create(input: TaskCreateInput, options?: WriteOptions): Promise<TaskCreateResult>;
  /** Requests work on a task, placing an owner first if none is assigned. */
  request(input: TaskRequestInput, options?: WriteOptions): Promise<TaskRequestResult>;
  /** Atomically creates a task, places its owner, and requests work in one save. */
  createAndRequest(input: TaskCreateAndRequestInput, options?: WriteOptions): Promise<TaskCreateAndRequestResult>;
  /** Stops a task along with its descendant tasks and active runs. */
  stop(input: TaskStopInput, options?: WriteOptions): Promise<TaskStopResult>;
  /** Records a comment on a task. */
  comment(input: TaskCommentInput, options?: WriteOptions): Promise<TaskCommentResult>;
  /** Answers an open question addressed to the user. */
  answer(input: TaskAnswerInput, options?: WriteOptions): Promise<TaskAnswerResult>;
  /** Reads one task, its turn state, owner, latest owner run, completion report, open question, values, and recent records. */
  get(input: TaskGetInput, options?: RequestOptions): Promise<TaskGetResult>;
  /** Lists active tasks newest first with cursor pagination. */
  list(input?: TaskListInput, options?: RequestOptions): Promise<TaskListResult>;
  /** Waits until `task.waitingFor` is no longer `'ai'` and returns the task details. */
  wait(input: TaskWaitInput, options: WaitOptions): Promise<TaskWaitResult>;
}

/** AI run operations on one server. */
export interface Runs {
  /** Reads one AI run and its final reply, following joined and superseded runs. */
  get(input: RunGetInput, options?: RequestOptions): Promise<RunGetResult>;
}

/** The automations of one server. */
export interface Automations {
  /** Lists automations, optionally in one project. Same as `alpacawork automation list`. */
  list(input?: AutomationListInput, options?: RequestOptions): Promise<AutomationListResult>;
  /** Reads one automation. Same as `alpacawork automation get`. */
  get(input: AutomationGetInput, options?: RequestOptions): Promise<AutomationGetResult>;
  /**
   * Sends a signal to an enabled automation whose trigger is `signal`. Same as `alpacawork automation signal`.
   * When the first call had an explicit `key`, resending with the same `key` and `data` while its receipt record
   * remains does not run the automation twice; it returns `duplicate: true`.
   */
  signal(input: AutomationSignalInput, options?: WriteOptions): Promise<AutomationSignalResult>;
  readonly runs: AutomationRuns;
}

/** The runs of automations. */
export interface AutomationRuns {
  /** Lists runs, newest first. Same as `alpacawork automation run list`. */
  list(input?: AutomationRunListInput, options?: RequestOptions): Promise<AutomationRunListResult>;
  /** Reads one run and its retained event. Same as `alpacawork automation run get`. */
  get(input: AutomationRunGetInput, options?: RequestOptions): Promise<AutomationRunGetResult>;
  /**
   * Stops a run that is waiting or running. Same as `alpacawork automation run stop`.
   * `expectedRunVersion` is the `version` of the run you read; a run that changed since is refused (`conflict`).
   */
  stop(input: AutomationRunStopInput, options?: WriteOptions): Promise<AutomationRunStopResult>;
}

/** The coordinator context of one server. */
export interface Coordinator {
  /** Reads the open coordinator conversation's memo and subsequent user messages (up to 8 messages and 8 KiB). */
  getContext(options?: RequestOptions): Promise<CoordinatorContext>;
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

function validateTaskAiForAuth(ai: unknown, mode: 'program' | 'run' | 'human', operation: string, opId: string): void {
  if (ai === undefined) return;
  const isStringChoice = typeof ai === 'string' || (Array.isArray(ai) && ai.length > 0 && ai.every(item => typeof item === 'string'));
  if (mode === 'program') {
    if (!isStringChoice) {
      throw new AlpacaworkError(
        'invalid',
        operation,
        'In automation runs, ai must be a declared AI name (string or string[]) from config.uses.ai, not an { agent } object.',
        opId,
      );
    }
    return;
  }
  if (typeof ai === 'string' || (Array.isArray(ai) && ai.some(item => typeof item === 'string'))) {
    throw new AlpacaworkError(
      'invalid',
      operation,
      'Outside automation runs, ai must be an { agent, model?, effort? } object or array of objects, not an automation AI name.',
      opId,
    );
  }
}

class TasksClient implements Tasks {
  readonly #base: TransportOptions;
  constructor(base: TransportOptions) { this.#base = base; }

  async create(input: TaskCreateInput, options?: WriteOptions): Promise<TaskCreateResult> {
    const operation = 'tasks.create';
    const body = { ...requireInputObject(input, operation) };
    const call = budgetForOperation(this.#base, operation, options);
    const opId = resolveOpId(options, operation);
    const auth = resolveCallerAuth(operation, opId);
    if (auth.mode === 'program') {
      return operateProgram<TaskCreateResult>(this.#base, operation, body, call,
        automationResponseShapes.taskCreate, auth, { write: true, opId });
    }
    return writeCommand<TaskCreateResult>(this.#base, automationRoutes.taskCreate.path, body, call, opId,
      automationResponseShapes.taskCreate, operation, auth);
  }

  async request(input: TaskRequestInput, options?: WriteOptions): Promise<TaskRequestResult> {
    const operation = 'tasks.request';
    const body = { ...requireInputObject(input, operation) };
    const call = budgetForOperation(this.#base, operation, options);
    const opId = resolveOpId(options, operation);
    const auth = resolveCallerAuth(operation, opId);
    validateTaskAiForAuth(body.ai, auth.mode, operation, opId);
    if (auth.mode === 'program') {
      return operateProgram<TaskRequestResult>(this.#base, operation, body, call,
        automationResponseShapes.taskRequest, auth, { write: true, opId });
    }
    return writeCommand<TaskRequestResult>(this.#base, automationRoutes.taskRequest.path, body, call, opId,
      automationResponseShapes.taskRequest, operation, auth);
  }

  async createAndRequest(input: TaskCreateAndRequestInput, options?: WriteOptions): Promise<TaskCreateAndRequestResult> {
    const operation = 'tasks.createAndRequest';
    const body = { ...requireInputObject(input, operation) };
    const call = budgetForOperation(this.#base, operation, options);
    const opId = resolveOpId(options, operation);
    const auth = resolveCallerAuth(operation, opId);
    validateTaskAiForAuth(body.ai, auth.mode, operation, opId);
    if (auth.mode === 'program') {
      return operateProgram<TaskCreateAndRequestResult>(this.#base, operation, body, call,
        automationResponseShapes.taskCreateAndRequest, auth, { write: true, opId });
    }
    return writeCommand<TaskCreateAndRequestResult>(this.#base, automationRoutes.taskCreateAndRequest.path, body, call,
      opId, automationResponseShapes.taskCreateAndRequest, operation, auth);
  }

  async stop(input: TaskStopInput, options?: WriteOptions): Promise<TaskStopResult> {
    const operation = 'tasks.stop';
    const body = { ...requireInputObject(input, operation) };
    const call = budgetForOperation(this.#base, operation, options);
    const opId = resolveOpId(options, operation);
    const auth = resolveCallerAuth(operation, opId);
    if (auth.mode === 'program') {
      return operateProgram<TaskStopResult>(this.#base, operation, body, call,
        automationResponseShapes.taskStop, auth, { write: true, opId });
    }
    return writeCommand<TaskStopResult>(this.#base, automationRoutes.taskStop.path, body, call, opId,
      automationResponseShapes.taskStop, operation, auth);
  }

  async comment(input: TaskCommentInput, options?: WriteOptions): Promise<TaskCommentResult> {
    const operation = 'tasks.comment';
    const body = { ...requireInputObject(input, operation) };
    const call = budgetForOperation(this.#base, operation, options);
    const opId = resolveOpId(options, operation);
    const auth = resolveCallerAuth(operation, opId);
    if (auth.mode === 'program') {
      return operateProgram<TaskCommentResult>(this.#base, operation, body, call,
        automationResponseShapes.taskComment, auth, { write: true, opId });
    }
    return writeCommand<TaskCommentResult>(this.#base, automationRoutes.taskComment.path, body, call, opId,
      automationResponseShapes.taskComment, operation, auth);
  }

  async answer(input: TaskAnswerInput, options?: WriteOptions): Promise<TaskAnswerResult> {
    const operation = 'tasks.answer';
    const body = { ...requireInputObject(input, operation) };
    const call = budgetForOperation(this.#base, operation, options);
    const opId = resolveOpId(options, operation);
    const auth = resolveCallerAuth(operation, opId);
    return writeCommand<TaskAnswerResult>(this.#base, automationRoutes.taskAnswer.path, body, call, opId,
      automationResponseShapes.taskAnswer, operation, auth);
  }

  async get(input: TaskGetInput, options?: RequestOptions): Promise<TaskGetResult> {
    const operation = 'tasks.get';
    const query = { ...requireInputObject(input, operation) };
    const call = budgetForOperation(this.#base, operation, options);
    const auth = resolveCallerAuth(operation);
    if (auth.mode === 'program') {
      return operateProgram<TaskGetResult>(this.#base, operation, query, call,
        automationResponseShapes.taskGet, auth, { write: false });
    }
    return readJson<TaskGetResult>(this.#base, automationRoutes.taskGet.path, query, call,
      automationResponseShapes.taskGet, operation, auth);
  }

  async list(input?: TaskListInput, options?: RequestOptions): Promise<TaskListResult> {
    const operation = 'tasks.list';
    const query = { ...optionalInputObject(input, operation) };
    if (Array.isArray(query.state) && query.state.length === 0) {
      throw new AlpacaworkError('invalid', operation, 'state must contain at least one task state.');
    }
    const call = budgetForOperation(this.#base, operation, options);
    const auth = resolveCallerAuth(operation);
    if (auth.mode === 'program') {
      return operateProgram<TaskListResult>(this.#base, operation, query, call,
        automationResponseShapes.taskList, auth, { write: false });
    }
    return readJson<TaskListResult>(this.#base, automationRoutes.taskList.path, query, call,
      automationResponseShapes.taskList, operation, auth);
  }

  async wait(input: TaskWaitInput, options: WaitOptions): Promise<TaskWaitResult> {
    const operation = 'tasks.wait';
    const payload = { ...requireInputObject(input, operation) };
    const call = requireWaitBudget(operation, options);
    const auth = resolveCallerAuth(operation);
    if (call.abortSignal?.aborted) {
      throw new AlpacaworkError('aborted', operation, 'The call was cancelled.', null, null,
        { cause: call.abortSignal.reason });
    }
    let poll = 0;
    let lastTransient: AlpacaworkError | undefined;
    for (;;) {
      try {
        if (auth.mode === 'program') {
          const remaining = Math.max(1, call.deadline - Date.now());
          return await operateProgram<TaskWaitResult>(this.#base, operation, payload, call,
            automationResponseShapes.taskGet, auth, { write: false, timeoutMs: remaining, capAttempt: false });
        }
        const result = await readJson<TaskWaitResult>(this.#base, automationRoutes.taskGet.path, payload, call,
          automationResponseShapes.taskGet, operation, auth);
        if (result.task.waitingFor !== 'ai') return result;
        lastTransient = undefined;
      } catch (error) {
        if (!(error instanceof AlpacaworkError) ||
            (error.code !== 'temporary' && !(error.code === 'timeout' && Date.now() < call.deadline))) {
          throw error;
        }
        lastTransient = error;
      }
      const remaining = call.deadline - Date.now();
      if (remaining <= 0) {
        throw new AlpacaworkError('timeout', operation, 'Timed out waiting for the task.', null, null,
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
        throw new AlpacaworkError('timeout', operation, 'Timed out waiting for the task.', null, null,
          lastTransient ? { cause: lastTransient } : undefined);
      }
    }
  }
}

class RunsClient implements Runs {
  readonly #base: TransportOptions;
  constructor(base: TransportOptions) { this.#base = base; }

  async get(input: RunGetInput, options?: RequestOptions): Promise<RunGetResult> {
    const operation = 'runs.get';
    const query = { ...requireInputObject(input, operation) };
    const call = budgetForOperation(this.#base, operation, options);
    const auth = resolveCallerAuth(operation);
    if (auth.mode === 'program') {
      return operateProgram<RunGetResult>(this.#base, operation, query, call,
        automationResponseShapes.runGetById, auth, { write: false });
    }
    return readJson<RunGetResult>(this.#base, automationRoutes.runGetById.path, query, call,
      automationResponseShapes.runGetById, operation, auth);
  }
}

class CoordinatorClient implements Coordinator {
  readonly #base: TransportOptions;
  constructor(base: TransportOptions) { this.#base = base; }

  async getContext(options?: RequestOptions): Promise<CoordinatorContext> {
    const operation = 'coordinator.getContext';
    const call = budgetForOperation(this.#base, operation, options);
    const auth = resolveCallerAuth(operation);
    if (auth.mode === 'program') {
      return operateProgram<CoordinatorContext>(this.#base, operation, {}, call,
        automationResponseShapes.coordinatorGetContext, auth, { write: false });
    }
    return readJson<CoordinatorContext>(this.#base, automationRoutes.coordinatorGetContext.path, {}, call,
      automationResponseShapes.coordinatorGetContext, operation, auth);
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

  async stop(input: AutomationRunStopInput, options?: WriteOptions): Promise<AutomationRunStopResult> {
    const operation = 'automations.runs.stop';
    const raw = requireInputObject(input, operation);
    const call = budgetForOperation(this.#base, operation, options);
    const opId = resolveOpId(options, operation);
    const auth = resolveCallerAuth(operation, opId);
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
    const auth = resolveCallerAuth(operation, opId);
    const body = mapWireInput(automationInputRenames.signal, raw, operation);
    return writeCommand<AutomationSignalResult>(this.#base, automationRoutes.signal.path, body, call, opId,
      automationResponseShapes.signal, operation, auth);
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
  readonly tasks: Tasks;
  readonly runs: Runs;
  readonly automations: Automations;
  readonly coordinator: Coordinator;
  readonly #base: TransportOptions;

  constructor(options: AlpacaworkClientOptions) {
    if (typeof options !== 'object' || options === null) {
      throw new TypeError('AlpacaworkClient options must be an object.');
    }
    this.server = validateServer(options.server);
    this.#base = {
      server: this.server,
      fetch: options.fetch ?? globalThis.fetch,
      timeoutMs: resolveConfigTimeoutMs(options.timeoutMs, DEFAULT_TIMEOUT_MS),
    };
    this.tasks = new TasksClient(this.#base);
    this.runs = new RunsClient(this.#base);
    this.automations = new AutomationsClient(this.#base);
    this.coordinator = new CoordinatorClient(this.#base);
  }
}
