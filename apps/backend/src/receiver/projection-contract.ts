/**
 * The incremental projection's types: the records serve keeps of the control database (WorkspaceRecords), the one way
 * derivations read them (RecordsReader), what a change affects (affected), each Task's derived values (deriveTask), the
 * aggregates kept by difference (aggregate), the frame published at once (PublishedFrame) and the work handed to return
 * routing. Which input reaches which Task is the dependency ledger's; the reverse indexes below are the ones it names.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { ChangeKey, ChangeSeq, ReadPointMarks } from '@alpacawork/db';
export type { ChangeSeq } from '@alpacawork/db';
import type { ControlTask } from '@alpacawork/raw';
import type { Ball, FieldCatalog, ReadRunRecord, RunId, RunResultState, UsageTotal, RunActivityView } from '@alpacawork/contract';
import type { ControlIndexDTO, ControlRunDTO, ControlTreeDTO, IndexPatchDTO, PlacementDTO, ProjectionVersion,
  RequiredPvDTO, TaskViewRowDTO } from '@alpacawork/contract/control';
import type { CoordinatorRunRecord, DeepReadonly } from '@alpacawork/contract/run';
import type { ResetPosition, RunSnapshot, StoredPlacement, StoredRequestFacts, StoredReturn } from '@alpacawork/runs';
import type { RowPresentation } from './row-facts.js';
import type { ProjectShelf } from '../control/project-shelf.js';
import type { ChecklistEvent } from '../control/checklist-events.js';
import type { ChecklistStarts } from '../control/checks-under-way.js';
import type { TaskChecklistVerdictVersion } from '../control/deliverable-checks-read.js';
import type { seatSettings } from '../control/wake.js';
import type { Closing } from '../control/return-rules.js';

export const PROOF_PART_NAMES = [
  'task', 'placements', 'runs', 'runFiles', 'resultStates', 'headRunIds',
  'requests', 'unclosedSent', 'returnCauseTasks', 'returns', 'waitCycles',
  'inputs', 'after', 'dialogues', 'answerTexts', 'requestedByUser',
  'deliverableCount', 'fileVersion', 'checklist', 'checklistVerdictVersions', 'checklistStarts',
  'taskLog', 'reset', 'unfinished', 'schema', 'bundle',
] as const;
export type ProofPartName = TaskRecordPart | 'reset' | 'unfinished' | 'schema' | 'bundle' | 'resultStates' | 'headRunIds' | 'returnCauseTasks' | 'checklistVerdictVersions' | 'checklistStarts';
export const TASK_SUMMARY_FIELDS = [
  'id', 'parentId', 'kind', 'lifecycle', 'state', 'baseState', 'hold',
  'title', 'userRequested', 'analysisSubject', 'path', 'fileVersion', 'color', 'alias',
] as const;
export const PROOF_OWNER_INDEXES = [
  'logOwner', 'placementOwner', 'requestOwner', 'returnOwner', 'closingReturnOwner',
] as const;
export type ProofOwnerIndex = (typeof PROOF_OWNER_INDEXES)[number];
/**
 * Flat exact-length derivation proof arrays. Layout is owned solely by `ProofRecorder.finalize` / `mergeFlat`
 * (writer) and `forEachProofInput` (reader):
 * - `tasks`: `[taskId, partMask, fieldMask, ...partTags (popcount(partMask)), ...fieldTags (popcount(fieldMask)), ...]`
 * - `runs`: `[runId, runTag, ...]`
 * - `runByRequest`: `[requestId, runId | undefined, ...]`
 * - `owners`: per `PROOF_OWNER_INDEXES` in fixed order, `[count, key, owner, frozenTag, ...]` (or `[]` when all groups are empty)
 */
export interface TaskProof {
  readonly tasks: readonly unknown[];
  readonly runs: readonly unknown[];
  readonly runByRequest: readonly unknown[];
  readonly owners: readonly unknown[];
  readonly hasSettings: boolean;
  readonly settingsTag: object | undefined;
  readonly runErrors: object | undefined;
  readonly shelf: object | undefined;
  readonly heldDerived: object | undefined;
  readonly heldRecords: object | undefined;
}

