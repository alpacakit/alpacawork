/**
 * One Task's derived values, and what a change makes old: the screen projection's two rules over the records
 * (RecordsReader). `deriveTask` evaluates the business rules the tree read evaluated for every Task at once (the ball,
 * the seat's block, the start order, the row's own facts) for one Task, through a seat source that reads only the Tasks
 * those rules ask for. `affected` is the dependency ledger as code:
 * which Tasks and surfaces a batch of changed records reaches. Nothing here reads the database or files; the aggregates
 * (counts, movedAt, the home list's order) are screen-aggregate's.
 */
import { finishRecords, type RecordWork } from './record-work.js';
import { isDeepStrictEqual } from 'node:util';
import { controlReplySchema, taskViewRowSchema, type ControlRunDTO, type PlacementDTO, type TaskViewRunDTO, type TaskViewRowDTO } from '@alpacawork/contract/control';
import { isRunEnded, runUsage, sumUsage, userTurn, PARENT_VISIBLE_EVENTS, eventOf } from '@alpacawork/contract';
import { taskRowFields } from '@alpacawork/contract/control';
import { compareRunIds, hasContinuableSession, isRunMoving, runFailureResolution, type ReadRunRecord } from '@alpacawork/contract/run';
import { FACETS } from './projection-contract.js';
import type { RunId } from '@alpacawork/contract/fields';
import { byTaskNumber } from '@alpacawork/contract/moved';
import { openQuestions, speaksForUser, type ControlTask, type TaskLog } from '@alpacawork/raw';
import { automaticIndex, sameResetPosition, type AutomaticIndex, type ResetLookup, type ResetPosition, type StoredRequestFacts } from '@alpacawork/runs';
import type { ChangeKey } from '@alpacawork/db';
import { runView } from '../control/tree.js';
import { ballFactsOf, ballOf, type BallFacts, type BallSource } from '../control/ball.js';
import { startOrderOf } from '../control/dependencies.js';
import { questionReturnApplicableBy, type QuestionNode } from '../control/question-rules.js';
import { arrivingRequests, openRequests, endedOwnWork, requesterSeat, type ReturnFacts, type RunFacts, type TaskFacts } from '../control/return-rules.js';
import { projectPlacementRuntimes } from '../control/runtime.js';
import { controlTaskView } from '../control/task-dto.js';
import { ownerHeadsOf, returnsOnTheWay, taskAncestry } from '../control/wake.js';
import { returnDisposition } from '../control/return-lifecycle.js';
import { holdingKeys } from './push.js';
import { projectRowFacts, rowPresentation } from './row-facts.js';
import { closedPagesOf, homeRowOf } from './screen-aggregate.js';
import { currentPlacementRunIds } from './task-reads.js';
import { runRecordsAvailable } from './run-record-health.js';
import { resetPosition } from './task-summary.js';
export { resetPosition };
import type { AffectedSet, AggregateContribution, BallRecordsReader, DeriveTask, Facet, ProjectedTaskSummary, RecordsChange, RecordsReader, TaskBundle,
  TaskDerived, TaskId, TaskSummary } from './projection-contract.js';

// ---------------------------------------------------------------------------------------------------------------------
// A seat and ball source over the records, reading only what the rules ask for

/**
 * A map that answers `get` and `has` by looking up. The rules a one-Task source serves only look up; iterating would
 * read every Task, so it refuses.
 */
function lookupMap<K, V>(lookup: (key: K) => V | undefined): ReadonlyMap<K, V> {
  return new Proxy({ get: lookup, has: (key: K) => lookup(key) !== undefined } as object, {
    get(target, property) {
      if (property === 'get' || property === 'has') return Reflect.get(target, property);
      return refuse(String(property));
    },
  }) as ReadonlyMap<K, V>;
}
function lookupSet<K>(lookup: (key: K) => boolean): ReadonlySet<K> {
  return new Proxy({ has: lookup } as object, {
    get(target, property) { return property === 'has' ? Reflect.get(target, property) : refuse(String(property)); },
  }) as ReadonlySet<K>;
}
function refuse(what: string): never {
  throw new Error(`A one-Task source cannot read ${what} of every record`);
}

export const responsibleOf = (bundle: Pick<TaskBundle, 'placements'> | undefined) =>
  bundle?.placements.find(placement => placement.active && placement.responsible) ?? null;

const seatLog = new Set(['taskLog'] as const);
const seatPlacements = new Set(['placements'] as const);
const seatRequests = new Set(['requests'] as const);
const seatRuns = new Set(['runs'] as const);
const seatHeads = new Set(['runs', 'requests'] as const);
const seatInputs = new Set(['inputs'] as const);
const seatReturns = new Set(['returns'] as const);

/** Execution evidence for routing a failure to the requester; also compared by the invalidation ledger. */
const hasMovingRun = (runs: readonly ReadRunRecord[]) => runs.some(run => isRunMoving(run.state));

/**
 * The seat and ball source of the records: what ballFactsOf and seatFactsOf read, looked up when they ask. The seat's
 * own Task, its senders and targets, its ancestors and the Tasks its questions came from are read; no other.
 */
