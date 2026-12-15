/**
 * Unified derivation reader and compact derivation proofs based on `recordVersionOf` identity tokens.
 *
 * `DerivationReader` owns both read resolution (retained successful/frozen facts, lazy evaluation, successor lookups)
 * and proof recording in one concrete class without outer Proxies. Each proof stores only bitmasks, parallel opaque
 * version tokens, and primitive results — never references to bundles, frozen records, derived values, or earlier frames.
 */
import { deepFreeze } from '@alpacawork/core';
import type { FieldCatalog, ReadRunRecord, RunId } from '@alpacawork/contract';
import type { ControlRunDTO, ControlTreeDTO, ProjectionVersion } from '@alpacawork/contract/control';
import type { CoordinatorRunRecord, DeepReadonly } from '@alpacawork/contract/run';
import type { StoredRequestFacts } from '@alpacawork/runs';
import type { ProjectShelf } from '../control/project-shelf.js';
import type { seatSettings } from '../control/wake.js';
import {
  PROOF_OWNER_INDEXES, PROOF_PART_NAMES, TASK_SUMMARY_FIELDS, recordVersionOf,
  type CoordinatorRunFact, type ProjectedTaskSummary, type ProofOwnerIndex, type ProofOwnerInputs, type ProofPartName,
  type ProofTaskInputs, type RecordsReader, type TaskBundle, type TaskDerived, type TaskId, type TaskProof,
  type TaskRecordPart, type TaskRecordParts, type TaskSummary, type TaskSummaryFacts,
} from './projection-contract.js';
import { ancestorsOf, parentOf, projectOf, schemaOf, scopesOf } from './task-tree.js';
import { heldTaskFact, type DatabaseWorkspaceRecords, type FrozenTaskRecords, type HeldTaskRecords } from './workspace-records.js';

export type { ProofOwnerIndex, ProofPartName, TaskProof } from './projection-contract.js';

export type ProofVerdict = 'ok' | 'held-mismatch' | 'input-mismatch';

// Compile-time exhaustiveness checks: bitmasks require exact alignment between the tuples and the contract unions.
type AssertNever<T extends never> = T;
export type _CheckProofPartExhaustive = AssertNever<
  Exclude<ProofPartName, (typeof PROOF_PART_NAMES)[number]> | Exclude<(typeof PROOF_PART_NAMES)[number], ProofPartName>
>;
export type _CheckSummaryFieldExhaustive = AssertNever<
  Exclude<keyof TaskSummary, (typeof TASK_SUMMARY_FIELDS)[number]> | Exclude<(typeof TASK_SUMMARY_FIELDS)[number], keyof TaskSummary>
>;

const EMPTY: readonly never[] = deepFreeze([]);

const PART_BIT: Record<ProofPartName, number> = Object.assign(
  Object.create(null) as Record<ProofPartName, number>,
  Object.fromEntries(PROOF_PART_NAMES.map((name, index) => [name, index])),
);

const SUMMARY_FIELD_BIT: Record<keyof TaskSummary, number> = Object.assign(
  Object.create(null) as Record<keyof TaskSummary, number>,
  Object.fromEntries(TASK_SUMMARY_FIELDS.map((name, index) => [name, index])),
);

const OWNER_INDEX_SLOT: Record<ProofOwnerIndex, number> = Object.assign(
  Object.create(null) as Record<ProofOwnerIndex, number>,
  Object.fromEntries(PROOF_OWNER_INDEXES.map((name, index) => [name, index])),
);

const SCHEMA_PART_MASK = 1 << PART_BIT.schema;
const BUNDLE_PART_MASK = 1 << PART_BIT.bundle;
const UNCLOSED_SENT_PART_MASK = 1 << PART_BIT.unclosedSent;
const SUMMARY_ID_BIT = SUMMARY_FIELD_BIT.id;

/** Single table mapping `taskFact` names to the bit of the bundle part they read. */
const TASK_FACT_PART_MASK: { readonly [K in keyof TaskSummaryFacts]: number } = {
  unfinished: 1 << PART_BIT.unfinished,
  menuRunning: 1 << PART_BIT.runs,
  watchedRuns: 1 << PART_BIT.runs,
  searchText: 1 << PART_BIT.task,
  finishedAt: 1 << PART_BIT.task,
  reset: 1 << PART_BIT.reset,
};