/** A Task's public ID (T42, P3). */
export type TaskId = string;
/** The kinds of key a committed database write names (the rest are serve's own observations). */
export type DatabaseChangeKind = Exclude<ChangeKey['kind'], 'files' | 'activity' | 'config' | 'person' | 'tally'>;

/**
 * What a change can make old, by surface: a Task's row in the list, its opened view, its History window, its files, its
 * membership in the home list, pages and counts, a closed page's rows and order, search, return routing's
 * seat facts, and push's holding keys.
 */
export const FACETS = ['row', 'view', 'history', 'files', 'membership', 'page', 'search', 'seat', 'push'] as const;
export type Facet = typeof FACETS[number];

/** Optional folder facts captured by the records layer, never reread during derivation. */
export interface RunFileRecord {
  readonly activity: RunActivityView | null;
  readonly errorCause: ControlRunDTO['errorCause'] | undefined;
}

/** One Task's records as serve holds them: what the derivations read of it, and nothing of other Tasks. */
export interface TaskBundle {
  readonly task: ControlTask;
  readonly placements: readonly StoredPlacement[];
  /** Its own Runs, every role. */
  readonly runs: readonly ReadRunRecord[];
  /** Present on database-backed bundles; kept optional for the other chunks' existing fake readers. */
  readonly runFiles?: ReadonlyMap<RunId, RunFileRecord>;
  readonly resultStates: ReadonlyMap<RunId, RunResultState>;
  /** By its placement, the newest Run of the placement's conversation that is neither joined nor aborted, every role. */
  readonly headRunIds: ReadonlyMap<string, RunId | null>;
  /**
   * The Requests it received, without their bodies: only the per-Task reads show a body, and they fetch it with
   * `requestBodies` instead of every frame keeping every body.
   */
  readonly requests: readonly StoredRequestFacts[];
  /** Sent candidates without a permanent close, with mutable rows captured at this frame. */
  readonly unclosedSent?: readonly StoredRequestFacts[];
  readonly returnCauseTasks?: ReadonlyMap<string, string>;
  /** The returns addressed to it, with their deliveries and resolution. */
  readonly returns: readonly StoredReturn[];
  readonly waitCycles: readonly RunSnapshot['waitCycles'][number][];
  /** Its Runs' inputs: by placement, the fed Runs whose receipt is uncertain; the Runs whose input closed. */
  readonly inputs: { readonly uncertain: ReadonlyMap<string, ReadonlySet<RunId>>; readonly closed: ReadonlySet<RunId> };
  /** The Tasks it starts after (its own dependency edges). */
  readonly after: readonly TaskId[];
  readonly dialogues: readonly ControlTreeDTO['dialogues'][number][];
  /** The fixed texts of the answers in its log, by log ID. */
  readonly answerTexts: Readonly<Record<string, string>>;
  readonly requestedByUser: ControlTreeDTO['requestedByUser'][string] | null;
  readonly deliverableCount: number;
  readonly fileVersion: string | null;
  /** Every event of its checklist, oldest first. Present on database-backed bundles. */
  readonly checklist?: readonly ChecklistEvent[];
  /** Deliverable versions linked to this task's checklist verdicts. Present on database-backed bundles. */
  readonly checklistVerdictVersions?: readonly TaskChecklistVerdictVersion[];
  /** The checks its Runs began and its review requests name. Present on database-backed bundles. */
  readonly checklistStarts?: ChecklistStarts;
}

/** Task attributes available for every Task in a frame, including Tasks whose records can be released. */
export type TaskSummary = Readonly<Pick<ControlTask['meta'],
  'id' | 'parentId' | 'kind' | 'lifecycle' | 'state' | 'baseState' | 'hold' | 'title' | 'userRequested' | 'analysisSubject'>
  & Pick<ControlTask, 'path'> & Pick<TaskBundle, 'fileVersion'> & {
    color: NonNullable<ControlTask['settings']>['color'] | undefined;
    alias: NonNullable<ControlTask['settings']>['alias'] | undefined;
  }>;

