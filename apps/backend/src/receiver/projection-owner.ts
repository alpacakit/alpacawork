/** Owns catch-up, its fixed arrival floors, and the single atomic publication of records and derived facts. */
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { retryDelay } from './retry-delay.js';
import { structuralFallback } from './projection-fallback.js';
import { controlSchemaDifference, controlSchemaFingerprint, ControlStore, controlWriteMark, openReadPointObserver, recordSequence, sameWriteMark, shippedControlSchemaFingerprint, type ChangeKey, type ChangeLog, type ChangeSeq, type ReadPointMarks, type ReadPointObserver, type WriteMark } from '@alpacawork/db';
import { deepFreeze, faultReason, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { livePlacementOf, liveRunOf, type IndexPatchDTO, type LiveTurnStartDTO, type ProjectedIndexDTO, type ProjectionVersion, type RequiredPvDTO } from '@alpacawork/contract/control';
import { runPresentationParts } from './projection-contract.js';
import { FACETS, type TaskDerived, type PublishedFrame, type RoutingWorkSet, type AffectedSet, type Facet, type AggregateContribution, type VersionTurnAnswers } from './projection-contract.js';
import { DerivationReader, ProofRecorder, verifyTaskProof, type TaskProof } from './projection-proof.js';
import { emptyWorkspaceRecords, pinReadPoint, type ChangeResult, type DatabaseWorkspaceRecords, type DeltaFallbackReason, type HeldTaskRecords, type FrozenTaskRecords, type MarkComparison, type WorkspaceObservations } from './workspace-records.js';
import { resetRecordWatch } from './workspace-records-sql.js';
import { RecordsMap } from './records-map.js';
import { affectedSteps, keptProjection, deriveTask, rescopeSteps, searchScopes, taskRunPresentation } from './screen-derive.js';
import { aggregateFactsOf } from './workspace-aggregate-facts.js';
import { createScreenAggregate, updateScreenAggregate, repairScreenAggregate, type AggregateSnapshot, type AggregateFacts, type AggregateRepair } from './screen-aggregate.js';
import { aggregateResources, composeRow, IndexPatcher, liveRow, patchCandidates, raiseRequiredPv, type PatchSource } from './index-rows.js';
import { ProjectionAudit, type ProjectionRepairKind } from './projection-audit.js';
import { runRecordsAvailable } from './run-record-health.js';
import { restoreId } from '../release/journal.js';
import { coordinatorFileRunChanges } from './coordinator-file-runs.js';
import { ProjectedHistory } from './task-reads.js';
import type { WatchedRunUpdate } from './workspace-file-thread.js';
import { calendar, serverZone } from '../analysis/calendar.js';
import { finishedMarksChanged } from '../analysis/finished-marks.js';
import { projectedSummaryOf } from './task-summary.js';
import { rowPresentation } from './row-facts.js';
import { atFrozenReadPoint, FrozenReadOutsideOperation, FrozenRecordsMoved } from './frozen-records.js';
import { holdingKeys, type HeldNotice } from './push.js';
import { finishRecordsAsync, type RecordWork } from './record-work.js';
import { controlTaskView } from '../control/task-dto.js';
import { taskVersionTurnSources } from '../control/deliverable-reads.js';

export type ProjectionMeta = Required<IndexPatchDTO['meta']>;
export type PersonalProjection = Pick<ProjectionMeta, 'person' | 'presence' | 'host' | 'coordinatorWork'> & { errors?: ProjectionMeta['errors']; migrationVerify?: boolean };
export interface ProjectionOptions {
  root: string; generation: string; log: ChangeLog; observations?: WorkspaceObservations;
  personal(): Promise<PersonalProjection>;
  locations(): Readonly<Record<string, string>>;
  published(frame: PublishedFrame, previous: PublishedFrame | undefined, work: RoutingWorkSet, full: boolean, fileRuns: WatchedRunUpdate): void;
  timing?(facts: Record<string, unknown>): void;
  fault?(error: unknown): void;
  run?(work: () => Promise<void>): Promise<void>;
  /** Serialize watch-table resets on the server's control write lane so they wait behind in-flight writes. */
  write?<T>(work: () => Promise<T> | T): Promise<T>;
  derive?: typeof deriveTask;
  history?: ProjectedHistory;
  accepting?(): boolean;
  readOnly?(): boolean;
}
const emptyRequired = (): RequiredPvDTO => ({ view: {}, files: {}, history: {}, page: {}, search: {} });
const emptyPatch = (): IndexPatchDTO['requiredPv'] => ({ view: { upsert: {}, remove: [] }, files: { upsert: {}, remove: [] }, history: { upsert: {}, remove: [] },
  page: { upsert: {}, remove: [] }, search: { upsert: {}, remove: [] } });
type HeldTurnStart = { readonly pv: number; readonly value: LiveTurnStartDTO | undefined };
type HeldFrame = PublishedFrame & { readonly records: DatabaseWorkspaceRecords; readonly aggregate: AggregateSnapshot;
  readonly values: RecordsMap<TaskDerived>; readonly proofs: RecordsMap<TaskProof>; readonly rebuiltProofs: Map<string, TaskProof>; readonly clearedC9Marks: Set<string>;
  readonly deliverableTurns: RecordsMap<VersionTurnAnswers>;
  readonly liveTurns: RecordsMap<HeldTurnStart>; readonly structural: RecordsMap<AggregateContribution>; readonly good: RecordsMap<HeldTaskRecords>;
  readonly lastFrozen: RecordsMap<FrozenTaskRecords>; readonly failedTasks: ReadonlyMap<string, TaskFailure>; readonly notices: RecordsMap<Map<string, HeldNotice>>; readonly meta: ProjectionMeta; readonly rev: number; readonly marksDay: string };
type ReadableHeldFrame = Omit<HeldFrame, 'records'> & { readonly records: DatabaseWorkspaceRecords | DerivationReader };
/** A Task can still have a listed row when its last successful records cannot be read. */
export function hasPublishedTaskRecords(frame: PublishedFrame, id: string): boolean {
  if (!('good' in frame)) return frame.projectedSummary(id) !== undefined;
  const held = frame as ReadableHeldFrame;
  return held.good.has(id) || held.records.isFrozen(id);
}
type TaskFailure = { readonly error: ProjectionMeta['errors'][number]; readonly failures: number; readonly at: number };
const failureErrors = (failures: ReadonlyMap<string, TaskFailure>) => [...failures].map(([id, failure]) => [id, failure.error]);
/** Built outside `build` on purpose: a closure made there shares its scope, which holds the previous frame, so every
 * published frame would keep all earlier frames reachable and the heap would grow with each publication. */
const derivedOf = (values: RecordsMap<TaskDerived>, records: DatabaseWorkspaceRecords) => (id: string) => {
  const value = values.get(id);
  if (!value || !records.isFrozen(id)) return value;
  return { ...value, ...taskRunPresentation(records, records.recordParts(id, runPresentationParts)!) };
};
const proofOf = (proofs: RecordsMap<TaskProof>, rebuilt: ReadonlyMap<string, TaskProof>) => (id: string) =>
  rebuilt.get(id) ?? proofs.get(id);
const c9MarkOf = (records: DatabaseWorkspaceRecords, cleared: ReadonlySet<string>) => (id: string) =>
  records.hasC9Mark(id) && !cleared.has(id);
function applyRebuiltProofs(base: RecordsMap<TaskProof>, rebuilt: ReadonlyMap<string, TaskProof>): RecordsMap<TaskProof> {
  let next = base;
  for (const [id, proof] of rebuilt) next = next.set(id, proof);
  return next;
}

export class ProjectionOwner {
  private frame?: HeldFrame;
  private readonly marksCalendar = calendar(serverZone());
  private readonly readFrames = new WeakMap<HeldFrame, PublishedFrame>();
  private patcher = new IndexPatcher();
  private timer?: ReturnType<typeof setTimeout>;
  private timerAt = 0;
  private running?: Promise<void>;
  private closed = false;
  private paused = false;
  private draining?: Promise<void>;
  private retryAt = 0;
  private failures = 0;
  private globalFailure?: ProjectionMeta['errors'][number];
  private taskFailures = new Map<string, TaskFailure>();
  private readonly reader: ControlStore;
  private readonly release: () => void;
  private unsubscribe?: () => void;
  private locations: Readonly<Record<string, string>> = {};
  private readonly repairs = new Map<string, Set<ProjectionRepairKind>>();
  private readonly repairKeys = new Map<string, ChangeKey>();
  private outsideChanges = false;
  private readonly auditor = new ProjectionAudit();
  private readonly history: ProjectedHistory;
  private auditAbort?: AbortController;
  private auditing?: Promise<unknown>;
  private readonly assemblyReader: ControlStore;
  private readonly observer: ReadPointObserver;
  /** Last pruned seq; valid only within the same external mark and cleared whenever `resetWatch` commits. */
  private lastPruned?: { readonly external: WriteMark; readonly seq: number };
  constructor(private readonly options: ProjectionOptions) {
    this.history = options.history ?? new ProjectedHistory();
    this.reader = new ControlStore(options.root, { busyTimeoutMs: 0 }, true);
    this.assemblyReader = new ControlStore(options.root, { busyTimeoutMs: 0 }, true);
    this.observer = openReadPointObserver(options.root, { readOnly: options.readOnly });
    this.release = options.log.register('projection', 0 as ChangeSeq);
  }
  get current(): PublishedFrame | undefined { return this.frame; }
  keepsTaskRecords(id: string): boolean {
    const records = this.frame?.records;
    return records?.summary(id) !== undefined && !records.isFrozen(id);
  }
  get rev(): number { return this.frame?.rev ?? 0; }
  get resolvedRecordChangeSeq(): number { return this.frame?.records.resolvedSeq() ?? 0; }
  /** Delete `record_changes` rows already resolved by the published frame while S's external mark still matches. */
  pruneRecordChanges(keepRecent = 4096): number {
    if (this.closed || this.auditing || !this.writable()) return 0;
    const frame = this.frame;
    if (!frame) return 0;
    // Persistent readers can resume after a restart from a recent position in the same watch.
    const through = frame.records.resolvedSeq() - keepRecent;
    if (through <= 0) return 0;
    const control = new ControlStore(this.options.root);
    try {
      const result = control.write(db => {
        const external = controlWriteMark(this.options.root);
        // Only prune while S's external mark matches the published frame (watch verified and unchanged).
        if (!frame.records.sameExternalMark(external)) return { deleted: 0 };
        if (this.lastPruned
          && this.lastPruned.seq === through
          && sameWriteMark(this.lastPruned.external, external)) return { deleted: 0 };
        const deleted = Number(db.prepare('DELETE FROM record_changes WHERE seq <= ?').run(through).changes);
        return { deleted, pruned: { external, seq: through } };
      });
      // Advance the pruned watermark only after COMMIT so a rolled-back delete does not skip pruning on retry.
      if (result.pruned) this.lastPruned = result.pruned;
      return result.deleted;
    } finally {
      control.close();
    }
  }
  private writable(): boolean {
    return this.observer.writable();
  }
  get generation(): string { return this.options.generation; }
  notices(id: string): Map<string, HeldNotice> { return this.frame?.notices.get(id) ?? new Map(); }
  private forRead(frame: HeldFrame): PublishedFrame {
    if (!frame.failedTasks.size) return frame;
    let readable = this.readFrames.get(frame);
    if (!readable) {
      const wrapped: ReadableHeldFrame = { ...frame, records: new DerivationReader(frame.records, id => frame.good.get(id), id => frame.lastFrozen.get(id)) };
      readable = wrapped;
      this.readFrames.set(frame, readable);
    }
    return readable;
  }
  async start(): Promise<void> {
    // The server starts publication once its file observations are ready. The journal has retained earlier changes.
    this.unsubscribe ??= this.options.log.subscribe(() => this.schedule());
    await this.catchUp(true);
  }
  private accepting(): boolean { return this.options.accepting?.() ?? true; }
  private calendarChanged(now: number) {
    return this.frame !== undefined && this.frame.marksDay !== this.marksCalendar(now);
  }
  checkCalendar(now: number) {
    if (this.calendarChanged(now)) this.schedule();
  }
  private hasPendingWork(state: {
    readonly through: ChangeSeq;
    readonly applied: number;
    readonly repairs: number;
    readonly repairKeys: number;
    readonly calendarChanged: boolean;
    readonly outsideChanges: boolean;
  }): boolean {
    return state.through > state.applied
      || state.repairs > 0
      || state.repairKeys > 0
      || this.globalFailure !== undefined
      || state.calendarChanged
      || state.outsideChanges;
  }
  private pendingWork(now: number): boolean {
    return this.hasPendingWork({
      through: this.options.log.latest,
      applied: this.frame?.applied ?? -1,
      repairs: this.repairs.size,
      repairKeys: this.repairKeys.size,
      calendarChanged: this.calendarChanged(now),
      outsideChanges: this.outsideChanges,
    });
  }
  private schedule() {
    if (this.closed || this.paused || !this.accepting() || this.running) return;
    const now = Date.now();
    const changed = this.pendingWork(now);
    const due = Math.max(now + 25, this.retryAt, changed ? now : Math.min(...[...this.taskFailures.values()].map(failure => failure.at)));
    if (!Number.isFinite(due) || this.timer && this.timerAt <= due) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerAt = due;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.catchUp().catch(() => {});
    }, due - now);
  }
  /** A floor is captured by the HTTP adapter at arrival, before asynchronous authorization or folder observations. */
  async read(floor = this.options.log.latest, signal?: AbortSignal, retain?: ReadonlySet<string>, after?: object): Promise<PublishedFrame> {
    signal?.throwIfAborted();
    while (!this.frame || this.frame.applied < floor || this.frame.records === after || this.needsResident(retain)) {
      if (this.closed) throw new Error('Projection has closed');
      if (this.paused || !this.accepting()) {
        if (this.frame) return this.forRead(this.frame);
        throw new Error('Projection admission has stopped');
      }
      const work = this.catchUp(false, retain).catch(error => { if (!this.frame) throw error; });
      if (!signal) await work;
      else {
        let cancel!: () => void;
        const abort = new Promise<never>((_, reject) => { cancel = () => reject(signal.reason); signal.addEventListener('abort', cancel, { once: true }); });
        try { await Promise.race([work, abort]); } finally { signal.removeEventListener('abort', cancel); }
      }
      // A retained publication never claims to have reached the arrival floor. Its
      // stale IDs and public error explain why the caller receives older facts.
      if (this.frame && (this.paused || this.retryAt > Date.now())) return this.forRead(this.frame);
    }
    return this.forRead(this.frame);
  }
  private needsResident(retain?: ReadonlySet<string>): boolean {
    return !!retain && !!this.frame && [...retain].some(id => this.frame!.records.isFrozen(id));
  }
  catchUp(full = false, retain?: ReadonlySet<string>): Promise<void> {
    if (this.closed) return Promise.reject(new Error('Projection has closed'));
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    if (this.running) return this.running;
    if (!full && this.retryAt > Date.now()) { this.schedule(); return Promise.resolve(); }
    if (this.paused || !this.accepting()) return Promise.resolve();
    const promise = Promise.resolve().then(() => {
      if (this.paused || !this.accepting()) return;
      const build = () => atFrozenReadPoint((_after, visited) => this.build(full,
        visited ? new Set([...retain ?? [], ...visited]) : retain));
      return this.options.run ? this.options.run(build) : build();
    })
      .then(() => {
        this.failures = 0; this.retryAt = 0;
      }, error => {
        this.backoff();
        this.publishFailure(error);
        throw error;
      }).finally(() => {
        this.running = undefined;
        if (!this.closed && (this.pendingWork(Date.now()) || this.taskFailures.size)) this.schedule();
      });
    this.running = promise;
    return promise;
  }
  private backoff(): void {
    this.retryAt = Date.now() + retryDelay(++this.failures);
  }
  private error(cause: unknown, task?: string): ProjectionMeta['errors'][number] {
    return { code: cause instanceof Problem ? cause.code : PROBLEM_CODE.unavailable,
      message: `${task ? `Task ${task} derivation` : 'Screen projection catch-up'} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      reason: cause instanceof Problem ? cause.reason ?? faultReason(cause) : faultReason(cause),
      path: task ? `tasks/${task}` : '.alpacawork/alpacawork.sqlite' };
  }
  private publishFailure(cause: unknown): void {
    const error = this.error(cause), before = this.frame;
    if (JSON.stringify(error) === JSON.stringify(this.globalFailure)) return;
    const previousError = this.globalFailure;
    this.globalFailure = error;
    this.options.fault?.(cause);
    if (!before) return;
    let next: HeldFrame = { ...before, rev: before.rev + 1,
      meta: { ...before.meta, staleIds: [...new Set([...before.meta.staleIds, ...before.values.keys()])],
        errors: [...before.meta.errors.filter(error => error !== previousError), error] } };
    const patch = this.patcher.patch(this.source(next, [], emptyPatch(), false));
    next = { ...next, patch, rev: patch ? next.rev : before.rev };
    this.frame = next;
    try { this.options.published(next, before, { after: before.applied, through: before.applied, tasks: new Set(), mode: 'changed' }, false,
      { upsert: [], remove: [] }); } catch (error) { this.options.fault?.(error); }
  }
  private async verifyWatch(starting: boolean): Promise<WriteMark> {
    const run = () => {
      const store = new ControlStore(this.options.root);
      try {
        const mark = store.write(db => {
          const usable = starting && controlSchemaFingerprint(db) === shippedControlSchemaFingerprint() &&
            (recordSequence(db) > 0 || !db.prepare("SELECT 1 FROM sqlite_sequence WHERE name='record_changes'").get());
          if (!usable) resetRecordWatch(db);
          // Read S's external mark while still holding S's write lock so any external commit right after
          // COMMIT advances S's data_version and is caught on the next catch-up or audit.
          return controlWriteMark(this.options.root);
        });
        // Reset the pruned watermark only after COMMIT so a rolled-back watch reset preserves it and a
        // committed reset does not skip pruning new rows starting at seq = 1.
        this.lastPruned = undefined;
        return mark;
      } finally {
        store.close();
      }
    };
    return this.options.write ? this.options.write(run) : run();
  }
  private async build(force: boolean, retain?: ReadonlySet<string>): Promise<void> {
    const started = performance.now(), before = this.frame;
    const readPersonal = async (): Promise<{ readonly value: PersonalProjection; readonly at: ChangeSeq }> => {
      let value: PersonalProjection, at: ChangeSeq;
      do { at = this.options.log.latest; value = await this.options.personal(); }
      while (!this.closed && at !== this.options.log.latest);
      return { value, at };
    };
    const evaluatePlan = () => {
      const now = Date.now();
      const writable = this.writable();
      const marks = this.observer.marks();
      const comparison = before?.records.compareMarks(marks);
      const range = this.options.log.read('projection');
      const retrying = new Set([...this.taskFailures].filter(([, failure]) => failure.at <= now).map(([id]) => id));
      const needsWatchReset = !before || comparison === 'outside-write';
      if (!force && before && range.kind !== 'overflow' && comparison === 'none'
        && !this.pendingWork(now) && !this.needsResident(retain) && !retrying.size) {
        return { kind: 'noop' as const };
      }
      const full = force || needsWatchReset || range.kind === 'overflow';
      return { kind: 'run' as const, writable, marks, comparison, range, retrying, full, needsWatchReset };
    };

    if (evaluatePlan().kind === 'noop') return;
    let personal = await readPersonal();
    if (this.closed) return;
    let resetExternal: WriteMark | undefined;
    let plan: Extract<ReturnType<typeof evaluatePlan>, { readonly kind: 'run' }>;
    let range: ReturnType<ChangeLog['read']>;
    while (true) {
      // Re-check marks synchronously after awaiting personal() so no await sits before SQLite BEGIN.
      const checked = evaluatePlan();
      if (checked.kind === 'noop') return;
      plan = checked;
      range = plan.range;
      if (plan.needsWatchReset && plan.writable && !resetExternal) {
        resetExternal = await this.verifyWatch(!before);
        if (this.closed) return;
        range = this.options.log.read('projection');
      }
      if (personal.at === range.through) break;
      personal = await readPersonal();
      if (this.closed) return;
    }
    const verifiedExternal = resetExternal ?? plan.marks.external;
    // No yield between capturing the journal range and establishing the SQLite snapshot.
    const outcome = await this.assemblyReader.readAsync(() =>
      this.assemble(plan.full, before, personal.value, started, retain, range, verifiedExternal, plan.comparison, plan.retrying));
    if (outcome.kind === 'publish') outcome.publish();
  }
  private async assemble(
    plannedFull: boolean,
    before: HeldFrame | undefined,
    personal: PersonalProjection,
    started: number,
    retain: ReadonlySet<string> | undefined,
    range: ReturnType<ChangeLog['read']>,
    verifiedExternal: WriteMark,
    plannedComparison: MarkComparison | undefined,
    retrying: ReadonlySet<string>,
  ): Promise<{ readonly kind: 'noop' } | { readonly kind: 'publish'; readonly publish: () => void }> {
    const now = Date.now();
    const through = range.through, marksDay = this.marksCalendar(now);
    const marksDayChanged = before?.marksDay !== marksDay;
    const keys = range.kind === 'changes' ? [...new Map(range.batches.flatMap(batch => batch.keys).map(key => [JSON.stringify(key), key])).values()] : [];
    const repairing = new Map(this.repairs);
    const db = this.assemblyReader.connection;
    const { opened, seen } = pinReadPoint(db, this.observer);
    const publishedMarks: ReadPointMarks = { external: verifiedExternal, any: opened.any };
    let full = plannedFull;
    let deltaResult: Extract<ChangeResult, { readonly kind: 'none' | 'described' }> | undefined;
    let fallbackReason: DeltaFallbackReason | undefined;
    if (!full && before) {
      const changes = before.records.changesSince(db, seen);
      if (changes.kind === 'undescribed') {
        full = true;
        fallbackReason = changes.reason;
      } else {
        deltaResult = changes;
      }
    } else if (plannedComparison === 'outside-write') {
      fallbackReason = 'outside-write';
    }
    if (fallbackReason) {
      console.error('Projection rebuilt because delta preconditions were not met', {
        reason: fallbackReason,
        ...(fallbackReason === 'schema-not-shipped' ? { difference: controlSchemaDifference(db) } : {}),
      });
    }
    const pv = ((before?.pv ?? 0) + 1) as ProjectionVersion;
    const reloadKeys = new Map(this.repairKeys);
    const changeKeys = [...keys, ...reloadKeys.values()];
    const reloadTasks = new Set([...repairing].filter(([, kinds]) => kinds.has('records')).map(([id]) => id));
    for (const id of retain ?? []) if (before?.records.isFrozen(id)) reloadTasks.add(id);
    const recordOptions = {
      changes: deltaResult?.kind === 'described' ? deltaResult : undefined,
      marks: publishedMarks,
      clearC9Marks: before?.clearedC9Marks,
    };
    const change = full ? undefined : await finishRecordsAsync(reloadTasks.size || reloadKeys.size
      ? before!.records.reloadBundleSteps(db, [...reloadTasks], pv, changeKeys, recordOptions)
      : before!.records.advanceSteps(db, changeKeys, pv, [], recordOptions));
    const reused = !full && change!.keys.length > 0 && change!.keys.every(key => key.kind === 'config')
      && !repairing.size && !retrying.size && !reloadTasks.size
      ? new Set<string>() : undefined;
    const taskFailures = new Map(this.taskFailures), failed = new Set<string>(), recovered = new Set<string>();
    const derived = new Map<string, TaskDerived | undefined>();
    const collectors = new Map<string, ProofRecorder>();
    const freshNotices = new Map<string, Map<string, HeldNotice>>();
    let good = before?.good ?? new RecordsMap<HeldTaskRecords>();
    let lastFrozen = before?.lastFrozen ?? new RecordsMap<FrozenTaskRecords>();
    const recordFailure = (id: string, cause: unknown) => {
      if (cause instanceof FrozenRecordsMoved || cause instanceof FrozenReadOutsideOperation) throw cause;
      if (failed.has(id)) return;
      const error = this.error(cause, id);
      if (JSON.stringify(error) !== JSON.stringify(taskFailures.get(id)?.error)) this.options.fault?.(cause);
      const failures = (taskFailures.get(id)?.failures ?? 0) + 1;
      taskFailures.set(id, { error, failures, at: Date.now() + retryDelay(failures) });
      failed.add(id);
      const resident = before?.good.get(id), frozen = before?.records.frozenBefore(id);
      good = resident ? good.set(id, resident) : good.delete(id);
      if (frozen && !lastFrozen.has(id)) lastFrozen = lastFrozen.set(id, frozen);
      freshNotices.delete(id);
      collectors.delete(id);
      derived.set(id, before?.values.get(id));
    };
    let notices = before?.notices ?? new RecordsMap<Map<string, HeldNotice>>();
    let structural = full ? new RecordsMap<AggregateContribution>() : before!.structural;
    // Changes to the failed Task itself retry immediately; unrelated batches keep its existing retry deadline.
    const changedOwners = new Set(change?.owners);
    const evaluating = new Set<string>();
    const evaluateTasks = new Set([...changedOwners, ...repairing.keys(), ...retrying]);
    const readableOf = (records: DatabaseWorkspaceRecords) => new DerivationReader(records,
      task => good.get(task),
      task => lastFrozen.get(task),
      task => { if (evaluateTasks.has(task)) deriveAt(records, task); });
    const deriveFrom = (records: DatabaseWorkspaceRecords, recorder?: ProofRecorder) => new DerivationReader(records,
      task => evaluating.has(task) ? undefined : good.get(task),
      task => evaluating.has(task) ? undefined : lastFrozen.get(task),
      task => {
        if (!evaluating.has(task) && evaluateTasks.has(task)) deriveAt(records, task);
      },
      undefined,
      recorder);
    // The dependency comparison and assembly use one evaluation and one failure policy per Task. A failure discovered
    // while computing affected resources must not turn independent healthy Tasks into a global acquisition failure.
    const deriveAt = (records: DatabaseWorkspaceRecords, id: string): TaskDerived | undefined => {
      if (derived.has(id)) return derived.get(id);
      // On config-only changes, reuse any Task whose prior proof still holds against the new records.
      const priorProof = before && (before.rebuiltProofs.get(id) ?? before.proofs.get(id));
      const priorValue = before?.values.get(id);
      if (reused && priorProof && verifyTaskProof(records, id, priorValue, priorProof) === 'ok') {
        reused.add(id);
        derived.set(id, priorValue);
        return priorValue;
      }
      let value: TaskDerived | undefined;
      const waiting = taskFailures.get(id);
      if (!full && waiting && waiting.at > Date.now() && !changedOwners.has(id) && !repairing.has(id)) {
        failed.add(id); value = before?.values.get(id); derived.set(id, value); return value;
      }
      evaluating.add(id);
      try {
        const recorder = new ProofRecorder(id);
        const evaluate = () => {
          if (!records.summary(id)) return undefined;
          const inputs = deriveFrom(records, recorder);
          const value = (this.options.derive ?? deriveTask)(inputs, id);
          if (records.shelf().listed.has(value.row.projectId)) {
            const bundle = inputs.bundle(id)!;
            freshNotices.set(id, holdingKeys([controlTaskView(bundle.task)], value.ball ? { [id]: value.ball } : {},
              parent => inputs.summary(parent)));
          }
          return value;
        };
        value = evaluate();
        if (value) collectors.set(id, recorder);
        else collectors.delete(id);
        const resident = value && records.residentTaskRecords(id);
        good = resident ? good.set(id, resident) : good.delete(id);
        if (taskFailures.delete(id)) recovered.add(id);
        lastFrozen = lastFrozen.delete(id);
      } catch (cause) {
        recordFailure(id, cause);
        value = derived.get(id);
      } finally { evaluating.delete(id); }
      derived.set(id, value);
      return value;
    };
    const keepSuccess = (records: DatabaseWorkspaceRecords, id: string, value: TaskDerived | undefined, baseReader?: DerivationReader) => {
      if (!value || retain?.has(id)) return value;
      if (!records.isFrozen(id)) {
        let recorder = collectors.get(id);
        if (!records.freezeTask(id, () => {
          if (!recorder) {
            recorder = new ProofRecorder(id);
            const prior = before?.rebuiltProofs.get(id) ?? before?.proofs.get(id);
            if (prior) recorder.seedFrom(prior);
          }
          return (baseReader ?? readableOf(records)).recordingInto(recorder);
        })) return value;
        if (recorder) collectors.set(id, recorder);
      }
      good = good.delete(id);
      return deepFreeze(keptProjection(value));
    };
    let slice = performance.now();
    let records: DatabaseWorkspaceRecords;
    if (full) {
      const work = emptyWorkspaceRecords(this.options.root, this.options.observations).loadSteps(db, pv, publishedMarks,
        (records, id) => {
          if (before && !runRecordsAvailable(records)) return;
          const value = deriveAt(records, id);
          if (!failed.has(id)) derived.set(id, keepSuccess(records, id, value));
        });
      records = await finishRecordsAsync(work);
    } else {
      records = change!.next;
      records.useAssemblySnapshot(db);
    }
    if (full || keys.some(key => key.kind === 'config')) this.locations = this.options.locations();
    const derive = (id: string) => deriveAt(records, id);
    // Related bundles outside the changed owners retain their existing successful facts. Merely looking up a parent
    // or a history reference must not recursively derive the reference graph; only affected Tasks join this set.
    const readable = readableOf(records);
    const previous = before && new DerivationReader(before.records, id => before.good.get(id), id => before.lastFrozen.get(id), undefined, records);
    const rows = {
      before: (id: string) => before?.values.get(id),
      after: (id: string) => {
        const value = derive(id);
        // An unchanged frozen version has the same local Runs and placements. Compare the same retained projection.
        return value && records.isFrozen(id) && value !== before?.values.get(id) ? keptProjection(value) : value;
      },
    };
    let effects: AffectedSet = full ? { tasks: new Map([...records.taskIds()].map(id => [id, new Set<Facet>(FACETS)])),
      scopes: { page: new Set(), search: new Set(['root', ...records.shelf().listed]) }, meta: true }
      // A repaired or retried Task is a changed owner: what reads it follows the same relations as for a write.
      : await finishRecordsAsync(affectedSteps(
        { ...change!, owners: new Set([...change!.owners, ...repairing.keys(), ...retrying]), before: previous!, after: readable },
        rows, id => before!.records.frozenBefore(id), recordFailure));
    // The Tasks this publication gives facets of its own (the one way to): their scopes follow from the same rule (rescope).
    const forced = new Set<string>();
    const mark = (id: string, facets: readonly Facet[] = FACETS) => {
      forced.add(id);
      (effects.tasks as Map<string, ReadonlySet<Facet>>).set(id, new Set<Facet>([...(effects.tasks.get(id) ?? []), ...facets]));
    };
    if (before && runRecordsAvailable(before.records) !== runRecordsAvailable(records))
      for (const id of records.taskIds()) mark(id, ['row','view','history','membership','page','search','push']);
    for (const [id] of repairing) mark(id);
    for (const id of new Set([...retrying, ...failed])) mark(id);
    for (const id of effects.tasks.keys()) evaluateTasks.add(id);
    let values = full ? new RecordsMap<TaskDerived>() : before!.values;
    const changes = new Map<string, { before: TaskDerived['contribution'] | undefined; after: TaskDerived['contribution'] | undefined }>();
    const facts = new Map<string, AggregateFacts>();
    slice = performance.now();
    for (const id of effects.tasks.keys()) {
      const old = before?.values.get(id);
      let value = derive(id);
      if (recovered.has(id)) mark(id);
      if (failed.has(id)) {
        mark(id);
        // Failed derivation retains only that Task's last contribution. Facts
        // successfully acquired for the other Tasks still publish together. Its facts follow the records as a full
        // build reads them, so a project taken off the list takes its row out of the home order even then.
        if (old) {
          values = values.set(id, old);
          facts.set(id, aggregateFactsOf(readable, id));
        } else {
          let fallback: ReturnType<typeof structuralFallback>;
          try { fallback = structuralFallback(readable, id); }
          catch (cause) { recordFailure(id, cause); }
          if (fallback) {
            if (!isDeepStrictEqual(before?.structural.get(id), fallback.contribution))
              changes.set(id, { before: before?.structural.get(id), after: fallback.contribution });
            structural = structural.set(id, fallback.contribution);
            facts.set(id, fallback.facts);
          }
        }
        continue;
      }
      if (reused?.has(id)) continue;
      if (value && old && !runRecordsAvailable(records)) {
        const row = { ...value.row, ball: old.ball, notice: { ...value.row.notice, turnKey: old.row.notice.turnKey } };
        value = { ...value, ball: old.ball, row, rowPresentation: rowPresentation(row, value.placements, value.runs),
          contribution: { ...value.contribution, ball: old.ball, homeWorking: old.contribution.homeWorking }, pushKeys: old.pushKeys };
      }
      if (runRecordsAvailable(records)) {
        const holding = freshNotices.get(id);
        notices = holding?.size ? notices.set(id, holding) : notices.delete(id);
      }
      structural = structural.delete(id);
      if (!full || before && !runRecordsAvailable(records)) value = keepSuccess(records, id, value, readable);
      values = value ? values.set(id, deepFreeze(value)) : values.delete(id);
      changes.set(id, { before: before?.projectedSummary(id)?.contribution ?? before?.structural.get(id), after: value?.contribution });
      if (value) facts.set(id, aggregateFactsOf(readable, id));
      if (performance.now() - slice >= 4) { await yieldTurn(); slice = performance.now(); }
    }
    if (!full) for (const [id] of good) {
      // A retry may need a resident copy for one read. The next publication applies the ordinary freeze
      // decision even if that Task had no writes of its own. Residency alone does not change any resource.
      if (effects.tasks.has(id) || taskFailures.has(id)) continue;
      const value = values.get(id), kept = keepSuccess(records, id, value, readable);
      if (kept && kept !== value) values = values.set(id, deepFreeze(kept));
      if (performance.now() - slice >= 4) { await yieldTurn(); slice = performance.now(); }
    }
    if (!full && !this.hasPendingWork({
      through,
      applied: before!.applied,
      repairs: repairing.size,
      repairKeys: reloadKeys.size,
      calendarChanged: marksDayChanged,
      outsideChanges: false,
    }) && JSON.stringify(failureErrors(taskFailures)) === JSON.stringify(failureErrors(this.taskFailures))
      && !changes.size && change!.next.resolvedSeq() === before!.records.resolvedSeq()) {
      this.taskFailures = taskFailures;
      this.outsideChanges = false;
      return { kind: 'noop' };
    }
    let aggregate: AggregateSnapshot, changed: ReturnType<typeof updateScreenAggregate>['changed'];
    if (full) {
      aggregate = createScreenAggregate([...values.values()].map(value => value.contribution).concat([...structural.values()]), facts);
      changed = { tasks: new Set(records.taskIds()), pages: new Set([...records.taskIds()].flatMap(id => [...aggregate.pageScopes(id)])), counts: true };
    } else {
      const repair: AggregateRepair[] = [...repairing].flatMap(([task, kinds]) => [...kinds].filter((kind): kind is AggregateRepair['kind'] => kind === 'aggregate' || kind === 'membership' || kind === 'order').map(kind => ({ task, kind })));
      const result = repair.length ? repairScreenAggregate(before!.aggregate, repair, changes, facts) : updateScreenAggregate(before!.aggregate, changes, facts);
      aggregate = result.next; changed = result.changed;
    }
    const resources = aggregateResources(changed, id => [...new Set([...(previous?.summary(id) ? searchScopes(previous, id) : []), ...(readable.summary(id) ? searchScopes(readable, id) : [])])]);
    if (!full && forced.size) effects = await finishRecordsAsync(rescopeSteps(effects, forced, previous!, readable, rows));
    const required = raiseRequiredPv(full ? emptyRequired() : before!.requiredPv, effects, pv, resources);
    if (full && before) for (const kind of Object.keys(required.next) as (keyof RequiredPvDTO)[])
      for (const id of Object.keys(before.requiredPv[kind])) { required.next[kind][id] = pv; required.patch[kind].upsert[id] = pv; }
    const environment = records.environment();
    const projects = [...records.shelf().projects].filter(project => records.shelf().listed.has(project.id))
      .sort((a, b) => {
        const left = [a.id, ...readable.ancestors(a.id)].reverse(), right = [b.id, ...readable.ancestors(b.id)].reverse();
        for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return Number(left[i]!.slice(1)) - Number(right[i]!.slice(1));
        return left.length - right.length;
      }).flatMap(project => {
        const usable = readable.summary(project.id);
        return usable ? [{ id: project.id, title: usable.title, ...(usable.alias !== undefined ? { alias: usable.alias } : {}), parentId: usable.parentId,
          depth: readable.ancestors(project.id).length, color: usable.color!, cwd: this.locations[project.id] || null, counts: aggregate.menu(project.id) }] : [];
      });
    const taskEdits = [...changeKeys.filter(key => key.kind === 'task').map(key => key.id), ...reloadTasks];
    const finishedMarksPv = full || marksDayChanged || finishedMarksChanged(before!.records, records, taskEdits, marksDay, this.marksCalendar)
      ? pv : before!.meta.finishedMarksPv;
    // The automations are not Tasks: any write of one, of an approval setting, or of a run, moves their one version.
    const automationsVersion = full || keys.some(key => key.kind === 'automation' || key.kind === 'automation_approval' || key.kind === 'automation_run') ? String(through) : before!.meta.automationsVersion;
    const migrationVerify = personal.migrationVerify === true;
    const meta: ProjectionMeta = { ...environment, writable: environment.writable && !migrationVerify, migrationVerify,
      finishedMarksPv, projects, projectShelfVersion: records.shelf().revision, automationsVersion, staleIds: [...taskFailures.keys()],
      person: personal.person, presence: personal.presence, host: personal.host, coordinatorWork: personal.coordinatorWork,
      errors: [...environment.errors, ...personal.errors ?? [], ...[...taskFailures.values()].map(failure => failure.error)] };
    let proofs = full ? new RecordsMap<TaskProof>() : applyRebuiltProofs(before!.proofs, before!.rebuiltProofs);
    for (const [id, collector] of collectors) {
      if (failed.has(id) || taskFailures.has(id) || !values.has(id)) continue;
      proofs = proofs.set(id, collector.finalize(records, values.get(id)));
    }
    for (const id of [...effects.tasks.keys(), ...failed, ...taskFailures.keys()]) {
      if (failed.has(id) || taskFailures.has(id) || !values.has(id)) proofs = proofs.delete(id);
    }
    const rebuiltProofs = new Map<string, TaskProof>();
    const clearedC9Marks = new Set<string>();
    for (const id of notices.keys()) if (!records.summary(id)) notices = notices.delete(id);
    let next: HeldFrame = { generation: this.options.generation, pv, applied: through, records, values, proofs, rebuiltProofs, clearedC9Marks,
      structural, good, lastFrozen, failedTasks: taskFailures, notices, aggregate,
      deliverableTurns: full ? new RecordsMap<VersionTurnAnswers>() : before!.deliverableTurns,
      liveTurns: full ? new RecordsMap<HeldTurnStart>() : before!.liveTurns,
      derived: derivedOf(values, records), projectedSummary: projectedSummaryOf(values),
      proof: proofOf(proofs, rebuiltProofs), hasC9Mark: c9MarkOf(records, clearedC9Marks),
      requiredPv: required.next, patch: null, meta, marksDay, rev: (before?.rev ?? 0) + 1 };
    const candidates = patchCandidates(effects, changed);
    const readFrame = this.forRead(next);
    const history = new ProjectedHistory();
    const affected = full ? null : [...effects.tasks].filter(([, facets]) => facets.has('history') || facets.has('view')).map(([id]) => id);
    const turns = await finishRecordsAsync(this.deliverableTurnSteps(db, next, readFrame, affected, history));
    const view = Object.fromEntries(turns.changed.filter(id => required.next.view[id] !== pv).map(id => [id, pv]));
    if (Object.keys(view).length) {
      Object.assign(required.patch.view.upsert, view);
      required.next.view = { ...required.next.view, ...view };
    }
    next = { ...next, deliverableTurns: turns.answers, liveTurns: await finishRecordsAsync(this.liveTurnSteps(next, readFrame, candidates, history)) };
    // Publish only after the assembly transaction has ended.
    return { kind: 'publish', publish: () => {
      records.seal(this.reader.connection, this.observer);
      // Patch and initial index use the same already assembled answers. The patcher changes only at publication.
      const source = this.source(next, candidates, required.patch, changed.counts || full);
      if (full) this.patcher = new IndexPatcher();
      const patch = this.patcher.patch(source);
      next = { ...next, patch: full ? null : patch, rev: patch || full ? next.rev : before!.rev };
      this.frame = next;
      this.history.published(this.forRead(next));
      this.globalFailure = undefined;
      this.outsideChanges = false;
      this.taskFailures = taskFailures;
      for (const [id, kinds] of repairing) if (this.repairs.get(id) === kinds) this.repairs.delete(id);
      this.options.log.acknowledge('projection', through);
      const work: RoutingWorkSet = { after: before?.applied ?? 0 as ChangeSeq, through,
        tasks: new Set([...effects.tasks].filter(([id, facets]) => facets.has('seat') && !taskFailures.has(id)).map(([id]) => id)), mode: 'changed' };
      for (const [key, value] of reloadKeys) if (this.repairKeys.get(key) === value) this.repairKeys.delete(key);
      const fileRuns = coordinatorFileRunChanges(before?.records, records, change?.keys ?? keys, full);
      try { this.options.published(this.forRead(next), before && this.forRead(before), work, full, fileRuns); } catch (error) { this.options.fault?.(error); }
      this.options.timing?.({ step: 'catchUp', through, pv, full, keys: keys.length, tasks: effects.tasks.size,
        catchUpMs: performance.now() - started, requiredResources: Object.values(required.patch).reduce((n, part) => n + Object.keys(part.upsert).length, 0) });
    } };
  }
  /** An audit candidate is never published: repairs reread the latest database at the next catch-up. */
  async audit(limit = 16): Promise<void> {
    const frame = this.frame;
    if (this.closed || this.paused || this.running || this.auditing || this.taskFailures.size || this.globalFailure || !frame || !runRecordsAvailable(frame.records) || frame.applied !== this.options.log.latest) return;
    const abort = new AbortController(); this.auditAbort = abort;
    const auditing = this.auditor.tickAsync(this.options.root, frame, () => this.options.log.latest,
      { limit, timing: this.options.timing, signal: abort.signal, marks: this.observer.marks() });
    this.auditing = auditing;
    let result;
    try { result = await auditing; }
    finally { this.auditing = undefined; this.auditAbort = undefined; }
    if (result.skipped || this.closed || this.paused || this.running || frame !== this.frame || frame.applied !== this.options.log.latest) return;
    if (result.rebuiltProofs) for (const [id, proof] of result.rebuiltProofs) frame.rebuiltProofs.set(id, proof);
    if (result.clearedC9Marks) for (const id of result.clearedC9Marks) frame.clearedC9Marks.add(id);
    for (const { task, kinds } of result.repairs) this.repairs.set(task, new Set([...this.repairs.get(task) ?? [], ...kinds]));
    for (const key of result.reloadKeys) this.repairKeys.set(JSON.stringify(key), key);
    if (result.rebuild) this.outsideChanges = true;
    if (this.pendingWork(Date.now())) this.schedule();
  }
  get auditInterval(): number { return Math.max(500, 300_000 * 16 / Math.max(1, this.frame?.values.size ?? 1)); }

  /** History can read a whole subtree, while a Task's view only needs the turn facts its deliverables actually use. */
  private *deliverableTurnSteps(db: DatabaseSync, frame: HeldFrame, readFrame: PublishedFrame, affected: readonly string[] | null,
    history: ProjectedHistory): RecordWork<{ answers: HeldFrame['deliverableTurns']; changed: string[] }> {
    let answers = frame.deliverableTurns;
    const changed: string[] = [];
    const sources = taskVersionTurnSources(db, affected);
    for (const id of affected ?? sources.keys()) {
      yield;
      const versions = sources.get(id);
      let current: VersionTurnAnswers | undefined;
      if (versions) {
        try { current = yield* history.versionTurnSteps(readFrame, id, versions); }
        catch (error) {
          if (error instanceof FrozenRecordsMoved || error instanceof FrozenReadOutsideOperation) throw error;
          // Let the ordinary resource read report unavailable History without blocking the workspace index.
          this.options.fault?.(error);
        }
      }
      if (isDeepStrictEqual(answers.get(id), current)) continue;
      answers = current ? answers.set(id, current) : answers.delete(id);
      changed.push(id);
    }
    return { answers, changed };
  }

  private *liveTurnSteps(frame: HeldFrame, readFrame: PublishedFrame, candidates: Iterable<string>, history: ProjectedHistory): RecordWork<HeldFrame['liveTurns']> {
    let starts = frame.liveTurns;
    for (const id of candidates) {
      yield;
      const row = frame.projectedSummary(id);
      const working = row && row.row.lifecycle === 'active' && row.row.kind !== 'project'
        && frame.records.shelf().listed.has(row.row.projectId)
        && (row.movingRun || (frame.aggregate.children(id)?.runningBelow ?? 0) > 0 || frame.aggregate.runsBelow(id).length > 0);
      if (!working || !hasPublishedTaskRecords(frame, id)) {
        starts = starts.delete(id);
        continue;
      }
      const pv = frame.requiredPv.history[id] ?? 0;
      if (starts.get(id)?.pv === pv) continue;
      const value = yield* history.liveTurnStartSteps(readFrame, id);
      starts = starts.set(id, { pv, value });
    }
    return starts;
  }
  private source(frame: HeldFrame, candidates: Iterable<string>, requiredPv: IndexPatchDTO['requiredPv'], counts: boolean): PatchSource {
    const { aggregate, records, projectedSummary, values } = frame;
    const visible = (id: string) => aggregate.live(id) && values.has(id)
      && records.shelf().listed.has(projectedSummary(id)!.row.projectId);
    const row = (id: string) => { const value = projectedSummary(id); return value && visible(id) ? liveRow(composeRow(value, aggregate)) : undefined; };
    return { rev: frame.rev, generation: frame.generation, pv: frame.pv, candidates, requiredPv, meta: frame.meta,
      row, placements: id => { const value = frame.values.get(id); return value && visible(id) ? value.placements.filter(p => value.live.placements.has(p.id)).map(livePlacementOf) : []; },
      runs: id => { const value = frame.values.get(id); return value && visible(id) ? value.runs.filter(run => value.live.runs.has(run.id)).map(liveRunOf) : []; },
      home: id => { const value = frame.aggregate.home(id), after = frame.aggregate.homeAfter(id); return value && value.section !== 'done' && after !== undefined && visible(id) ? { row: value, after } : undefined; },
      children: id => frame.aggregate.children(id),
      liveTurnStart: id => frame.liveTurns.get(id)?.value,
      counts: counts ? frame.aggregate.counts() : null };
  }
  index(): string {
    const frame = this.frame;
    if (!frame) throw new Error('Projection has not started');
    const source = this.source(frame, frame.records.taskIds(), emptyPatch(), true);
    const ids = [...frame.records.taskIds()];
    const liveTurnStarts = Object.fromEntries(ids.flatMap(id => { const turn = source.liveTurnStart(id); return turn ? [[id, turn]] : []; }));
    const value: ProjectedIndexDTO = { restoreId: restoreId(this.options.root), generation: frame.generation, sourcePv: frame.pv, rev: frame.rev,
      ...frame.meta, requiredPv: frame.requiredPv, tasks: ids.flatMap(id => source.row(id) ?? []),
      placements: ids.flatMap(id => [...source.placements(id)]), runs: ids.flatMap(id => [...source.runs(id)]),
      home: [...frame.aggregate.homeIds()].flatMap(id => source.home(id)?.row ?? []),
      liveTurnStarts,
      counts: { ...frame.aggregate.counts(), children: Object.fromEntries(ids.flatMap(id => { const count = frame.aggregate.children(id); return count ? [[id, count]] : []; })) } };
    return JSON.stringify(value);
  }
  /** Stop reservations while already admitted writes and the current assembly finish. */
  pause(): void { this.paused = true; this.auditAbort?.abort(); this.unsubscribe?.(); if (this.timer) { clearTimeout(this.timer); this.timer = undefined; } }
  /** Apply the last committed range once, outside admission, then stop all reservations. */
  drain(): Promise<void> {
    return this.draining ??= (async () => {
      this.pause();
      try {
        await this.running?.catch(() => {});
        if (!this.closed) try { await atFrozenReadPoint(() => this.build(false)); } catch (error) { this.publishFailure(error); }
      } finally { this.stop(); }
    })();
  }
  stop(): void { this.closed = true; this.pause(); }
  async close(): Promise<void> {
    this.stop();
    try { await this.draining; await this.running; await this.auditing; }
    finally { this.release(); this.observer.close(); this.assemblyReader.close(); this.reader.close(); }
  }
}
