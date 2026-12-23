/** Folder enumeration and filesystem notifications belong to the file worker, never the serving thread. */
import { Worker } from 'node:worker_threads';
import type { RunId } from '@alpacawork/contract';
import type { ChangeKey } from '@alpacawork/db';
import { backendEntry } from '../app-paths.js';
import { PROBLEM_CODE, Problem } from '@alpacawork/core';

export type WatchedRun = { readonly id: RunId; readonly task: string | null; readonly state?: string };
export type WatchedRunUpdate = { readonly upsert: readonly WatchedRun[]; readonly remove: readonly RunId[] };
export type FileObservationFault = { readonly task?: string; readonly path?: string; readonly message: string; readonly code?: string };
export type WorkspaceFileObservation = {
  readonly fileVersions: readonly { readonly task: string; readonly version: string | null }[];
  readonly runFileVersions: readonly { readonly run: RunId; readonly version: string | null }[];
  readonly available?: boolean;
  readonly keys: readonly ChangeKey[];
  /** Workspace-relative notification hints. Execution import and stop delivery still belong to the main thread. */
  readonly paths: readonly string[];
  readonly repair: boolean;
  readonly healthy: boolean;
  readonly faults: readonly FileObservationFault[];
};
export type FileWorkerRequest =
  | { readonly id: number; readonly kind: 'read' | 'observe'; readonly task: string }
  | { readonly id: number; readonly kind: 'repair' }
  | { readonly id: number; readonly kind: 'close' }
  | { readonly kind: 'runs'; readonly runs: readonly WatchedRun[] }
  | { readonly kind: 'update-runs'; readonly update: WatchedRunUpdate }
  | { readonly kind: 'execution'; readonly paths: readonly string[] };
export type FileWorkerMessage =
  | { readonly kind: 'observation'; readonly observation: WorkspaceFileObservation }
  | { readonly kind: 'ready' }
  | { readonly kind: 'reply'; readonly id: number; readonly fault?: FileObservationFault; readonly listing?: TaskFileListing }
  | { readonly kind: 'failed'; readonly fault: FileObservationFault };

/** The transport boundary is injectable so process failure and recovery can be exercised with real or fixture workers. */
export interface WorkspaceFileWorker {
  on(event: 'message', listener: (message: FileWorkerMessage) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  on(event: 'exit', listener: (code: number) => void): this;
  postMessage(message: FileWorkerRequest): void;
  terminate(): Promise<number>;
}
export type TaskFileListing = { readonly version: string; readonly json: Uint8Array<ArrayBuffer> };
type Operation = { kind: 'read' | 'observe'; task: string } | { kind: 'repair' | 'close' };
type Session = { worker: WorkspaceFileWorker; ready: Promise<void>; resolve(): void; reject(error: Error): void;
  started: number; initialized: boolean; failed?: Error };
type Recovery = { promise: Promise<void>; resolve(): void; reject(error: Error): void };
function deferred(): Recovery {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  // A restart is also driven in the background when no HTTP caller is waiting.
  void promise.catch(() => {});
  return { promise, resolve, reject };
}

export class WorkspaceFileThread {
  readonly initialized: Promise<void>;
  private session: Session | undefined;
  private readonly pending = new Map<number, { session: Session; resolve(listing: TaskFileListing | undefined): void; reject(error: Error): void }>();
  private readonly runs = new Map<RunId, WatchedRun>();
  private execution: readonly string[] = [];
  private nextId = 0;
  private complete = false;
  private everReady = false;
  private restarts = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private stopping = false;
  private closing: Promise<void> | undefined;