export function recordsSource(records: BallRecordsReader): BallSource {
  const task = (id: string) => records.recordParts(id, seatLog)?.task;
  const heads = new Map<string, ReadonlyMap<string, ReadRunRecord>>();
  const head = (id: string) => {
    const owner = records.placementOwner(id);
    if (owner === undefined) return null;
    let found = heads.get(owner);
    if (!found) {
      const parts = records.recordParts(owner, seatHeads);
      if (!parts) return null;
      heads.set(owner, found = ownerHeadsOf(parts.runs, parts.requests));
    }
    return found.get(id) ?? null;
  };
  const questions = lookupMap<string, QuestionNode>(id => {
    const summary = records.summary(id);
    if (!summary) return undefined;
    return {
      id: summary.id,
      parentId: summary.parentId,
      kind: summary.kind,
      lifecycle: summary.lifecycle,
      // Lazy getter so the proof collector records this input only when read; an eager property would widen proof inputs.
      get log() { return records.recordParts(id, seatLog)?.task.meta.log ?? []; },
    };
  });
  const facts: ReturnFacts = {
    runs: lookupMap<string, RunFacts>(id => records.run(id as RunId)),
    runOf: lookupMap<string, RunFacts>(request => {
      const id = records.runByRequest(request);
      return id === undefined ? undefined : records.run(id);
    }),
    tasks: lookupMap<string, TaskFacts>(id => {
      const summary = records.summary(id);
      if (!summary) return undefined;
      return {
        id: summary.id,
        kind: summary.kind,
        parentId: summary.parentId,
        lifecycle: summary.lifecycle,
        userRequested: summary.userRequested,
        // Lazy getter so the proof collector records this input only when read; an eager property would widen proof inputs.
        get closings() { return records.taskFact(id, 'closings') ?? []; },
        // Lazy getter so the proof collector records this input only when read; an eager property would widen proof inputs.
        get responsible() { return responsibleOf(records.recordParts(id, seatPlacements)) !== null; },
      };
    }),
    closedRequests: lookupSet<string>(request => records.closedRequest(request)),
  };
  const automatic: AutomaticIndex = {
    count: (placementId, ancestry) => {
      const owner = records.placementOwner(placementId);
      const requests = owner === undefined ? [] : records.recordParts(owner, seatRequests)?.requests ?? [];
      const lookup: ResetLookup = id => (id === owner ? null : records.taskFact(id, 'reset'));
      return automaticIndex(requests, lookup).count(placementId, ancestry);
    },
    reached: (placementId, ancestry, limit) => automatic.count(placementId, ancestry) >= limit,
  };
  const none: ReadonlySet<RunId> = new Set();
  const source: BallSource = {
    task,
    ancestry: taskId => taskAncestry(taskId, id => records.summary(id)?.parentId),
    responsible: id => responsibleOf(records.recordParts(id, seatPlacements)),
    head,
    run: id => records.run(id) ?? null,
    uncertain: placement => {
      const owner = records.placementOwner(placement);
      return owner === undefined ? none : records.recordParts(owner, seatInputs)?.inputs.uncertain.get(placement) ?? none;
    },
    inputClosed: id => {
      const owner = records.runOwner(id);
      return owner !== null && (records.recordParts(owner, seatInputs)?.inputs.closed.has(id) ?? false);
    },
    returnsTo: id => (records.recordParts(id, seatReturns)?.returns ?? []).filter(row =>
      questionReturnApplicableBy(row, logId => records.logOwner(logId), questions)),
    get requests(): readonly StoredRequestFacts[] { return refuse('the Requests'); },
    automatic, facts,
    openSent: id => openRequests(id, records.sentRequests(id), facts),
    arrivingSent: id => returnsOnTheWay(
      arrivingRequests(records.sentRequests(id), facts).filter(request => requesterSeat(request, facts) === id),
      source.openSent(id), source),
    // Lazy getter so the proof collector records settings only when read; an eager property would widen proof inputs.
    get profiles() { return records.seatSettings().profiles; },
    // Lazy getter so the proof collector records settings only when read; an eager property would widen proof inputs.
    get automaticLimits() { return records.seatSettings().automaticLimits; },
    get tasks(): readonly Pick<ControlTask, 'id' | 'meta'>[] { return refuse('the Tasks'); },
    // The question rules only look a Task up (questionApplicable); the source's type names the snapshot's Map.
    questions: questions as Map<string, QuestionNode>,
    moving: id => records.taskFact(id, 'unfinished') ?? false,
    working: id => hasMovingRun(records.recordParts(id, seatRuns)?.runs ?? []),
    requestsTo: id => records.recordParts(id, seatRequests)?.requests ?? [],
  };
  return source;
}

function taskBallFacts(records: RecordsReader, task: TaskId): BallFacts | null {
  return runRecordsAvailable(records) ? ballFactsOf(recordsSource(records), task) : null;
}

/**
 * The Requests whose returns are on their way to a Task's owner: saved, or closed with the return still to be written.
 * Whether they will wake it is the home list's answer (hasRunnableWork), not asked here: that reads the seat settings,
 * which a read of History does not.
 */
export function returnsComing(records: RecordsReader, task: TaskId): string[] {
  if (!runRecordsAvailable(records)) return [];
  const source = recordsSource(records);
  return [...source.returnsTo(task).flatMap(row => returnDisposition(row) === 'pending' ? row.requestId ?? [] : []),
    ...source.arrivingSent(task).map(request => request.id)];
}

// ---------------------------------------------------------------------------------------------------------------------
// deriveTask


