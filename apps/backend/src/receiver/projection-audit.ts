/** A bounded audit between catch-ups. Its read candidate is evidence; only a later catch-up may publish a repair. */
import type { DatabaseSync } from 'node:sqlite';
import { openControlDatabase, type ChangeKey, type ChangeSeq } from '@alpacawork/db';
import { fieldCatalog, fieldDefSchema } from '@alpacawork/contract';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { finishRecords, type RecordWork } from './record-work.js';
import { recordVersionOf, type PublishedFrame, type RecordsReader, type TaskDerived } from './projection-contract.js';
import { DatabaseWorkspaceRecords, ownerLookup } from './workspace-records.js';
import { auditCandidate } from './projection-audit-reader.js';
import { bundleReadsForKey, joinedMessagesAt, readPoint, recordKeys } from './workspace-records-sql.js';
import { createProofCollector, verifyTaskProof, type TaskProof } from './projection-proof.js';
import { deriveTask, keptProjection } from './screen-derive.js';
import { repairScreenAggregate, verifyScreenAggregate, type AggregateFacts, type AggregateSnapshot } from './screen-aggregate.js';
import { withFrozenReads } from './frozen-records.js';
import { aggregateFactsOf } from './workspace-aggregate-facts.js';

export type ProjectionRepairKind = 'records' | 'derived' | 'aggregate' | 'membership' | 'order';
export interface ProjectionRepair { readonly task: string; readonly kinds: ReadonlySet<ProjectionRepairKind> }
export interface ProjectionAuditResult {
  readonly skipped: boolean;
  readonly tasks: readonly string[];
  readonly repairs: readonly ProjectionRepair[];
  /** Re-discover and reload these bundles at the latest catch-up read point, never reuse the audit candidate. */
  readonly reloadTasks: readonly string[];
  readonly reloadKeys: readonly ChangeKey[];
  /** True when `readsAsDelta(db, [])` failed (e.g. outside-server edits, schema change, or sequence gap). */
  readonly rebuild?: boolean;
  /** Proofs rebuilt after an input-tag mismatch passed re-derivation against the published records. */
  readonly rebuiltProofs?: ReadonlyMap<string, TaskProof>;
  /** Tasks whose C9 full-bundle check passed and whose mark can be cleared. */
  readonly clearedC9Marks?: ReadonlySet<string>;
}
export interface ProjectionAuditOptions {
  /** The caller chooses its tick interval and limit so a complete sweep takes about ten minutes. */
  readonly limit?: number;
  readonly timing?: (facts: Record<string, unknown>) => void;
}
export interface AsyncProjectionAuditOptions extends ProjectionAuditOptions {
  /** Yield after this much work, at the next record assembly checkpoint. */
  readonly sliceMs?: number;
  readonly signal?: AbortSignal;
}
type AuditStats = {
  recordChanges: number;
  fallbackTasks: number;
  rederivedTasks: number;
  c9Checks: number;
  rebuiltProofs: number;
  clearedC9Marks: number;
  aggregateFallbacks: number;
};
const skipped = (): ProjectionAuditResult => ({ skipped: true, tasks: [], repairs: [], reloadTasks: [], reloadKeys: [] });
const canonical = (keys: readonly ChangeKey[]) => [...new Map(keys.map(key => [JSON.stringify(key), key])).values()];

