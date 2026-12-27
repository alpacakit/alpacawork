import { isDeepStrictEqual } from 'node:util';
import { eventOf, isSeatContinuation, type ReadRunRecord, type RunId } from '@alpacawork/contract';
import { conversationChangesByRun, recordedConversationChanges, type ConversationChange } from '@alpacawork/contract/run';
import { isRequestLog, type TaskLog } from '@alpacawork/raw';
import type { StoredRequestFacts, StoredReturn } from '@alpacawork/runs';
import { answerReceipts, recordedVerdicts, type Decision } from '../control/recorded-verdicts.js';
import type { Boundary, HistoryTurnBoundaries } from './history-turn-boundaries.js';
import type { TurnCauses, TurnRunChanges } from './history-turn-causes.js';
import type { CoordinatorRunFact, RecordsReader } from './projection-contract.js';
import { nameConversationReports } from './projected-records.js';
import { requestRecipient } from './history-request-run.js';
import { returnsComing } from './screen-derive.js';
import { finishRecords } from './record-work.js';

import { historyBundle, type HistoryBundle } from './workspace-records.js';

type CoordinatorExecution = NonNullable<CoordinatorRunFact['execution']>;
export type TurnRun = ReadRunRecord | CoordinatorExecution;
export type TurnJobRecords = {
  id: string;
  task: string;
  requests: readonly StoredRequestFacts[];
  run: ReadRunRecord | undefined;
  turn: string;
};

type Source = {
  reports: Map<RunId, TaskLog>;
  notes: readonly RecordedNote[];
  changes: ReadonlyMap<RunId, readonly ConversationChange[]>;
  stops: ReadonlyMap<string, TaskLog>;
  taskStops: readonly TaskLog[];
  placementEnds: ReadonlyMap<string, { log: TaskLog; action: PlacementEnd }>;
};
type PlacementEnd = 'released' | 'replaced';
type RecordedNote = { log: TaskLog; action: PlacementEnd | null };

const logFacts = new WeakMap<HistoryBundle['task']['meta']['log'], Omit<Source, 'changes'>>();
const runChanges = new WeakMap<HistoryBundle['runs'], { log: HistoryBundle['task']['meta']['log']; changes: Source['changes'] }>();

function sourceOf(bundle: HistoryBundle): Source {
  const log = bundle.task.meta.log;
  let facts = logFacts.get(log);
  if (!facts) {
    const reports = new Map<RunId, TaskLog>(), notes: RecordedNote[] = [], stops = new Map<string, TaskLog>();
    const taskStops: TaskLog[] = [], placementEnds = new Map<string, { log: TaskLog; action: PlacementEnd }>();
    let current: string | null = null;
    for (const entry of log) {
      if (entry.runId && entry.kind === 'reported' && ['report', 'review'].includes(eventOf(entry) ?? '')) reports.set(entry.runId, entry);
      if (entry.kind === 'run_stop_requested') for (const id of entry.runIds ?? []) if (!stops.has(id)) stops.set(id, entry);
      if (entry.toState === 'stopped' && (entry.kind === 'reported' || entry.kind === 'linked' && !entry.stage?.boundary)) taskStops.push(entry);
      const { placementId, placementEffect } = entry;
      let action: PlacementEnd | null = null;
      if (placementId && placementEffect === 'released') {
        placementEnds.set(placementId, { log: entry, action: 'released' });
        if (entry.kind === 'responsible_changed') { action = 'released'; current = null; }
      } else if (placementId && entry.kind === 'responsible_changed') {
        if (current !== null && current !== placementId) {
          action = 'replaced';
          placementEnds.set(current, { log: entry, action });
        }
        current = placementId;
      }
      if (action || entry.reason?.trigger || entry.reason?.placed && !isRequestLog(entry.kind)) notes.push({ log: entry, action });
    }
    facts = { reports, notes, stops, taskStops, placementEnds };
    logFacts.set(log, facts);
  }
  let cached = runChanges.get(bundle.runs);
  if (cached?.log !== log) {
    const raw = recordedConversationChanges(bundle.runs);
    const byRun = conversationChangesByRun(nameConversationReports(raw, id => logIndex(log).get(id)?.title));
    cached = { log, changes: byRun };
    runChanges.set(bundle.runs, cached);
  }
  return { ...facts, changes: cached.changes };
}