/** Precomputed bitmasks expanding composite `recordParts` selections to every sub-part read with them. */
const RECORD_PART_MASK: Record<TaskRecordPart, number> = Object.assign(
  Object.create(null) as Record<TaskRecordPart, number>,
  Object.fromEntries(PROOF_PART_NAMES.map(name => [name, 1 << PART_BIT[name]])),
  {
    runs: (1 << PART_BIT.runs) | (1 << PART_BIT.resultStates) | (1 << PART_BIT.headRunIds),
    returns: (1 << PART_BIT.returns) | (1 << PART_BIT.returnCauseTasks),
    checklist: (1 << PART_BIT.checklist) | (1 << PART_BIT.checklistVerdictVersions),
  },
);

/** Single rule for any observed value's proof tag: object identity token for objects, value itself for primitives. */
const valueTag = (value: unknown): unknown =>
  typeof value === 'object' && value !== null ? recordVersionOf(value) : value;

const retainedRuns = new WeakMap<TaskBundle['runs'], ReadonlyMap<string, TaskBundle['runs'][number]>>();
const sentParts = new Set(['unclosedSent'] as const);

function buildPartTags(
  records: DatabaseWorkspaceRecords,
  task: TaskId,
  mask: number,
  priorMask: number,
  priorTags: readonly unknown[],
): readonly unknown[] {
  if (mask === 0) return EMPTY;
  if (mask === priorMask) return priorTags;
  const tags: unknown[] = [];
  let priorIndex = 0;
  for (let bits = mask; bits !== 0; bits &= bits - 1) {
    const low = bits & -bits;
    if (priorMask & low) {
      tags.push(priorTags[priorIndex++]);
    } else {
      const bit = 31 - Math.clz32(low);
      tags.push(records.partTag(task, PROOF_PART_NAMES[bit]!));
    }
  }
  return tags;
}

function buildFieldTags(
  records: DatabaseWorkspaceRecords,
  task: TaskId,
  mask: number,
  priorMask: number,
  priorTags: readonly unknown[],
): readonly unknown[] {
  if (mask === 0) return EMPTY;
  if (mask === priorMask) return priorTags;
  const summary = (mask & ~priorMask) !== 0 ? records.summary(task) : undefined;
  const tags: unknown[] = [];
  let priorIndex = 0;
  for (let bits = mask; bits !== 0; bits &= bits - 1) {
    const low = bits & -bits;
    if (priorMask & low) {
      tags.push(priorTags[priorIndex++]);
    } else {
      const bit = 31 - Math.clz32(low);
      tags.push(valueTag(summary?.[TASK_SUMMARY_FIELDS[bit]!]));
    }
  }
  return tags;
}

/** Compact recorder of `DerivationReader` inputs; `seedFrom` holds a reference to the prior proof and merges in `finalize`. */
export class ProofRecorder {
  private prior?: TaskProof;
  private tasks?: Map<TaskId, { partMask: number; fieldMask: number }>;
  private runs?: Set<RunId>;
  private runByRequest?: Map<string, RunId | undefined>;
  private owners?: (Map<string, TaskId | undefined> | undefined)[];
  private settings = false;
  private summaryProxies?: WeakMap<TaskSummary, TaskSummary>;

  // One shared handler per recorder; the task ID is read from `object.id`.
  // Contract: every TaskSummary carries all fields (via summarizeTask), and callers never embed this Proxy in derived output.
  private readonly summaryHandler: ProxyHandler<TaskSummary> = {
    get: (object, prop, receiver) => {
      if (typeof prop === 'string') {
        const bit = SUMMARY_FIELD_BIT[prop as keyof TaskSummary];
        if (bit !== undefined) this.addSummaryFieldBit(object.id, bit);
      }
      return Reflect.get(object, prop, receiver);
    },
  };

  seedFrom(proof: TaskProof): void {
    this.prior = proof;
  }

  addPartMask(task: TaskId, mask: number): void {
    if (mask === 0) return;
    let map = this.tasks;
    if (!map) this.tasks = map = new Map();
    let entry = map.get(task);
    if (!entry) {
      entry = { partMask: mask, fieldMask: 0 };
      map.set(task, entry);
    } else {
      entry.partMask |= mask;
    }
  }

