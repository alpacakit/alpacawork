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
  PROOF_PART_NAMES, TASK_SUMMARY_FIELDS, recordVersionOf,
  type CoordinatorRunFact, type KeyedValues, type ProjectedTaskSummary, type ProofOwnerEntry, type ProofOwnerIndex,
  type ProofPartName, type ProofTaskEntry, type RecordsReader, type TaskBundle, type TaskDerived, type TaskId,
  type TaskProof, type TaskRecordPart, type TaskRecordParts, type TaskSummary, type TaskSummaryFacts,
} from './projection-contract.js';
import { ancestorsOf, parentOf, projectOf, schemaOf, scopesOf, subtreeOf } from './task-tree.js';
import {
  childrenOf, deliveriesByWakeRequestOf, dependentsOf, dialogueTasksOf, fieldUsersOf, historyReferrersQueryOf,
  joinedMessagesOf, messageTasksOf, placementWritesToOf, questionsByDestinationOf, returnsByCauseTaskOf,
  runReferrersOf, schemaUsersOf, sendersToOf, targetsFromAllOf,
  type RecordQueryPort, type ReverseIndexName, type ReverseOwnerIndexName,
} from './record-queries.js';
import { heldTaskFact, type DatabaseWorkspaceRecords, type FrozenTaskRecords, type HeldTaskRecords } from './workspace-records.js';

export type { ProofOwnerIndex, ProofPartName, TaskProof } from './projection-contract.js';

export type ProofVerdict = 'ok' | 'held-mismatch' | 'input-mismatch';

// Compile-time checks: bitmasks require exact alignment with contract unions and fit in 31 signed bit positions.
type AssertNever<T extends never> = T;
type BitCount31 = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15
  | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30 | 31;
type AssertFitsBitmask<N extends BitCount31> = N;
export type _CheckProofPartExhaustive = AssertNever<
  Exclude<ProofPartName, (typeof PROOF_PART_NAMES)[number]> | Exclude<(typeof PROOF_PART_NAMES)[number], ProofPartName>
>;
export type _CheckSummaryFieldExhaustive = AssertNever<
  Exclude<keyof TaskSummary, (typeof TASK_SUMMARY_FIELDS)[number]> | Exclude<(typeof TASK_SUMMARY_FIELDS)[number], keyof TaskSummary>
>;
export type _CheckProofPartBitCount = AssertFitsBitmask<(typeof PROOF_PART_NAMES)['length']>;
export type _CheckSummaryFieldBitCount = AssertFitsBitmask<(typeof TASK_SUMMARY_FIELDS)['length']>;

const EMPTY: readonly never[] = deepFreeze([]);
const EMPTY_KEYED: KeyedValues<never, never> = deepFreeze({ keys: [], values: [] });

const PART_BIT: Record<ProofPartName, number> = Object.assign(
  Object.create(null) as Record<ProofPartName, number>,
  Object.fromEntries(PROOF_PART_NAMES.map((name, index) => [name, index])),
);