type TurnRecords = {
  boundary: Boundary;
  to: string | null;
  jobs: TurnJobRecords[];
  coordinator: CoordinatorExecution[];
  notes: (RecordedNote & { task: string })[];
  answers: Decision[];
  questionTasks: Set<string>;
};

/** Index the work of each turn once for a published History version. Per-turn work only touches the jobs indexed for that turn. */
export function historyTurnRecords(records: RecordsReader, id: string, boundaries: HistoryTurnBoundaries, causes: TurnCauses, goesOn: GoesOn) {
  return finishRecords(turnRecordSteps(records, id, boundaries, causes, goesOn));
}

export function* turnRecordSteps(records: RecordsReader, id: string, { boundaries, parts, turnOf, ofRun, atTime }: HistoryTurnBoundaries, causes: TurnCauses,
  goesOn: GoesOn) {
  const { family, requests, runs, creator } = causes;
  const bundles = new Map(family.map(bundle => [bundle.task.id, bundle]));
  const parent = records.parent(id), upstream = parent ? historyBundle(records, parent) : undefined;
  const subjects = upstream ? [...family, upstream] : family;
  const sources = new Map<string, Source>();
  for (const bundle of subjects) { sources.set(bundle.task.id, sourceOf(bundle)); yield; }
  const turns = new Map<string, TurnRecords>();
  for (const [index, boundary] of boundaries.entries()) {
    turns.set(boundary.key, { boundary, to: boundaries[index + 1]?.from ?? null, jobs: [], coordinator: [], notes: [], answers: [],
      questionTasks: new Set() });
    yield;
  }
  const eventTurn = new Map<string, string>(), questions = new Map<string, string>();
  for (const [event, part] of parts) {
    if (event.runId === undefined) eventTurn.set(event.id, part.key);
    if (event.kind === 'question' && !event.fromChild) questions.set(event.id, part.key);
    if (event.fromChild && (event.kind === 'question' || event.kind === 'answer')) turns.get(part.key)!.questionTasks.add(event.taskId);
  }
  const logByRun = new Map<RunId, TaskLog>();
  const placedById = new Map(subjects.flatMap(bundle => bundle.placements.map(placement => [placement.id, placement] as const)));
  const reportOf = (run: ReadRunRecord) => logByRun.get(run.id) ?? sources.get(run.task)?.reports.get(run.id);
  const returned = new Map<string, RunId>();
  const answerNotices = new Map<string, StoredReturn>();
  for (const bundle of subjects) for (const row of bundle.returns) {
    yield;
    if (row.outcome === 'answer' && row.causeLogId) answerNotices.set(row.causeLogId, row);
    if (!row.requestId || !requests.has(row.requestId)) continue;
    const request = requests.get(row.requestId)!;
    const logs = sources.get(request.taskId)?.reports;
    let cause: TaskLog | undefined;
    if (row.causeLogId) {
      // A closure names a single log; only reports written by a Run can be its result.
      cause = logIndex(bundles.get(request.taskId)?.task.meta.log).get(row.causeLogId);
    }
    const run = row.boundaryRunId ?? cause?.runId;
    if (run) {
      returned.set(row.requestId, run);
      if (cause?.kind === 'reported' && (logs?.get(run) === cause || cause.title !== null)) logByRun.set(run, cause);
    }
  }
  const verdicts = recordedVerdicts(subjects.map(bundle => ({ id: bundle.task.id, log: bundle.task.meta.log })), requestId => {
    return requests.has(requestId) ? { resultRun: returned.get(requestId) ?? causes.carrier(requestId) } : undefined;
  });

  const receipts = verdicts.answers.size ? answerReceipts(runs.values(), id => answerNotices.get(id)) : undefined;
  for (const decisions of verdicts.answers.values()) for (const decision of decisions) {
    const answer = decision.answer!;
    const key = questions.get(answer.question.id);
    if (key) turns.get(key)?.answers.push(decision);
    yield;
  }

  const jobOfRun = new Map<RunId, TurnJobRecords>();
  const jobOfRequest = new Map<string, TurnJobRecords>();
  const assign = (key: string, task: string, turn: string | undefined, instructions: readonly StoredRequestFacts[], run?: ReadRunRecord) => {
    if (!turn) return undefined;
    const job: TurnJobRecords = { id: key, task, requests: instructions, run, turn };
    for (const request of instructions) jobOfRequest.set(request.id, job);
    turns.get(turn)!.jobs.push(job);
    return job;
  };
  for (const run of runs.values()) {
    yield;
    if (run.state === 'joined') continue;
    const instructions = causes.instructions(run.id);
    const assignment = turnOf(undefined, run.id, run.created_at);
    if (!assignment) continue;
    const own = instructions.find(request => request.id === run.requestId);
    const job = assign(own?.id ?? run.id, run.task, assignment.turn.key, instructions, run)!;
    jobOfRun.set(run.id, job);
  }
  for (const request of requests.values()) {
    yield;
    if (isSeatContinuation(request.purpose) || request.deliveryState === 'aborted') continue;
    if (!jobOfRequest.has(request.id) && !request.runId)
      assign(request.id, request.taskId, turnOf(request.id, creator.get(request.id)?.id)?.turn.key, [request]);
  }

  const coordinators = new Set<RunId>();
  for (const turn of turns.values()) {
    for (const event of turn.boundary.asks) {
      yield;
      const execution = coordinatorExecution(records, event);
      if (execution && !coordinators.has(execution.id)) {
        turn.coordinator.push(execution);
        coordinators.add(execution.id);
      }
    }
  }
  for (const [task, source] of sources) if (bundles.has(task)) for (const note of source.notes) {
    const { log } = note;
    const key = (log.runId ? ofRun(log.runId, log.at) : undefined) ?? eventTurn.get(log.id) ?? atTime(log.at);
    if (key) turns.get(key)!.notes.push({ task, ...note });
    yield;
  }
  /** The Run that sent a request: the one that called the Run made for it, a Run that joined another's included. */
  const sender = (request: string) => creator.get(request)?.caller?.run;
  const recipient = (request: StoredRequestFacts) => requestRecipient(
    creator.get(request.id) ?? (request.runId ? runs.get(request.runId) : undefined), id => runs.get(id));
  const requestFor = (run: RunId) => {
    const request = causes.requestOf(run);
    return request ? requests.get(request) : undefined;
  };
  const answeredQuestion = (request: StoredRequestFacts) => {
    const log = logIndex(bundles.get(request.taskId)?.task.meta.log);
    const id = request.answersQuestion ?? log.get(request.id)?.answers;
    const question = id ? log.get(id) : undefined;
    return question?.kind === 'asked' ? { id: question.id, title: question.title ?? '' } : null;
  };
  return { home: id, turns, jobOfRun, jobOfRequest, carrier: causes.carrier, sender, recipient, requestFor, bundles, sources, reportOf, returned,
    answeredQuestion, receipts, verdicts, records, placements: placedById, parent: upstream,
    coming: comingTurns(records, id, turns, jobOfRequest, goesOn) };
}