export interface TaskSummaryFacts {
  unfinished: boolean;
  menuRunning: boolean;
  watchedRuns: readonly { id: RunId; state: 'running' | 'failed' }[];
  searchText: string;
  finishedAt: string | null;
  reset: ResetPosition | null;
  closings: readonly Closing[];
}

export interface TaskSummaryReader {
  taskIds(): Iterable<TaskId>;
  summary(task: TaskId): TaskSummary | undefined;
  taskFact<K extends keyof TaskSummaryFacts>(task: TaskId, fact: K): TaskSummaryFacts[K] | undefined;
  runErrorCause(task: TaskId, run: RunId): ControlRunDTO['errorCause'];
}

/** The ball and seat rules read their inputs directly from the records at one projection point. */
export type BallRecordsReader = Pick<RecordsReader,
  'summary' | 'parent' | 'recordParts' | 'run' | 'placementOwner' | 'runOwner' | 'runByRequest' | 'closedRequest'
  | 'seatSettings' | 'logOwner' | 'sentRequests' | 'taskFact'>;

/** What a coordinator Run that took a screen message shows of it (History's coordinator end). */
export type CoordinatorRunFact = ControlTreeDTO['historyFacts']['coordinatorRuns'][string] & {
  execution?: DeepReadonly<CoordinatorRunRecord>;
};

/** Immutable screen message headline fields kept per coordinator request row. */
export type ScreenMessage = Readonly<{ at: string; text: string }>;

/** Scope-independent screen message facts cached per published records version. */
export type MessageRow = Readonly<{
  screen: ScreenMessage | undefined;
  tasks: readonly TaskId[];
  trials: readonly DeepReadonly<CoordinatorRunRecord>[];
  next: readonly string[];
  reply: DeepReadonly<CoordinatorRunRecord> | undefined;
}>;

/**
 * The only way `deriveTask`, `affected`, `aggregate` and the view, History, page and search reads use the
 * records. A test substitutes an implementation that records what was read, and checks each read against `affected`.
 */
export type TaskRecordPart = keyof TaskBundle | 'taskLog';
export const runPresentationParts = new Set(['taskLog', 'placements', 'runs', 'runFiles', 'headRunIds', 'requests'] as const);
export type TaskRecordParts<K extends TaskRecordPart> =
  Pick<TaskBundle, Exclude<K, 'taskLog'> | ('taskLog' extends K ? 'task' : never)>;

const recordVersions = new WeakMap<object, object>();
export function recordVersionOf(record: object | undefined): object | undefined {
  if (!record) return undefined;
  let version = recordVersions.get(record);
  if (!version) { version = {}; recordVersions.set(record, version); }
  return version;
}

export interface RecordsReader extends TaskSummaryReader {
  /** The projection version of the frame these records belong to. */
  readonly pv: ProjectionVersion;
  /** The full records of one Task at this projection point. */
  /** Read inside an operation. A published frozen Task may need its stored rows. */
  bundle(task: TaskId): TaskBundle | undefined;
  /** Read only the selected parts inside the operation. */
  recordParts<K extends TaskRecordPart>(task: TaskId, parts: ReadonlySet<K>): TaskRecordParts<K> | undefined;
  /** An opaque map key for facts from one released record version. */
  frozenVersion(task: TaskId): object | undefined;
  /** Version of selected Task records, without a reference back to them. */
  recordVersion(task: TaskId): object | undefined;
  run(run: RunId): ReadRunRecord | undefined;

  // The tree.
  parent(task: TaskId): TaskId | null;
  children(task: TaskId): readonly TaskId[];
  /** Nearest first, up to the top project. */
  ancestors(task: TaskId): readonly TaskId[];
  subtree(task: TaskId): Iterable<TaskId>;
  /** Its nearest project (a project Task's own is itself). */
  projectOf(task: TaskId): TaskId;
  /** The listed scopes it is counted and listed in: `root` and each listed project whose subtree holds it, top first. */
  scopes(task: TaskId): readonly string[];

