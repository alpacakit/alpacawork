import type {
  AutomationGetInput, AutomationGetResult, AutomationListInput, AutomationListResult,
  AutomationRunGetInput, AutomationRunGetResult, AutomationRunListInput, AutomationRunListResult, AutomationRunStopInput,
  AutomationRunStopResult, AutomationSignalInput, AutomationSignalResult, CoordinatorContext,
} from './contract.generated.ts';
import { automationProjections, automationResponseShapes, automationRoutes } from './contract.generated.ts';
import { project } from './project.ts';
import { budget, readJson, resolveTimeoutMs, validateServer, writeCommand, type TransportOptions } from './transport.ts';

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

/** Options for one call. */
export interface RequestOptions {
  /** Cancels the call. A write cancelled after it was sent may already be saved. */
  abortSignal?: AbortSignal;
  /** Overrides the client's `timeoutMs` for this call; a positive integer in milliseconds. */
  timeoutMs?: number;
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
   * remains does not run the automation twice; it returns `duplicate: true`. After a restore or after the record
   * expires, read the run history before sending again.
   */
  signal(input: AutomationSignalInput, options?: RequestOptions): Promise<AutomationSignalResult>;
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
  stop(input: AutomationRunStopInput, options?: RequestOptions): Promise<AutomationRunStopResult>;
}

/** The coordinator context of one server. */
export interface Coordinator {
  /** Reads the open coordinator conversation's memo and subsequent user messages (up to 8 messages and 8 KiB). */
  getContext(options?: RequestOptions): Promise<CoordinatorContext>;
}

const DEFAULT_TIMEOUT_MS = 65_000;

class CoordinatorClient implements Coordinator {
  readonly #base: TransportOptions;
  constructor(base: TransportOptions) { this.#base = base; }

  async getContext(options: RequestOptions = {}): Promise<CoordinatorContext> {
    return readJson<CoordinatorContext>(this.#base, automationRoutes.coordinatorGetContext.path, {},
      budget(this.#base, options), automationResponseShapes.coordinatorGetContext);
  }
}

class AutomationRunsClient implements AutomationRuns {
  readonly #base: TransportOptions;
  constructor(base: TransportOptions) { this.#base = base; }

  async list(input: AutomationRunListInput = {}, options: RequestOptions = {}): Promise<AutomationRunListResult> {
    return readJson<AutomationRunListResult>(this.#base, automationRoutes.runList.path, { ...input },
      budget(this.#base, options), automationResponseShapes.runList);
  }

  async get(input: AutomationRunGetInput, options: RequestOptions = {}): Promise<AutomationRunGetResult> {
    return readJson<AutomationRunGetResult>(this.#base, automationRoutes.runGet.path, { ...input },
      budget(this.#base, options), automationResponseShapes.runGet);
  }

  async stop(input: AutomationRunStopInput, options: RequestOptions = {}): Promise<AutomationRunStopResult> {
    return writeCommand<AutomationRunStopResult>(this.#base, automationRoutes.runStop.path, { ...input },
      budget(this.#base, options), globalThis.crypto.randomUUID(), automationResponseShapes.runStop);
  }
}

class AutomationsClient implements Automations {
  readonly #base: TransportOptions;
  readonly runs: AutomationRuns;
  constructor(base: TransportOptions) {
    this.#base = base;
    this.runs = new AutomationRunsClient(base);
  }

  async list(input: AutomationListInput = {}, options: RequestOptions = {}): Promise<AutomationListResult> {
    const body = await readJson<unknown>(this.#base, automationRoutes.list.path, { ...input },
      budget(this.#base, options), automationResponseShapes.list);
    return project<AutomationListResult>(automationProjections.list, body);
  }

  async get(input: AutomationGetInput, options: RequestOptions = {}): Promise<AutomationGetResult> {
    const body = await readJson<unknown>(this.#base, automationRoutes.get.path, { ...input },
      budget(this.#base, options), automationResponseShapes.get);
    return project<AutomationGetResult>(automationProjections.get, body);
  }

  async signal(input: AutomationSignalInput, options: RequestOptions = {}): Promise<AutomationSignalResult> {
    return writeCommand<AutomationSignalResult>(this.#base, automationRoutes.signal.path, { ...input },
      budget(this.#base, options), globalThis.crypto.randomUUID(), automationResponseShapes.signal);
  }
}

/**
 * A client for one alpacawork server. It has the same authority as the CLI with `--server`:
 * anyone who can reach the server URL can call every API of that server.
 */
export class AlpacaworkClient {
  /** The validated server origin, for example `https://work.example.ts.net`. */
  readonly server: string;
  readonly automations: Automations;
  readonly coordinator: Coordinator;
  readonly #base: TransportOptions;

  constructor(options: AlpacaworkClientOptions) {
    this.server = validateServer(options.server);
    this.#base = {
      server: this.server,
      fetch: options.fetch ?? globalThis.fetch,
      timeoutMs: resolveTimeoutMs(options.timeoutMs, DEFAULT_TIMEOUT_MS),
    };
    this.automations = new AutomationsClient(this.#base);
    this.coordinator = new CoordinatorClient(this.#base);
  }
}
