import { visibleTaskDeliverable } from '../control/deliverable-summaries.js';
/**
 * Immutable control facts and their reverse relations, advanced from the records a committed write named.
 *
 * `emptyWorkspaceRecords(root, observations).load(db, pv, marks)` reads everything in one read transaction; `advance(db,
 * keys, pv)` reads only what the keys name and returns the next records beside these, which their readers keep reading
 * (publish `next` only once the rest of the frame succeeded). Bundles and reverse relations are persistent ordered
 * maps: an advance copies the edited paths, keeps a moved or deleted row's old owner, and the unchanged parts of every
 * bundle keep their objects (affected compares by identity).
 *
 * A Run's folder facts (activity, failure cause) are captured into its bundle's `runFiles` at load and on its `run` or
 * `activity` key, from the watcher's observations when it has them. A coordinator's Runs are not Runs of the records;
 * the Tasks whose records name their messages are a change's owners.
 */
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { deepFreeze } from '@alpacawork/core';
import { fieldCatalog, fieldDefSchema, RESULT_HEAD_LENGTH, resultHead,
  type FieldCatalog, type FieldDef, type ReadRunRecord, type RunId, type RunResultState } from '@alpacawork/contract';
import { carrierOf, isCoordinatorRun, isTaskRun, runNumber, runResultStateSchema, type RuntimeRunRecord } from '@alpacawork/contract/run';
import type { ControlTreeDTO, ProjectionVersion } from '@alpacawork/contract/control';
import { UNSETTLED_INPUT_STATES } from '@alpacawork/contract/run-protocol';
import type { ChangeKey, ReadPointMarks, ReadPointObserver, WriteMark } from '@alpacawork/db';
import { RunStore, SCREEN_RUN_SQL, parseStoredPlacement, screenRunSql, unclosedSent, type ResetPosition, type StoredRequest, type StoredRequestFacts } from '@alpacawork/runs';
import { controlSchemaFingerprint, readControlDatabase, recordSequence, sameWriteMark, shippedControlSchemaFingerprint } from '@alpacawork/db';
import type { TaskLog } from '@alpacawork/raw';
import { dialoguesOf, requestedByUser, saidAt, markMessages } from '../coordinator/messages.js';
import { taskChecklistEvents } from '../control/checklist-events.js';
import { taskChecklistVerdictVersions } from '../control/deliverable-checks-read.js';
import { taskChecklistStarts } from '../control/checks-under-way.js';
import { readProjectionTask, readProjectionTaskHead } from '../control/task-store.js';
import { readRunActivityView } from '../agents/context-limits.js';
import { failureAvailability, readRunFailure } from '../runs/error-cause.js';
import { readAgentsSettings } from '../agents-settings.js';
import { readControlEnvironment } from '../control/tree.js';
import { ProjectShelf } from '../control/project-shelf.js';
import { seatSettings } from '../control/wake.js';
import { automaticLimits } from '../control/scoped-settings.js';
import { recordVersionOf } from './projection-contract.js';
import type { CoordinatorRunFact, DatabaseChangeKind, KeyOwner, MessageRow, ProofOwnerIndex, ProofPartName, RecordsChange, RecordsReader, RunFileRecord, TaskBundle, TaskId, TaskRecordPart, TaskRecordParts, TaskSummary, TaskSummaryFacts, WorkspaceRecords } from './projection-contract.js';
import { ancestorsOf, parentOf, projectOf, schemaOf, scopesOf, subtreeOf } from './task-tree.js';
import {
  childrenOf, deliveriesByWakeRequestOf, dependentsOf, dialogueTasksOf, fieldUsersOf, historyReferrersQueryOf,
  isMessageRowReverseIndex, joinedMessagesOf, messageDepKey, messageRowOf, messageTasksOf, placementWritesToOf, questionsByDestinationOf, returnsByCauseTaskOf,
  runReferrersOf, schemaUsersOf, sendersToOf, targetsFromAllOf,
  type MessageRowSource, type RecordQueryPort, type ReverseIndexName as IndexName,
} from './record-queries.js';
export { requestIn } from './record-queries.js';
import { historyNames } from './workspace-history-refs.js';
import { heldResetPosition, summarizeTask, taskFactOf } from './task-summary.js';
import { RecordsMap, RecordsIndex } from './records-map.js';
import { finishRecords, type RecordWork } from './record-work.js';
import type { WatchedRun } from './workspace-file-thread.js';
import { runRecordReadError } from './run-record-health.js';
import { coordinatorFileRun } from './coordinator-file-runs.js';
import { bundleReloadKeys, conversationReloadKeys, taskIdentityKeys } from './workspace-records-reload.js';
import { bundleReadsForKey, conversationColumns, conversationTaskColumns, decodeRecordChangeRow, joinedMessagesAt, coordinatorIdentityKeys, inputInstruction, ownerLookup, readPoint, recordKeys, type BundleRead, type RecordChangeRow } from './workspace-records-sql.js';
import { freezeObstacle, frozenFacts, frozenParts, FrozenRecordsMoved, frozenReadMemo, visitedFrozenTask } from './frozen-records.js';
import { responsibleOf, type FrozenBefore } from './screen-derive.js';
export { ownerLookup } from './workspace-records-sql.js';

const conversationTaskSql = `SELECT ${conversationTaskColumns.join(', ')} FROM coordinator_conversations WHERE id=?`;


/** Result heads are projection facts, never an addition to the durable Run record. */
export type WorkspaceRunRecord = ReadRunRecord & { readonly resultHead: string | null };
export function resultHeadOf(run: ReadRunRecord | undefined): string | null {
  return run && 'resultHead' in run && typeof run.resultHead === 'string' ? run.resultHead : null;
}
type RunFact = { files: RunFileRecord; fileVersion: string | null; record: RuntimeRunRecord; state: RunResultState; head: string | null; view: WorkspaceRunRecord | undefined };
export type HeldTaskRecords = {
  readonly bundle: TaskBundle;
  readonly summary: TaskSummary;
  readonly unfinished: boolean;
  readonly reset: ResetPosition | null;
};
export function heldTaskFact<K extends keyof TaskSummaryFacts>(record: HeldTaskRecords, fact: K): TaskSummaryFacts[K] {
  if (fact === 'unfinished') return record.unfinished as TaskSummaryFacts[K];
  if (fact === 'reset') return record.reset as TaskSummaryFacts[K];
  return taskFactOf(record.bundle, fact)!;
}
function holdTaskRecords(bundle: TaskBundle, previousSummary?: TaskSummary, previousReset?: ResetPosition | null): HeldTaskRecords {
  const reset = heldResetPosition(previousReset, taskFactOf(bundle, 'reset')!);
  return deepFreeze({
    bundle: deepFreeze(bundle),
    // Keep summary object identity across updates, freeze, and thaw; dropping it moves object-identity proof tags for unchanged fields.
    summary: deepFreeze(held(previousSummary, summarizeTask(bundle))),
    unfinished: taskFactOf(bundle, 'unfinished')!,
    reset,
  });
}
type EdgeContribution = readonly [source: string, edge: Edge];
export type FrozenTaskRecords = FrozenBefore & {
  readonly facts: TaskSummaryFacts;
  readonly historyNames: ReturnType<typeof historyNames>;
  readonly retainedEdges: readonly EdgeContribution[];
};
type Identity = { primary: KeyOwner; instruction?: KeyOwner };
type ResolvedIdentity = { canonical: string; before?: Identity; after?: Identity };
function keyOfIdentity(identity: string): ChangeKey {
  const colon = identity.indexOf(':');
  return { kind: identity.slice(0, colon) as ChangeKey['kind'], id: identity.slice(colon + 1) };
}
const taskIdentityKinds: ReadonlySet<ChangeKey['kind']> =
  new Set(['task_value', 'dependency', 'stop_epoch', 'files', 'project_field', 'checklist']);
function identityRecord({ kind, id }: ChangeKey): { kind: DatabaseChangeKind; id: string } {
  if (taskIdentityKinds.has(kind)) return { kind: 'task', id };
  if (kind === 'activity' || kind === 'attempt' && /^R?\d+$/.test(id)) return { kind: 'run', id: asRunId(id) };
  if (kind === 'start_grant') return { kind: 'request', id };
  if (kind === 'resolution') return { kind: 'return', id };
  if (kind === 'delivery') return { kind: 'return', id: id.slice(0, id.indexOf(':')) };
  if (kind === 'config' || kind === 'person' || kind === 'tally' || kind === 'files')
    throw new Error(`The ${kind} change has no record identity`);
  return { kind, id };
}
type Environment = ReturnType<typeof readControlEnvironment>;
type Settings = ReturnType<typeof seatSettings>;
export interface WorkspaceObservations {
  /** Supplied by the file worker: this callback must return its already collected result, without traversing folders. */
  tallies?(): Iterable<RunId>;
  fileVersion?(task: TaskId): string | null;
  runFileVersion?(run: RunId): string | null;
  /** The Run watcher can supply already observed folder facts at the same observation boundary. */
  runFiles?(run: ReadRunRecord): RunFileRecord;
  /** A config observation is acquired once for load, and only on a config key afterwards. */
  configuration?(): { environment: Environment; settings: Settings };
}
type EdgeRows = {
  kind?: DatabaseChangeKind;
  indexes: readonly IndexName[];
  keys?: (bundle: TaskBundle, inputs: readonly Record<string, unknown>[]) => Iterable<string>;
  inputIndexes?: readonly IndexName[];
  retainIdentity?: true;
  retainEdge?: true;
};
type Relations = Partial<Record<IndexName, RecordsIndex>>;
type Edge = readonly [IndexName, string, string];
const empty: readonly string[] = deepFreeze([]);
const emptyChanges: ReadonlySet<string> = new Set();
const unique = (values: Iterable<string>): string[] => [...new Set(values)].sort();
/** A read that finds what is already held keeps the held value, so unchanged records stay shared between versions. */
const held = <T>(before: T | undefined, value: T): T => isDeepStrictEqual(before, value) ? before as T : value;
/** The bundle with every part that equals the held one replaced by it; the held bundle itself when nothing differs. */
function keptParts(before: TaskBundle, read: TaskBundle): TaskBundle {
  const value: Record<string, unknown> = {}, kept = before as unknown as Record<string, unknown>;
  let changed = Object.keys(before).length !== Object.keys(read).length;
  for (const [part, data] of Object.entries(read)) {
    value[part] = held(kept[part], data);
    changed ||= value[part] !== kept[part];
  }
  return changed ? value as unknown as TaskBundle : before;
}
const asRunId = (id: string) => (id.startsWith('R') ? id : `R${id}`) as RunId;
/** What serve keeps of a stored Request: all but its body, which `requestBodies` reads when a Task's read shows it. */
const recorded = ({ body: _body, ...request }: StoredRequest): StoredRequestFacts => deepFreeze(request);
const rowOrder = (a: { submittedAt: string; id: string }, b: { submittedAt: string; id: string }) =>
  a.submittedAt.localeCompare(b.submittedAt) || a.id.localeCompare(b.id);