  // The owners of records.
  logOwner(log: string): TaskId | undefined;
  runOwner(run: RunId): TaskId | null;
  requestOwner(request: string): TaskId | null;
  /**
   * The bodies of these Requests, by ID. A Request's body never changes and its row is never deleted, so a read after
   * this frame was published returns the text the frame's Request had.
   */
  requestBodies(requests: readonly string[]): ReadonlyMap<string, string>;
  placementOwner(placement: string): TaskId | undefined;
  returnOwner(returnId: string): TaskId | undefined;
  returnCauseLog(returnId: string): string | undefined;

  // The reverse indexes of the dependency ledger (§3).
  /** The Tasks that start after `task`. */
  dependents(task: TaskId): readonly TaskId[];
  runByRequest(request: string): RunId | undefined;
  /** The Runs whose caller, resumes or into names `run`. */
  runReferrers(run: RunId): readonly RunId[];
  /** The Tasks that sent `task` a Request with no closing return yet, continuations aside. */
  sendersTo(task: TaskId): readonly TaskId[];
  /** The Tasks `task` ever sent a Request to, closed ones included. */
  targetsFromAll(task: TaskId): readonly TaskId[];
  /** Requests sent by this seat, including closed ones; the Request rules decide which still wait for a return. */
  sentRequests(task: TaskId): readonly StoredRequestFacts[];
  /** Whether a closing return exists for the Request. */
  closedRequest(request: string): boolean;
  /** The Tasks a return caused by one of `task`'s log entries is addressed to. */
  returnsByCauseTask(task: TaskId, otherTasksOnly?: true): readonly TaskId[];
  /** The returns a wake Request delivered. */
  deliveriesByWakeRequest(request: string): readonly string[];
  /** The Tasks with a question addressed to `task`. */
  questionsByDestination(task: TaskId): readonly TaskId[];
  /** The Tasks a coordinator Request (a screen message) is linked to by a dialogue. */
  dialogueTasks(request: string): readonly TaskId[];
  /** The coordinator Requests (messages) whose Runs joined into `run`. */
  joinedMessages(run: RunId): readonly string[];
  /** The Tasks whose log, Requests or dialogues name the screen message. */
  messageTasks(message: string): readonly TaskId[];
  /** The other Tasks holding records written by the placement. */
  placementWritesTo(placement: string): readonly TaskId[];
  /** The Tasks whose History events name `task` (as a parent author, a dependency, a question's destination or a cause). */
  historyReferrers(task: TaskId): readonly TaskId[];
  /** The projects that take their schema from `project`. */
  schemaUsers(project: TaskId): readonly TaskId[];
  /** The projects whose schema uses the field definition. */
  fieldUsers(field: string): readonly TaskId[];

  // Facts that belong to no Task.
  /** A new tally published in this workspace session; older files are read on demand. */
  tallyReady?(run: RunId): boolean;
  coordinatorRequestOfRun(run: RunId): string | undefined;
  screenMessage(id: string): ScreenMessage | undefined;
  coordinatorTrials(message: string): readonly DeepReadonly<CoordinatorRunRecord>[];
  messageRow(message: string): MessageRow;
  coordinatorRun(message: string): CoordinatorRunFact | undefined;
  catalog(): FieldCatalog;
  /** The project's own declared schema fields, or undefined when inherited from an ancestor or default. */
  schemaPart?(project: TaskId): readonly string[] | undefined;
  /** The schema a project's Tasks use and the project it comes from (null for the default). */
  schemaOf(project: TaskId): ControlTreeDTO['projectSchemas'][string];
  seatSettings(): ReturnType<typeof seatSettings>;
  shelf(): ProjectShelf;
  environment(): Pick<ControlTreeDTO, 'root' | 'profiles' | 'attachmentBytes' | 'errors' | 'writable'>;
}