const SUMMARY_FIELD_BIT: Record<keyof TaskSummary, number> = Object.assign(
  Object.create(null) as Record<keyof TaskSummary, number>,
  Object.fromEntries(TASK_SUMMARY_FIELDS.map((name, index) => [name, index])),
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
  closings: 1 << PART_BIT.taskLog,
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

/**
 * Single Owner of proof input merging: preserves every prior key's tag verbatim, combines overlapping keys only when
 * `combine` adds newly observed sub-inputs, appends newly observed keys, and returns `prior` by reference when unchanged.
 * An absent prior is merged against `EMPTY_KEYED` through the same path.
 */
function mergeKeyed<K, R, V>(
  prior: KeyedValues<K, V> | undefined,
  recorded: ReadonlyMap<K, R> | undefined,
  resolve: (key: K, value: R) => V,
  combine?: (priorValue: V, key: K, value: R) => V,
): KeyedValues<K, V> {
  if (!recorded?.size) return prior ?? EMPTY_KEYED;
  const base = prior ?? (EMPTY_KEYED as KeyedValues<K, V>);
  let changed = false;
  const keys: K[] = [];
  const values: V[] = [];
  const seen = new Set<K>();
  for (let i = 0; i < base.keys.length; i++) {
    const key = base.keys[i]!;
    const priorValue = base.values[i]!;
    seen.add(key);
    keys.push(key);
    if (combine && recorded.has(key)) {
      const nextValue = combine(priorValue, key, recorded.get(key)!);
      if (nextValue !== priorValue) changed = true;
      values.push(nextValue);
    } else {
      values.push(priorValue);
    }
  }
  for (const [key, rec] of recorded) {
    if (seen.has(key)) continue;
    changed = true;
    keys.push(key);
    values.push(resolve(key, rec));
  }
  if (!changed && prior) return prior;
  return keys.length ? { keys, values } : EMPTY_KEYED;
}

/** Compact recorder of `DerivationReader` inputs; `seedFrom` holds a reference to the prior proof and merges in `finalize`. */
export class ProofRecorder {
  private prior?: TaskProof;
  private tasks?: Map<TaskId, { partMask: number; fieldMask: number }>;
  private runs?: Map<RunId, true>;
  private runByRequest?: Map<string, RunId | undefined>;
  private owners?: Map<ProofOwnerIndex, Map<string, TaskId | undefined>>;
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

  constructor(private readonly selfId: TaskId) {}

  seedFrom(proof: TaskProof): void {
    this.prior = proof;
  }

  addPartMask(task: TaskId, mask: number): void {
    // The Task's own non-schema records are guarded by `heldRecords` so freezing `selfId` keeps one consistent token.
    const effective = task === this.selfId ? (mask & SCHEMA_PART_MASK) : mask;
    if (effective === 0) return;
    let map = this.tasks;
    if (!map) this.tasks = map = new Map();
    let entry = map.get(task);
    if (!entry) {
      entry = { partMask: effective, fieldMask: 0 };
      map.set(task, entry);
    } else {
      entry.partMask |= effective;
    }
  }

  addRecordParts(task: TaskId, selection: ReadonlySet<TaskRecordPart>): void {
    let mask = 0;
    for (const part of selection) mask |= RECORD_PART_MASK[part];
    if (mask !== 0) this.addPartMask(task, mask);
  }

  addSummaryFieldBit(task: TaskId, bit: number): void {
    if (task === this.selfId) return;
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
    if (task === this.selfId) return summary;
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
    let map = this.runs;
    if (!map) this.runs = map = new Map();
    map.set(run, true);
  }

  addRunByRequest(request: string, run: RunId | undefined): void {
    let map = this.runByRequest;
    if (!map) this.runByRequest = map = new Map();
    map.set(request, run);
  }

  addOwner(index: ProofOwnerIndex, id: string, owner: TaskId | undefined): void {
    let groups = this.owners;
    if (!groups) this.owners = groups = new Map();
    let map = groups.get(index);
    if (!map) groups.set(index, map = new Map());
    map.set(id, owner);
  }

  addSettings(): void {
    this.settings = true;
  }

  finalize(records: DatabaseWorkspaceRecords, heldDerived: TaskDerived | ProjectedTaskSummary | undefined): TaskProof {
    const tasks = mergeKeyed<TaskId, { partMask: number; fieldMask: number }, ProofTaskEntry>(
      this.prior?.tasks,
      this.tasks,
      (task, entry) => ({
        partMask: entry.partMask,
        partTags: buildPartTags(records, task, entry.partMask, 0, EMPTY),
        fieldMask: entry.fieldMask,
        fieldTags: buildFieldTags(records, task, entry.fieldMask, 0, EMPTY),
      }),
      (priorEntry, task, rec) => {
        const partMask = priorEntry.partMask | rec.partMask;
        const fieldMask = priorEntry.fieldMask | rec.fieldMask;
        if (partMask === priorEntry.partMask && fieldMask === priorEntry.fieldMask) return priorEntry;
        return {
          partMask,
          partTags: buildPartTags(records, task, partMask, priorEntry.partMask, priorEntry.partTags),
          fieldMask,
          fieldTags: buildFieldTags(records, task, fieldMask, priorEntry.fieldMask, priorEntry.fieldTags),
        };
      },
    );
    const runs = mergeKeyed(this.prior?.runs, this.runs, run => records.runTag(run));
    const runByRequest = mergeKeyed(
      this.prior?.runByRequest,
      this.runByRequest,
      (request, run) => records.residentRunByRequest(request) ?? run,
    );
    const ownerEntry = (_id: string, owner: TaskId | undefined): ProofOwnerEntry => ({
      owner,
      frozenTag: owner && records.isFrozen(owner) ? records.heldRecordTag(owner) : undefined,
    });
    const owners = mergeKeyed(
      this.prior?.owners,
      this.owners,
      (_index, group) => mergeKeyed(undefined, group, ownerEntry),
      (priorGroup, _index, group) => mergeKeyed(priorGroup, group, ownerEntry),
    );
    const hasSettings = (this.prior?.hasSettings ?? false) || this.settings;
    const settingsTag = this.prior?.hasSettings
      ? this.prior.settingsTag
      : this.settings ? records.settingsTag() : undefined;
    return deepFreeze({
      tasks,
      runs,
      runByRequest,
      owners,
      hasSettings,
      settingsTag,
      runErrors: this.prior ? this.prior.runErrors : records.runErrorsTag(),
      shelf: this.prior ? this.prior.shelf : records.shelfTag(),
      heldDerived: recordVersionOf(heldDerived),
      heldRecords: records.heldRecordTag(this.selfId),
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
  private readonly queryPort: RecordQueryPort = {
    summary: id => this.rawSummary(id),
    bundle: id => this.readBundle(id),
    recordParts: (id, selection) => this.readRecordParts(id, selection),
    values: (index, key) => this.reverseValues(index, key),
    residentValues: (index, key) => this.records.residentValues(index, key),
    owner: (index, id) => this.reverseOwner(index, id),
    closingReturnOwner: request => this.records.closingReturnOwner(request, this.activeSuccessor()),
    run: id => this.readRun(id),
    runtimeRun: id => this.records.runtimeRun(id),
    runByRequest: request => this.records.runByRequest(request),
    runOwner: run => this.records.runOwner(run),
    frozenHistoryNames: id => this.records.frozenBefore(id)?.historyNames,
  };

  constructor(
    private readonly records: DatabaseWorkspaceRecords,
    private readonly successful?: (task: TaskId) => HeldTaskRecords | undefined,
    private readonly lastFrozen?: (task: TaskId) => FrozenTaskRecords | undefined,
    private readonly evaluate?: (task: TaskId) => void,
    private readonly successor?: DatabaseWorkspaceRecords,
    private readonly recorder?: ProofRecorder,
  ) {}

  get pv(): ProjectionVersion { return this.records.pv; }

  isFrozen(task: TaskId): boolean { return this.records.isFrozen(task); }

  /** Return a sibling reader sharing this resolution configuration and recording into `recorder`. */
  recordingInto(recorder: ProofRecorder): DerivationReader {
    return new DerivationReader(this.records, this.successful, this.lastFrozen, this.evaluate, this.successor, recorder);
  }

  private activeSuccessor(): DatabaseWorkspaceRecords | undefined {
    return this.successor && this.records.frozenCount() ? this.successor : undefined;
  }

  private rawSummary(id: TaskId): TaskSummary | undefined {
    this.evaluate?.(id);
    return this.lastFrozen?.(id)?.summary ?? this.successful?.(id)?.summary ?? this.records.summary(id);
  }

  private readBundle(id: TaskId): TaskBundle | undefined {
    this.evaluate?.(id);
    if (this.successor && this.records.isFrozen(id)) {
      return this.successor.isFrozen(id) ? this.successor.bundle(id) : undefined;
    }
    return this.successful?.(id)?.bundle ?? this.records.bundle(id);
  }

  private readRecordParts<K extends TaskRecordPart>(id: TaskId, selection: ReadonlySet<K>): TaskRecordParts<K> | undefined {
    this.evaluate?.(id);
    if (this.successor && this.records.isFrozen(id)) {
      return this.successor.isFrozen(id) ? this.successor.recordParts(id, selection) : undefined;
    }
    return this.successful?.(id)?.bundle ?? this.records.recordParts(id, selection);
  }

  private readRun(id: RunId): ReadRunRecord | undefined {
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

  private reverseValues(index: ReverseIndexName, key: string): readonly string[] {
    const successor = this.activeSuccessor();
    return successor ? this.records.reverseValues(index, key, successor) : this.records.reverseValues(index, key);
  }

  private reverseOwner(index: ReverseOwnerIndexName, id: string): TaskId | undefined {
    const successor = this.activeSuccessor();
    return successor ? this.records.reverseOwner(index, id, successor) : this.records.reverseOwner(index, id);
  }

  // Recorded inputs

  bundle(task: TaskId): TaskBundle | undefined {
    this.recorder?.addPartMask(task, BUNDLE_PART_MASK);
    return this.readBundle(task);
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
    return this.readRun(id);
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

  children(task: TaskId): readonly TaskId[] { return childrenOf(this.queryPort, task); }

  subtree(task: TaskId): Iterable<TaskId> {
    return subtreeOf(id => this.rawSummary(id), id => this.children(id), task);
  }

  requestBodies(requests: readonly string[]): ReadonlyMap<string, string> {
    return this.records.requestBodies(requests);
  }

  returnCauseLog(returnId: string): string | undefined {
    return this.records.returnCauseLog(returnId);
  }

  dependents(task: TaskId): readonly TaskId[] { return dependentsOf(this.queryPort, task); }

  runReferrers(run: RunId): readonly RunId[] { return runReferrersOf(this.queryPort, run); }

  sendersTo(task: TaskId): readonly TaskId[] { return sendersToOf(this.queryPort, task); }

  targetsFromAll(task: TaskId): readonly TaskId[] { return targetsFromAllOf(this.queryPort, task); }

  returnsByCauseTask(task: TaskId, otherTasksOnly?: true): readonly TaskId[] {
    return returnsByCauseTaskOf(this.queryPort, task, otherTasksOnly);
  }

  deliveriesByWakeRequest(request: string): readonly string[] {
    return deliveriesByWakeRequestOf(this.queryPort, request);
  }

  questionsByDestination(task: TaskId): readonly TaskId[] {
    return questionsByDestinationOf(this.queryPort, task);
  }

  dialogueTasks(request: string): readonly TaskId[] {
    return dialogueTasksOf(this.queryPort, request);
  }

  joinedMessages(run: RunId): readonly string[] { return joinedMessagesOf(this.queryPort, run); }

  messageTasks(message: string): readonly TaskId[] { return messageTasksOf(this.queryPort, message); }

  placementWritesTo(placement: string): readonly TaskId[] {
    return placementWritesToOf(this.queryPort, placement);
  }

  historyReferrers(task: TaskId): readonly TaskId[] {
    return historyReferrersQueryOf(this.queryPort, task);
  }

  schemaUsers(project: TaskId): readonly TaskId[] { return schemaUsersOf(this.queryPort, project); }

  fieldUsers(field: string): readonly TaskId[] { return fieldUsersOf(this.queryPort, field); }

  tallyReady(run: RunId): boolean { return this.records.tallyReady(run); }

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

  catalog(): FieldCatalog { return this.records.catalog(); }

  shelf(): ProjectShelf { return this.records.shelf(); }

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
  const { keys: taskIds, values: taskEntries } = proof.tasks;
  for (let i = 0; i < taskIds.length; i++) {
    const taskId = taskIds[i]!;
    const entry = taskEntries[i]!;
    let bits = entry.partMask;
    if (bits !== 0) {
      const tags = entry.partTags;
      let index = 0;
      for (; bits !== 0; bits &= bits - 1, index++) {
        const bit = 31 - Math.clz32(bits & -bits);
        if (records.partTag(taskId, PROOF_PART_NAMES[bit]!) !== tags[index]) return 'input-mismatch';
      }
    }
    bits = entry.fieldMask;
    if (bits !== 0) {
      const summary = records.summary(taskId);
      const tags = entry.fieldTags;
      let index = 0;
      for (; bits !== 0; bits &= bits - 1, index++) {
        const bit = 31 - Math.clz32(bits & -bits);
        if (valueTag(summary?.[TASK_SUMMARY_FIELDS[bit]!]) !== tags[index]) return 'input-mismatch';
      }
    }
  }
  const { keys: runIds, values: runTags } = proof.runs;
  for (let i = 0; i < runIds.length; i++) {
    if (records.runTag(runIds[i]!) !== runTags[i]) return 'input-mismatch';
  }
  const { keys: requestIds, values: requestRuns } = proof.runByRequest;
  for (let i = 0; i < requestIds.length; i++) {
    if (records.residentRunByRequest(requestIds[i]!) !== requestRuns[i]) return 'input-mismatch';
  }
  const { keys: ownerIndexes, values: ownerGroups } = proof.owners;
  for (let i = 0; i < ownerIndexes.length; i++) {
    const ownerIndex = ownerIndexes[i]!;
    const { keys: ids, values: entries } = ownerGroups[i]!;
    for (let j = 0; j < ids.length; j++) {
      const resident = records.residentOwner(ownerIndex, ids[j]!);
      const expected = entries[j]!;
      if (resident !== expected.owner) {
        const tag = expected.frozenTag;
        if (!expected.owner || !tag || !records.isFrozen(expected.owner) || records.heldRecordTag(expected.owner) !== tag) {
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