/** Allocation-free deep strict equality for acyclic projection values (avoids `Object.keys` arrays per object). */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (Array.isArray(a)) {
    const arrB = b as unknown[];
    if (a.length !== arrB.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], arrB[i])) return false;
    return true;
  }
  if (a instanceof Map) {
    const mapB = b as Map<unknown, unknown>;
    if (a.size !== mapB.size) return false;
    for (const [k, v] of a) if (!mapB.has(k) || !same(v, mapB.get(k))) return false;
    return true;
  }
  if (a instanceof Set) {
    const setB = b as Set<unknown>;
    if (a.size !== setB.size) return false;
    let unmatchedA: unknown[] | undefined;
    for (const v of a) {
      if (setB.has(v)) continue;
      if (typeof v !== 'object' || v === null) return false;
      (unmatchedA ??= []).push(v);
    }
    if (!unmatchedA) return true;
    const unmatchedB: unknown[] = [];
    for (const v of setB) {
      if (a.has(v)) continue;
      if (typeof v !== 'object' || v === null) return false;
      unmatchedB.push(v);
    }
    if (unmatchedA.length !== unmatchedB.length) return false;
    const matched = new Uint8Array(unmatchedB.length);
    for (let i = 0; i < unmatchedA.length; i++) {
      let found = false;
      for (let j = 0; j < unmatchedB.length; j++) {
        if (!matched[j] && same(unmatchedA[i], unmatchedB[j])) {
          matched[j] = 1;
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
    return true;
  }
  if (a instanceof Date) return Object.is(a.getTime(), (b as Date).getTime());
  if (a instanceof RegExp) return a.source === (b as RegExp).source && a.flags === (b as RegExp).flags;
  if (ArrayBuffer.isView(a)) {
    const viewB = b as ArrayBufferView;
    if (a.byteLength !== viewB.byteLength) return false;
    const bytesA = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const bytesB = new Uint8Array(viewB.buffer, viewB.byteOffset, viewB.byteLength);
    for (let i = 0; i < bytesA.length; i++) if (bytesA[i] !== bytesB[i]) return false;
    return true;
  }
  const objA = a as Record<string, unknown>, objB = b as Record<string, unknown>;
  let countA = 0;
  for (const key in objA) {
    if (!Object.hasOwn(objA, key)) continue;
    countA++;
    if (!Object.hasOwn(objB, key) || !same(objA[key], objB[key])) return false;
  }
  let countB = 0;
  for (const key in objB) if (Object.hasOwn(objB, key)) countB++;
  return countA === countB;
}

function* relationSteps(records: RecordsReader, id: string): RecordWork<unknown> {
  const bundle = records.bundle(id);
  if (!bundle) return undefined;
  const collect = function* <T>(items: readonly T[], read: (item: T) => unknown): RecordWork<unknown[]> {
    const values: unknown[] = [];
    for (const item of items) { values.push(read(item)); yield; }
    return values;
  };
  const links = { parent: records.parent(id), project: records.projectOf(id), scopes: records.scopes(id), children: records.children(id),
    dependents: records.dependents(id), senders: records.sendersTo(id), targets: records.targetsFromAll(id),
    causes: records.returnsByCauseTask(id), questions: records.questionsByDestination(id), history: records.historyReferrers(id),
    schema: bundle.task.meta.kind === 'project' ? records.schemaOf(id) : undefined, schemaUsers: records.schemaUsers(id) };
  yield;
  const logs = yield* collect(bundle.task.meta.log, log => [log.id, records.logOwner(log.id)]);
  const placements = yield* collect(bundle.placements, item => [item.id, records.placementOwner(item.id), records.placementWritesTo(item.id)]);
  const runs = yield* collect(bundle.runs, item => [item.id, records.runOwner(item.id), records.runReferrers(item.id), records.joinedMessages(item.id),
    (records as DatabaseWorkspaceRecords).inputsByInstruction(item.id)]);
  const requests = yield* collect(bundle.requests, item => [item.id, records.requestOwner(item.id), records.runByRequest(item.id),
    records.closedRequest(item.id), records.deliveriesByWakeRequest(item.id)]);
  const returns = yield* collect(bundle.returns, item => [item.id, records.returnOwner(item.id)]);
  const messages = yield* collect(bundle.dialogues, item => [item.messageId, records.dialogueTasks(item.messageId), records.messageTasks(item.messageId), records.coordinatorRun(item.messageId)]);
  return { ...links, logs, placements, runs, requests, returns, messages };
}
function totals(aggregate: AggregateSnapshot, id: string): unknown {
  return { children: aggregate.children(id), usage: aggregate.usageBelow(id), runs: aggregate.runsBelow(id),
    running: aggregate.runningRuns(id), working: aggregate.workingBelow(id), moved: aggregate.movedAt(id) };
}

export class ProjectionAudit {
  private taskCursor = '';
  private fieldCursor = '';
  private conversationCursor = '';
  private taskIds?: Iterator<string>;
  private fieldIds?: Iterator<string>;
  private conversationIds?: Iterator<string>;
  private alternate = false;
  private takePublished(kind: 'task' | 'field' | 'conversation', records: DatabaseWorkspaceRecords, count: number): string[] {
    const take = (values: Iterable<string>) => values[Symbol.iterator]();
    const name = `${kind}Ids` as const;
    this[name] ??= take(kind === 'task' ? records.taskIds() : kind === 'field' ? records.catalog().keys() : records.conversationIds());
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const next = this[name]!.next();
      if (next.done) { this[name] = undefined; break; }
      ids.push(next.value);
    }
    return ids;
  }
  private active = false;
  /** The synchronous entry point drains exactly the same checkpoints as the asynchronous audit. */
  tick(db: DatabaseSync, frame: PublishedFrame, latest: () => ChangeSeq, options: ProjectionAuditOptions = {}): ProjectionAuditResult {
    if (this.active || frame.applied !== latest()) return skipped();
    const started = performance.now();
    const { result, stats } = withFrozenReads(() => readPoint(db, () => finishRecords(this.steps(db, frame, options))));
    return this.complete(frame, latest, result, started, options, stats);
  }
  /** A dedicated connection keeps one coherent read snapshot without holding the writer's connection across yields. */
  tickAsync(root: string, frame: PublishedFrame, latest: () => ChangeSeq,
    options: AsyncProjectionAuditOptions = {}): Promise<ProjectionAuditResult> {
    return withFrozenReads(() => this.readTick(root, frame, latest, options));
  }
  private async readTick(root: string, frame: PublishedFrame, latest: () => ChangeSeq,
    options: AsyncProjectionAuditOptions): Promise<ProjectionAuditResult> {
    if (this.active || options.signal?.aborted || frame.applied !== latest()) return skipped();
    this.active = true;
    const started = performance.now(), budget = Math.max(0, options.sliceMs ?? 4);
    let db: DatabaseSync | undefined, work: RecordWork<{ result: ProjectionAuditResult; stats: AuditStats }> | undefined;
    let yields = 0, maxSliceMs = 0, sliceStarted = started;
    try {
      db = openControlDatabase(root, { busyTimeoutMs: 0 }, true);
      db.exec('BEGIN');
      work = this.steps(db, frame, options);
      while (true) {
        if (options.signal?.aborted || frame.applied !== latest()) return skipped();
        const step = work.next();
        const elapsed = performance.now() - sliceStarted;
        maxSliceMs = Math.max(maxSliceMs, elapsed);
        if (step.done) {
          db.exec('COMMIT');
          return this.complete(frame, latest, step.value.result, started, options, { yields, maxSliceMs, ...step.value.stats });
        }
        if (elapsed >= budget) {
          yields++;
          await nextTurn();
          sliceStarted = performance.now();
        }
      }
    } finally {
      try { work?.return(undefined as never); }
      finally {
        try { if (db?.isTransaction) db.exec('ROLLBACK'); }
        finally { db?.close(); this.active = false; }
      }
    }
  }
  private *steps(db: DatabaseSync, frame: PublishedFrame, options: ProjectionAuditOptions): RecordWork<{ result: ProjectionAuditResult; stats: AuditStats }> {
    if (!(frame.records instanceof DatabaseWorkspaceRecords)) throw new Error('Projection audit requires database-backed records');
    const original = frame.records, aggregate = frame.aggregate as AggregateSnapshot;
    const limit = Math.max(1, Math.floor(options.limit ?? 10));
    this.alternate = !this.alternate;
    const dbLimit = limit === 1 ? Number(this.alternate) : Math.ceil(limit / 2), oldLimit = limit - dbLimit;
    const rows = db.prepare('SELECT external_id FROM tasks WHERE external_id>? ORDER BY external_id LIMIT ?').all(this.taskCursor, dbLimit);
    if (dbLimit) this.taskCursor = rows.length ? String(rows.at(-1)!.external_id) : '';
    const tasks = [...new Set([...rows.map(row => String(row.external_id)), ...this.takePublished('task', original, oldLimit)])];
    const fieldRows = db.prepare('SELECT id FROM field_defs WHERE id>? ORDER BY id LIMIT 1').all(this.fieldCursor);
    this.fieldCursor = fieldRows.length ? String(fieldRows[0]!.id) : '';
    const fields = [...new Set([...fieldRows.map(row => String(row.id)), ...this.takePublished('field', original, 1)])];
    const conversationRows = db.prepare('SELECT id FROM coordinator_conversations WHERE id>? ORDER BY id LIMIT 1').all(this.conversationCursor);
    this.conversationCursor = conversationRows.length ? String(conversationRows[0]!.id) : '';
    const conversations = [...new Set([...conversationRows.map(row => String(row.id)), ...this.takePublished('conversation', original, 1)])];
    const repairs = new Map<string, Set<ProjectionRepairKind>>();
    const add = (id: string, kind: ProjectionRepairKind) => { const kinds = repairs.get(id) ?? new Set(); kinds.add(kind); repairs.set(id, kinds); };
    const repairKeys: ChangeKey[] = [];
    const rebuiltProofs = new Map<string, TaskProof>();
    const clearedC9Marks = new Set<string>();
    const stats: AuditStats = { recordChanges: 0, fallbackTasks: 0, rederivedTasks: 0, c9Checks: 0, rebuiltProofs: 0, clearedC9Marks: 0, aggregateFallbacks: 0 };
    yield;

    // Stage 1: check delta preconditions and resolve any unseen `record_changes` rows committed without catch-up.
    const rebuild = !original.readsAsDelta(db, []).delta;
    const unseen = original.readUnseenRecordChanges(db);
    stats.recordChanges = unseen.length;
    if (unseen.length) {
      const joined = joinedMessagesAt(db);
      for (const row of unseen) {
        yield;
        const decoded = original.decodeRecordChange(db, row);
        const normalized = recordKeys(db, decoded.keys);
        for (const owner of decoded.extraOwners) add(owner, 'records');
        for (const reqId of decoded.closedRequests) {
          const sender = db.prepare(`SELECT caller.task_id FROM runs r JOIN runs caller ON caller.id=CAST(substr(r.caller_run,2) AS INTEGER)
            WHERE r.request_id=? AND r.attempt=0`).get(reqId);
          if (sender?.task_id != null) add(String(sender.task_id), 'records');
        }
        for (const key of normalized) {
          repairKeys.push(key);
          if (key.kind === 'project_field') { add(key.id, 'records'); continue; }
          if (key.kind === 'conversation' || key.kind === 'field_def' || key.kind === 'automation' || key.kind === 'automation_run'
            || key.kind === 'automation_signal' || key.kind === 'person' || key.kind === 'tally' || key.kind === 'config'
            || key.kind === 'files' || key.kind === 'activity') continue;
          const resolved = ownerLookup[key.kind](db, [key.id]).get(key.id);
          if (resolved?.task) add(resolved.task, 'records');
          const keyOwners = resolved?.task ? [resolved.task, ...decoded.extraOwners] : decoded.extraOwners;
          const messages = resolved?.coordinator ? [resolved.coordinator] : [];
          if (key.kind === 'deliverable' || key.kind === 'request' || key.kind === 'run' || messages.length) {
            for (const [task] of bundleReadsForKey(db, key, keyOwners, {
              messages,
              messageTasks: id => original.messageTasks(id),
              joinedToRequest: id => joined({ request: id }),
            })) add(task, 'records');
          }
        }
        for (const convId of decoded.conversations) {
          repairKeys.push({ kind: 'conversation', id: convId }, { kind: 'person', id: 'coordinator' });
          for (const [task] of bundleReadsForKey(db, { kind: 'conversation', id: convId }, [], {
            messageTasks: id => original.messageTasks(id),
          })) add(task, 'records');
        }
      }
    }

    // Stage 2: per-Task proof check, re-derivation on input mismatch, C9 full-bundle check, or fallback.
    const fallbackTasks: string[] = [];
    const redDerived = new Map<string, TaskDerived | undefined>();
    for (const id of tasks) {
      yield;
      const proof = frame.proof?.(id);
      if (!proof) {
        fallbackTasks.push(id);
        continue;
      }
      const verdict = verifyTaskProof(original, id, frame.projectedSummary(id), proof);
      if (verdict === 'held-mismatch') {
        if (original.heldRecordTag(id) !== proof.heldRecords) add(id, 'records');
        if (recordVersionOf(frame.projectedSummary(id)) !== proof.heldDerived) add(id, 'derived');
      } else if (verdict === 'input-mismatch') {
        stats.rederivedTasks++;
        const collector = createProofCollector(original);
        const tracked = collector.wrap(original);
        const recomputed = original.summary(id) ? deriveTask(tracked, id) : undefined;
        const frozen = original.frozenBefore(id);
        const projected = recomputed && frozen ? keptProjection(recomputed) : recomputed;
        const derivedOk = same(frame.projectedSummary(id), projected);
        const frozenOk = !frozen || same(frozen, original.recomputeFrozenFacts(id, tracked));
        if (!derivedOk) add(id, 'derived');
        if (!frozenOk) add(id, 'records');
        if (derivedOk && frozenOk) {
          rebuiltProofs.set(id, collector.finalize(original, id, frame.projectedSummary(id)));
          stats.rebuiltProofs++;
        }
        redDerived.set(id, recomputed);
      }
      // External folder observations sit outside SQLite triggers.
      if (original.summary(id)) {
        if (original.observedTaskFileVersion(id) !== (original.summary(id)?.fileVersion ?? null)) add(id, 'records');
        if (original.runFilesStale(id)) {
          add(id, 'records');
          for (const run of original.taskFact(id, 'watchedRuns') ?? []) repairKeys.push({ kind: 'activity', id: run.id });
        }
      }
      // C9 mark: re-read only this Task's full bundle at the audit read point (no discovery, no derivation).
      if (frame.hasC9Mark?.(id) ?? original.hasC9Mark(id)) {
        stats.c9Checks++;
        const full = original.readFullBundleForC9(db, id);
        const frozen = original.frozenBefore(id);
        const bundleOk = frozen
          ? same(frozen, full?.frozen)
          : same(original.residentTaskRecords(id)?.bundle, full?.bundle);
        if (bundleOk) {
          clearedC9Marks.add(id);
          stats.clearedC9Marks++;
        } else {
          add(id, 'records');
        }
      }
    }

    // Fallback (only for Tasks without a proof, e.g. missing/deleted Tasks or synthetic frames).
    stats.fallbackTasks = fallbackTasks.length;
    const fallbackObserved = new Map<string, {
      value: TaskDerived | undefined;
      links: unknown;
      facts: AggregateFacts | undefined;
      scopes: ReadonlyMap<string, readonly string[]>;
    }>();
    if (fallbackTasks.length) {
      const fresh = auditCandidate(db, original, fallbackTasks, []);
      const observed = yield* fresh.readSteps(function* (id) {
        const value = fresh.reader.summary(id) ? deriveTask(fresh.reader, id) : undefined;
        yield;
        const links = original.isFrozen(id) ? undefined : yield* relationSteps(fresh.reader, id);
        const facts = value ? aggregateFactsOf(fresh.reader, id) : undefined;
        const scopes = new Map([id, ...(original.summary(id) ? original.ancestors(id) : [])].map(target =>
          [target, fresh.reader.summary(target) ? fresh.reader.scopes(target) : []]));
        return { value, links, facts, scopes };
      });
      let relationMismatch = false;
      for (const id of fallbackTasks) {
        yield;
        const item = observed.get(id)!;
        fallbackObserved.set(id, item);
        const frozen = original.frozenBefore(id);
        const projected = item.value && frozen ? keptProjection(item.value) : item.value;
        if (!same(frame.projectedSummary(id), projected)) add(id, 'derived');
        if (!frozen && !same(yield* relationSteps(original, id), item.links)) { add(id, 'records'); relationMismatch = true; }
      }
      if (relationMismatch) repairKeys.push(...fresh.keys());
      for (const id of fresh.loaded) {
        const frozen = original.frozenBefore(id);
        if (frozen
          ? !same(frozen, fresh.records().frozenAuditFacts(id))
          : !same(original.residentTaskRecords(id)?.bundle, fresh.records().residentTaskRecords(id)?.bundle)) add(id, 'records');
        yield;
      }
    }

    // Every-tick stage (forward-only reverse index check, DB-free, no thaw).
    for (const id of tasks) {
      yield;
      if (!original.verifyReverseIndexes(id)) add(id, 'records');
    }

    // Every-tick stage (aggregate, membership, order check on all selected Tasks, DB-free, no thaw).
    // Verify the published aggregate is already a fixed point without allocating rebuilt trees; only fall back
    // to `repairScreenAggregate` when the fixed-point check rejects.
    const contributions = new Map<string, TaskDerived['contribution'] | undefined>();
    const facts = new Map<string, AggregateFacts | undefined>();
    for (let i = 0; i < tasks.length; i++) {
      const id = tasks[i]!;
      const fallback = fallbackObserved.get(id);
      if (fallback) {
        contributions.set(id, fallback.value?.contribution);
        facts.set(id, fallback.facts);
      } else {
        const published = frame.projectedSummary(id);
        contributions.set(id, redDerived.has(id) ? redDerived.get(id)?.contribution : published?.contribution);
        facts.set(id, published && original.summary(id) ? aggregateFactsOf(original, id) : undefined);
      }
    }
    yield;
    if (!verifyScreenAggregate(aggregate, tasks, contributions, facts)) {
      stats.aggregateFallbacks++;
      const changes = new Map<string, { before: TaskDerived['contribution'] | undefined; after: TaskDerived['contribution'] | undefined }>();
      for (const id of tasks) changes.set(id, { before: frame.projectedSummary(id)?.contribution, after: contributions.get(id) });
      const rebuilt = repairScreenAggregate(aggregate, tasks.map(task => ({ task, kind: 'aggregate' })), changes, facts).next;
      for (const id of tasks) for (const target of [id, ...(original.summary(id) ? original.ancestors(id) : [])]) {
        yield;
        if (!same(totals(aggregate, target), totals(rebuilt, target))) add(id, 'aggregate');
        const beforePages = aggregate.pageScopes(target), afterPages = rebuilt.pageScopes(target);
        if (!same([aggregate.live(target), aggregate.home(target), beforePages], [rebuilt.live(target), rebuilt.home(target), afterPages])) add(id, 'membership');
        if (aggregate.homeAfter(target) !== rebuilt.homeAfter(target)
          || [...new Set([...beforePages, ...afterPages])].some(scope => aggregate.pageAfter(scope, target) !== rebuilt.pageAfter(scope, target))) add(id, 'order');
        const fallbackScopes = fallbackObserved.get(id)?.scopes.get(target);
        const scopes = new Set([...(original.summary(target) ? original.scopes(target) : []), ...(fallbackScopes ?? [])]);
        for (const scope of scopes) if (!same(aggregate.scopeCounts(scope), rebuilt.scopeCounts(scope))) add(id, 'aggregate');
      }
    }

    // Every-tick stage: field_defs (1/tick) and conversations (1/tick).
    for (const field of fields) {
      yield;
      const row = db.prepare('SELECT definition FROM field_defs WHERE id=?').get(field);
      const parsed = row ? [fieldDefSchema.parse(JSON.parse(String(row.definition)))] : [];
      const freshDef = fieldCatalog(parsed).get(field);
      if (!same(original.catalog().get(field), freshDef)) {
        repairKeys.push({ kind: 'field_def', id: field });
        for (const project of original.fieldUsers(field)) add(project, 'records');
        for (const proj of db.prepare('SELECT DISTINCT t.external_id FROM project_fields pf JOIN tasks t ON t.id=pf.project_task_id WHERE pf.field_id=?').all(field)) {
          add(String(proj.external_id), 'records');
        }
      }
    }
    for (const conversation of conversations) {
      yield;
      if (!original.verifyConversation(db, conversation)) {
        repairKeys.push({ kind: 'conversation', id: conversation }, { kind: 'person', id: 'coordinator' });
      }
    }

    return {
      result: {
        skipped: false,
        tasks,
        repairs: [...repairs].map(([task, kinds]) => ({ task, kinds })),
        reloadTasks: [...repairs].filter(([, kinds]) => kinds.has('records')).map(([id]) => id),
        reloadKeys: canonical(repairKeys),
        ...(rebuild ? { rebuild: true } : {}),
        rebuiltProofs,
        clearedC9Marks,
      },
      stats,
    };
  }
  private complete(frame: PublishedFrame, latest: () => ChangeSeq, result: ProjectionAuditResult, started: number,
    options: ProjectionAuditOptions, scheduling: Record<string, number> = {}): ProjectionAuditResult {
    if (frame.applied !== latest()) return skipped();
    if (result.rebuild || result.repairs.length || result.reloadKeys.length) console.error('Projection audit found stale values',
      { ...(result.rebuild ? { rebuild: true } : {}), repairs: result.repairs.map(repair => ({ task: repair.task, kinds: [...repair.kinds] })), keys: result.reloadKeys });
    options.timing?.({ step: 'projection-audit', tasks: result.tasks.length, repairs: result.repairs.length,
      keys: result.reloadKeys.length, auditMs: performance.now() - started, ...scheduling });
    return result;
  }
}