const VIEW_ROW_KEYS = Object.keys(taskViewRowSchema.shape) as (keyof TaskViewRowDTO)[];
const pick = (row: Record<string, unknown>): TaskViewRowDTO =>
  Object.fromEntries(VIEW_ROW_KEYS.flatMap(key => key in row ? [[key, row[key]]] : [])) as TaskViewRowDTO;

/** The start order of a Task from its own Runs and the Tasks it starts after (dependencyStatuses' rule). */
function startOrder(records: Pick<RecordsReader, 'summary' | 'taskFact'>, task: TaskBundle) {
  const started = task.runs.some(run => run.role === 'owner' && run.started_at !== null);
  const after = [...task.after].sort((a, b) => byTaskNumber({ id: a }, { id: b })).flatMap(id => {
    const before = records.summary(id);
    if (!before) return [];
    const { title, state, baseState, hold, lifecycle } = before;
    return [{ task: id, title, state, baseState, hold, lifecycle, unfinished: records.taskFact(id, 'unfinished') ?? false }];
  });
  const order = startOrderOf(started, after);
  return order.after.length ? order : null;
}

/**
 * A return to the Task will wake its responsible person, so their next Run is on its way: a deliverable return counts as
 * soon as it is saved or being written, before routing creates that Run.
 */
const resumesWork = (waitingForDependency: boolean, block: BallFacts['block']) => !waitingForDependency && block === null;

/**
 * Work that the home list can show and propagate to ancestors: a Run of the Task running, one waiting for its turn and
 * not held back, or a return that resumes it. The same wake block also informs the ball.
 */
function hasRunnableWork(runs: readonly ReadRunRecord[], waitingForDependency: boolean, block: BallFacts['block']): boolean {
  if (runs.some(run => run.state === 'running')) return true;
  if (waitingForDependency || block?.human) return false;
  return runs.some(run => run.state === 'queued') || resumesWork(waitingForDependency, block);
}

export function taskRunPresentation(records: RecordsReader,
  bundle: Pick<TaskBundle, 'task' | 'placements' | 'runs' | 'runFiles' | 'headRunIds'>, view = controlTaskView(bundle.task)) {
  const id = bundle.task.id;
  const runsAvailable = runRecordsAvailable(records);
  const ordered = runsAvailable ? [...bundle.runs].sort(compareRunIds) : [];
  const runs = ordered.map(run => runView(run, bundle.runFiles?.get(run.id)));
  const runById = new Map(bundle.runs.map(run => [run.id, run]));
  const runtimes = projectPlacementRuntimes(bundle.placements, new Map([[id, { state: view.state,
    stateLog: view.log.map(entry => ({ at: entry.at, toState: entry.toState ?? null })) }]]), runsAvailable ? runs : null);
  const placements: PlacementDTO[] = bundle.placements.map(placement => {
    const headRunId = bundle.headRunIds.get(placement.id) ?? null;
    const head = headRunId ? runById.get(headRunId) : null;
    return { ...placement, responsible: placement.active && placement.responsible, runtime: runtimes.get(placement.id)!, headRunId,
      ...(!runsAvailable || headRunId && !head ? {} : { previousValues: head && hasContinuableSession(head) ? { ...head.launch.values } : null }) };
  });
  return { placements, runs };
}

/** Words the user sent to a Task; what its agents do there is not. */
const isUserWords = (entry: TaskLog) =>
  (entry.kind === 'request_accepted' || entry.kind === 'answered' || entry.kind === 'review_sent_back') && speaksForUser(entry.actor);

/**
 * Everything one Task's records decide, without what its descendants add: its row, ball, placements and Runs, the live
 * index's choice of them, its part of the aggregates and its push keys.
 */