const logMessage = (entry: TaskLog) => entry.actor.kind === 'main' ? entry.actor.message : undefined;
/** Single Owner of reverse-index source naming: `sourceOf` builds strings for writes, `isSource` matches without allocation. */
export function sourceOf(a: string, b: string, c?: string): string {
  return c === undefined ? `${a}:${b}` : `${a}:${b}:${c}`;
}
export function isSource(stored: string, a: string, b: string, c?: string): boolean {
  const al = a.length, bl = b.length;
  if (c === undefined) {
    return stored.length === al + 1 + bl
      && stored.charCodeAt(al) === 58
      && stored.startsWith(a)
      && stored.endsWith(b);
  }
  const cl = c.length;
  return stored.length === al + 1 + bl + 1 + cl
    && stored.charCodeAt(al) === 58
    && stored.charCodeAt(al + 1 + bl) === 58
    && stored.startsWith(a)
    && stored.startsWith(b, al + 1)
    && stored.endsWith(c);
}
export type EdgeVisitor = (index: IndexName, key: string, value: string, a: string, b: string, c?: string) => boolean | void;
function visitLogEntryEdges(task: TaskId, entry: TaskLog, visit: EdgeVisitor): boolean {
  if (visit('logOwner', entry.id, task, task, 'log') === false) return false;
  if (entry.runId && visit('runWritesTo', entry.runId, task, task, 'log') === false) return false;
  const msg = logMessage(entry);
  if (msg && visit('messageTasks', msg, task, task, 'log') === false) return false;
  if (entry.actor.kind === 'placement' && visit('placementWritesTo', entry.actor.placementId, task, task, 'log') === false) return false;
  if (entry.askedTo) {
    if (visit('questionsByDestination', entry.askedTo, task, task, 'log') === false) return false;
    if (visit('historyReferrers', entry.askedTo, task, task, 'log') === false) return false;
  }
  const deps = entry.dependencies;
  if (deps) {
    const after = deps.after;
    if (after) for (let i = 0; i < after.length; i++) if (visit('historyReferrers', after[i]!, task, task, 'log') === false) return false;
    const prev = deps.previous;
    if (prev) for (let i = 0; i < prev.length; i++) if (visit('historyReferrers', prev[i]!, task, task, 'log') === false) return false;
  }
  return true;
}
function visitLogEdges(task: TaskId, log: readonly TaskLog[], visit: EdgeVisitor): boolean {
  for (let i = 0; i < log.length; i++) if (!visitLogEntryEdges(task, log[i]!, visit)) return false;
  return true;
}
function visitRequestEdges(id: TaskId, request: TaskBundle['requests'][number], visit: EdgeVisitor): boolean {
  const rid = request.id;
  if (visit('requestsByReceiver', id, rid, id, 'requests', rid) === false) return false;
  if (visit('requestOwner', rid, id, id, 'requests', rid) === false) return false;
  if (request.author.kind === 'main' && request.author.message
    && visit('messageTasks', request.author.message, id, id, 'requests', rid) === false) return false;
  if (request.author.kind === 'placement'
    && visit('placementWritesTo', request.author.placementId, id, id, 'requests', rid) === false) return false;
  return true;
}
function visitReturnEdges(id: TaskId, value: TaskBundle['returns'][number], returnCauseTasks: TaskBundle['returnCauseTasks'] | undefined,
  visit: EdgeVisitor): boolean {
  const vid = value.id;
  if (visit('returnOwner', vid, id, id, 'returns', vid) === false) return false;
  if (value.requestId && visit('closedRequests', value.requestId, vid, id, 'returns', vid) === false) return false;
  if (value.causeLogId) {
    if (visit('returnsByCauseLog', value.causeLogId, vid, id, 'returns', vid) === false) return false;
    if (visit('returnCauseLog', vid, value.causeLogId, id, 'returns', vid) === false) return false;
  }
  const cause = returnCauseTasks?.get(vid);
  if (cause && visit('returnsByCauseTask', cause, vid, id, 'returns', vid) === false) return false;
  const deliveries = value.deliveries;
  for (let i = 0; i < deliveries.length; i++) {
    if (visit('deliveriesByWakeRequest', deliveries[i]!.wakeRequestId, vid, id, 'returns', vid) === false) return false;
  }
  return true;
}
type EdgeBundle = Pick<TaskBundle, 'task' | 'placements' | 'requests' | 'returns' | 'dialogues'> & Pick<Partial<TaskBundle>, 'after' | 'returnCauseTasks'>;
function visitBundlePartEdges(id: TaskId, bundle: EdgeBundle, part: keyof TaskBundle, visit: EdgeVisitor): boolean {
  if (part === 'task') {
    const parentId = bundle.task.meta.parentId;
    if (parentId && visit('children', parentId, id, id, 'task') === false) return false;
    return true;
  }
  if (part === 'placements') {
    const placements = bundle.placements;
    for (let i = 0; i < placements.length; i++) {
      const pid = placements[i]!.id;
      if (visit('placementOwner', pid, id, id, 'placements') === false) return false;
      if (visit('placementsByTask', id, pid, id, 'placements') === false) return false;
    }
    return true;
  }
  if (part === 'after') {
    const after = bundle.after;
    if (after) for (let i = 0; i < after.length; i++) if (visit('dependents', after[i]!, id, id, 'after') === false) return false;
    return true;
  }
  if (part === 'requests') {
    const requests = bundle.requests;
    for (let i = 0; i < requests.length; i++) if (!visitRequestEdges(id, requests[i]!, visit)) return false;
    return true;
  }
  if (part === 'returns') {
    const returns = bundle.returns;
    for (let i = 0; i < returns.length; i++) if (!visitReturnEdges(id, returns[i]!, bundle.returnCauseTasks, visit)) return false;
    return true;
  }
  if (part === 'dialogues') {
    const dialogues = bundle.dialogues;
    for (let i = 0; i < dialogues.length; i++) {
      const mid = dialogues[i]!.messageId;
      if (visit('dialogueTasks', mid, id, id, 'dialogues') === false) return false;
      if (visit('messageTasks', mid, id, id, 'dialogues') === false) return false;
    }
    return true;
  }
  return true;
}
export function visitBundleEdges(bundle: EdgeBundle, visit: EdgeVisitor): boolean {
  const id = bundle.task.id;
  if (!visitLogEdges(id, bundle.task.meta.log, visit)) return false;
  for (let i = 0; i < parts.length; i++) if (!visitBundlePartEdges(id, bundle, parts[i]!, visit)) return false;
  return true;
}
export function visitRunEdges(run: RuntimeRunRecord, visit: EdgeVisitor): boolean {
  const rid = run.id;
  if (run.requestId !== null && visit('runByRequest', run.requestId, rid, 'run', rid) === false) return false;
  if (isTaskRun(run)) {
    if (visit('runsByTask', run.task, rid, 'run', rid) === false) return false;
    if (visit('runsByPlacement', run.placementId, rid, 'run', rid) === false) return false;
  }
  const r1 = run.caller?.run, r2 = run.resumes, r3 = run.into;
  if (r1 && visit('runReferrers', r1, rid, 'run', rid) === false) return false;
  if (r2 && r2 !== r1 && visit('runReferrers', r2, rid, 'run', rid) === false) return false;
  if (r3 && r3 !== r1 && r3 !== r2 && visit('runReferrers', r3, rid, 'run', rid) === false) return false;
  if (run.caller && run.requestId !== null && visit('requestsByCaller', run.caller.run, run.requestId, 'run', rid) === false) return false;
  if (isCoordinatorRun(run) && run.state === 'joined' && run.into
    && visit('joinedMessages', run.into, run.requestId, 'run', rid) === false) return false;
  return true;
}
export function visitSenderEdges(run: RuntimeRunRecord | undefined, runs: RecordsMap<RunFact>, visit: EdgeVisitor): boolean {
  const sender = run?.caller ? runs.get(run.caller.run)?.record.task : undefined;
  if (sender && run?.task && visit('requesterTasks', sender, run.task, 'sender', run.id) === false) return false;
  return true;
}
function collectEdges(run: (visit: EdgeVisitor) => boolean): Edge[] {
  const out: Edge[] = [];
  run((index, key, value) => { out.push([index, key, value]); });
  return out;
}
function logEdges(task: TaskId, log: readonly TaskLog[]): Edge[] {
  return collectEdges(visit => visitLogEdges(task, log, visit));
}
function bundleEdges(id: TaskId, bundle: EdgeBundle, part: keyof TaskBundle): Edge[] {
  return collectEdges(visit => visitBundlePartEdges(id, bundle, part, visit));
}
export function bundleContributions(bundle: EdgeBundle): EdgeContribution[] {
  const out: EdgeContribution[] = [];
  visitBundleEdges(bundle, (index, key, value, a, b, c) => { out.push([sourceOf(a, b, c), [index, key, value]]); });
  return out;
}
function inputContributions(row: Record<string, unknown>): Edge[] {
  const id = String(row.input_id);
  return [['inputsByAttempt', String(row.attempt_id), id], ['inputsByInstruction', asRunId(String(row.instruction_run_no)), id]];
}
function taskInputs(db: DatabaseSync, task: string) {
  return db.prepare(`SELECT i.*,a.run_no,r.placement_id FROM run_inputs i JOIN run_attempts a USING(attempt_id)
    JOIN runs r ON r.id=a.run_no WHERE r.task_id=? ORDER BY i.input_id`).all(task);
}
export function runEdges(run: RuntimeRunRecord): Edge[] {
  return collectEdges(visit => visitRunEdges(run, visit));
}
/** The row named by an edge's key determines whether the edge can be reconstructed from its owner's records. */
const edgeRows: readonly EdgeRows[] = [
  { kind: 'task', keys: bundle => [bundle.task.id], indexes: [
    'runsByTask', 'requestsByReceiver', 'questionsByDestination', 'requesterTasks', 'returnsByCauseTask'] },
  { kind: 'log', keys: bundle => bundle.task.meta.log.map(row => row.id), indexes: ['logOwner', 'returnsByCauseLog'] },
  { kind: 'request', keys: bundle => bundle.requests.map(row => row.id), indexes: [
    'closedRequests', 'deliveriesByWakeRequest', 'requestOwner'] },
  // A Run and its Request share an owner. History checks this relation across publications without reading the owner.
  { kind: 'request', indexes: ['runByRequest'], retainEdge: true },
  { kind: 'run', keys: bundle => bundle.runs.map(row => row.id), indexes: ['runReferrers', 'requestsByCaller', 'runWritesTo'],
    inputIndexes: ['inputsByInstruction'] },
  { kind: 'placement', keys: bundle => bundle.placements.map(row => row.id), indexes: [
    'runsByPlacement', 'placementOwner', 'placementWritesTo'] },
  { kind: 'return', indexes: ['returnOwner'], retainEdge: true },
  { kind: 'attempt', keys: (_bundle, inputs) => inputs.map(row => String(row.attempt_id)), indexes: [], inputIndexes: ['inputsByAttempt'] },
  { indexes: ['placementsByTask', 'returnCauseLog', 'historyReferrers', 'children', 'dependents', 'dialogueTasks', 'joinedMessages', 'messageTasks', 'schemaUsers', 'fieldUsers'] },
  { kind: 'dialogue', indexes: [], retainIdentity: true },
  { kind: 'field_def', indexes: [], retainIdentity: true },
  { kind: 'automation', indexes: [], retainIdentity: true },
  { kind: 'scoped_settings', indexes: [], retainIdentity: true },
  { kind: 'policy', indexes: [], retainIdentity: true },
  { kind: 'automation_run', indexes: [], retainIdentity: true },
  { kind: 'automation_signal', indexes: [], retainIdentity: true },
  { kind: 'conversation', indexes: [], retainIdentity: true },
];
const edgeClass = new Map<IndexName, { kind?: DatabaseChangeKind; input: boolean; retain?: true }>();
for (const row of edgeRows) {
  for (const index of row.indexes) edgeClass.set(index, { kind: row.kind, input: false, retain: row.retainEdge });
  for (const index of row.inputIndexes ?? []) edgeClass.set(index, { kind: row.kind, input: true });
}
/** The reverse relations the records layer can reconstruct across a freeze. */
export const recordRelationNames: readonly IndexName[] = [...edgeClass.keys()];
const retainedOwnerKinds = new Set(edgeRows.flatMap(row => row.retainIdentity && row.kind ? [String(row.kind)] : []));
function classifyEdge(index: IndexName) {
  const relation = edgeClass.get(index);
  if (!relation) throw new Error(`Missing record classification for ${index}`);
  return relation;
}
function readRun(db: DatabaseSync, store: RunStore, id: RunId, files: (run: RuntimeRunRecord) => RunFileRecord,
  fileVersion: (run: RuntimeRunRecord) => string | null): RunFact | undefined {
  const record = store.runtimeDecidingGet(id);
  if (!record) return undefined;
  const row = db.prepare(`SELECT result_state,typeof(result) AS result_type,
    CASE WHEN typeof(result)='text' THEN substr(result,1,?) END AS head
    FROM runs WHERE id=?`).get(RESULT_HEAD_LENGTH, runNumber(id))!;
  const stored = runResultStateSchema.parse(row.result_state);
  if ((stored === 'present') !== (row.result_type !== 'null')) throw new Error(`Invalid Run result storage: ${id}`);
  // A reply still on its way through the automations is not the Run's result yet.
  const state = 'replyPassing' in record && record.replyPassing ? 'pending' : stored;
  const head = state === 'present' && typeof row.head === 'string' ? resultHead(row.head) : null;
  return { files: deepFreeze(files(record)), fileVersion: fileVersion(record), record: deepFreeze(record), view: isTaskRun(record) ? deepFreeze({ ...record, resultHead: head }) : undefined, state: row.result_type !== 'null' && row.result_type !== 'text' ? 'unreadable' : state,
    head };
}
function taskRun(fact: RunFact): WorkspaceRunRecord | undefined {
  return fact.view;
}
const freshBundle = (task: TaskBundle['task']): TaskBundle => ({ task, placements: [], runs: [], resultStates: new Map(),
  headRunIds: new Map(), requests: [], unclosedSent: [], returns: [], returnCauseTasks: new Map(), runFiles: new Map(), waitCycles: [], inputs: { uncertain: new Map(), closed: new Set() }, after: [],
  dialogues: [], answerTexts: {}, requestedByUser: null, deliverableCount: 0, fileVersion: '', checklist: [] });
const parts: readonly (keyof TaskBundle)[] = ['task', 'placements', 'runs', 'runFiles', 'requests', 'unclosedSent', 'returns', 'waitCycles', 'inputs', 'after', 'dialogues', 'answerTexts', 'requestedByUser', 'fileVersion', 'checklist', 'deliverableCount'];

const historyParts = ['task', 'placements', 'runs', 'runFiles', 'requests', 'returns', 'inputs', 'dialogues',
  'answerTexts', 'checklist'] as const satisfies readonly (keyof TaskBundle)[];
const historySelection = new Set([...historyParts, 'taskLog'] as const);
const frozenSelection: ReadonlySet<TaskRecordPart> = new Set([...parts.filter(part => part !== 'fileVersion'), 'taskLog']);
export type HistoryBundle = Pick<TaskBundle, typeof historyParts[number]>;
export function historyBundle(records: RecordsReader, id: TaskId): HistoryBundle | undefined {
  return records.recordParts(id, historySelection);
}

const sentParts = new Set<keyof TaskBundle>(['unclosedSent']);

const coordinatorFacts = new WeakMap<RuntimeRunRecord, CoordinatorRunFact>();
const screenMessages = new WeakMap<Readonly<Record<string, unknown>>, Readonly<{ at: string; text: string }>>();
const emptyMessageSet = new RecordsMap<true>();
type MessageQueryPort = RecordQueryPort & {
  coordinatorRequest(id: string): Readonly<Record<string, unknown>> | undefined;
};
const closingReturnStatements = new WeakMap<DatabaseSync, ReturnType<DatabaseSync['prepare']>>();
const closingReturnForTaskStatements = new WeakMap<DatabaseSync, ReturnType<DatabaseSync['prepare']>>();
function closingReturnStatement(db: DatabaseSync) {
  let statement = closingReturnStatements.get(db);
  if (!statement) {
    // Uses the existing unique index `returns_close ON returns(request_id) WHERE request_id IS NOT NULL`.
    statement = db.prepare('SELECT to_task_id FROM returns WHERE request_id=?');
    closingReturnStatements.set(db, statement);
  }
  return statement;
}
function closingReturnForTaskStatement(db: DatabaseSync) {
  let statement = closingReturnForTaskStatements.get(db);
  if (!statement) {
    // Uses the same unique index `returns_close` while restricting the fallback read to the Request's own frozen owner.
    statement = db.prepare('SELECT to_task_id FROM returns WHERE request_id=? AND to_task_id=?');
    closingReturnForTaskStatements.set(db, statement);
  }
  return statement;
}

export type DeltaFallbackReason =
  | 'outside-write'
  | 'schema-not-shipped'
  | 'fixed-column-changed'
  | 'record-rows-missing';

export type MarkComparison = 'outside-write' | 'none' | 'committed';

export type ChangeResult =
  | { readonly kind: 'none' }
  | { readonly kind: 'described'; readonly rows: readonly RecordChangeRow[]; readonly sequence: number }
  | { readonly kind: 'undescribed'; readonly reason: DeltaFallbackReason };

export type FrozenReadScope = { readonly kind: 'task'; readonly id: TaskId } | 'all' | 'none';