  addRecordParts(task: TaskId, selection: ReadonlySet<TaskRecordPart>): void {
    let mask = 0;
    for (const part of selection) mask |= RECORD_PART_MASK[part];
    if (mask !== 0) this.addPartMask(task, mask);
  }

  addSummaryFieldBit(task: TaskId, bit: number): void {
    const mask = 1 << bit;
    let map = this.tasks;
    if (!map) this.tasks = map = new Map();
    let entry = map.get(task);
    if (!entry) {
      entry = { partMask: 0, fieldMask: mask };
      map.set(task, entry);
    } else {
      entry.fieldMask |= mask;
    }
  }

  trackSummary(task: TaskId, summary: TaskSummary | undefined): TaskSummary | undefined {
    this.addSummaryFieldBit(task, SUMMARY_ID_BIT);
    if (!summary) return summary;
    let proxies = this.summaryProxies;
    if (!proxies) this.summaryProxies = proxies = new WeakMap();
    let proxy = proxies.get(summary);
    if (!proxy) {
      proxy = new Proxy(summary, this.summaryHandler);
      proxies.set(summary, proxy);
    }
    return proxy;
  }

  addRun(run: RunId): void {
    let set = this.runs;
    if (!set) this.runs = set = new Set();
    set.add(run);
  }

  addRunByRequest(request: string, run: RunId | undefined): void {
    let map = this.runByRequest;
    if (!map) this.runByRequest = map = new Map();
    map.set(request, run);
  }

  addOwner(index: ProofOwnerIndex, id: string, owner: TaskId | undefined): void {
    const slot = OWNER_INDEX_SLOT[index];
    let buckets = this.owners;
    if (!buckets) this.owners = buckets = new Array<Map<string, TaskId | undefined> | undefined>(PROOF_OWNER_INDEXES.length);
    let map = buckets[slot];
    if (!map) buckets[slot] = map = new Map();
    map.set(id, owner);
  }

  addSettings(): void {
    this.settings = true;
  }

  private finalizeTasks(records: DatabaseWorkspaceRecords, selfId: TaskId): readonly ProofTaskInputs[] {
    const priorTasks = this.prior?.tasks;
    const recorded = this.tasks;
    if (!recorded?.size) return priorTasks ?? EMPTY;

    if (!priorTasks?.length) {
      const out: ProofTaskInputs[] = [];
      for (const [task, entry] of recorded) {
        // The Task's own non-schema records are guarded by `heldRecords` so freezing `selfId` keeps one consistent token.
        const partMask = task === selfId ? (entry.partMask & SCHEMA_PART_MASK) : entry.partMask;
        const fieldMask = task === selfId ? 0 : entry.fieldMask;
        if (partMask === 0 && fieldMask === 0) continue;
        out.push({
          task,
          partMask,
          partTags: buildPartTags(records, task, partMask, 0, EMPTY),
          fieldMask,
          fieldTags: buildFieldTags(records, task, fieldMask, 0, EMPTY),
        });
      }
      return out.length ? out : EMPTY;
    }

    // Merge prior and newly recorded task entries; prior bits always retain their prior tags.
    let changed = false;
    const merged: ProofTaskInputs[] = [];
    const seen = new Set<TaskId>();
    for (let i = 0; i < priorTasks.length; i++) {
      const priorEntry = priorTasks[i]!;
      const task = priorEntry.task;
      seen.add(task);
      const rec = recorded.get(task);
      if (!rec) {
        merged.push(priorEntry);
        continue;
      }
      const addPartMask = task === selfId ? (rec.partMask & SCHEMA_PART_MASK) : rec.partMask;
      const addFieldMask = task === selfId ? 0 : rec.fieldMask;
      const partMask = priorEntry.partMask | addPartMask;
      const fieldMask = priorEntry.fieldMask | addFieldMask;
      if (partMask === priorEntry.partMask && fieldMask === priorEntry.fieldMask) {
        merged.push(priorEntry);
        continue;
      }
      changed = true;
      merged.push({
        task,
        partMask,
        partTags: buildPartTags(records, task, partMask, priorEntry.partMask, priorEntry.partTags),
        fieldMask,
        fieldTags: buildFieldTags(records, task, fieldMask, priorEntry.fieldMask, priorEntry.fieldTags),
      });
    }
    for (const [task, entry] of recorded) {
      if (seen.has(task)) continue;
      const partMask = task === selfId ? (entry.partMask & SCHEMA_PART_MASK) : entry.partMask;
      const fieldMask = task === selfId ? 0 : entry.fieldMask;
      if (partMask === 0 && fieldMask === 0) continue;
      changed = true;
      merged.push({
        task,
        partMask,
        partTags: buildPartTags(records, task, partMask, 0, EMPTY),
        fieldMask,
        fieldTags: buildFieldTags(records, task, fieldMask, 0, EMPTY),
      });
    }
    return changed ? merged : priorTasks;
  }