export const deriveTask: DeriveTask = (records, id) => {
  const bundle = records.bundle(id);
  if (!bundle) throw new Error(`Task ${id} is not in the records`);
  const view = controlTaskView(bundle.task);
  const { placements, runs } = taskRunPresentation(records, bundle, view);
  const ballFacts = taskBallFacts(records, id);
  const ball = ballFacts && ballOf(ballFacts);
  const base = taskRowFields(view);
  const usage = sumUsage(runs, null);
  const order = startOrder(records, bundle);
  const userQuestion = ballFacts?.openQuestions.find(question => question.askedTo === null);
  const row = pick({ ...base, projectId: records.projectOf(id), ball, usage,
    notice: { ...base.notice, turnKey: userTurn(ball)?.key ?? null }, question: openQuestions(view.log)[0]?.title ?? '',
    ...(userQuestion && { userQuestionId: userQuestion.id }),
    startOrder: order });
  const presentation = rowPresentation(row, placements, runs);
  const contribution: AggregateContribution = {
    id, parentId: view.parentId, projectId: row.projectId, kind: view.kind, lifecycle: view.lifecycle,
    state: view.state, baseState: view.baseState, hold: view.hold, ball,
    running: presentation.running,
    working: presentation.running || presentation.queued,
    homeWorking: ballFacts !== null && hasRunnableWork(bundle.runs, order?.waiting ?? false, ballFacts.block),
    resumes: ballFacts !== null && resumesWork(order?.waiting ?? false, ballFacts.block),
    usage,
    openRuns: runs.flatMap(run => {
      const usage = runUsage(run);
      return usage?.live ? [[run.id, usage.started] as const] : [];
    }),
    movedAt: bundle.runs.reduce((at, run) => Math.max(at, Date.parse(run.ended_at ?? '') || 0, Date.parse(run.started_at ?? '') || 0),
      Date.parse(view.log.at(-1)?.at ?? '') || 0),
    userWordsAt: view.log.reduce((at, entry) => isUserWords(entry) ? Math.max(at, Date.parse(entry.at)) : at, 0),
    createdAt: Date.parse(view.log.find(entry => entry.kind === 'created')?.at ?? '') || 0,
  };
  // The live index carries its active placements and its latest ended one, and of its Runs the current heads, every
  // running one, its latest and its latest unresolved failure (index-rows update's choice, of this Task alone).
  const ended = placements.filter(placement => !placement.active)
    .reduce<PlacementDTO | undefined>((latest, placement) => !latest || (placement.endedAt ?? '').localeCompare(latest.endedAt ?? '') > 0 ? placement : latest, undefined);
  const shown = placements.filter(placement => placement.active || placement === ended);
  const current = currentPlacementRunIds(shown, runs);
  const latest = runs.reduce<ControlRunDTO | undefined>((at, run) => !at || run.createdAt.localeCompare(at.createdAt) > 0 ? run : at, undefined);
  const unresolved = runFailureResolution(runs).filter(failure => !failure.resolvedBy).map(failure => failure.run)
    .reduce<ControlRunDTO | undefined>((at, run) => !at || run.createdAt.localeCompare(at.createdAt) > 0 ? run : at, undefined);
  const pushKeys = [...holdingKeys([view], ball ? { [id]: ball } : {}, parent => records.summary(parent)).keys()];
  return { id, row, ball, placements, runs, rowPresentation: presentation,
    live: { placements: new Set(shown.map(placement => placement.id)),
      runs: new Set(runs.filter(run => current.has(run.id) || run === latest || run === unresolved).map(run => run.id)) },
    contribution, pushKeys };
};

/** The subset of the derived record retained for a frozen Task, used by publication and audit. */
export function keptProjection(value: TaskDerived): TaskDerived {
  return { ...value, placements: value.placements.filter(item => value.live.placements.has(item.id)),
    runs: value.runs.filter(item => value.live.runs.has(item.id)) };
}

/** A Task's opened view omits Run activity and error causes, which reach the screen through the live index. */
export function taskViewRun({ activity: _activity, errorCause: _errorCause, ...run }: ControlRunDTO): TaskViewRunDTO {
  return run;
}

/** The Task's reply: its last owner Run that ended its own work, and that Run's result state. */
export function replyOf(bundle: Pick<TaskBundle, 'runs' | 'resultStates'>) {
  const run = [...bundle.runs].sort(compareRunIds).filter(item => item.role === 'owner' && item.supersededBy === undefined && endedOwnWork(item.state)).at(-1);
  if (!run) return null;
  const state = bundle.resultStates.get(run.id) ?? 'missing';
  return controlReplySchema.parse({ runId: run.id, state: state === 'pending' ? 'missing' : state });
}

// ---------------------------------------------------------------------------------------------------------------------
// affected

const ALL_ROW: readonly Facet[] = ['row', 'view', 'seat', 'push', 'membership'];
/**
 * What another Task's records reach of a Task through its ball: its row, seat, push keys and home membership. Its view
 * shows that ball only through its row, so the view is old only when its derived facts moved (finish).
 */
const BALL: readonly Facet[] = ['row', 'seat', 'push', 'membership'];

/** Whether two lists hold the same items in the same order, by identity: records that kept their rows keep their objects. */
const same = <T>(a: readonly T[] | undefined, b: readonly T[] | undefined) =>
  a === b || !!a && !!b && a.length === b.length && a.every((item, at) => item === b[at]);
const sameMap = <K, V>(a: ReadonlyMap<K, V> | undefined, b: ReadonlyMap<K, V> | undefined) =>
  a === b || !!a && !!b && a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);

/**
 * Folder observations are not compared as records: a Run folder's activity marks the list, and a changed failure cause
 * History too (keyRelations); a Task folder's list is its own read (`files`).
 */
function durableRecords(bundle: TaskBundle | undefined) {
  if (!bundle) return undefined;
  const { runFiles: _runFiles, fileVersion: _fileVersion, ...records } = bundle;
  return records;
}