/** The home list's answer (homeWork) for a Task: whether work goes on in it or below it. */
type GoesOn = (task: string) => boolean;

/**
 * The turns whose work goes on whether or not a Run of theirs shows it: a return on its way to the Task goes on in the
 * turn of the Request it answers, and a child whose work goes on in the last turn that had work in it. A return that
 * will not wake the Task carries no work.
 */
function comingTurns(records: RecordsReader, id: string, turns: ReadonlyMap<string, TurnRecords>,
  jobOfRequest: ReadonlyMap<string, TurnJobRecords>, goesOn: GoesOn): ReadonlySet<string> {
  if (!goesOn(id)) return new Set();
  const coming = new Set(returnsComing(records, id).flatMap(request => jobOfRequest.get(request)?.turn ?? []));
  const children = new Set<string>(records.children(id).filter(goesOn));
  for (const turn of [...turns.values()].reverse()) {
    if (!children.size) break;
    for (const job of turn.jobs) {
      const child = childOf(records, id, job.task);
      if (child !== null && children.delete(child)) coming.add(turn.boundary.key);
    }
  }
  return coming;
}

/** The direct child of `home` that `task` is or is under; null when it is not below `home`. */
export function childOf(records: RecordsReader, home: string, task: string): string | null {
  for (let at = task, up = records.parent(at); up; at = up, up = records.parent(at)) if (up === home) return at;
  return null;
}