  static start(root: string, observed: (observation: WorkspaceFileObservation) => void,
    createWorker: () => WorkspaceFileWorker = () => new Worker(backendEntry('receiver/workspace-file-worker'), { workerData: { root } })): WorkspaceFileThread {
    return new WorkspaceFileThread(observed, createWorker);
  }
  private constructor(private readonly observed: (observation: WorkspaceFileObservation) => void,
    private readonly createWorker: () => WorkspaceFileWorker) {
    this.initialized = this.spawn().ready;
  }
  private spawn(): Session {
    const ready = deferred();
    const session: Session = { worker: this.createWorker(), ready: ready.promise, resolve: ready.resolve, reject: ready.reject,
      started: Date.now(), initialized: false };
    this.session = session;
    session.worker.on('message', message => {
      if (this.session !== session || session.failed) return;
      if (message.kind === 'reply') {
        const request = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.fault) request?.reject(Object.assign(new Error(message.fault.message), message.fault));
        else request?.resolve(message.listing);
      } else if (!this.stopping && message.kind === 'observation') {
        this.complete = message.observation.healthy;
        const runFileVersions = message.observation.runFileVersions.filter(entry => this.runs.has(entry.run));
        const keys = message.observation.keys.filter(key => key.kind !== 'activity' || this.runs.has(key.id as RunId));
        this.observed({ ...message.observation, runFileVersions, keys,
          healthy: message.observation.healthy && (!this.everReady || session.initialized) });
      } else if (!this.stopping && message.kind === 'ready') {
        this.restore(session);
      } else if (message.kind === 'failed') {
        this.fail(session, Object.assign(new Error(message.fault.message), message.fault));
      }
    });
    session.worker.on('error', error => this.fail(session, error));
    session.worker.on('exit', code => {
      if (this.session !== session) return;
      if (this.stopping) {
        this.complete = false;
        const error = new Error('Workspace file worker closed before the operation completed');
        session.reject(error); this.rejectPending(session, error);
      } else this.fail(session, new Error(`Workspace file worker ended (${code})`));
    });
    return session;
  }
  private restore(session: Session): void {
    this.post(session, { kind: 'runs', runs: [...this.runs.values()] });
    this.post(session, { kind: 'execution', paths: this.execution });
    if (this.stopping || session.failed || this.session !== session) return;
    session.initialized = true;
    this.everReady = true;
    session.resolve();
    this.observed({ available: true, fileVersions: [], runFileVersions: [], keys: [], paths: [], repair: true, healthy: this.complete, faults: [] });
  }
  private rejectPending(session: Session, error: Error): void {
    for (const [id, request] of this.pending) if (request.session === session) { this.pending.delete(id); request.reject(error); }
  }
  private fail(session: Session, error: Error): void {
    if (this.stopping || this.session !== session || session.failed) return;
    session.failed = error;
    this.complete = false;
    session.reject(error); this.rejectPending(session, error);
    void session.worker.terminate().catch(() => {});
    if (!this.everReady) return;
    this.observed({ available: false, fileVersions: [], runFileVersions: [], keys: [], paths: [], repair: false, healthy: false, faults: [{ message: error.message,
      ...typeof (error as NodeJS.ErrnoException).code === 'string' ? { code: (error as NodeJS.ErrnoException).code } : {} }] });
    if (Date.now() - session.started >= 30_000) this.restarts = 0;
    this.scheduleRestart();
  }
  private scheduleRestart(): void {
    if (this.stopping || this.retry) return;
    const wait = Math.min(30_000, 250 * 2 ** Math.min(this.restarts++, 7));
    this.retry = setTimeout(() => {
      this.retry = undefined;
      if (this.stopping) return;
      try {
        this.spawn();
      } catch {
        this.scheduleRestart();
      }
    }, wait);
  }
  get healthy(): boolean { return this.complete && !!this.session?.initialized && !this.session.failed && !this.stopping; }

  async readFiles(task: string): Promise<TaskFileListing> {
    try {
      const listing = await this.send(this.available(), { kind: 'read', task });
      if (!listing) throw new Error('File worker did not return the requested listing');
      return listing;
    } catch (error) {
      throw new Problem(PROBLEM_CODE.readFailed, 'Task files could not be read', undefined, { reason: { kind: 'task_files_unreadable' }, cause: error });
    }
  }
  async observeTask(task: string): Promise<void> { await this.send(this.available(), { kind: 'observe', task }); }
  async repair(): Promise<void> { await this.send(this.available(), { kind: 'repair' }); }
  observeRuns(runs: readonly WatchedRun[]): void {
    if (this.stopping) return;
    this.runs.clear(); for (const run of runs) this.runs.set(run.id, run);
    if (this.session && !this.session.failed) this.post(this.session, { kind: 'runs', runs });
  }
  updateRuns(update: WatchedRunUpdate): void {
    if (this.stopping) return;
    for (const id of update.remove) this.runs.delete(id);
    for (const run of update.upsert) this.runs.set(run.id, run);
    if (this.session && !this.session.failed) this.post(this.session, { kind: 'update-runs', update });
  }
  observeExecution(paths: readonly string[]): void {
    if (this.stopping) return;
    this.execution = [...paths];
    if (this.session && !this.session.failed) this.post(this.session, { kind: 'execution', paths });
  }
  private post(session: Session, message: FileWorkerRequest): void {
    try { session.worker.postMessage(message); } catch (cause) { this.fail(session, cause instanceof Error ? cause : new Error(String(cause))); }
  }
  private available(): Session {
    if (this.stopping) throw new Error('Workspace file worker is closing');
    const session = this.session;
    if (!session?.initialized || session.failed) throw new Error('Workspace file worker is unavailable', { cause: session?.failed });
    return session;
  }
  private send(session: Session, message: Operation): Promise<TaskFileListing | undefined> {
    if (session.failed) return Promise.reject(session.failed);
    if (this.session !== session || this.stopping && message.kind !== 'close')
      return Promise.reject(new Error('Workspace file worker is closing'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { session, resolve, reject });
      this.post(session, { ...message, id });
    });
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.stopping = true;
    clearTimeout(this.retry); this.retry = undefined;
    const session = this.session;
    this.closing = (async () => {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        if (session && !session.failed) await Promise.race([this.send(session, { kind: 'close' }).catch(() => {}),
          new Promise<void>(resolve => { deadline = setTimeout(resolve, 2_000); })]);
      } finally {
        clearTimeout(deadline);
        if (session) {
          const error = new Error('Workspace file worker is closing');
          session.reject(error); this.rejectPending(session, error);
          await session.worker.terminate();
        }
      }
    })();
    return this.closing;
  }
}