/** What changed in one Task's records between two points, as the ledger's conditions ask. */
export type FrozenBefore = { summary: TaskSummary; logLength: number; responsible: string | null; reset: ResetPosition | null };
function changesOf(before: TaskBundle | undefined, after: TaskBundle | undefined, frozen?: FrozenBefore) {
  const a = before?.task.meta, b = after?.task.meta;
  const appeared = !(before || frozen) !== !after;
  const meta = (key: keyof TaskSummary & keyof ControlTask['meta']) => appeared || (frozen ? frozen.summary[key] : a?.[key]) !== b?.[key];
  const openUserQuestions = (bundle: TaskBundle | undefined) =>
    bundle ? openQuestions(bundle.task.meta.log).filter(q => q.askedTo === null).map(q => q.id).join() : '';
  const openAll = (bundle: TaskBundle | undefined) => bundle ? openQuestions(bundle.task.meta.log).map(q => q.id).join() : '';
  const unfinished = (bundle: TaskBundle | undefined) => !!bundle?.runs.some(run => !isRunEnded(run.state));
  const responsible = (bundle: TaskBundle | undefined) => responsibleOf(bundle)?.id ?? null;
  const added = after?.task.meta.log.slice(frozen?.logLength ?? before?.task.meta.log.length ?? 0) ?? [];
  const unknown = appeared || !!frozen;
  const log = unknown || a?.log !== b?.log;
  const runs = unknown || !same(before?.runs, after?.runs);
  const placements = unknown || !same(before?.placements, after?.placements);
  const requests = unknown || !same(before?.requests, after?.requests);
  const returns = unknown || !same(before?.returns, after?.returns);
  return {
    any: !!frozen || !isDeepStrictEqual(durableRecords(before), durableRecords(after)),
    appeared, log, runs, placements, requests, returns,
    title: meta('title'), parent: meta('parentId'), kind: meta('kind'), lifecycle: meta('lifecycle'),
    state: meta('state') || meta('baseState') || meta('hold'),
    settings: unknown || JSON.stringify(before?.task.settings ?? null) !== JSON.stringify(after?.task.settings ?? null),
    values: unknown || before?.task.values !== after?.task.values,
    // A frozen summary holds the folder's version too, so a write to a finished Task does not call for its files again.
    files: appeared || (frozen ? frozen.summary.fileVersion : before?.fileVersion) !== after?.fileVersion,
    checklist: unknown || before?.checklist !== after?.checklist || before?.checklistStarts !== after?.checklistStarts,
    after: unknown || !same(before?.after, after?.after),
    dialogues: unknown || !same(before?.dialogues, after?.dialogues) || before?.answerTexts !== after?.answerTexts,
    inputs: unknown || !sameMap(before?.inputs.uncertain, after?.inputs.uncertain) || before?.inputs.closed !== after?.inputs.closed,
    heads: unknown || !sameMap(before?.headRunIds, after?.headRunIds) || !sameMap(before?.resultStates, after?.resultStates),
    unfinished: appeared || unfinished(before) !== unfinished(after),
    openUserQuestions: appeared || openUserQuestions(before) !== openUserQuestions(after),
    openQuestions: appeared || openAll(before) !== openAll(after),
    working: appeared || hasMovingRun(before?.runs ?? []) !== hasMovingRun(after?.runs ?? []),
    responsible: appeared || (frozen ? frozen.responsible : responsible(before)) !== responsible(after),
    reset: appeared || !sameResetPosition(frozen ? frozen.reset : resetPosition(before), resetPosition(after)),
    parentVisible: added.some(entry => {
      const kind = eventOf(entry);
      return kind !== null && PARENT_VISIBLE_EVENTS.has(kind);
    }),
  };
}

/** Gathers the facets each Task gets and the scopes of the resources that change. */
class Gather {
  readonly tasks = new Map<TaskId, Set<Facet>>();
  meta = false;
  constructor(readonly readers: readonly RecordsReader[]) {}
  add(task: TaskId | null | undefined, facets: readonly Facet[]): void {
    if (task === null || task === undefined || !this.readers.some(reader => reader.summary(task))) return;
    const held = this.tasks.get(task) ?? new Set<Facet>();
    for (const facet of facets) held.add(facet);
    this.tasks.set(task, held);
  }
  addAll(tasks: Iterable<TaskId>, facets: readonly Facet[]): void { for (const task of tasks) this.add(task, facets); }
  /** A Task's subtree at either point. */
  subtree(task: TaskId): Set<TaskId> {
    return new Set(this.readers.flatMap(reader => reader.summary(task) ? [...reader.subtree(task)] : []));
  }
  each<T>(read: (reader: RecordsReader) => readonly T[] | Iterable<T>): Set<T> {
    return new Set(this.readers.flatMap(reader => [...read(reader)]));
  }
}

/**
 * The closed pages that list a Task at a point, by the aggregate's own rule (closedPagesOf over the home list's row for
 * it): what a changed row of it reaches. Whether work runs below it does not matter here (it decides only the doing
 * section, never a closed page).
 */
function pageScopes(reader: Pick<RecordsReader, 'summary' | 'scopes'>, derived: ProjectedTaskSummary | undefined, task: TaskId): string[] {
  const own = derived?.contribution;
  if (!own) return [];
  const parent = own.parentId === null ? undefined : reader.summary(own.parentId);
  const home = homeRowOf(own, parent ? [{ id: parent.id, kind: parent.kind, lifecycle: parent.lifecycle,
    baseState: parent.baseState, hold: parent.hold, working: false }] : [], false);
  return closedPagesOf(own, home?.section, reader.scopes(task));
}

/**
 * The searches whose answer carries a Task's row: a search lists its matches with their ancestors, so a Task is in the
 * searches of each scope it is in (`scopes`) and of each listed project below it.
 */
export function searchScopes(reader: Pick<RecordsReader, 'scopes' | 'shelf' | 'ancestors'>, task: TaskId): string[] {
  return [...reader.scopes(task), ...[...reader.shelf().listed].filter(project => reader.ancestors(project).includes(task))];
}

/**
 * Which Tasks and surfaces a batch of changes reaches: the owners of the changed records, and through the ledger's
 * relations the Tasks whose values read them, each only when the fact it reads moved between the two points.
 */
/**
 * Each Task's own derived row at the two points of a change, when the caller already holds them (its previous frame's
 * derivations and the ones it made for this change); without them, affected derives the rows it compares.
 */