  private finalizeRuns(records: DatabaseWorkspaceRecords): { readonly runIds: readonly RunId[]; readonly runTags: readonly (object | undefined)[] } {
    const prior = this.prior;
    const recorded = this.runs;
    if (!recorded?.size) return { runIds: prior?.runIds ?? EMPTY, runTags: prior?.runTags ?? EMPTY };
    if (!prior?.runIds.length) {
      const runIds: RunId[] = [];
      const runTags: (object | undefined)[] = [];
      for (const run of recorded) {
        runIds.push(run);
        runTags.push(records.runTag(run));
      }
      return { runIds, runTags };
    }
    const existing = new Set(prior.runIds);
    let addedIds: RunId[] | undefined;
    let addedTags: (object | undefined)[] | undefined;
    for (const run of recorded) {
      if (existing.has(run)) continue;
      if (!addedIds) {
        addedIds = [...prior.runIds];
        addedTags = [...prior.runTags];
      }
      addedIds.push(run);
      addedTags!.push(records.runTag(run));
    }
    return addedIds ? { runIds: addedIds, runTags: addedTags! } : { runIds: prior.runIds, runTags: prior.runTags };
  }

  private finalizeRunByRequest(records: DatabaseWorkspaceRecords): { readonly requestIds: readonly string[]; readonly requestRuns: readonly (RunId | undefined)[] } {
    const prior = this.prior;
    const recorded = this.runByRequest;
    if (!recorded?.size) return { requestIds: prior?.requestIds ?? EMPTY, requestRuns: prior?.requestRuns ?? EMPTY };
    if (!prior?.requestIds.length) {
      const requestIds: string[] = [];
      const requestRuns: (RunId | undefined)[] = [];
      for (const [request, run] of recorded) {
        requestIds.push(request);
        requestRuns.push(records.residentRunByRequest(request) ?? run);
      }
      return { requestIds, requestRuns };
    }
    const existing = new Set(prior.requestIds);
    let addedIds: string[] | undefined;
    let addedRuns: (RunId | undefined)[] | undefined;
    for (const [request, run] of recorded) {
      if (existing.has(request)) continue;
      if (!addedIds) {
        addedIds = [...prior.requestIds];
        addedRuns = [...prior.requestRuns];
      }
      addedIds.push(request);
      addedRuns!.push(records.residentRunByRequest(request) ?? run);
    }
    return addedIds ? { requestIds: addedIds, requestRuns: addedRuns! } : { requestIds: prior.requestIds, requestRuns: prior.requestRuns };
  }