/** A turn has the coordinator's Runs of the messages its Task shows; a request alone does not bring its message's Run. */
const coordinatorExecution = (records: RecordsReader, event: Boundary['asks'][number]) =>
  event.kind === 'dialogue' ? records.coordinatorRun(event.id)?.execution : undefined;

const indexedLogs = new WeakMap<HistoryBundle['task']['meta']['log'], ReadonlyMap<string, TaskLog>>();
const emptyLogs = new Map<string, TaskLog>();
function logIndex(log: HistoryBundle['task']['meta']['log'] | undefined) {
  if (!log) return emptyLogs;
  let entries = indexedLogs.get(log);
  if (!entries) { entries = new Map(log.map(entry => [entry.id, entry])); indexedLogs.set(log, entries); }
  return entries;
}

export type HistoryTurnRecords = ReturnType<typeof historyTurnRecords>;

/**
 * A Run already admitted to a request can start or finish without moving a turn boundary or changing causality.
 * Replace only those Runs' jobs and the source's conversation facts. Changes to admissions or links use the indexer.
 */
export function advanceTurnRuns(index: HistoryTurnRecords, records: RecordsReader, id: string,
  boundaries: readonly Boundary[], changed: TurnRunChanges, goesOn: GoesOn): { jobs: Set<string>; turns: Set<string> } | null {
  if (boundaries.length !== index.turns.size) return null;
  const boundaryChanges: Boundary[] = [];
  for (const boundary of boundaries) {
    const previous = index.turns.get(boundary.key)?.boundary;
    if (!previous || previous.from !== boundary.from || previous.asks.length !== boundary.asks.length ||
      previous.result?.id !== boundary.result?.id ||
      boundary.asks.some((ask, i) => {
        const old = previous.asks[i]!;
        return old.id !== ask.id || old.message !== ask.message;
      })) return null;
    if (previous !== boundary) boundaryChanges.push(boundary);
  }
  const parent = records.parent(id);
  if ((parent ? historyBundle(records, parent) : undefined) !== index.parent) return null;
  for (const { runs } of changed.values()) if (runs.some(run => !index.jobOfRun.has(run.id))) return null;
  const coordinatorRuns = new Set([...index.turns.values()].flatMap(turn => turn.coordinator));
  for (const { boundary, coordinator } of index.turns.values()) {
    const linked = boundary.asks.flatMap(event => {
      const execution = coordinatorExecution(records, event);
      return execution ? [execution] : [];
    });
    if (linked.some(execution => !coordinatorRuns.has(execution)) ||
      coordinator.some(execution => !linked.includes(execution))) return null;
  }

  index.records = records;
  const invalid = { jobs: new Set<string>(), turns: new Set<string>() };
  const coming = comingTurns(records, id, index.turns, index.jobOfRequest, goesOn);
  for (const key of index.turns.keys()) if (coming.has(key) !== index.coming.has(key)) invalid.turns.add(key);
  index.coming = coming;
  const mark = (run: RunId) => {
    const job = index.jobOfRun.get(run);
    if (job) invalid.jobs.add(job.id);
  };
  for (const boundary of boundaryChanges) {
    const turn = index.turns.get(boundary.key)!;
    if (turn.boundary.result !== boundary.result || turn.boundary.waiting !== boundary.waiting || boundary.asks.some((ask, i) => ask !== turn.boundary.asks[i]))
      invalid.turns.add(boundary.key);
    turn.boundary = boundary;
  }
  for (const [task, { bundle, runs }] of changed) {
    const previous = index.sources.get(task)!, source = sourceOf(bundle);
    index.bundles.set(task, bundle);
    index.sources.set(task, source);
    for (const [id, old] of previous.changes) if (!isDeepStrictEqual(old, source.changes.get(id))) mark(id);
    for (const [id, next] of source.changes) if (!previous.changes.has(id) && next.length) mark(id);
    for (const run of runs) {
      const job = index.jobOfRun.get(run.id)!;
      job.run = run;
      mark(run.id);
    }
  }
  return invalid;
}