export interface DerivedRows {
  before(task: TaskId): TaskDerived | undefined;
  after(task: TaskId): TaskDerived | undefined;
}
export const affected = (change: RecordsChange, rows?: DerivedRows, frozenBefore?: (id: TaskId) => FrozenBefore | undefined,
  fault?: (task: TaskId, cause: unknown) => void): AffectedSet => finishRecords(affectedSteps(change, rows, frozenBefore, fault));

export function* affectedSteps(change: RecordsChange, rows?: DerivedRows, frozenBefore?: (id: TaskId) => FrozenBefore | undefined,
  fault?: (task: TaskId, cause: unknown) => void): RecordWork<AffectedSet> {
  const { before, after } = change;
  const gather = new Gather([before, after]);
  if (change.deliverableOwners) gather.addAll(change.deliverableOwners, ['view']);
  const owners = new Set<TaskId>(change.owners);
  const coordinatorRequests = new Set<string>(), coordinatorRuns = new Set<RunId>();
  for (const key of change.keys) {
    yield;
    keyRelations(key, change, gather, owners, coordinatorRequests, coordinatorRuns);
  }

  // A coordinator's Request or Run belongs to no Task, and the records hold no Run of it (run() names Tasks' Runs): the
  // Tasks whose records name its message are among the owners (RecordsChange.owners). Each shows the coordinator in its
  // History (H5: the coordinator end of a record, the dialogue's answer), whether or not its own records moved.
  const coordinator = coordinatorRequests.size > 0 || coordinatorRuns.size > 0 || change.keys.some(key => key.kind === 'conversation');
  // What automations did with a Task's words is said under its records.
  const passes = change.keys.some(key => key.kind === 'automation_pass');
  for (const y of owners) {
    yield;
    try {
      if (coordinator || passes) gather.add(y, ['history']);
      const version = before.frozenVersion(y);
      if (version && version === after.frozenVersion(y)) continue;
      const frozen = frozenBefore?.(y);
      const was = frozen ? undefined : before.bundle(y), is = after.bundle(y);
      const c = changesOf(was, is, frozen);
      // The folder's list is its own read: a file written under a working Task moves nothing else.
      if (c.files) gather.add(y, ['files']);
      if (!c.any) continue;
      // The owner itself: its row, ball, view and seat read its own records.
      gather.add(y, ALL_ROW);
      if (c.log || c.requests || c.runs || c.returns || c.dialogues || c.placements || c.checklist) gather.add(y, ['history']);

      // R14: Rebuild each dependent's row and home contribution from its start order. A changed view follows in finish.
      if (c.title || c.state || c.lifecycle || c.unfinished) gather.addAll(gather.each(reader => reader.dependents(y)), ['row']);
      // R5, R6, R19, B9: a move, a kind change or a lifecycle change re-places and re-judges the whole subtree.
      if (c.parent || c.kind || c.lifecycle) gather.addAll(gather.subtree(y), [...ALL_ROW, 'history']);
      // R16: the ancestors' heads every view below shows; H8: the History events that name Y.
      if (c.title || c.parent || c.kind || c.lifecycle) {
        gather.addAll(gather.subtree(y), ['view']);
        gather.addAll(gather.each(reader => reader.historyReferrers(y)), ['history']);
      }
      // R19, B9: the questions addressed to Y.
      if (c.kind || c.lifecycle || c.parent) gather.addAll(gather.each(reader => reader.questionsByDestination(y)), [...BALL, 'view', 'history']);
      // N2: the direct children's end notices read Y's kind and lifecycle.
      if (c.kind || c.lifecycle) gather.addAll(gather.each(reader => reader.children(y)), ['push', 'membership']);
      // B6, S3: the Tasks waiting on a Request to Y (closureOf reads Y's log, lifecycle, responsible and Runs, and
      // whether a Request awaits closure reads its delivery state).
      if (c.log || c.lifecycle || c.responsible || c.runs || c.requests) gather.addAll(gather.each(reader => reader.sendersTo(y)), BALL);
      // B7: a failed Task whose requester is Y reads Y's open questions to the user and whether Y works.
      if (c.openUserQuestions || c.working) {
        const candidates = gather.each(reader => [...reader.targetsFromAll(y), ...reader.children(y)]);
        gather.addAll([...candidates].filter(id => after.summary(id)?.baseState === 'error'), BALL);
      }
      // B4, S4: the returns caused by Y's questions read whether they are still open and applicable.
      if (c.openQuestions || c.lifecycle || c.state) gather.addAll(gather.each(reader => reader.returnsByCauseTask(y)), BALL);
      // B8: a reset of the automatic limit on Y reaches every seat below it.
      if (c.reset) gather.addAll(gather.subtree(y), BALL);
      // H1: a parent shows its children's parent-visible events and Requests, whether a child's question is still open,
      // and the child's title; a move takes them from the old parent's History to the new one's.
      if (c.parentVisible || c.openQuestions || c.parent || c.title || c.requests || c.runs) gather.addAll(gather.each(reader => {
        const parent = reader.parent(y);
        return parent === null ? [] : [parent];
      }), ['history']);
      // History turn details also use the grandchildren's Runs and the logs that judge their results.
      if (c.log || c.runs || c.requests || c.placements || c.returns || c.parent || c.title || c.lifecycle)
        gather.addAll(gather.each(reader => reader.ancestors(y)), ['history']);
      // H8: the crew a History names reads Y's placements and Runs.
      if (c.placements || c.runs) gather.addAll(gather.each(reader => reader.historyReferrers(y)), ['history']);
      // H2: History authors and recipients read the placements Y wrote with.
      if (c.placements) for (const placement of gather.each(reader => reader === before && frozen ? [] : reader.bundle(y)?.placements ?? []))
        gather.addAll(gather.each(reader => reader.placementWritesTo(placement.id)), ['history']);
      // R11, B2, S2, H2: Runs elsewhere name Y's Runs (caller, resumes, into), and deliveries name the Requests they carried.
      if (c.runs) for (const run of changedItems(was?.runs, is?.runs)) runRelations(run.id, run.requestId, gather);
      // H2, S2: the returns to Y name the log they were caused by.
      if (c.returns) for (const row of changedItems(was?.returns, is?.returns))
        if (row.causeLogId !== null) for (const reader of gather.readers) gather.add(reader.logOwner(row.causeLogId), ['history']);
      // A9: the projects the screen lists.
      if (is?.task.meta.kind === 'project' || (was?.task.meta.kind ?? frozen?.summary.kind) === 'project')
        if (c.title || c.settings || c.lifecycle || c.parent || c.appeared) gather.meta = true;
    } catch (cause) {
      if (!fault) throw cause;
      fault(y, cause);
      gather.add(y, FACETS);
    }
  }

  // H4, H5: the coordinator's Requests and Runs reach the Tasks their messages and dialogues name.
  for (const request of coordinatorRequests) coordinatorRelations(request, gather);
  for (const run of coordinatorRuns) {
    for (const reader of [before, after]) {
      const request = reader.coordinatorRequestOfRun(run);
      if (request) coordinatorRelations(request, gather);
      for (const message of reader.joinedMessages(run)) coordinatorRelations(message, gather);
    }
  }
  return yield* finish(gather, before, after, rows ?? derivedRows(before, after));
}
/** The rows affected compares when its caller holds none: each derived once per point, only when asked. */
function derivedRows(before: RecordsReader, after: RecordsReader): DerivedRows {
  const at = (records: RecordsReader) => {
    const made = new Map<TaskId, TaskDerived | undefined>();
    return (task: TaskId) => {
      if (!made.has(task)) made.set(task, records.summary(task) ? deriveTask(records, task) : undefined);
      return made.get(task);
    };
  };
  return { before: at(before), after: at(after) };
}