  private finalizeOwners(records: DatabaseWorkspaceRecords): readonly ProofOwnerInputs[] {
    const priorOwners = this.prior?.owners;
    const buckets = this.owners;
    if (!buckets) return priorOwners ?? EMPTY;

    const priorBySlot = new Array<ProofOwnerInputs | undefined>(PROOF_OWNER_INDEXES.length);
    if (priorOwners) {
      for (let i = 0; i < priorOwners.length; i++) {
        const group = priorOwners[i]!;
        priorBySlot[OWNER_INDEX_SLOT[group.index]] = group;
      }
    }

    let changed = false;
    const out: ProofOwnerInputs[] = [];
    for (let slot = 0; slot < PROOF_OWNER_INDEXES.length; slot++) {
      const priorGroup = priorBySlot[slot];
      const recorded = buckets[slot];
      if (!recorded?.size) {
        if (priorGroup) out.push(priorGroup);
        continue;
      }
      if (!priorGroup) {
        changed = true;
        const ids: string[] = [];
        const owners: (TaskId | undefined)[] = [];
        const frozenTags: (object | undefined)[] = [];
        for (const [id, owner] of recorded) {
          ids.push(id);
          owners.push(owner);
          frozenTags.push(owner && records.isFrozen(owner) ? records.heldRecordTag(owner) : undefined);
        }
        out.push({ index: PROOF_OWNER_INDEXES[slot]!, ids, owners, frozenTags });
        continue;
      }
      const existing = new Set(priorGroup.ids);
      let ids: string[] | undefined;
      let owners: (TaskId | undefined)[] | undefined;
      let frozenTags: (object | undefined)[] | undefined;
      for (const [id, owner] of recorded) {
        if (existing.has(id)) continue;
        if (!ids) {
          ids = [...priorGroup.ids];
          owners = [...priorGroup.owners];
          frozenTags = [...priorGroup.frozenTags];
        }
        ids.push(id);
        owners!.push(owner);
        frozenTags!.push(owner && records.isFrozen(owner) ? records.heldRecordTag(owner) : undefined);
      }
      if (ids) {
        changed = true;
        out.push({ index: priorGroup.index, ids, owners: owners!, frozenTags: frozenTags! });
      } else {
        out.push(priorGroup);
      }
    }
    if (!changed && priorOwners) return priorOwners;
    return out.length ? out : EMPTY;
  }

  finalize(records: DatabaseWorkspaceRecords, id: TaskId, heldDerived: TaskDerived | ProjectedTaskSummary | undefined): TaskProof {
    const tasks = this.finalizeTasks(records, id);
    const { runIds, runTags } = this.finalizeRuns(records);
    const { requestIds, requestRuns } = this.finalizeRunByRequest(records);
    const owners = this.finalizeOwners(records);
    const hasSettings = (this.prior?.hasSettings ?? false) || this.settings;
    const settingsTag = this.prior?.hasSettings
      ? this.prior.settingsTag
      : this.settings ? records.settingsTag() : undefined;
    return deepFreeze({
      tasks,
      runIds,
      runTags,
      requestIds,
      requestRuns,
      owners,
      hasSettings,
      settingsTag,
      runErrors: this.prior ? this.prior.runErrors : records.runErrorsTag(),
      shelf: this.prior ? this.prior.shelf : records.shelfTag(),
      heldDerived: recordVersionOf(heldDerived),
      heldRecords: records.heldRecordTag(id),
    });
  }
}

/**
 * Single Owner for reading published/in-assembly records during derivation, freeze, and affected analysis.
 * Replaces the stacked `usableRecords` and `createProofCollector().wrap` Proxies with prototype methods.
 */
export class DerivationReader implements RecordsReader {
  private readonly readSummary = (task: TaskId) => this.summary(task);
  private readonly readSchemaPart = (project: TaskId) => this.schemaPart(project);

  constructor(
    private readonly records: DatabaseWorkspaceRecords,
    private readonly successful?: (task: TaskId) => HeldTaskRecords | undefined,
    private readonly lastFrozen?: (task: TaskId) => FrozenTaskRecords | undefined,
    private readonly evaluate?: (task: TaskId) => void,
    private readonly successor?: DatabaseWorkspaceRecords,
    private readonly recorder?: ProofRecorder,
  ) {}

  get pv(): ProjectionVersion { return this.records.pv; }

  private activeSuccessor(): DatabaseWorkspaceRecords | undefined {
    return this.successor && this.records.frozenCount() ? this.successor : undefined;
  }

  private rawSummary(id: TaskId): TaskSummary | undefined {
    this.evaluate?.(id);
    return this.lastFrozen?.(id)?.summary ?? this.successful?.(id)?.summary ?? this.records.summary(id);
  }

  private readRecordParts<K extends TaskRecordPart>(id: TaskId, selection: ReadonlySet<K>): TaskRecordParts<K> | undefined {
    this.evaluate?.(id);
    if (this.successor && this.records.isFrozen(id)) {
      return this.successor.isFrozen(id) ? this.successor.recordParts(id, selection) : undefined;
    }
    return this.successful?.(id)?.bundle ?? this.records.recordParts(id, selection);
  }