/** The records after a batch of keys, beside the ones before: both read through the same interface. */
export interface RecordsChange {
  readonly keys: readonly ChangeKey[];
  readonly before: RecordsReader;
  readonly after: RecordsReader;
  /**
   * The owners each key had before and after (a moved or deleted record keeps its old owner here). A coordinator's
   * Request or Run has no owner of its own: the Tasks whose records name its message (dialogues, records and Requests
   * written from it) are its owners here.
   */
  readonly owners: ReadonlySet<TaskId>;
  /** Owners of changed deliverables, whose contents are read separately from the Task bundle. */
  readonly deliverableOwners?: ReadonlySet<TaskId>;
}
/**
 * The records serve keeps. `load` reads everything in one read transaction (startup, resynchronization); `advance`
 * reads again only what the keys name, in one read transaction, and returns the next records without changing these:
 * the frame that holds these keeps reading them until the next one is published.
 */
export interface WorkspaceRecords extends RecordsReader {
  load(db: DatabaseSync, pv: ProjectionVersion, marks: ReadPointMarks): WorkspaceRecords;
  advance(db: DatabaseSync, keys: readonly ChangeKey[], pv: ProjectionVersion): RecordsChange & { readonly next: WorkspaceRecords };
}
export function emptyWorkspaceRecords(): WorkspaceRecords {
  throw new Error('WorkspaceRecords is not implemented yet');
}

/** Who a record named by a key belongs to, read from the database when the records do not hold it yet. */
export type KeyOwner = { readonly task: TaskId | null; readonly coordinator: string | null };
/** For each kind a database write names, how to find the owners of its keys inside a read transaction. */
export type OwnerLookup = { readonly [Kind in DatabaseChangeKind]: (db: DatabaseSync, ids: readonly string[]) => ReadonlyMap<string, KeyOwner> };

/** What a batch of changes makes old: each Task's surfaces, the scopes whose resources changed, and the index's small fields. */
export interface AffectedSet {
  readonly tasks: ReadonlyMap<TaskId, ReadonlySet<Facet>>;
  readonly scopes: { readonly page: ReadonlySet<string>; readonly search: ReadonlySet<string> };
  /** The index's small fields (projects, profiles, errors, person) need making again. */
  readonly meta: boolean;
}

/**
 * A Task's part of the aggregates: what its parent chain, its scopes and the home list read of it. Its own values only;
 * what its descendants add is the aggregate's.
 */
export interface AggregateContribution {
  readonly id: TaskId;
  readonly parentId: TaskId | null;
  readonly projectId: TaskId;
  readonly kind: ControlTask['meta']['kind'];
  readonly lifecycle: ControlTask['meta']['lifecycle'];
  readonly state: ControlTask['meta']['state'];
  readonly baseState: ControlTask['meta']['baseState'];
  readonly hold: ControlTask['meta']['hold'];
  readonly ball: Ball | null;
  /** An active placement with a running Run (runningBelow, childrenRunning). */
  readonly running: boolean;
  /** An active placement with a running or queued Run (workingBelow). */
  readonly working: boolean;
  /** Work running or ready to proceed (home placement and its propagation to ancestors). */
  readonly homeWorking: boolean;
  /** A return to it will wake its responsible person, whose next Run is on its way (rowFacts.resumes). */
  readonly resumes: boolean;
  /** Its ended Runs' usage, known and unknown Runs counted. */
  readonly usage: UsageTotal;
  /** Its running, open Runs with their start, by Run number. */
  readonly openRuns: readonly (readonly [RunId, number])[];
  /** Its own latest move: its newest log entry or Run start or end (movedAt before its descendants). */
  readonly movedAt: number;
  /** The user's latest words to it (an instruction, an answer or a send-back); 0 when the user sent none. */
  readonly userWordsAt: number;
  readonly createdAt: number;
}
/** The aggregates as of a frame, read by Task and by scope. */
export interface ScreenAggregate {
  children(task: TaskId): ControlIndexDTO['counts']['children'][string] | undefined;
  movedAt(task: TaskId): number;
  usageBelow(task: TaskId): UsageTotal;
  runsBelow(task: TaskId): readonly (readonly [RunId, number])[];
  /** Running Runs on the Task and on every logical descendant. */
  runningRuns(task: TaskId): number;
  workingBelow(task: TaskId): number;
  /** Whether work on the Task or below it goes on, as the home list says it (hasRunnableWork). */
  homeWork(task: TaskId): boolean;
  live(task: TaskId): boolean;
  /** The active Task's position (home's taskPosition); null for any other. */
  position(task: TaskId): ControlIndexDTO['home'][number]['section'] | null;
  home(task: TaskId): ControlIndexDTO['home'][number] | undefined;
  /** The home row the Task's row follows in the list's order (null for the first); undefined when it lists none. */
  homeAfter(task: TaskId): TaskId | null | undefined;
  /** A closed page's rows in order, by its scope name (closedPageScope). */
  page(scope: string): readonly TaskId[];
  counts(): Omit<ControlIndexDTO['counts'], 'children'>;
}
/** What changed in the aggregates, key by key, for the patch and for the Tasks whose rows read them. */
export interface AggregateChanges {
  readonly tasks: ReadonlySet<TaskId>;
  readonly pages: ReadonlySet<string>;
  readonly counts: boolean;
}
/** Takes each changed contribution out of the aggregates and puts its new one in; up the chain only while a value changes. */
export type AggregateUpdate = (previous: ScreenAggregate,
  changes: ReadonlyMap<TaskId, { readonly before: AggregateContribution | undefined; readonly after: AggregateContribution | undefined }>)
  => { readonly next: ScreenAggregate; readonly changed: AggregateChanges };