export interface AdvanceOptions {
  /** Pre-read `record_changes` rows from `changesSince`, or omitted when no `record_changes` rows should be decoded. */
  readonly changes?: { readonly rows: readonly RecordChangeRow[]; readonly sequence: number };
  /** Read-point marks for the advanced snapshot. */
  readonly marks?: ReadPointMarks;
  readonly clearC9Marks?: ReadonlySet<TaskId>;
}

/**
 * Single Owner of the read-point pinning sequence:
 * 1. Sample `opened` marks before pinning the SQLite snapshot (becomes the new publication's `any` mark).
 * 2. Pin the SQLite read snapshot inside the caller's active read transaction.
 * 3. Sample `seen` marks after pinning (used to verify changes up to this snapshot).
 */
export function pinReadPoint(
  db: DatabaseSync,
  observer: ReadPointObserver,
): { readonly opened: ReadPointMarks; readonly seen: ReadPointMarks } {
  if (!db.isTransaction) throw new Error('Read point pinning requires a SQLite read transaction');
  const opened = observer.marks();
  db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get();
  const seen = observer.marks();
  return { opened, seen };
}

const EMPTY_MARK_SOURCE = Symbol('empty-write-mark');
const EMPTY_MARKS: ReadPointMarks = deepFreeze({ external: { value: 0, source: EMPTY_MARK_SOURCE }, any: 0 });