/** The items of `after` not in `before` and of `before` not in `after`, by identity. */
function changedItems<T>(before: readonly T[] | undefined, after: readonly T[] | undefined): T[] {
  const was = new Set(before ?? []), is = new Set(after ?? []);
  return [...(after ?? []).filter(item => !was.has(item)), ...(before ?? []).filter(item => !is.has(item))];
}

/** What a changed Run reaches outside its Task: the Runs that name it, and the returns its Request delivered. */
function runRelations(run: RunId, request: string | null, gather: Gather): void {
  for (const referrer of gather.each(reader => reader.runReferrers(run)))
    for (const reader of gather.readers) gather.add(reader.runOwner(referrer), BALL);
  if (request === null) return;
  for (const returnId of gather.each(reader => reader.deliveriesByWakeRequest(request))) {
    gather.addAll(gather.each(reader => [reader.returnOwner(returnId)].filter((id): id is string => id !== undefined)), [...BALL, 'history']);
    for (const reader of gather.readers) {
      const log = reader.returnCauseLog(returnId);
      const cause = log == null ? undefined : reader.logOwner(log);
      gather.add(cause, ['history']);
    }
  }
}

function coordinatorRelations(request: string, gather: Gather): void {
  gather.addAll(gather.each(reader => reader.dialogueTasks(request)), ['history']);
  gather.addAll(gather.each(reader => reader.messageTasks(request)), ['history']);
}

/**
 * The relations a change key gives by its kind alone, before the owners' records are compared: what belongs to no Task
 * (settings, files, activity, the person, the coordinator) and the definitions every Task of a subtree reads.
 */