  private reverseValues(index: Parameters<DatabaseWorkspaceRecords['reverseValues']>[0], key: string): readonly string[] {
    const successor = this.activeSuccessor();
    return successor ? this.records.reverseValues(index, key, successor) : this.records.reverseValues(index, key);
  }

  private reverseOwner(index: Parameters<DatabaseWorkspaceRecords['reverseOwner']>[0], id: string): TaskId | undefined {
    const successor = this.activeSuccessor();
    return successor ? this.records.reverseOwner(index, id, successor) : this.records.reverseOwner(index, id);
  }

  private untracked(): RecordsReader {
    return this.recorder
      ? new DerivationReader(this.records, this.successful, this.lastFrozen, this.evaluate, this.successor)
      : this;
  }

  // Recorded inputs

  bundle(task: TaskId): TaskBundle | undefined {
    this.recorder?.addPartMask(task, BUNDLE_PART_MASK);
    this.evaluate?.(task);
    if (this.successor && this.records.isFrozen(task)) {
      return this.successor.isFrozen(task) ? this.successor.bundle(task) : undefined;
    }
    return this.successful?.(task)?.bundle ?? this.records.bundle(task);
  }

  recordParts<K extends TaskRecordPart>(task: TaskId, selection: ReadonlySet<K>): TaskRecordParts<K> | undefined {
    this.recorder?.addRecordParts(task, selection);
    return this.readRecordParts(task, selection);
  }

  summary(task: TaskId): TaskSummary | undefined {
    const summary = this.rawSummary(task);
    return this.recorder ? this.recorder.trackSummary(task, summary) : summary;
  }

  parent(task: TaskId): TaskId | null {
    return parentOf(this.readSummary, task);
  }

  ancestors(task: TaskId): readonly TaskId[] {
    return ancestorsOf(this.readSummary, task);
  }

  projectOf(task: TaskId): TaskId {
    return projectOf(this.readSummary, task);
  }

  scopes(task: TaskId): readonly string[] {
    return scopesOf(this.readSummary, this.records.shelf().listed, task);
  }

  schemaPart(project: TaskId): readonly string[] | undefined {
    this.recorder?.addPartMask(project, SCHEMA_PART_MASK);
    return this.records.schemaPart(project);
  }

  schemaOf(project: TaskId): ControlTreeDTO['projectSchemas'][string] {
    return schemaOf(this.readSummary, this.readSchemaPart, project);
  }

  taskFact<K extends keyof TaskSummaryFacts>(task: TaskId, fact: K): TaskSummaryFacts[K] | undefined {
    this.recorder?.addPartMask(task, TASK_FACT_PART_MASK[fact]);
    this.evaluate?.(task);
    const frozen = this.lastFrozen?.(task);
    if (frozen) return frozen.facts[fact];
    const resident = this.successful?.(task);
    if (resident) return heldTaskFact(resident, fact);
    return this.records.taskFact(task, fact);
  }

  sentRequests(task: TaskId): readonly StoredRequestFacts[] {
    this.recorder?.addPartMask(task, UNCLOSED_SENT_PART_MASK);
    return this.readRecordParts(task, sentParts)?.unclosedSent ?? [];
  }

  run(id: RunId): ReadRunRecord | undefined {
    this.recorder?.addRun(id);
    const owner = this.records.runOwner(id);
    if (!owner) return this.records.run(id);
    this.evaluate?.(owner);
    const previous = this.successful?.(owner);
    if (!previous || previous === this.records.residentTaskRecords(owner)) return this.records.run(id);
    const { bundle } = previous;
    let runs = retainedRuns.get(bundle.runs);
    if (!runs) {
      runs = new Map(bundle.runs.map(run => [run.id, run]));
      retainedRuns.set(bundle.runs, runs);
    }
    return runs.get(id);
  }

  runOwner(run: RunId): TaskId | null {
    this.recorder?.addRun(run);
    return this.records.runOwner(run);
  }