/** Everything one Task's own records decide (no aggregate), made again only when `affected` names one of its facets. */
export interface TaskDerived extends ProjectedTaskSummary {
  readonly id: TaskId;
  readonly ball: Ball | null;
  /** Every placement and Run of the Task as the screen shows them. */
  readonly placements: readonly PlacementDTO[];
  readonly runs: readonly ControlRunDTO[];
  /** The placements and Runs the live index carries of it while it is live (computed whether or not it is). */
  readonly live: { readonly placements: ReadonlySet<string>; readonly runs: ReadonlySet<RunId> };
  /** Push's holding keys of the Task. */
  readonly pushKeys: readonly string[];
}
export type DeriveTask = (records: RecordsReader, task: TaskId) => TaskDerived;

/** The per-Task row and aggregate input, independent of the seat and Run lists used to build them. */
export interface ProjectedTaskSummary {
  readonly row: TaskViewRowDTO;
  readonly rowPresentation: RowPresentation;
  readonly contribution: AggregateContribution;
}

export interface ProjectedSummaryReader {
  projectedSummary(task: TaskId): ProjectedTaskSummary | undefined;
}

/**
 * One published projection, swapped in at once: readers (opened Tasks, routing, SSE) see one frame whole. `applied` is
 * the change log position its records reach; `requiredPv` is every resource's version as of it.
 */
export interface PublishedFrame extends ProjectedSummaryReader {
  readonly generation: string;
  readonly pv: ProjectionVersion;
  readonly applied: ChangeSeq;
  readonly records: RecordsReader;
  /** Read inside an operation. Full placement and Run presentation can require stored rows. */
  derived(task: TaskId): TaskDerived | undefined;
  /** Optional derivation proof for lightweight audit; absent on synthetic test frames. */
  proof?(task: TaskId): TaskProof | undefined;
  /** Whether this Task received a partial or delta read since its last full bundle check (C9). */
  hasC9Mark?(task: TaskId): boolean;
  readonly aggregate: ScreenAggregate;
  readonly requiredPv: RequiredPvDTO;
  /** What this frame changed from the previous one; null for the first frame of a generation or a resynchronization. */
  readonly patch: IndexPatchDTO | null;
}

/**
 * The Tasks return routing goes over, made by a catch-up from the same change as the frame it published: the seat
 * facet's Tasks of the change log's range (after, through]. `sweep` is one slice of the periodic pass over every Task.
 */
export interface RoutingWorkSet {
  readonly after: ChangeSeq;
  readonly through: ChangeSeq;
  readonly tasks: ReadonlySet<TaskId>;
  readonly mode: 'changed' | 'sweep';
}