function keyRelations(key: ChangeKey, change: RecordsChange, gather: Gather, owners: Set<TaskId>,
  coordinatorRequests: Set<string>, coordinatorRuns: Set<RunId>): void {
  const { before, after } = change;
  switch (key.kind) {
    case 'config':
      // B10, A9, A10: the agents and limits every seat reads, and the index's small fields.
      gather.addAll(new Set([...before.taskIds(), ...after.taskIds()]), [...BALL, 'view', 'history']);
      gather.meta = true;
      return;
    case 'scoped_settings':
      // Every seat reads the automatic limits; the other settings reach the screen through the index's versions.
      if (!isDeepStrictEqual(before.seatSettings().automaticLimits, after.seatSettings().automaticLimits))
        gather.addAll(new Set([...before.taskIds(), ...after.taskIds()]), BALL);
      gather.meta = true;
      return;
    case 'person': case 'conversation': case 'automation': case 'automation_run': case 'policy':
      gather.meta = true;
      return;
    case 'automation_signal':
      // The receipt wakes the engine. The automation and run keys already cover its screen changes.
      return;
    case 'files':
      gather.add(key.id, ['files']);
      return;
    case 'tally': {
      const run = key.id as RunId;
      for (const reader of gather.readers) {
        const owner = reader.runOwner(run);
        if (owner !== null) gather.addAll([owner, ...reader.ancestors(owner)], ['history']);
        else {
          const request = reader.coordinatorRequestOfRun(run);
          if (request) coordinatorRelations(request, gather);
          for (const message of reader.joinedMessages(run)) coordinatorRelations(message, gather);
        }
      }
      return;
    }
    case 'activity': {
      const run = key.id as RunId;
      // Only the list carries what activity shows.
      const owners = gather.each(reader => [reader.runOwner(run)].filter((id): id is string => id !== null));
      gather.addAll(owners, ['row']);
      // History says a failed Run's cause from these folder facts, so a cause read later changes where that row is shown.
      const causeOf = (reader: RecordsReader) => {
        const owner = reader.runOwner(run);
        return owner === null ? undefined : reader.runErrorCause(owner, run);
      };
      if (!isDeepStrictEqual(causeOf(before), causeOf(after))) for (const owner of owners)
        gather.addAll([owner, ...gather.each(reader => [reader.parent(owner)].filter((id): id is string => id !== null)),
          ...gather.each(reader => reader.historyReferrers(owner))], ['history']);
      return;
    }
    case 'field_def':
      // R18: the schemas that use the definition, and every Task that reads them.
      for (const project of gather.each(reader => reader.fieldUsers(key.id))) gather.addAll(gather.subtree(project), ['view']);
      return;
    case 'project_field':
      // R18: a project's schema reaches its subtree and the projects that take it.
      gather.addAll(gather.subtree(key.id), ['view']);
      for (const project of gather.each(reader => reader.schemaUsers(key.id))) gather.addAll(gather.subtree(project), ['view']);
      owners.add(key.id);
      return;
    case 'request':
      if (before.requestOwner(key.id) === null && after.requestOwner(key.id) === null) coordinatorRequests.add(key.id);
      return;
    case 'run': {
      const run = key.id as RunId;
      if (before.runOwner(run) === null && after.runOwner(run) === null) coordinatorRuns.add(run);
      return;
    }
    default:
      // Every other key names a record of a Task: its owner is in `owners`, and its records are compared there.
      return;
  }
}

/**
 * What of a Task's listed row (a closed page's or a search's) the Task itself decides: its derived row,
 * the row facts its own placements and Runs give (as if nothing below it worked), and its own part of the aggregates
 * (its usage, open Runs and latest move). Without what activity shows, which none of those resources carries.
 */
function listedRow(derived: ProjectedTaskSummary | undefined): string {
  if (!derived) return '';
  // Row facts read the placements' run counts and display state and the Runs' states, never their activity.
  return JSON.stringify([derived.row, projectRowFacts(derived.row, derived.rowPresentation, 0, 0, 0), derived.contribution]);
}

/** What a Task's view shows of its derived facts: its row (its ball too), placements and Runs, without activity. */
const viewFacts = (derived: TaskDerived | undefined) => JSON.stringify(derived ? [derived.row, derived.placements, derived.runs.map(taskViewRun)] : null);

/**
 * The scopes of the resources that changed. Closed pages and search return a Task's row as it is: when an affected
 * Task's own row (what activity alone never moves) differs between the two points, every scope it is listed in at
 * either point changes. The aggregate owns what descendants decide (counts, movedAt and the order).
 */
function* finish(gather: Gather, before: RecordsReader, after: RecordsReader, rows: DerivedRows): RecordWork<AffectedSet> {
  // A view shows its Task's derived facts: whatever reached them made the view old when they moved.
  for (const [task, facets] of gather.tasks) {
    if (!facets.has('row') || facets.has('view')) continue;
    yield;
    if (viewFacts(rows.before(task)) !== viewFacts(rows.after(task))) gather.add(task, ['view']);
  }
  return yield* rescopeSteps({ tasks: gather.tasks, scopes: { page: new Set(), search: new Set() }, meta: gather.meta },
    gather.tasks.keys(), before, after, rows);
}

type ListScopesReader = Pick<RecordsReader, 'summary' | 'scopes' | 'shelf' | 'ancestors'>;
interface ProjectedRows {
  before(task: TaskId): ProjectedTaskSummary | undefined;
  after(task: TaskId): ProjectedTaskSummary | undefined;
}

/**
 * The scopes `tasks`' facets reach by the rule above, added to the set's own. A publication that gives Tasks facets of
 * its own after `affected` (a records repair, a retried or failed derivation, run records becoming readable or not)
 * reaches their scopes through it too.
 */
export function* rescopeSteps(set: AffectedSet, tasks: Iterable<TaskId>, before: ListScopesReader, after: ListScopesReader,
  rows: ProjectedRows): RecordWork<AffectedSet> {
  const page = new Set(set.scopes.page), search = new Set(set.scopes.search);
  for (const task of tasks) {
    if (!set.tasks.get(task)?.has('row')) continue;
    yield;
    const beforeRow = rows.before(task), afterRow = rows.after(task);
    if (listedRow(beforeRow) === listedRow(afterRow)) continue;
    for (const [reader, derived] of [[before, beforeRow], [after, afterRow]] as const) {
      if (!reader.summary(task)) continue;
      for (const scope of pageScopes(reader, derived, task)) page.add(scope);
      for (const scope of searchScopes(reader, task)) search.add(scope);
    }
  }
  return { ...set, scopes: { page, search } };
}