  runByRequest(request: string): RunId | undefined {
    const result = this.records.runByRequest(request);
    this.recorder?.addRunByRequest(request, result);
    return result;
  }

  closedRequest(request: string): boolean {
    const owner = this.records.closingReturnOwner(request, this.activeSuccessor());
    this.recorder?.addOwner('closingReturnOwner', request, owner);
    return owner !== undefined;
  }

  logOwner(log: string): TaskId | undefined {
    const result = this.reverseOwner('logOwner', log);
    this.recorder?.addOwner('logOwner', log, result);
    return result;
  }

  placementOwner(placement: string): TaskId | undefined {
    const result = this.reverseOwner('placementOwner', placement);
    this.recorder?.addOwner('placementOwner', placement, result);
    return result;
  }

  returnOwner(returnId: string): TaskId | undefined {
    const result = this.reverseOwner('returnOwner', returnId);
    this.recorder?.addOwner('returnOwner', returnId, result);
    return result;
  }

  requestOwner(request: string): TaskId | null {
    const result = this.reverseOwner('requestOwner', request) ?? null;
    this.recorder?.addOwner('requestOwner', request, result ?? undefined);
    return result;
  }

  seatSettings(): ReturnType<typeof seatSettings> {
    this.recorder?.addSettings();
    return this.records.seatSettings();
  }

  // Explicitly delegated unrecorded methods

  taskIds(): Iterable<TaskId> { return this.records.taskIds(); }

  runErrorCause(task: TaskId, run: RunId): ControlRunDTO['errorCause'] {
    return this.records.runErrorCause(task, run);
  }

  frozenVersion(task: TaskId): object | undefined {
    this.evaluate?.(task);
    return this.lastFrozen?.(task) || this.successful?.(task) ? undefined : this.records.frozenVersion(task);
  }

  recordVersion(task: TaskId): object | undefined {
    this.evaluate?.(task);
    if (this.successor && this.records.isFrozen(task)) {
      return this.successor.isFrozen(task) ? this.successor.recordVersion(task) : undefined;
    }
    return recordVersionOf(this.successful?.(task)?.bundle) ?? this.records.recordVersion(task);
  }

  children(task: TaskId): readonly TaskId[] {
    return this.reverseValues('children', task);
  }

  *subtree(task: TaskId): Iterable<TaskId> {
    if (!this.rawSummary(task)) return;
    const pending = [task], seen = new Set<string>();
    while (pending.length) {
      const id = pending.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      yield id;
      pending.push(...this.children(id));
    }
  }

  requestBodies(requests: readonly string[]): ReadonlyMap<string, string> {
    return this.records.requestBodies(requests);
  }

  returnCauseLog(returnId: string): string | undefined {
    return this.records.returnCauseLog(returnId);
  }

  dependents(task: TaskId): readonly TaskId[] {
    return this.reverseValues('dependents', task);
  }

  runReferrers(run: RunId): readonly RunId[] {
    return this.reverseValues('runReferrers', run) as readonly RunId[];
  }

  sendersTo(task: TaskId): readonly TaskId[] {
    return this.records.sendersTo(task, this.untracked(), this.activeSuccessor());
  }

  targetsFromAll(task: TaskId): readonly TaskId[] {
    return this.reverseValues('requesterTasks', task);
  }

  returnsByCauseTask(task: TaskId, otherTasksOnly?: true): readonly TaskId[] {
    return this.records.returnsByCauseTask(task, otherTasksOnly, this.activeSuccessor());
  }

  deliveriesByWakeRequest(request: string): readonly string[] {
    return this.reverseValues('deliveriesByWakeRequest', request);
  }

  questionsByDestination(task: TaskId): readonly TaskId[] {
    return this.reverseValues('questionsByDestination', task);
  }

  dialogueTasks(request: string): readonly TaskId[] {
    return this.reverseValues('dialogueTasks', request);
  }

  joinedMessages(run: RunId): readonly string[] {
    return this.records.joinedMessages(run, this.activeSuccessor());
  }

  messageTasks(message: string): readonly TaskId[] {
    return this.reverseValues('messageTasks', message);
  }

  placementWritesTo(placement: string): readonly TaskId[] {
    const owner = this.reverseOwner('placementOwner', placement);
    return this.reverseValues('placementWritesTo', placement).filter(task => task !== owner);
  }