export class DatabaseWorkspaceRecords implements WorkspaceRecords {
  private tallies = new RecordsMap<true>();
  private tasks = new RecordsMap<HeldTaskRecords>();
  private frozen = new RecordsMap<FrozenTaskRecords>();
  private readSource?: { readonly db: DatabaseSync; readonly observer?: ReadPointObserver };
  private runs = new RecordsMap<RunFact>();
  private coordinatorFileIndex = new RecordsMap<WatchedRun>();
  private runErrors = new RecordsMap<ControlTreeDTO['errors'][number]>();
  private identities = new RecordsMap<Identity>();
  private ownerIdentities = new RecordsIndex();
  private conversations = new RecordsMap<Readonly<Record<string, unknown>>>();
  private conversationIdentities = new RecordsIndex();
  private identityConversations = new RecordsMap<string>();
  private coordinatorRequests = new RecordsMap<Readonly<Record<string, unknown>>>();
  private relations: Relations = {};
  private definitions = new RecordsMap<FieldDef>();
  private schemas = new RecordsMap<readonly string[]>();
  private projects = new RecordsMap<TaskBundle['task']>();
  private fields: FieldCatalog = fieldCatalog([]);
  private projectShelf = new ProjectShelf([]);
  private listedProjects: ReadonlySet<string> = new Set();
  private config!: { environment: Environment; settings: Settings };
  private resolvedChangeSeq = 0;
  private readPointFacts: { readonly marks: ReadPointMarks; readonly shipped: boolean } =
    { marks: EMPTY_MARKS, shipped: false };
  private c9Marks = new RecordsMap<true>();
  private messageRows = new RecordsMap<Readonly<{ row: MessageRow; depKeys: readonly string[] }>>();
  private messageRowsByDep = new RecordsMap<RecordsMap<true>>();
  private changedMessageDeps?: Set<string>;
  constructor(readonly root: string, readonly pv: ProjectionVersion, private readonly observations: WorkspaceObservations = {}) {}
  private fork(pv: ProjectionVersion, marks?: ReadPointMarks): DatabaseWorkspaceRecords {
    const next = new DatabaseWorkspaceRecords(this.root, pv, this.observations);
    next.tallies = this.tallies;
    next.tasks = this.tasks; next.runs = this.runs; next.runErrors = this.runErrors; next.identities = this.identities;
    next.frozen = this.frozen; next.readSource = this.readSource;
    next.coordinatorFileIndex = this.coordinatorFileIndex;
    next.ownerIdentities = this.ownerIdentities; next.conversations = this.conversations;
    next.conversationIdentities = this.conversationIdentities; next.identityConversations = this.identityConversations;
    next.coordinatorRequests = this.coordinatorRequests;
    next.relations = { ...this.relations }; next.definitions = this.definitions; next.schemas = this.schemas;
    next.inputEdges = this.inputEdges; next.schemaEdges = this.schemaEdges;
    next.projects = this.projects; next.fields = this.fields; next.projectShelf = this.projectShelf; next.listedProjects = this.listedProjects; next.config = this.config;
    next.resolvedChangeSeq = this.resolvedChangeSeq;
    next.readPointFacts = { marks: marks ?? EMPTY_MARKS, shipped: this.readPointFacts.shipped };
    next.c9Marks = this.c9Marks;
    return next;
  }
  resolvedSeq(): number { return this.resolvedChangeSeq; }
  hasC9Mark(id: TaskId): boolean { return this.c9Marks.has(id); }
  partTag(id: TaskId, part: ProofPartName): unknown {
    if (part === 'schema') return recordVersionOf(this.schemas.get(id));
    if (part === 'reset') {
      const reset = this.taskFact(id, 'reset');
      return reset ? recordVersionOf(reset) : reset;
    }
    if (part === 'unfinished') return this.taskFact(id, 'unfinished');
    const frozen = this.frozen.get(id);
    if (frozen) return recordVersionOf(frozen);
    const resident = this.tasks.get(id);
    if (!resident) return undefined;
    const bundle = resident.bundle;
    if (part === 'bundle') return recordVersionOf(bundle);
    if (part === 'taskLog') return recordVersionOf(bundle.task.meta.log);
    const value = bundle[part];
    return typeof value === 'object' && value !== null ? recordVersionOf(value) : value;
  }
  settingsTag(): object | undefined { return recordVersionOf(this.config.settings); }
  runErrorsTag(): object | undefined { return recordVersionOf(this.runErrors); }
  // Tag only the listed project set that Task derivations and scopes actually read, not metadata like color or title.
  shelfTag(): object | undefined { return recordVersionOf(this.listedProjects); }
  runTag(id: RunId): object | undefined { return recordVersionOf(this.runs.get(id)); }
  heldRecordTag(id: TaskId): object | undefined { return recordVersionOf(this.frozen.get(id) ?? this.tasks.get(id)?.bundle); }
  residentOwner(index: ProofOwnerIndex, id: string): TaskId | undefined {
    if (index === 'closingReturnOwner') {
      const returnId = this.relations.closedRequests?.first(id);
      return returnId ? this.relations.returnOwner?.first(returnId) : undefined;
    }
    return this.relations[index]?.first(id);
  }
  residentRunByRequest(requestId: string): RunId | undefined {
    let latest: RunId | undefined;
    let latestNo = -1;
    this.relations.runByRequest?.someValue(requestId, value => {
      const number = runNumber(value as RunId);
      if (number > latestNo) { latestNo = number; latest = value as RunId; }
      return false;
    });
    return latest;
  }
  observedTaskFileVersion(id: TaskId): string | null { return this.observedFileVersion(id); }
  runFilesStale(id: TaskId): boolean {
    const check = (runId: RunId): boolean => {
      const fact = this.runs.get(runId);
      if (!fact) return true;
      if (fact.record.task !== null && this.observations.runFiles) return !isDeepStrictEqual(fact.files, this.observations.runFiles(fact.record));
      return this.observedRunFileVersion(fact.record) !== fact.fileVersion;
    };
    const resident = this.tasks.get(id);
    if (resident) return resident.bundle.runs.some(run => check(run.id));
    const frozen = this.frozen.get(id);
    if (frozen) return frozen.facts.watchedRuns.some(run => check(run.id));
    return false;
  }
  /** DB-free, non-thawing, allocation-free forward consistency check of all reverse-index edges owned by `id`. */
  verifyReverseIndexes(id: TaskId): boolean {
    const relations = this.relations;
    const hasParts: EdgeVisitor = (index, key, value, a, b, c) => {
      const list = relations[index]?.sources(key, value);
      if (!list) return false;
      for (let i = 0; i < list.length; i++) if (isSource(list[i]!, a, b, c)) return true;
      return false;
    };
    const resident = this.tasks.get(id);
    if (resident) {
      const bundle = resident.bundle;
      if (!visitBundleEdges(bundle, hasParts)) return false;
      const runs = bundle.runs;
      for (let i = 0; i < runs.length; i++) {
        const run = this.runs.get(runs[i]!.id)?.record;
        if (!run) continue;
        if (!visitRunEdges(run, hasParts)) return false;
        if (!visitSenderEdges(run, this.runs, hasParts)) return false;
      }
      if (bundle.task.meta.kind === 'project') {
        const se = this.schemaEdges.get(id);
        if (se) for (let i = 0; i < se.length; i++) {
          const edge = se[i]!;
          if (!hasParts(edge[0], edge[1], edge[2], 'schema', id)) return false;
        }
      }
      return true;
    }
    const frozen = this.frozen.get(id);
    if (frozen) {
      const retained = frozen.retainedEdges;
      for (let i = 0; i < retained.length; i++) {
        const item = retained[i]!;
        const edge = item[1];
        if (relations[edge[0]]?.hasSource(edge[1], edge[2], item[0]) !== true) return false;
      }
      if (frozen.summary.kind === 'project') {
        const se = this.schemaEdges.get(id);
        if (se) for (let i = 0; i < se.length; i++) {
          const edge = se[i]!;
          if (!hasParts(edge[0], edge[1], edge[2], 'schema', id)) return false;
        }
      }
      if (relations.runsByTask?.hasKey(id) || relations.requestsByReceiver?.hasKey(id)) return false;
      return true;
    }
    return true;
  }
  residentValues(index: IndexName, key: string): readonly string[] {
    return this.relations[index]?.values(key) ?? empty;
  }
  private values(index: IndexName, key: string): readonly string[] {
    return this.reverseValues(index, key);
  }
  /**
   * Returns a record's known owning Task when resident metadata already names it (`null` for coordinator/non-Task),
   * or `undefined` when the owner may belong to a frozen Task whose identity was released.
   */
  private knownRecordOwner(kind: DatabaseChangeKind, key: string): TaskId | null | undefined {
    if (kind === 'task') return key;
    if (kind === 'run') return this.runOwner(key as RunId);
    if (kind === 'request') {
      const held = this.identities.get(`request:${key}`)?.primary.task;
      if (held !== undefined) return held;
      const run = this.residentRunByRequest(key);
      return run ? this.runOwner(run) : undefined;
    }
    return this.identities.get(`${kind}:${key}`)?.primary.task;
  }
  /** True when the record's owner is known to be resident or non-Task, so no frozen Task can hide an edge for it. */
  private cannotBeInFrozenTask(kind: DatabaseChangeKind, key: string): boolean {
    const known = this.knownRecordOwner(kind, key);
    return known !== undefined && (!known || !this.isFrozen(known));
  }
  private frozenReverseValues(index: IndexName, key: string, successor: DatabaseWorkspaceRecords): readonly string[] | undefined {
    const { kind, input, retain } = classifyEdge(index);
    if (!this.frozen.size || !kind || retain || this.cannotBeInFrozenTask(kind, key)) return undefined;
    const id = this.knownRecordOwner(kind, key) ?? successor.rowOwner(kind, key);
    if (!id || !this.isFrozen(id) || !successor.isFrozen(id)) return undefined;
    const version = successor.frozen.get(id)!;
    const owned = frozenReadMemo(version, `relations:${id}:${input}`, () => {
      const edges = input
        ? successor.readAtFrame(db => taskInputs(db, id).flatMap(inputContributions), { kind: 'task', id })
        : successor.ordinaryEdges(id);
      const indexes = new Map<IndexName, Map<string, string[]>>();
      for (const [name, key, value] of edges) {
        let rows = indexes.get(name);
        if (!rows) { rows = new Map(); indexes.set(name, rows); }
        let values = rows.get(key);
        if (!values) { values = []; rows.set(key, values); }
        values.push(value);
      }
      return indexes;
    });
    return owned.get(index)?.get(key);
  }
  /** A comparison can inspect the still-frozen owners at the candidate's read point. */
  reverseValues(index: IndexName, key: string, successor: DatabaseWorkspaceRecords = this): readonly string[] {
    const resident = this.residentValues(index, key);
    const frozen = this.frozenReverseValues(index, key, successor);
    return frozen?.length ? unique([...resident, ...frozen]) : resident;
  }
  private *ordinaryEdges(id: TaskId): Generator<Edge> {
    // Dependency and child edges are retained. The omitted fields never reconstruct an owned edge.
    const bundle = this.historyRecords(id)!;
    for (const [, edge] of bundleContributions(bundle)) yield edge;
    for (const [, edge] of this.runContributions(bundle)) yield edge;
  }
  private rowOwner(kind: DatabaseChangeKind, id: string) {
    const read = () => this.readAtFrame(db => ownerLookup[kind](db, [id]).get(id)?.task, 'all');
    return this.frozen.size ? frozenReadMemo(this, `owner:${kind}:${id}`, read) : read();
  }
  reverseOwner(index: 'logOwner' | 'requestOwner' | 'placementOwner' | 'returnOwner', id: string, successor: DatabaseWorkspaceRecords = this): string | undefined {
    const { kind } = classifyEdge(index);
    if (!kind) throw new Error(`No record owner for ${index}`);
    const resident = this.residentValues(index, id)[0];
    if (resident || !this.unassembled.size && (!this.frozen.size || this.identities.has(`${kind}:${id}`))) return resident;
    const owner = successor.rowOwner(kind, id);
    return owner && (this.unassembled.has(owner) || this.isFrozen(owner)) ? owner : undefined;
  }
  private edges(source: string, values: Iterable<Edge>, add: boolean) {
    finishRecords(this.edgeSteps(source, values, add));
  }
  private *edgeSteps(source: string, values: Iterable<Edge>, add: boolean): RecordWork<void> {
    for (const [index, key, value] of values) {
      classifyEdge(index);
      if (this.changedMessageDeps && isMessageRowReverseIndex(index)) {
        this.changedMessageDeps.add(messageDepKey.reverse(index, key));
      }
      this.relations[index] = (this.relations[index] ?? new RecordsIndex()).change(key, value, source, add);
      yield;
    }
  }
  private senderEdges(run: RuntimeRunRecord | undefined): Edge[] {
    return collectEdges(visit => visitSenderEdges(run, this.runs, visit));
  }
  private runContributions(bundle: Pick<TaskBundle, 'runs'>): EdgeContribution[] {
    const out: EdgeContribution[] = [];
    const push: EdgeVisitor = (index, key, value, a, b, c) => { out.push([sourceOf(a, b, c), [index, key, value]]); };
    for (let i = 0; i < bundle.runs.length; i++) {
      const run = this.runs.get(bundle.runs[i]!.id)?.record;
      if (!run) continue;
      visitRunEdges(run, push);
      visitSenderEdges(run, this.runs, push);
    }
    return out;
  }
  /** Visit every reverse-index edge owned by `bundle` and its resident Runs (for testing visitor/generator equivalence). */
  visitTaskRunEdges(bundle: Pick<TaskBundle, 'runs'>, visit: EdgeVisitor): boolean {
    for (let i = 0; i < bundle.runs.length; i++) {
      const run = this.runs.get(bundle.runs[i]!.id)?.record;
      if (!run) continue;
      if (!visitRunEdges(run, visit)) return false;
      if (!visitSenderEdges(run, this.runs, visit)) return false;
    }
    return true;
  }
  private setRun(id: RunId, value: RunFact | undefined) { finishRecords(this.setRunSteps(id, value)); }
  private *setRunSteps(id: RunId, read: RunFact | undefined): RecordWork<void> {
    const value = held(this.runs.get(id), read);
    if (value === this.runs.get(id)) return;
    if (this.changedMessageDeps) this.changedMessageDeps.add(messageDepKey.run(id));
    const previous = this.runs.get(id)?.record, record = value?.record;
    const senderChanged = previous?.task !== record?.task || previous?.requestId !== record?.requestId || previous?.caller?.run !== record?.caller?.run;
    const callers = senderChanged ? unique([id, ...this.residentValues('runReferrers', id)]) : [];
    for (const ref of callers) yield* this.edgeSteps(`sender:${ref}`, this.senderEdges(this.runs.get(ref)?.record), false);
    const before = this.runs.get(id);
    if (before) yield* this.edgeSteps(`run:${id}`, runEdges(before.record), false);
    this.runs = value ? this.runs.set(id, value) : this.runs.delete(id);
    const observed = coordinatorFileRun(value?.record);
    this.coordinatorFileIndex = observed ? this.coordinatorFileIndex.set(id, deepFreeze(observed)) : this.coordinatorFileIndex.delete(id);
    if (value) yield* this.edgeSteps(`run:${id}`, runEdges(value.record), true);
    for (const ref of callers) yield* this.edgeSteps(`sender:${ref}`, this.senderEdges(this.runs.get(ref)?.record), true);
  }
  private setBundle(id: TaskId, value: TaskBundle | undefined) { finishRecords(this.setBundleSteps(id, value)); }
  private *setBundleSteps(id: TaskId, read: TaskBundle | undefined): RecordWork<void> {
    const frozen = this.frozen.get(id);
    if (frozen) {
      for (const [source, edge] of frozen.retainedEdges) yield* this.edgeSteps(source, [edge], false);
      this.frozen = this.frozen.delete(id);
      this.projects = this.projects.delete(id);
    }
    const previous = this.tasks.get(id), before = previous?.bundle;
    const value = before && read ? keptParts(before, read) : read;
    if (value === before) return;
    if (frozen && value) for (const [source, edge] of this.runContributions(value))
      yield* this.edgeSteps(source, [edge], true);
    const oldLog = before?.task.meta.log ?? [], newLog = value?.task.meta.log ?? [];
    if (oldLog !== newLog) {
      const extended = newLog.length >= oldLog.length && (!oldLog.length || newLog[oldLog.length - 1] === oldLog.at(-1));
      if (!extended) yield* this.edgeSteps(`${id}:log`, logEdges(id, oldLog), false);
      yield* this.edgeSteps(`${id}:log`, logEdges(id, extended ? newLog.slice(oldLog.length) : newLog), true);
    }
    for (const part of parts) if (before?.[part] !== value?.[part]) {
      if (part === 'requests' || part === 'returns') {
        const was = new Map((before?.[part] ?? []).map(row => [row.id, row]));
        const is = new Map((value?.[part] ?? []).map(row => [row.id, row]));
        for (const key of new Set([...was.keys(), ...is.keys()])) if (was.get(key) !== is.get(key)) {
          if (before && was.has(key)) {
            const oldEdges = part === 'requests'
              ? collectEdges(v => visitRequestEdges(id, was.get(key) as TaskBundle['requests'][number], v))
              : collectEdges(v => visitReturnEdges(id, was.get(key) as TaskBundle['returns'][number], before.returnCauseTasks, v));
            yield* this.edgeSteps(sourceOf(id, part, key), oldEdges, false);
          }
          if (value && is.has(key)) {
            const newEdges = part === 'requests'
              ? collectEdges(v => visitRequestEdges(id, is.get(key) as TaskBundle['requests'][number], v))
              : collectEdges(v => visitReturnEdges(id, is.get(key) as TaskBundle['returns'][number], value.returnCauseTasks, v));
            yield* this.edgeSteps(sourceOf(id, part, key), newEdges, true);
          }
        }
      } else {
        if (before) yield* this.edgeSteps(sourceOf(id, part), bundleEdges(id, before, part), false);
        if (value) yield* this.edgeSteps(sourceOf(id, part), bundleEdges(id, value, part), true);
      }
    }
    // Carry summary and reset references across freeze/thaw so unchanged proof tags stay identical.
    this.tasks = value
      ? this.tasks.set(id, holdTaskRecords(value, previous?.summary ?? frozen?.summary, previous?.reset ?? frozen?.facts.reset))
      : this.tasks.delete(id);
    if (before?.task.meta.kind === 'project') this.projects = this.projects.delete(id);
    if (value?.task.meta.kind === 'project') this.projects = this.projects.set(id, value.task);
  }
  private readRunFiles(run: RuntimeRunRecord): RunFileRecord {
    if (run.task === null) return { activity: null, errorCause: undefined };
    const observed = this.observations.runFiles?.(run);
    return observed ? structuredClone(observed) : {
      activity: run.state === 'running' ? readRunActivityView(this.root, run) : null,
      errorCause: failureAvailability(readRunFailure(this.root, run)),
    };
  }
  private observedRunFileVersion(run: RuntimeRunRecord): string | null {
    if (run.task === null || this.observations.runFiles) return null;
    if (run.state !== 'running' && run.state !== 'failed') return null;
    return this.observations.runFileVersion ? this.observations.runFileVersion(run.id) : '';
  }
  private readRunFact(db: DatabaseSync, store: RunStore, id: RunId,
    files: (run: RuntimeRunRecord) => RunFileRecord = run => this.readRunFiles(run)): RunFact | undefined {
    try {
      const fact = readRun(db, store, id, files, run => this.observedRunFileVersion(run));
      this.runErrors = this.runErrors.delete(id);
      return fact;
    } catch (error) {
      this.runErrors = this.runErrors.set(id, runRecordReadError(error));
      return undefined;
    }
  }
  private configuration(db: DatabaseSync) {
    if (this.observations.configuration) {
      const observed = structuredClone(this.observations.configuration());
      return deepFreeze({ environment: observed.environment, settings: held(this.config?.settings, observed.settings) });
    }
    const settings = readAgentsSettings(this.root);
    return deepFreeze({ environment: readControlEnvironment(this.root, settings), settings: held(this.config?.settings, seatSettings(settings, automaticLimits(db))) });
  }
  /** The configuration after scoped settings were saved: they decide only its automatic limits, so config.yaml is not read again. */
  private withAutomaticLimits(db: DatabaseSync) {
    if (!this.config || this.observations.configuration) return this.configuration(db);
    const { environment, settings } = this.config;
    return deepFreeze({ environment, settings: held(settings, { ...settings, automaticLimits: automaticLimits(db) }) });
  }
  private readonly unassembled = new Set<TaskId>();
  // A related task may be read before its assembly. Consume that read when its turn comes.
  private readonly awaitingAssembly = new Map<TaskId, TaskBundle>();
  load(db: DatabaseSync, pv: ProjectionVersion, marks: ReadPointMarks): DatabaseWorkspaceRecords {
    return readPoint(db, () => finishRecords(this.loadSteps(db, pv, marks)));
  }
  *loadSteps(db: DatabaseSync, pv: ProjectionVersion, marks: ReadPointMarks,
    assemble?: (records: DatabaseWorkspaceRecords, id: TaskId) => void): RecordWork<DatabaseWorkspaceRecords> {
    const next = new DatabaseWorkspaceRecords(this.root, pv, this.observations);
    next.useAssemblySnapshot(db);
    next.resolvedChangeSeq = recordSequence(db);
    next.readPointFacts = {
      marks,
      shipped: controlSchemaFingerprint(db) === shippedControlSchemaFingerprint(),
    };
    next.config = next.configuration(db);
    for (const id of next.observations.tallies?.() ?? []) next.tallies = next.tallies.set(id, true);
    const store = new RunStore(this.root, { busyTimeoutMs: 0 }, true, db);
    try {
      const rows = {
        runs: db.prepare(`SELECT id,task_id FROM runs WHERE ${SCREEN_RUN_SQL} ORDER BY task_id,id`).all(),
        tasks: db.prepare('SELECT external_id,kind FROM tasks ORDER BY number').all(),
        definitions: db.prepare('SELECT id,definition FROM field_defs ORDER BY id').all(),
      };
      for (const row of rows.tasks) next.unassembled.add(String(row.external_id));
      let runAt = 0;
      while (runAt < rows.runs.length) {
        const task = rows.runs[runAt]!.task_id;
        do {
          const id = asRunId(String(rows.runs[runAt++]!.id));
          next.setRun(id, next.readRunFact(db, store, id));
        } while (task != null && rows.runs[runAt]?.task_id === task);
        yield;
      }
      for (const row of rows.tasks) if (row.kind === 'project') {
        const id = String(row.external_id);
        next.projects = next.projects.set(id, readProjectionTaskHead(db, id)!);
        next.readSchema(db, id);
      }
      for (const row of rows.definitions)
        next.definitions = next.definitions.set(String(row.id), fieldDefSchema.parse(JSON.parse(String(row.definition))));
      next.fields = fieldCatalog([...next.definitions.values()]);
      next.refreshProjectFacts();
      for (const id of next.unassembled) {
        const bundle = next.taskRecords(id)?.bundle;
        next.unassembled.delete(id);
        next.awaitingAssembly.delete(id);
        next.setBundle(id, bundle);
        assemble?.(next, id);
        for (const key of taskIdentityKeys(db, id, next.isFrozen(id))) {
          const canonical = `${key.kind}:${key.id}`;
          next.putIdentity(canonical, { primary: { task: id, coordinator: null },
            ...(key.kind === 'input' ? { instruction: inputInstruction(db, key.id) } : {}) });
        }
        yield;
      }
      for (const key of coordinatorIdentityKeys(db)) {
        next.readIdentity(db, key);
        yield;
      }
      yield* next.readInputSteps(db);
      return next;
    } finally { store.close(); }
  }
  private ownEdges(bundle: TaskBundle, inputs: readonly Record<string, unknown>[]) {
    const ownKeys = new Map(edgeRows.flatMap(({ kind, keys }) => kind && keys ? [[kind, new Set(keys(bundle, inputs))] as const] : []));
    return ([index, key]: Edge) => {
      const { kind, retain } = classifyEdge(index);
      return !retain && kind !== undefined && ownKeys.get(kind)?.has(key) === true;
    };
  }
  private frozenRecordFacts(bundle: TaskBundle, summary: TaskSummary, retainedEdges: readonly EdgeContribution[],
    reader: RecordsReader = this, previousReset?: ResetPosition | null): FrozenTaskRecords {
    const facts = frozenFacts(bundle, previousReset);
    return deepFreeze({ summary, facts, logLength: bundle.task.meta.log.length, responsible: responsibleOf(bundle)?.id ?? null,
      reset: facts.reset, historyNames: historyNames(reader, bundle), retainedEdges });
  }
  /** Audit reconstructs exactly the facts used by freeze, without touching the published Task's stored rows. */
  frozenAuditFacts(id: TaskId, reader: RecordsReader = this): FrozenTaskRecords | undefined {
    const resident = this.tasks.get(id);
    if (!resident) return undefined;
    const { bundle, summary, reset } = resident, own = this.ownEdges(bundle, []);
    return this.frozenRecordFacts(bundle, summary, [...bundleContributions(bundle)].filter(([, edge]) => !own(edge)), reader, reset);
  }
  /** Re-read only `id`'s full bundle from SQLite at the caller's read point (C9 check: no discovery, no derivation). */
  readFullBundleForC9(db: DatabaseSync, id: TaskId): { readonly bundle: TaskBundle; readonly summary: TaskSummary; readonly frozen?: FrozenTaskRecords } | undefined {
    const task = readProjectionTask(db, id, undefined, undefined, this.root);
    if (!task) return undefined;
    const store = new RunStore(this.root, { busyTimeoutMs: 0 }, true, db);
    try {
      const scratch = this.fork(this.pv);
      const runIds = db.prepare('SELECT id FROM runs WHERE task_id=? ORDER BY id').all(id).map(row => asRunId(String(row.id)));
      for (const runId of runIds) {
        const existing = this.runs.get(runId);
        const fact = scratch.readRunFact(db, store, runId, run =>
          !this.observations.runFiles && existing && existing.record.state === run.state && existing.record.reason === run.reason
            && existing.fileVersion === this.observedRunFileVersion(run)
            ? existing.files
            : scratch.readRunFiles(run));
        scratch.runs = fact ? scratch.runs.set(runId, fact) : scratch.runs.delete(runId);
      }
      let runsByTask = new RecordsIndex();
      for (const runId of runIds) runsByTask = runsByTask.change(id, runId, `run:${runId}`, true);
      scratch.relations = { ...scratch.relations, runsByTask };
      const bundle = deepFreeze(scratch.readBundle(db, store, freshBundle(task), new Set(parts)));
      const summary = deepFreeze(summarizeTask(bundle));
      if (this.frozen.has(id)) {
        const own = this.ownEdges(bundle, []);
        const frozen = this.frozenRecordFacts(bundle, summary, [...bundleContributions(bundle)].filter(([, edge]) => !own(edge)), this);
        return { bundle, summary, frozen };
      }
      return { bundle, summary };
    } finally { store.close(); }
  }
  /** Recompute a frozen Task's `FrozenTaskRecords` from the published records without reading SQLite for other Tasks. */
  recomputeFrozenFacts(id: TaskId, reader: RecordsReader = this): FrozenTaskRecords | undefined {
    const held = this.frozen.get(id);
    if (!held) return undefined;
    const bundle = this.readFrozenBundle(id, held);
    const own = this.ownEdges(bundle, []);
    return this.frozenRecordFacts(bundle, held.summary, [...bundleContributions(bundle)].filter(([, edge]) => !own(edge)), reader);
  }
  private holdFrozen(bundle: TaskBundle, db: DatabaseSync, reader: RecordsReader = this) {
    const id = bundle.task.id, retainedEdges: EdgeContribution[] = [];
    const inputs = taskInputs(db, id), own = this.ownEdges(bundle, inputs);
    for (const [source, edge] of bundleContributions(bundle)) if (!own(edge)) retainedEdges.push([source, edge]);
    const resident = this.tasks.get(id)!;
    const frozen = this.frozenRecordFacts(bundle, resident.summary, retainedEdges, reader, resident.reset);
    for (const [source, edge] of bundleContributions(bundle)) if (own(edge)) this.edges(source, [edge], false);
    for (const [source, edge] of this.runContributions(bundle)) if (own(edge)) this.edges(source, [edge], false);
    for (const row of inputs) {
      const key = String(row.input_id);
      const edges = this.inputEdges.get(key);
      if (!edges) continue;
      for (const edge of edges) if (own(edge)) this.edges(`input:${key}`, [edge], false);
      const retained = edges.filter(edge => !own(edge));
      this.inputEdges = retained.length ? this.inputEdges.set(key, retained) : this.inputEdges.delete(key);
    }
    this.tasks = this.tasks.delete(id);
    this.frozen = this.frozen.set(id, frozen);
    for (const canonical of this.ownerIdentities.values(id)) {
      const identity = this.identities.get(canonical);
      if (identity && !this.keepsIdentity(canonical, identity)) this.putIdentity(canonical, undefined);
    }
    if (bundle.task.meta.kind === 'project') this.projects = this.projects.set(id, {
      ...bundle.task, meta: { ...bundle.task.meta, log: [] }, values: {},
    });
  }
  isFrozen(id: TaskId): boolean { return this.frozen.has(id); }
  frozenBefore(id: TaskId): FrozenTaskRecords | undefined { return this.frozen.get(id); }
  recordVersion(id: TaskId): object | undefined { return recordVersionOf(this.frozenBefore(id) ?? this.taskRecords(id)?.bundle); }
  frozenVersion(id: TaskId): object | undefined { return this.frozenBefore(id); }
  frozenCount(): number { return this.frozen.size; }
  useAssemblySnapshot(db: DatabaseSync): void {
    if (!db.isTransaction) throw new Error('Record assembly requires a SQLite read transaction');
    this.readSource = { db };
  }
  seal(db: DatabaseSync, observer: ReadPointObserver): void {
    this.readSource = { db, observer };
  }
  freezeTask(id: TaskId, readerFor?: () => RecordsReader): boolean {
    const bundle = this.tasks.get(id)?.bundle;
    if (!bundle || freezeObstacle(bundle, target => this.summary(target))) return false;
    this.readAtFrame(db => this.holdFrozen(bundle, db, readerFor ? readerFor() : this), { kind: 'task', id });
    return true;
  }
  private checkFrozenRead(db: DatabaseSync, scope: FrozenReadScope): void {
    const source = this.readSource;
    if (!source?.observer) return;
    // 1. Pin SQLite's read snapshot on `db` and sample `seen` marks after pinning.
    const { seen } = pinReadPoint(db, source.observer);
    // 2. Delegate to the single change-description Owner; `none` never touches `record_changes`.
    const changes = this.changesSince(db, seen);
    if (changes.kind === 'none') return;
    if (changes.kind === 'undescribed') throw new FrozenRecordsMoved(this);
    if (scope === 'none' || !changes.rows.length) return;
    if (this.unassembled.size) throw new FrozenRecordsMoved(this);
    // 3. Decode unseen `record_changes` rows through the same resolution path as catch-up.
    const protectedTask = (id: TaskId) => scope === 'all' ? this.isFrozen(id) : id === scope.id;
    let joined: ReturnType<typeof joinedMessagesAt> | undefined;
    for (const row of changes.rows) {
      const affected = frozenReadMemo(this, `fence:${row.seq}`, () => {
        joined ??= joinedMessagesAt(db);
        const decoded = this.decodeRecordChange(db, row);
        const keys = recordKeys(db, decoded.keys);
        let all = false;
        const tasks = new Set<TaskId>(decoded.extraOwners);
        for (const key of keys) {
          const targets = this.bundleReadTargets(db, key, joined, decoded.extraOwners);
          if (targets.fence === 'all') { all = true; break; }
          for (const id of targets.owners) tasks.add(id);
          for (const [id, parts] of targets.reads) if (parts.length) tasks.add(id);
        }
        return { all, tasks };
      });
      if (affected.all) throw new FrozenRecordsMoved(this);
      for (const id of affected.tasks) if (protectedTask(id)) throw new FrozenRecordsMoved(this);
    }
  }
  private readAtFrame<T>(read: (db: DatabaseSync) => T, scope: FrozenReadScope): T {
    if (typeof scope === 'object' && this.isFrozen(scope.id)) visitedFrozenTask(scope.id);
    const checked = (db: DatabaseSync) => readPoint(db, () => {
      // Published frames may see a newer SQLite snapshot than assembly. The fence throws
      // FrozenRecordsMoved if a change can affect the records being read.
      this.checkFrozenRead(db, scope);
      return read(db);
    });
    return this.readSource ? checked(this.readSource.db) : readControlDatabase(this.root, checked);
  }
  private readFrozenBundle(id: TaskId, held: FrozenTaskRecords, selection: ReadonlySet<TaskRecordPart> = frozenSelection): TaskBundle {
    const wanted = selection.has('answerTexts') || selection.has('requestedByUser') || selection.has('dialogues')
      ? new Set<TaskRecordPart>([...selection, 'taskLog']) : selection;
    return this.readAtFrame(db => frozenParts<TaskBundle, TaskRecordPart>(held, id, wanted, (previous, missing) => {
      const prior = previous?.task ?? readProjectionTaskHead(db, id);
      const task = prior && (missing.has('task') || missing.has('taskLog')
        ? readProjectionTask(db, id, prior, { log: missing.has('taskLog'), values: missing.has('task') }, this.root)
        : prior);
      if (!task) throw new Error(`Frozen Task ${id} is missing from its publication`);
      const store = new RunStore(this.root, { busyTimeoutMs: 0 }, true, db);
      try {
        return deepFreeze(this.readBundle(db, store, { ...(previous ?? { ...freshBundle(task), fileVersion: held.summary.fileVersion }), task },
          new Set([...missing].filter(part => part !== 'taskLog'))));
      } finally { store.close(); }
    }), { kind: 'task', id });
  }
  recordParts<K extends TaskRecordPart>(id: TaskId, selection: ReadonlySet<K>): TaskRecordParts<K> | undefined {
    const frozen = this.frozen.get(id);
    return frozen ? this.readFrozenBundle(id, frozen, selection) : this.bundle(id);
  }
  historyRecords(id: TaskId): (HistoryBundle & Pick<TaskBundle, 'returnCauseTasks'>) | undefined {
    return this.recordParts(id, historySelection);
  }
  private readBundle(db: DatabaseSync, store: RunStore, previous: TaskBundle, read: ReadonlySet<keyof TaskBundle>): TaskBundle {
    return finishRecords(this.readBundleSteps(db, store, previous, read));
  }
  private *readBundleSteps(db: DatabaseSync, store: RunStore, previous: TaskBundle, read: ReadonlySet<keyof TaskBundle>, delta?: { requests: ReadonlySet<string>; returns: ReadonlySet<string> }): RecordWork<TaskBundle> {
    let value = previous;
    const id = previous.task.id;
    const put = <K extends keyof TaskBundle>(key: K, data: TaskBundle[K]) => { value = { ...value, [key]: data }; };
    if (read.has('placements')) put('placements', db.prepare('SELECT * FROM placements WHERE task_id=? ORDER BY started_at,id').all(id).map(parseStoredPlacement));
    if (read.has('requests') && (!delta || delta.requests.size)) {
      if (delta) {
        const requests = new Map(previous.requests.map(row => [row.id, row]));
        for (const requestId of delta.requests) {
          const row = store.getRequest(requestId);
          if (row?.taskId === id) requests.set(row.id, recorded(row)); else requests.delete(requestId);
          yield;
        }
        put('requests', [...requests.values()].sort(rowOrder));
      } else put('requests', store.readRequests(undefined, [id]).map(recorded).sort(rowOrder));
    }
    if (read.has('unclosedSent')) {
      const candidates = unclosedSent(db, [id]).get(id)!;
      const requests = store.getRequests(candidates);
      put('unclosedSent', candidates.flatMap(request => {
        const row = requests.get(request);
        return row ? [recorded(row)] : [];
      }));
    }
    yield;
    if (read.has('returns') && (!delta || delta.returns.size)) {
      const returns = delta ? new Map(previous.returns.map(row => [row.id, row])) : new Map<string, TaskBundle['returns'][number]>();
      if (delta) {
        for (const returnId of delta.returns) {
          const row = store.getReturn(returnId);
          if (row?.toTaskId === id) returns.set(row.id, deepFreeze(row)); else returns.delete(returnId);
          yield;
        }
      } else {
        let after: string | undefined;
        do {
          const page = store.readReturnPage({ task: id, after, limit: 64 });
          for (const row of page.returns) returns.set(row.id, deepFreeze(row));
          after = page.nextAfter ?? undefined; yield;
        } while (after !== undefined);
      }
      put('returns', [...returns.values()].sort((a, b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const causes = delta ? new Map(previous.returnCauseTasks) : new Map<string, string>();
      if (delta) for (const key of delta.returns) causes.delete(key);
      const changed = delta ? [...delta.returns].flatMap(key => returns.get(key) ?? []) : [...returns.values()];
      const owners = ownerLookup.log(db, [...new Set(changed.flatMap(row => row.causeLogId ?? []))]);
      for (const row of changed) if (row.causeLogId) {
        const owner = owners.get(row.causeLogId)?.task;
        if (owner) causes.set(row.id, owner);
      }
      put('returnCauseTasks', causes);
    }
    if (read.has('waitCycles')) put('waitCycles', db.prepare('SELECT * FROM wait_cycles WHERE task_id=? ORDER BY opened_at,id').all(id)
      .map(row => ({ id: String(row.id), taskId: id, openedAt: String(row.opened_at), closedAt: row.closed_at === null ? null : String(row.closed_at) })));
    if (read.has('after')) put('after', db.prepare('SELECT after_task_id FROM task_dependencies WHERE task_id=? ORDER BY after_task_id').all(id).map(row => String(row.after_task_id)));
    yield;
    if (read.has('runs')) {
      const ids = this.isFrozen(id) ? db.prepare('SELECT id FROM runs WHERE task_id=?').all(id).map(row => asRunId(String(row.id)))
        : this.residentValues('runsByTask', id);
      const facts = ids.flatMap(run => this.runs.get(run) ?? []).sort((a, b) => runNumber(a.record.id) - runNumber(b.record.id));
      put('runFiles', new Map(facts.map(fact => [fact.record.id, fact.files])));
      put('runs', facts.map(fact => taskRun(fact)!)); put('resultStates', new Map(facts.map(fact => [fact.record.id, fact.state])));
    }
    yield;
    if (read.has('runs') || read.has('placements') || read.has('requests')) {
      const heads = new Map<string, RunId | null>(value.placements.map(placement => [placement.id, null]));
      const aborted = new Set(value.requests.filter(request => request.deliveryState === 'aborted').map(request => request.id));
      for (const run of value.runs) if (run.state !== 'joined' && !aborted.has(run.requestId)) heads.set(run.placementId, run.id);
      put('headRunIds', heads);
    }
    yield;
    if (read.has('inputs')) {
      const inputs = taskInputs(db, id);
      const uncertain = new Map<string, Set<RunId>>(), closed = new Set<RunId>();
      for (const row of inputs) {
        yield;
        if (row.state === 'uncertain') { const group = uncertain.get(String(row.placement_id)) ?? new Set<RunId>();
          group.add(asRunId(String(row.instruction_run_no))); uncertain.set(String(row.placement_id), group); }
        if ((UNSETTLED_INPUT_STATES as readonly string[]).includes(String(row.state))) closed.add(asRunId(String(row.run_no)));
      }
      for (const row of db.prepare('SELECT a.run_no FROM run_attempts a JOIN runs r ON r.id=a.run_no WHERE r.task_id=? AND a.diagnostic IS NOT NULL').all(id)) closed.add(asRunId(String(row.run_no)));
      put('inputs', { uncertain, closed });
    }
    yield;
    if (read.has('dialogues')) put('dialogues', dialoguesOf(db, [value.task]));
    if (read.has('checklist')) {
      put('checklist', deepFreeze(taskChecklistEvents(db, id)));
      put('checklistVerdictVersions', deepFreeze(taskChecklistVerdictVersions(db, id)));
      put('checklistStarts', deepFreeze(taskChecklistStarts(db, id)));
    }
    if (read.has('answerTexts')) put('answerTexts', Object.fromEntries(db.prepare('SELECT log_id,text FROM log_texts WHERE log_id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(value.task.meta.log.filter(entry => entry.kind === 'answered').map(entry => entry.id))).map(row => [String(row.log_id), String(row.text)])));
    if (read.has('requestedByUser')) {
      const at = saidAt(db, markMessages([value.task.meta.log]));
      put('requestedByUser', requestedByUser(value.task.meta.log, message => at.get(message)));
    }
    yield;
    if (read.has('deliverableCount')) {
      const row = db.prepare(`SELECT count(*) AS count FROM deliverables d JOIN tasks t ON t.id=d.task_id
        WHERE t.external_id=? AND ${visibleTaskDeliverable}`).get(id)!;
      put('deliverableCount', Number(row.count));
    }
    if (read.has('fileVersion')) put('fileVersion', this.observedFileVersion(id));
    return value;
  }
  private observedFileVersion(id: TaskId): string | null {
    return this.observations.fileVersion ? this.observations.fileVersion(id) : '';
  }
  private inputEdges = new RecordsMap<readonly Edge[]>();
  private *readInputSteps(db: DatabaseSync, ids?: readonly string[]): RecordWork<void> {
    const rows = db.prepare(`SELECT i.input_id,i.attempt_id,i.instruction_run_no,r.task_id FROM run_inputs i
      JOIN run_attempts a USING(attempt_id) JOIN runs r ON r.id=a.run_no
      WHERE ${screenRunSql('r')}${ids === undefined ? '' : ' AND i.input_id IN (SELECT value FROM json_each(?))'}`).iterate(...ids === undefined ? [] : [JSON.stringify(ids)]);
    const missing = new Set(ids);
    for (const row of rows) {
      yield;
      const id = String(row.input_id), owner = row.task_id == null ? undefined : String(row.task_id);
      const edgeOwner = (index: IndexName, key: string) => {
        const { kind } = classifyEdge(index);
        return kind === 'attempt' ? owner : kind === 'run' ? this.runOwner(key as RunId) : undefined;
      };
      const edges = inputContributions(row).filter(([index, key]) => !owner || !this.isFrozen(owner) || edgeOwner(index, key) !== owner);
      missing.delete(id);
      const before = this.inputEdges.get(id);
      if (isDeepStrictEqual(before ?? empty, edges)) continue;
      if (before) yield* this.edgeSteps(`input:${id}`, before, false);
      yield* this.edgeSteps(`input:${id}`, edges, true);
      this.inputEdges = edges.length ? this.inputEdges.set(id, edges) : this.inputEdges.delete(id);
    }
    for (const id of missing) {
      const before = this.inputEdges.get(id);
      if (before) yield* this.edgeSteps(`input:${id}`, before, false);
      this.inputEdges = this.inputEdges.delete(id);
    }
  }
  private resolveIdentity(db: DatabaseSync, key: ChangeKey): ResolvedIdentity {
    const { kind, id } = identityRecord(key);
    const canonical = `${kind}:${id}`, before = this.identities.get(canonical);
    const lookup = ownerLookup[kind];
    const primary = key.kind === 'activity' && before ? before.primary : lookup(db, [id]).get(id);
    const read = primary ? { primary, ...(kind === 'input' ? { instruction: inputInstruction(db, id) } : {}) } : undefined;
    return { canonical, before, after: held(before, read) };
  }
  private keepsIdentity(canonical: string, identity: Identity) {
    if (identity.primary.task === null && identity.primary.coordinator === null) return false;
    return retainedOwnerKinds.has(canonical.slice(0, canonical.indexOf(':'))) ||
      !identity.primary.task || !this.isFrozen(identity.primary.task);
  }
  private putIdentity(canonical: string, identity: Identity | undefined) {
    const before = this.identities.get(canonical);
    if (identity === before) return;
    for (const [value, add] of [[before, false], [identity, true]] as const)
      for (const owner of [value?.primary.task, value?.instruction?.task]) if (owner)
        this.ownerIdentities = this.ownerIdentities.change(owner, canonical, canonical, add);
    this.identities = identity ? this.identities.set(canonical, identity) : this.identities.delete(canonical);
  }
  private readIdentity(db: DatabaseSync, key: ChangeKey, { canonical, after: identity } = this.resolveIdentity(db, key)): void {
    this.putIdentity(canonical, identity && this.keepsIdentity(canonical, identity) ? identity : undefined);
    if (key.kind === 'request' || key.kind === 'run') {
      const oldConversation = this.identityConversations.get(canonical);
      const row = key.kind === 'request' ? db.prepare('SELECT * FROM requests WHERE id=? AND task_id IS NULL').get(key.id)
        : db.prepare('SELECT conversation_id FROM runs WHERE id=? AND conversation_id IS NOT NULL').get(runNumber(asRunId(key.id)));
      const conversation = row?.conversation_id == null ? undefined : String(row.conversation_id);
      if (conversation !== oldConversation) {
        if (oldConversation) this.conversationIdentities = this.conversationIdentities.change(oldConversation, canonical, canonical, false);
        this.identityConversations = conversation ? this.identityConversations.set(canonical, conversation) : this.identityConversations.delete(canonical);
        if (conversation) this.conversationIdentities = this.conversationIdentities.change(conversation, canonical, canonical, true);
      }
      if (key.kind === 'request') {
        const before = this.coordinatorRequests.get(key.id);
        const after = row ? held(before, deepFreeze({ ...row })) : undefined;
        if (after !== before) {
          this.coordinatorRequests = after ? this.coordinatorRequests.set(key.id, after) : this.coordinatorRequests.delete(key.id);
          if (this.changedMessageDeps) this.changedMessageDeps.add(messageDepKey.request(key.id));
        }
      }
    }
    if (key.kind === 'conversation') {
      const row = db.prepare(`SELECT ${conversationColumns} FROM coordinator_conversations WHERE id=?`).get(key.id);
      this.conversations = row ? this.conversations.set(key.id, held(this.conversations.get(key.id), deepFreeze({ ...row }))) : this.conversations.delete(key.id);
    }
  }
  private readSchema(db: DatabaseSync, project: TaskId) {
    const rows = db.prepare('SELECT field_id FROM project_fields WHERE project_task_id=(SELECT id FROM tasks WHERE external_id=?) ORDER BY position').all(project);
    const fields = rows.length ? rows.map(row => String(row.field_id)) : undefined;
    const changed = !isDeepStrictEqual(this.schemas.get(project), fields);
    this.schemas = fields ? this.schemas.set(project, fields) : this.schemas.delete(project);
    return changed;
  }
  private schemaEdges = new RecordsMap<readonly Edge[]>();
  private refreshProjectFacts() {
    this.projectShelf = new ProjectShelf([...this.projects.values()].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1))));
    this.listedProjects = held(this.listedProjects, this.projectShelf.listed);
    for (const [id, edges] of this.schemaEdges) this.edges(`schema:${id}`, edges, false);
    this.schemaEdges = new RecordsMap();
    for (const id of this.projects.keys()) {
      const schema = this.schemaOf(id), edges: Edge[] = schema.from ? [['schemaUsers', schema.from, id]] : [];
      const seen = new Set<string>();
      const field = (key: string) => {
        if (seen.has(key)) return;
        seen.add(key); edges.push(['fieldUsers', key, id]);
        for (const member of this.fields.get(key)?.members ?? []) field(member);
      };
      schema.fields.forEach(field); this.schemaEdges = this.schemaEdges.set(id, edges); this.edges(`schema:${id}`, edges, true);
    }
  }
  /** Re-read complete selected bundles in one read transaction; callers publish only the returned next instance. */
  reloadBundles(db: DatabaseSync, tasks: readonly TaskId[], pv: ProjectionVersion, extraKeys: readonly ChangeKey[] = [],
    options: AdvanceOptions = {}): RecordsChange & { readonly next: DatabaseWorkspaceRecords } {
    return readPoint(db, () => finishRecords(this.reloadBundleSteps(db, tasks, pv, extraKeys, options)));
  }
  /** The caller owns the read transaction until this iterator completes or is returned. */
  *reloadBundleSteps(db: DatabaseSync, tasks: readonly TaskId[], pv: ProjectionVersion, extraKeys: readonly ChangeKey[] = [],
    options: AdvanceOptions = {}): RecordWork<RecordsChange & { readonly next: DatabaseWorkspaceRecords }> {
    if (!db.isTransaction) throw new Error('Bundle assembly requires a SQLite read transaction');
    const keys = new Map<string, ChangeKey>();
    const add = (key: ChangeKey) => keys.set(JSON.stringify(key), key);
    for (const task of tasks) {
      for (const identity of this.ownerIdentities.values(task)) { add(keyOfIdentity(identity)); yield; }
      for (const key of bundleReloadKeys(db, [task])) { add(key); yield; }
    }
    for (const key of extraKeys) {
      add(key); yield;
      if (key.kind !== 'conversation') continue;
      for (const linked of this.conversationKeys(db, key.id)) { add(linked); yield; }
    }
    return yield* this.advanceSteps(db, [...keys.values()], pv, tasks, options);
  }
  private *conversationKeys(db: DatabaseSync, id: string): Iterable<ChangeKey> {
    for (const identity of this.conversationIdentities.values(id)) yield keyOfIdentity(identity);
    yield* conversationReloadKeys(db, id);
  }
  conversationIds(): Iterable<string> { return this.conversations.keys(); }
  conversation(id: string): Readonly<Record<string, unknown>> | undefined { return this.conversations.get(id); }
  /**
   * Verify one conversation without reloading its Requests or Runs from SQLite:
   * check the conversation row, walk the held group forward without allocations, and compare DB counts.
   */
  verifyConversation(db: DatabaseSync, id: string): boolean {
    const dbRow = db.prepare(`SELECT ${conversationColumns} FROM coordinator_conversations WHERE id=?`).get(id) as Record<string, unknown> | undefined;
    const heldRow = this.conversations.get(id);
    if (!heldRow || !dbRow) {
      if (heldRow !== dbRow) return false;
    } else {
      for (const column in dbRow) if (heldRow[column] !== dbRow[column]) return false;
      for (const column in heldRow) if (!(column in dbRow)) return false;
    }
    let nRequests = 0;
    let nRuns = 0;
    const requestPrefix = 'request:';
    const runPrefix = 'run:';
    const bad = this.conversationIdentities.someValue(id, key => {
      if (this.identityConversations.get(key) !== id) return true;
      if (key.startsWith(requestPrefix)) {
        nRequests++;
        const row = this.coordinatorRequests.getFrom(key, requestPrefix.length);
        return !row || row.task_id !== null || row.conversation_id !== id;
      }
      if (key.startsWith(runPrefix)) {
        nRuns++;
        const fact = this.runs.getFrom(key, runPrefix.length);
        if (fact) return !isCoordinatorRun(fact.record) || fact.record.conversationId !== id;
        return this.runErrors.getFrom(key, runPrefix.length) === undefined;
      }
      return true;
    });
    if (bad) return false;
    const reqCount = Number(db.prepare('SELECT count(*) AS n FROM requests WHERE conversation_id=?').get(id)!.n);
    if (reqCount !== nRequests) return false;
    const runCount = Number(db.prepare('SELECT count(*) AS n FROM runs WHERE conversation_id=?').get(id)!.n);
    return runCount === nRuns;
  }
  /** Resolve readers at a SQLite read point, retaining links from this frame when a row was removed. */
  private bundleReadTargets(db: DatabaseSync, key: ChangeKey, joined: ReturnType<typeof joinedMessagesAt>,
    extraOwners: readonly TaskId[] = empty): {
    owners: readonly TaskId[]; reads: readonly BundleRead[]; runs: readonly RunId[]; fence: 'all' | 'targets';
    identity?: ResolvedIdentity;
  } {
    if (key.kind === 'config') {
      // The configured context window feeds the ring of every working Run.
      const runs = [...this.runs.values()].filter(fact => fact.record.state === 'running').map(fact => fact.record.id);
      const reads = runs.flatMap(id => [...this.bundleReadTargets(db, { kind: 'activity', id }, joined).reads]);
      return { owners: empty, reads, runs, fence: 'all' as const };
    }
    if (key.kind === 'field_def' || key.kind === 'project_field') {
      // Their projected readers are invalidated through schemaUsers/fieldUsers in affected().
      return { owners: extraOwners, reads: [], runs: [], fence: 'all' as const };
    }
    if (key.kind === 'scoped_settings') {
      // Every seat reads the automatic limits through the settings; no Task bundle holds the other settings.
      const limitsHeld = isDeepStrictEqual(this.config?.settings.automaticLimits, automaticLimits(db));
      return { owners: empty, reads: [], runs: [], fence: limitsHeld ? 'targets' as const : 'all' as const };
    }
    if (key.kind === 'automation' || key.kind === 'automation_run' || key.kind === 'automation_signal' || key.kind === 'policy' ||
        key.kind === 'person' || key.kind === 'tally')
      return { owners: empty, reads: [], runs: [], fence: 'targets' as const };

    const identity = this.resolveIdentity(db, key), { before, after } = identity;
    // Task bundles depend only on the ledger-declared `conversationTaskColumns` (and row existence).
    // Keep returning `identity` so audit-only metadata edits still update `this.conversations`.
    if (key.kind === 'conversation') {
      const previous = this.conversations.get(key.id);
      const current = db.prepare(conversationTaskSql).get(key.id) as Record<string, unknown> | undefined;
      if (previous !== undefined && current !== undefined && conversationTaskColumns.every(column => previous[column] === current[column]))
        return { owners: empty, reads: [], runs: [], identity, fence: 'targets' };
    }
    const identities = [before?.primary, before?.instruction, after?.primary, after?.instruction];
    const owners = unique([...identities.flatMap(owner => owner?.task ?? []), ...extraOwners]);
    const messages = new Set(identities.flatMap(owner => owner?.coordinator ?? []));
    const run = key.kind === 'run' || key.kind === 'activity' ? asRunId(key.id) : undefined;
    const caller = key.kind === 'run' && run ? this.runs.get(run)?.record.caller?.run : undefined;
    if (run && messages.size) {
      for (const message of this.joinedMessages(run)) messages.add(message);
      for (const message of joined(run)) messages.add(message);
    }
    const reads = bundleReadsForKey(db, key, owners, {
      previousSender: caller && this.runOwner(caller), messages: [...messages],
      messageTasks: id => this.messageTasks(id),
      joinedToRequest: id => {
        const carrier = this.coordinatorRunByRequest(id);
        return [...(carrier ? this.joinedMessages(carrier) : []), ...joined({ request: id })];
      },
    });
    return { owners, reads: [...reads], runs: run ? [run] : [], identity,
      fence: before || after || extraOwners.length ? 'targets' as const : 'all' as const };
  }
  /**
   * Single Owner of comparing observed commit marks against this snapshot without reading `record_changes`.
   * Order is fixed: compare `external` (source and value) first, then `any`.
   */
  compareMarks(seen: ReadPointMarks): MarkComparison {
    const held = this.readPointFacts.marks;
    if (!sameWriteMark(seen.external, held.external)) return 'outside-write';
    if (seen.any === held.any) return 'none';
    return 'committed';
  }
  /** True when the given external `WriteMark` matches this snapshot's pinned external mark. */
  sameExternalMark(external: WriteMark): boolean {
    return sameWriteMark(external, this.readPointFacts.marks.external);
  }
  private readRecordChangesSince(db: DatabaseSync): { readonly rows: readonly RecordChangeRow[]; readonly sequence: number } {
    return readPoint(db, () => {
      const rows = db.prepare(
        'SELECT seq, tbl, op, old_pk, new_pk, old_link, new_link FROM record_changes WHERE seq > ? ORDER BY seq',
      ).all(this.resolvedChangeSeq) as unknown as RecordChangeRow[];
      return { rows, sequence: recordSequence(db) };
    });
  }
  /**
   * Single Owner of deciding whether changes between this snapshot and `seen` are fully described by `record_changes`.
   * Reads `record_changes` only when `compareMarks(seen) === 'committed'`.
   */
  changesSince(db: DatabaseSync, seen: ReadPointMarks): ChangeResult {
    const comparison = this.compareMarks(seen);
    if (comparison === 'outside-write') return { kind: 'undescribed', reason: 'outside-write' };
    if (comparison === 'none') return { kind: 'none' };
    if (!this.readPointFacts.shipped) return { kind: 'undescribed', reason: 'schema-not-shipped' };
    const { rows, sequence } = this.readRecordChangesSince(db);
    if (sequence < this.resolvedChangeSeq || rows.length !== sequence - this.resolvedChangeSeq) {
      return { kind: 'undescribed', reason: 'record-rows-missing' };
    }
    if (rows.some(row => row.op === 'X')) return { kind: 'undescribed', reason: 'fixed-column-changed' };
    return { kind: 'described', rows, sequence };
  }
  /** Resolve a `record_changes` row against the current DB plus this snapshot's retained identities. */
  decodeRecordChange(db: DatabaseSync, row: RecordChangeRow) {
    return decodeRecordChangeRow(db, row, (kind, id) =>
      kind === 'run' ? this.runOwner(id as RunId)
      : kind === 'attempt' ? this.identities.get(`attempt:${id}`)?.primary.task
      : this.relations.returnOwner?.first(id));
  }
  advance(db: DatabaseSync, written: readonly ChangeKey[], pv: ProjectionVersion, reload: readonly TaskId[] = [],
    options: AdvanceOptions = {}): RecordsChange & { readonly next: DatabaseWorkspaceRecords } {
    return readPoint(db, () => finishRecords(this.advanceSteps(db, written, pv, reload, options)));
  }
  /** A candidate stays private while the caller schedules its read transaction's checkpoints. */
  *advanceSteps(db: DatabaseSync, written: readonly ChangeKey[], pv: ProjectionVersion, reload: readonly TaskId[] = [],
    options: AdvanceOptions = {}): RecordWork<RecordsChange & { readonly next: DatabaseWorkspaceRecords }> {
    if (!db.isTransaction) throw new Error('Record assembly requires a SQLite read transaction');
    const keys: ChangeKey[] = [];
    const joined = joinedMessagesAt(db);
    const next = this.fork(pv, options.marks), owners = new Set<TaskId>(), deliverableOwners = new Set<TaskId>();
    const changedMessageDeps = new Set<string>();
    next.changedMessageDeps = changedMessageDeps;
    try {
      if (options.clearC9Marks) for (const id of options.clearC9Marks) next.c9Marks = next.c9Marks.delete(id);
      const reads = new Map<TaskId, Set<keyof TaskBundle>>(), logs = new Set<TaskId>(), values = new Set<TaskId>();
      const changedRuns = new Set<RunId>(), recordRunKeys = new Set<RunId>(), inputIds = new Set<string>();
      const observedRunFiles = new Map<RunId, RunFileRecord>();
      const requestChanges = new Map<TaskId, Set<string>>(), returnChanges = new Map<TaskId, Set<string>>();
      const extraOwnersByKey = new Map<string, Set<TaskId>>();
      const normalizedWritten = recordKeys(db, written);
      const writtenSet = new Set(normalizedWritten.map(key => JSON.stringify(key)));
      const deduped = new Map<string, ChangeKey>();
      const addKey = (key: ChangeKey) => { const id = JSON.stringify(key); if (!deduped.has(id)) deduped.set(id, key); };
      for (const key of normalizedWritten) addKey(key);
      if (options.changes) {
        const { rows: unseen, sequence } = options.changes;
        next.resolvedChangeSeq = sequence;
        if (unseen.length) {
          for (const row of unseen) {
            yield;
            const decoded = this.decodeRecordChange(db, row);
            const normalized = recordKeys(db, decoded.keys);
            const reported = normalized.some(key => writtenSet.has(JSON.stringify(key)));
            if (!reported && !reload.length) {
              console.error('Projection recovered undeclared database change', {
                table: row.tbl, oldPk: row.old_pk, newPk: row.new_pk, op: row.op, keys: normalized, owners: decoded.extraOwners,
              });
            }
            for (const key of normalized) {
              addKey(key);
              if (decoded.extraOwners.length) {
                const id = JSON.stringify(key);
                let set = extraOwnersByKey.get(id);
                if (!set) extraOwnersByKey.set(id, set = new Set());
                for (const owner of decoded.extraOwners) set.add(owner);
              }
            }
          }
        }
      }
      const addBundleChange = (changes: Map<TaskId, Set<string>>, task: TaskId, row: string) => {
        let group = changes.get(task);
        if (!group) changes.set(task, group = new Set());
        group.add(row);
      };
      let projectFacts = false;
      const need = (id: string, ...parts: (keyof TaskBundle)[]) => {
        owners.add(id);
        if (!parts.length) return;
        const wanted = reads.get(id) ?? new Set<keyof TaskBundle>();
        parts.forEach(part => wanted.add(part)); reads.set(id, wanted);
      };
      const reloadTasks = new Set(reload);
      for (const id of reload) { need(id, ...parts); logs.add(id); values.add(id); }
      for (const key of deduped.values()) {
        yield;
        if (key.kind === 'activity') {
          const id = asRunId(key.id), previous = this.runs.get(id);
          if (previous?.record.task) {
            const files = observedRunFiles.get(id) ?? this.readRunFiles(previous.record);
            const fileVersion = this.observedRunFileVersion(previous.record);
            observedRunFiles.set(id, files);
            if (isDeepStrictEqual(previous.files, files) && previous.fileVersion === fileVersion) continue;
          }
        }
        keys.push(key);
        const extraOwners = extraOwnersByKey.get(JSON.stringify(key));
        const { owners: ids, reads: targets, runs, identity } = this.bundleReadTargets(db, key, joined,
          extraOwners ? [...extraOwners] : empty);
        if (identity) next.readIdentity(db, key, identity);
        if (key.kind === 'tally') next.tallies = next.tallies.set(key.id, true);
        if (key.kind === 'field_def') {
          for (const project of this.fieldUsers(key.id)) owners.add(project);
          const row = db.prepare('SELECT definition FROM field_defs WHERE id=?').get(key.id);
          const definition = row ? fieldDefSchema.parse(JSON.parse(String(row.definition))) : undefined;
          projectFacts ||= !isDeepStrictEqual(next.definitions.get(key.id), definition);
          next.definitions = definition ? next.definitions.set(key.id, definition) : next.definitions.delete(key.id);
        }
        if (key.kind === 'project_field') projectFacts = next.readSchema(db, key.id) || projectFacts;
        if (key.kind === 'config') next.config = next.configuration(db);
        if (key.kind === 'scoped_settings') next.config = next.withAutomaticLimits(db);
        if (key.kind === 'input') inputIds.add(key.id);
        if (key.kind === 'attempt') {
          const number = /^R?\d+$/.test(key.id) ? Number(key.id.replace(/^R/, '')) : null;
          for (const row of db.prepare('SELECT input_id FROM run_inputs WHERE attempt_id=? OR attempt_id=(SELECT attempt_id FROM run_attempts WHERE run_no=?)').all(key.id, number)) inputIds.add(String(row.input_id));
        }
        for (const run of runs) changedRuns.add(run);
        for (const [id, parts] of targets) need(id, ...parts);
        if (key.kind === 'decision' || key.kind === 'log' || key.kind === 'request') ids.forEach(id => logs.add(id));
        if (key.kind === 'task_value') ids.forEach(id => values.add(id));
        if (key.kind === 'deliverable') ids.forEach(id => deliverableOwners.add(id));
        if (key.kind === 'run') recordRunKeys.add(asRunId(key.id));
        if (key.kind === 'request' || key.kind === 'start_grant')
          for (const id of ids) addBundleChange(requestChanges, id, key.id);
        if (key.kind === 'return' || key.kind === 'delivery' || key.kind === 'resolution')
          for (const id of ids) addBundleChange(returnChanges, id, key.kind === 'delivery' ? key.id.slice(0, key.id.indexOf(':')) : key.id);
      }
      const store = new RunStore(this.root, { busyTimeoutMs: 0 }, true, db);
      try {
        for (const id of changedRuns) {
          yield;
          const held = this.runs.get(id);
          const after = held && !recordRunKeys.has(id)
            ? { ...held, files: deepFreeze(observedRunFiles.get(id) ?? next.readRunFiles(held.record)),
              fileVersion: next.observedRunFileVersion(held.record) }
            : next.readRunFact(db, store, id);
          yield* next.setRunSteps(id, after);
          // The database enforces that a Run and its Request have the same Task owner.
          if (recordRunKeys.has(id)) for (const run of [held?.record, after?.record])
            if (run?.task) addBundleChange(requestChanges, run.task, run.requestId);
        }
        for (const [id, wanted] of reads) {
          yield;
          const before = this.tasks.get(id)?.bundle;
          const task = wanted.has('task') || !before ? readProjectionTask(db, id, reloadTasks.has(id) ? undefined : before?.task,
            { log: logs.has(id), values: values.has(id) }, this.root) : before.task;
          if (wanted.has('task') && (before?.task.meta.kind === 'project' || task?.meta.kind === 'project'))
            projectFacts ||= !isDeepStrictEqual(before?.task, task);
          if (!task) { yield* next.setBundleSteps(id, undefined); next.schemas = next.schemas.delete(id);
            next.c9Marks = next.c9Marks.delete(id);
            for (const run of this.residentValues('runsByTask', id)) yield* next.setRunSteps(run, undefined);
            continue; }
          if (!before) {
            parts.forEach(part => wanted.add(part)); projectFacts ||= task.meta.kind === 'project';
            for (const row of db.prepare('SELECT id FROM runs WHERE task_id=? ORDER BY id').all(id)) {
              const run = asRunId(String(row.id)); if (!next.runs.has(run)) yield* next.setRunSteps(run, next.readRunFact(db, store, run));
            }
            for (const row of db.prepare('SELECT input_id FROM run_inputs i JOIN run_attempts a USING(attempt_id) JOIN runs r ON r.id=a.run_no WHERE r.task_id=?').all(id)) inputIds.add(String(row.input_id));
          }
          const delta = before && !reloadTasks.has(id)
            ? { requests: requestChanges.get(id) ?? emptyChanges, returns: returnChanges.get(id) ?? emptyChanges }
            : undefined;
          const bundle = yield* next.readBundleSteps(db, store, { ...(before ?? freshBundle(task)), task }, wanted, delta);
          yield* next.setBundleSteps(id, bundle);
          if (!before || reloadTasks.has(id)) next.c9Marks = next.c9Marks.delete(id);
          else if (wanted.size < parts.length || !logs.has(id) || !values.has(id) || delta !== undefined)
            next.c9Marks = next.c9Marks.set(id, true);
          if (task.meta.kind === 'project' && !before) next.readSchema(db, id);
        }
        if (inputIds.size) yield* next.readInputSteps(db, [...inputIds]);
        if (projectFacts) {
          next.fields = keys.some(key => key.kind === 'field_def') ? fieldCatalog([...next.definitions.values()]) : this.fields;
          next.refreshProjectFacts();
          yield;
          for (const key of keys) if (key.kind === 'field_def') for (const id of next.fieldUsers(key.id)) owners.add(id);
        }
        next.inheritMessageRows(this, changedMessageDeps);
        return { keys, before: this, after: next, next, owners, deliverableOwners };
      } finally { store.close(); }
    } finally { next.changedMessageDeps = undefined; }
  }
  private inheritMessageRows(previous: DatabaseWorkspaceRecords, changedDeps: ReadonlySet<string>): void {
    let rows = previous.messageRows;
    let byDep = previous.messageRowsByDep;
    if (changedDeps.size) {
      const stale = new Set<string>();
      for (const dep of changedDeps) {
        const affected = byDep.get(dep);
        if (affected) for (const message of affected.keys()) stale.add(message);
      }
      for (const message of stale) {
        const heldRow = rows.get(message);
        if (!heldRow) continue;
        rows = rows.delete(message);
        for (const dep of heldRow.depKeys) {
          const current = byDep.get(dep);
          if (!current) continue;
          const remaining = current.delete(message);
          byDep = remaining.size ? byDep.set(dep, remaining) : byDep.delete(dep);
        }
      }
    }
    this.messageRows = rows;
    this.messageRowsByDep = byDep;
  }

  taskIds(): Iterable<TaskId> {
    return this.frozen.size ? [...this.tasks.keys(), ...this.frozen.keys()].sort() : this.tasks.keys();
  }
  /** Both read surfaces use the same snapshot, including when projection keeps the last successful one. */
  taskRecords(id: TaskId): HeldTaskRecords | undefined {
    const resident = this.tasks.get(id);
    if (resident) return resident;
    const frozen = this.frozen.get(id);
    if (frozen) return { bundle: this.readFrozenBundle(id, frozen), summary: frozen.summary, unfinished: frozen.facts.unfinished, reset: frozen.facts.reset };
    if (!this.unassembled.has(id)) return undefined;
    const bundle = this.awaitingAssembly.get(id) ?? this.readAtFrame(db => {
      const task = readProjectionTask(db, id, undefined, undefined, this.root);
      if (!task) throw new Error(`Task ${id} is missing from its publication`);
      const store = new RunStore(this.root, { busyTimeoutMs: 0 }, true, db);
      try { return this.readBundle(db, store, freshBundle(task), new Set(parts)); }
      finally { store.close(); }
    }, 'all');
    this.awaitingAssembly.set(id, bundle);
    return holdTaskRecords(bundle);
  }
  residentTaskRecords(id: TaskId): HeldTaskRecords | undefined { return this.tasks.get(id); }
  readTaskSummary(db: DatabaseSync, id: TaskId): TaskSummary | undefined {
    const task = readProjectionTaskHead(db, id);
    return task && summarizeTask({ task, fileVersion: this.observedFileVersion(id) });
  }
  summary(id: TaskId): TaskSummary | undefined {
    const retained = this.tasks.get(id)?.summary ?? this.frozen.get(id)?.summary;
    if (retained) return retained;
    if (!this.unassembled.has(id)) return undefined;
    const bundle = this.awaitingAssembly.get(id);
    if (bundle) return summarizeTask(bundle);
    return this.readAtFrame(db => {
      const head = this.projects.get(id) ?? readProjectionTaskHead(db, id);
      return head && summarizeTask(freshBundle(head));
    }, 'all');
  }
  taskFact<K extends keyof TaskSummaryFacts>(id: TaskId, fact: K): TaskSummaryFacts[K] | undefined {
    const frozen = this.frozen.get(id);
    if (frozen) return frozen.facts[fact];
    const resident = this.tasks.get(id);
    if (resident) return heldTaskFact(resident, fact);
    return taskFactOf(this.taskRecords(id)?.bundle, fact);
  }
  runErrorCause(task: TaskId, run: RunId) {
    return this.runOwner(run) === task ? this.runs.get(run)?.files.errorCause : undefined;
  }
  bundle(task: TaskId): TaskBundle | undefined { return this.taskRecords(task)?.bundle; }
  run(id: RunId): WorkspaceRunRecord | undefined {
    return this.runs.get(id)?.view;
  }
  /** Execution identity for outside observations, including coordinator Runs that have no Task bundle. */
  runtimeRun(id: RunId): RuntimeRunRecord | undefined { return this.runs.get(id)?.record; }
  /** Only coordinator Runs whose activity or failed stdout needs observation; no Task Runs are traversed. */
  coordinatorFileRuns(): Iterable<WatchedRun> { return this.coordinatorFileIndex.values(); }
  private readonly queryPort: MessageQueryPort = {
    summary: id => this.summary(id),
    bundle: id => this.bundle(id),
    recordParts: (id, selection) => this.recordParts(id, selection),
    values: (index, key) => this.reverseValues(index, key),
    residentValues: (index, key) => this.residentValues(index, key),
    owner: (index, id) => this.reverseOwner(index, id),
    closingReturnOwner: request => this.closingReturnOwner(request),
    run: id => this.run(id),
    runtimeRun: id => this.runtimeRun(id),
    runByRequest: request => this.runByRequest(request),
    runOwner: run => this.runOwner(run),
    frozenHistoryNames: id => this.frozen.get(id)?.historyNames,
    coordinatorRequest: id => this.coordinatorRequests.get(id),
  };
  private readonly messageSource = this.readerOn(this.queryPort);
  parent(task: TaskId): TaskId | null { return parentOf(id => this.summary(id), task); }
  children(task: TaskId): readonly TaskId[] { return childrenOf(this.queryPort, task); }
  ancestors(task: TaskId): readonly TaskId[] { return ancestorsOf(id => this.summary(id), task); }
  subtree(task: TaskId): Iterable<TaskId> { return subtreeOf(id => this.summary(id), id => this.children(id), task); }
  projectOf(task: TaskId): TaskId { return projectOf(id => this.summary(id), task); }
  scopes(task: TaskId): readonly string[] { return scopesOf(id => this.summary(id), this.projectShelf.listed, task); }
  logOwner(log: string): TaskId | undefined { return this.reverseOwner('logOwner', log); }
  runOwner(run: RunId): TaskId | null { return this.runs.get(run)?.record.task ?? null; }
  requestOwner(request: string): TaskId | null { return this.reverseOwner('requestOwner', request) ?? null; }
  placementOwner(placement: string): TaskId | undefined { return this.reverseOwner('placementOwner', placement); }
  returnOwner(id: string): TaskId | undefined { return this.reverseOwner('returnOwner', id); }
  dependents(task: TaskId): readonly TaskId[] { return dependentsOf(this.queryPort, task); }
  runByRequest(request: string): RunId | undefined {
    // `runByRequest` retains all edges (`retainEdge: true`), so resident lookup is exact and allocation-free.
    return this.residentRunByRequest(request);
  }
  private readCoordinatorRunByRequest(request: string, port: RecordQueryPort): RunId | undefined {
    return this.latestRun(port.residentValues('runByRequest', request).filter(id => {
      const record = port.runtimeRun(id as RunId);
      return record !== undefined && isCoordinatorRun(record);
    }));
  }
  coordinatorRunByRequest(request: string): RunId | undefined {
    return this.readCoordinatorRunByRequest(request, this.queryPort);
  }
  private latestRun(ids: readonly string[]): RunId | undefined {
    return (ids as readonly RunId[]).reduce<RunId | undefined>((last, id) =>
      last === undefined || runNumber(id) > runNumber(last) ? id : last, undefined);
  }
  runReferrers(run: RunId): readonly RunId[] { return runReferrersOf(this.queryPort, run); }
  private readClosingReturnOwner(request: string, owner?: TaskId): TaskId | undefined {
    if (owner !== undefined) {
      return this.readAtFrame(db => {
        const row = closingReturnForTaskStatement(db).get(request, owner) as { to_task_id?: unknown } | undefined;
        return row ? String(row.to_task_id) : undefined;
      }, { kind: 'task', id: owner });
    }
    return this.readAtFrame(db => {
      const row = closingReturnStatement(db).get(request) as { to_task_id?: unknown } | undefined;
      return row ? String(row.to_task_id) : undefined;
    }, 'all');
  }
  /** Owner Task of the unique closing return for `request`, resolving frozen owners with a single indexed row lookup. */
  closingReturnOwner(request: string, successor: DatabaseWorkspaceRecords = this): TaskId | undefined {
    if (this.unassembled.size) return this.readClosingReturnOwner(request);
    const resident = this.residentOwner('closingReturnOwner', request);
    if (resident !== undefined) return resident;
    // Cross-task `closedRequests` edges have `ownEdges === false` and stay resident, so only a frozen owner can hide one.
    if (!this.frozen.size || this.cannotBeInFrozenTask('request', request)) return undefined;
    const known = this.knownRecordOwner('request', request);
    if (known) {
      if (!successor.isFrozen(known)) return undefined;
      return frozenReadMemo(successor, `closingReturnOwner:${request}:${known}`,
        () => successor.readClosingReturnOwner(request, known));
    }
    const owner = frozenReadMemo(successor, `closingReturnOwner:${request}`, () => successor.readClosingReturnOwner(request));
    return owner && this.isFrozen(owner) && successor.isFrozen(owner) ? owner : undefined;
  }
  closedRequest(request: string): boolean {
    return this.closingReturnOwner(request) !== undefined;
  }
  /** The stored identities let a bounded audit remove a missing closing return without scanning other bundles. */
  closingReturnIds(request: string): readonly string[] { return this.values('closedRequests', request); }
  sendersTo(task: TaskId): readonly TaskId[] { return sendersToOf(this.queryPort, task); }
  targetsFromAll(task: TaskId): readonly TaskId[] { return targetsFromAllOf(this.queryPort, task); }
  sentRequests(task: TaskId): readonly StoredRequestFacts[] { return this.recordParts(task, sentParts)?.unclosedSent ?? []; }
  requestBodies(requests: readonly string[]): ReadonlyMap<string, string> {
    if (!requests.length) return new Map();
    const bodies = this.readAtFrame(db => new Map(db.prepare('SELECT id, body FROM requests WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(requests)).map(row => [String(row.id), String(row.body)])), 'none');
    const missing = requests.find(id => !bodies.has(id));
    if (missing !== undefined) throw new Error(`Request ${missing} has no stored body`);
    return bodies;
  }
  returnsByCauseTask(task: TaskId, otherTasksOnly?: true): readonly TaskId[] { return returnsByCauseTaskOf(this.queryPort, task, otherTasksOnly); }
  deliveriesByWakeRequest(request: string): readonly string[] { return deliveriesByWakeRequestOf(this.queryPort, request); }
  questionsByDestination(task: TaskId): readonly TaskId[] { return questionsByDestinationOf(this.queryPort, task); }
  dialogueTasks(request: string): readonly TaskId[] { return dialogueTasksOf(this.queryPort, request); }
  joinedMessages(run: RunId): readonly string[] { return this.messageSource.joinedMessages(run); }
  messageTasks(message: string): readonly TaskId[] { return this.messageSource.messageTasks(message); }
  placementWritesTo(placement: string): readonly TaskId[] { return placementWritesToOf(this.queryPort, placement); }
  historyReferrers(task: TaskId): readonly TaskId[] { return historyReferrersQueryOf(this.queryPort, task); }
  returnCauseLog(id: string): string | undefined { return this.residentValues('returnCauseLog', id)[0]; }
  schemaUsers(project: TaskId): readonly TaskId[] { return schemaUsersOf(this.queryPort, project); }
  fieldUsers(field: string): readonly TaskId[] { return fieldUsersOf(this.queryPort, field); }
  inputsByAttempt(attempt: string): readonly string[] { return this.values('inputsByAttempt', attempt); }
  inputsByInstruction(run: RunId): readonly string[] { return this.values('inputsByInstruction', run); }
  fileOwner(folder: string): TaskId | undefined {
    const id = folder.startsWith('tasks/') ? folder.slice(6) : folder;
    return this.summary(id) ? id : undefined;
  }
  tallyReady(id: RunId): boolean { return this.tallies.get(id) === true; }
  private readCoordinatorRequestOfRun(id: RunId, port: RecordQueryPort): string | undefined {
    const record = port.runtimeRun(id);
    return record && isCoordinatorRun(record) ? record.requestId : undefined;
  }
  private readScreenMessage(id: string, port: MessageQueryPort) {
    const row = port.coordinatorRequest(id);
    if (!row || row.coordinator_turn_no == null || row.delivery_state === 'aborted') return undefined;
    let message = screenMessages.get(row);
    if (!message) {
      message = Object.freeze({ at: String(row.submitted_at), text: String(row.body) });
      screenMessages.set(row, message);
    }
    return message;
  }
  private readCoordinatorTrials(message: string, port: RecordQueryPort) {
    return port.residentValues('runByRequest', message).flatMap(id => {
      const run = port.runtimeRun(id as RunId);
      return run && isCoordinatorRun(run) ? [run] : [];
    });
  }
  private readCoordinatorRun(message: string, port: RecordQueryPort): CoordinatorRunFact | undefined {
    const id = this.readCoordinatorRunByRequest(message, port), run = id ? port.runtimeRun(id) : undefined;
    if (!run || !isCoordinatorRun(run)) return undefined;
    const actual = carrierOf(run, key => port.runtimeRun(key));
    if (!actual || !isCoordinatorRun(actual)) return undefined;
    let fact = coordinatorFacts.get(actual);
    if (!fact) {
      fact = { agent: actual.agent, ...launchModelAndEffort(actual.launch), execution: actual };
      coordinatorFacts.set(actual, fact);
    }
    return fact;
  }
  private readerOn(port: MessageQueryPort): MessageRowSource {
    return {
      screenMessage: id => this.readScreenMessage(id, port),
      messageTasks: id => messageTasksOf(port, id),
      coordinatorTrials: id => this.readCoordinatorTrials(id, port),
      coordinatorRequestOfRun: id => this.readCoordinatorRequestOfRun(id, port),
      joinedMessages: id => joinedMessagesOf(port, id),
      coordinatorRun: id => this.readCoordinatorRun(id, port),
    };
  }
  coordinatorRequestOfRun(id: RunId): string | undefined { return this.messageSource.coordinatorRequestOfRun(id); }
  screenMessage(id: string) { return this.messageSource.screenMessage(id); }
  coordinatorTrials(message: string) { return this.messageSource.coordinatorTrials(message); }
  coordinatorRun(message: string): CoordinatorRunFact | undefined { return this.messageSource.coordinatorRun(message); }
  messageRow(message: string): MessageRow {
    const cached = this.messageRows.get(message);
    if (cached) return cached.row;
    const depKeys = new Set<string>();
    const port: MessageQueryPort = {
      ...this.queryPort,
      values: (index, key) => {
        if (isMessageRowReverseIndex(index)) depKeys.add(messageDepKey.reverse(index, key));
        return this.reverseValues(index, key);
      },
      residentValues: (index, key) => {
        if (isMessageRowReverseIndex(index)) depKeys.add(messageDepKey.reverse(index, key));
        return this.residentValues(index, key);
      },
      runtimeRun: id => {
        depKeys.add(messageDepKey.run(id));
        return this.runtimeRun(id);
      },
      coordinatorRequest: id => {
        depKeys.add(messageDepKey.request(id));
        return this.coordinatorRequests.get(id);
      },
    };
    const row = messageRowOf(this.readerOn(port), message);
    const built = Object.freeze({ row, depKeys: Object.freeze([...depKeys]) });
    this.messageRows = this.messageRows.set(message, built);
    for (const dep of built.depKeys) {
      const existing = this.messageRowsByDep.get(dep) ?? emptyMessageSet;
      this.messageRowsByDep = this.messageRowsByDep.set(dep, existing.set(message, true));
    }
    return built.row;
  }
  catalog(): FieldCatalog { return this.fields; }
  schemaPart(project: TaskId): readonly string[] | undefined { return this.schemas.get(project); }
  schemaOf(project: TaskId): ControlTreeDTO['projectSchemas'][string] {
    return schemaOf(id => this.summary(id), id => this.schemaPart(id), project);
  }
  seatSettings(): Settings { return this.config.settings; }
  shelf(): ProjectShelf { return this.projectShelf; }
  environment(): Environment {
    const error = this.runErrors.values().next().value;
    return error ? { ...this.config.environment, writable: false, errors: [...this.config.environment.errors, error] } : this.config.environment;
  }
}
/** Construct an unloaded reader; load/advance return new instances and leave every published reader untouched. */
export function emptyWorkspaceRecords(root: string, observations: WorkspaceObservations = {}): DatabaseWorkspaceRecords {
  return new DatabaseWorkspaceRecords(root, 0 as ProjectionVersion, observations);
}