  historyReferrers(task: TaskId): readonly TaskId[] {
    return this.records.historyReferrers(task, this.untracked(), this.activeSuccessor());
  }

  schemaUsers(project: TaskId): readonly TaskId[] {
    return this.reverseValues('schemaUsers', project);
  }

  fieldUsers(field: string): readonly TaskId[] {
    return this.reverseValues('fieldUsers', field);
  }

  tallyReady(run: RunId): boolean {
    return this.records.tallyReady(run);
  }

  coordinatorRequestOfRun(run: RunId): string | undefined {
    return this.records.coordinatorRequestOfRun(run);
  }

  screenMessage(id: string): { at: string; text: string } | undefined {
    return this.records.screenMessage(id);
  }

  coordinatorTrials(message: string): readonly DeepReadonly<CoordinatorRunRecord>[] {
    return this.records.coordinatorTrials(message);
  }

  coordinatorRun(message: string): CoordinatorRunFact | undefined {
    return this.records.coordinatorRun(message);
  }

  catalog(): FieldCatalog {
    return this.records.catalog();
  }

  shelf(): ProjectShelf {
    return this.records.shelf();
  }

  environment(): Pick<ControlTreeDTO, 'root' | 'profiles' | 'attachmentBytes' | 'errors' | 'writable'> {
    return this.records.environment();
  }
}

/** Verify a Task's proof strictly against the published records without DB reads or thawing. */
export function verifyTaskProof(
  records: DatabaseWorkspaceRecords,
  id: TaskId,
  heldDerived: ProjectedTaskSummary | undefined,
  proof: TaskProof,
): ProofVerdict {
  if (recordVersionOf(heldDerived) !== proof.heldDerived || records.heldRecordTag(id) !== proof.heldRecords) {
    return 'held-mismatch';
  }
  if (records.runErrorsTag() !== proof.runErrors || records.shelfTag() !== proof.shelf) {
    return 'input-mismatch';
  }
  const tasks = proof.tasks;
  for (let i = 0; i < tasks.length; i++) {
    const entry = tasks[i]!;
    let bits = entry.partMask;
    if (bits !== 0) {
      const tags = entry.partTags;
      let index = 0;
      for (; bits !== 0; bits &= bits - 1, index++) {
        const bit = 31 - Math.clz32(bits & -bits);
        if (records.partTag(entry.task, PROOF_PART_NAMES[bit]!) !== tags[index]) return 'input-mismatch';
      }
    }
    bits = entry.fieldMask;
    if (bits !== 0) {
      const summary = records.summary(entry.task);
      const tags = entry.fieldTags;
      let index = 0;
      for (; bits !== 0; bits &= bits - 1, index++) {
        const bit = 31 - Math.clz32(bits & -bits);
        if (valueTag(summary?.[TASK_SUMMARY_FIELDS[bit]!]) !== tags[index]) return 'input-mismatch';
      }
    }
  }
  const runIds = proof.runIds;
  const runTags = proof.runTags;
  for (let i = 0; i < runIds.length; i++) {
    if (records.runTag(runIds[i]!) !== runTags[i]) return 'input-mismatch';
  }
  const requestIds = proof.requestIds;
  const requestRuns = proof.requestRuns;
  for (let i = 0; i < requestIds.length; i++) {
    if (records.residentRunByRequest(requestIds[i]!) !== requestRuns[i]) return 'input-mismatch';
  }
  const owners = proof.owners;
  for (let i = 0; i < owners.length; i++) {
    const group = owners[i]!;
    const ids = group.ids;
    const expectedOwners = group.owners;
    const frozenTags = group.frozenTags;
    for (let j = 0; j < ids.length; j++) {
      const resident = records.residentOwner(group.index, ids[j]!);
      const expected = expectedOwners[j];
      if (resident !== expected) {
        const tag = frozenTags[j];
        if (!expected || !tag || !records.isFrozen(expected) || records.heldRecordTag(expected) !== tag) {
          return 'input-mismatch';
        }
      }
    }
  }
  if (proof.hasSettings && records.settingsTag() !== proof.settingsTag) {
    return 'input-mismatch';
  }
  return 'ok';
}
