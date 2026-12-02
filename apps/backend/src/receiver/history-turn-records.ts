import { isDeepStrictEqual } from 'node:util';
import { eventOf, type ReadRunRecord, type RunId } from '@alpacawork/contract';
import { compareRunIds, conversationChanges, type ConversationChange } from '@alpacawork/contract/run';
import { isRequestLog, type TaskLog } from '@alpacawork/raw';
import type { StoredRequest, StoredReturn } from '@alpacawork/runs';
import type { TurnLink } from '@alpacawork/contract/analysis';
import { answerReceipts, recordedVerdicts, type Decision } from '../control/recorded-verdicts.js';
import type { Boundary, HistoryTurnBoundaries } from './history-turn-boundaries.js';
import { sameInstant, type TurnCauses, type TurnRunChanges } from './history-turn-causes.js';
import type { CoordinatorRunFact, RecordsReader, TaskBundle } from './projection-contract.js';
import { nameConversationReports } from './projected-records.js';
import type { HistoryEvent } from './task-reads.js';
import { finishRecords } from './record-work.js';

type CoordinatorExecution = NonNullable<CoordinatorRunFact['execution']>;
export type TurnRun = ReadRunRecord | CoordinatorExecution;
export type TurnJobRecords = {
  id: string;
  task: string;
  request: StoredRequest | null;
  runs: ReadRunRecord[];
  turn: string;
};

type Source = {
  reports: Map<RunId, TaskLog>;
  notes: readonly TaskLog[];
  changes: ReadonlyMap<RunId, readonly ConversationChange[]>;
};

const logFacts = new WeakMap<TaskBundle['task']['meta']['log'], Pick<Source, 'reports' | 'notes'>>();
const runChanges = new WeakMap<TaskBundle['runs'], { log: TaskBundle['task']['meta']['log']; changes: Source['changes'] }>();

function sourceOf(bundle: TaskBundle): Source {
  const log = bundle.task.meta.log;
  let facts = logFacts.get(log);
  if (!facts) {
    const reports = new Map<RunId, TaskLog>(), notes: TaskLog[] = [];
    for (const entry of log) {
      if (entry.runId && entry.kind === 'reported' && ['report', 'review'].includes(eventOf(entry) ?? '')) reports.set(entry.runId, entry);
      if (entry.reason?.trigger || entry.reason?.placed && !isRequestLog(entry.kind)) notes.push(entry);
    }
    facts = { reports, notes };
    logFacts.set(log, facts);
  }
  let cached = runChanges.get(bundle.runs);
  if (cached?.log !== log) {
    const byRun = new Map<RunId, ConversationChange[]>();
    const raw = conversationChanges(bundle.runs.map(run => ({
      id: run.id, placementId: run.placementId, resumes: run.resumes, state: run.state, startedAt: run.started_at,
      supersededBy: run.supersededBy, newConversation: run.newConversation, compactions: run.compactions,
    })));
    for (const change of nameConversationReports(raw, id => logIndex(log).get(id)?.title)) {
      const list = byRun.get(change.run) ?? [];
      list.push(change);
      byRun.set(change.run, list);
    }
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
  notes: { task: string; log: TaskLog }[];
  answers: Decision[];
  merged: string | null;
};

const byTime = (a: ReadRunRecord, b: ReadRunRecord) => sameInstant(a.started_at ?? a.created_at, b.started_at ?? b.created_at) || compareRunIds(a, b);

/** Index the work of each turn once for a published History version. Per-turn work only touches the jobs indexed for that turn. */
export function historyTurnRecords(records: RecordsReader, id: string, boundaries: HistoryTurnBoundaries, causes: TurnCauses) {
  return finishRecords(turnRecordSteps(records, id, boundaries, causes));
}

export function* turnRecordSteps(records: RecordsReader, id: string, { boundaries, parts, turnOf, ofRun, atTime }: HistoryTurnBoundaries, causes: TurnCauses) {
  const { family, requests, runs, creator } = causes;
  const bundles = new Map(family.map(bundle => [bundle.task.id, bundle]));
  const parent = records.parent(id), upstream = parent ? records.bundle(parent) : undefined;
  const subjects = upstream ? [...family, upstream] : family;
  const sources = new Map<string, Source>();
  for (const bundle of subjects) { sources.set(bundle.task.id, sourceOf(bundle)); yield; }
  const turns = new Map<string, TurnRecords>();
  for (const [index, boundary] of boundaries.entries()) {
    turns.set(boundary.key, { boundary, to: boundaries[index + 1]?.from ?? null, jobs: [], coordinator: [], notes: [], answers: [], merged: null });
    yield;
  }
  const eventTurn = new Map<string, string>(), questions = new Map<string, string>();
  for (const [event, part] of parts) {
    if (event.runId === undefined) eventTurn.set(event.id, part.key);
    if (event.kind === 'question' && !event.fromChild) questions.set(event.id, part.key);
  }
  const logByRun = new Map<RunId, TaskLog>();
  const placedById = new Map(family.flatMap(bundle => bundle.placements.map(placement => [placement.id, placement] as const)));
  const reportOf = (run: ReadRunRecord) => logByRun.get(run.id) ?? sources.get(run.task)?.reports.get(run.id);
  const returned = new Map<string, RunId>();
  const answerNotices = new Map<string, StoredReturn>();
  const placementTask = (placement: string) => placedById.get(placement)?.taskId ?? records.placementOwner(placement);
  const decidedTask = (request: StoredRequest) => request.author.kind === 'placement'
    ? placementTask(request.author.placementId) ?? null : null;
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
    const request = requests.get(requestId);
    return request ? { authorTask: decidedTask(request), resultRun: returned.get(requestId) } : undefined;
  });

  const receipts = verdicts.answers.size ? answerReceipts(runs.values(), id => answerNotices.get(id)) : undefined;
  const answers = new Map<string, Decision>();
  for (const decisions of verdicts.answers.values()) for (const decision of decisions) {
    const answer = decision.answer!;
    answers.set(decision.entry.id, decision);
    const key = questions.get(answer.question.id);
    if (key) turns.get(key)?.answers.push(decision);
    yield;
  }

  const jobOfRun = new Map<RunId, TurnJobRecords>();
  const links = new Map<RunId, TurnLink>();
  const jobs = new Map<string, TurnJobRecords>();
  const assign = (key: string, turn: string | undefined, run?: ReadRunRecord): TurnJobRecords | undefined => {
    const existing = jobs.get(key);
    if (existing) return existing;
    const request = requests.get(key) ?? null;
    const from = creator.get(key) ?? run;
    const task = request?.taskId ?? from?.task;
    if (!task) return undefined;
    if (!turn) return undefined;
    const job = { id: key, task, request, runs: [], turn };
    jobs.set(key, job);
    turns.get(turn)!.jobs.push(job);
    return job;
  };
  for (const run of runs.values()) {
    yield;
    if (run.state === 'joined') continue;
    // The owner that went on to what was asked later does that work there, not in the older request's turn.
    const asked = causes.requestOf(run.id);
    const own = causes.givenTo(run.id) && turnOf(undefined, run.id);
    const later = own && own.turn !== turnOf(asked, undefined)?.turn;
    const key = later ? `${run.requestId}@${own.turn.key}` : asked ?? run.id;
    const assignment = later ? own : turnOf(key, creator.get(key)?.id ?? run.id);
    const job = assign(key, assignment?.turn.key, run);
    if (!job) continue;
    job.runs.push(run);
    jobOfRun.set(run.id, job);
    links.set(run.id, (own?.turn.key === job.turn ? own : assignment)!.link);
  }
  for (const request of requests.values()) {
    yield;
    if (request.purpose === 'return_continuation' || request.deliveryState === 'aborted') continue;
    const assigned = turnOf(request.id, creator.get(request.id)?.id)?.turn;
    if (!joinedInstructionFor(request, runs)) assign(request.id, assigned?.key);
    if (assigned) {
      const run = causes.carrier(request.id), destination = run ? jobOfRun.get(run)?.turn : undefined;
      const turn = turns.get(assigned.key)!;
      const later = destination ? turns.get(destination) : undefined;
      if (later && later.boundary !== assigned &&
        (!turn.merged || turns.get(turn.merged)!.boundary.order < later.boundary.order)) turn.merged = later.boundary.key;
    }
  }
  for (const job of jobs.values()) { job.runs.sort(byTime); yield; }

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
  for (const [task, source] of sources) if (bundles.has(task)) for (const log of source.notes) {
    const key = (log.runId ? ofRun(log.runId, log.at) : undefined) ?? eventTurn.get(log.id) ?? atTime(log.at);
    if (key) turns.get(key)!.notes.push({ task, log });
    yield;
  }
  /** The Run that sent a request: the one that called the Run made for it, a Run that joined another's included. */
  const sender = (request: string) => creator.get(request)?.caller?.run;
  return { turns, jobs, jobOfRun, links, carrier: causes.carrier, sender, bundles, sources, reportOf, returned, answers, receipts, verdicts, records, placements: placedById, parent: upstream };
}

/** A turn has the coordinator's Runs of the messages its Task shows; a request alone does not bring its message's Run. */
const coordinatorExecution = (records: RecordsReader, event: Boundary['asks'][number]) =>
  event.kind === 'dialogue' ? records.coordinatorRun(event.id)?.execution : undefined;

const indexedLogs = new WeakMap<TaskBundle['task']['meta']['log'], ReadonlyMap<string, TaskLog>>();
const emptyLogs = new Map<string, TaskLog>();
function logIndex(log: TaskBundle['task']['meta']['log'] | undefined) {
  if (!log) return emptyLogs;
  let entries = indexedLogs.get(log);
  if (!entries) { entries = new Map(log.map(entry => [entry.id, entry])); indexedLogs.set(log, entries); }
  return entries;
}

const joinedInstructionFor = (request: StoredRequest, runs: ReadonlyMap<RunId, ReadRunRecord>) =>
  request.runId !== null && runs.get(request.runId)?.state === 'joined';

export type HistoryTurnRecords = ReturnType<typeof historyTurnRecords>;

/**
 * A Run already admitted to a request can start or finish without moving a turn boundary or changing causality.
 * Replace only those Runs' jobs and the source's conversation facts. Changes to admissions or links use the indexer.
 */
export function advanceTurnRuns(index: HistoryTurnRecords, records: RecordsReader, id: string,
  boundaries: readonly Boundary[], changed: TurnRunChanges): { jobs: Set<string>; turns: Set<string> } | null {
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
  if ((parent ? records.bundle(parent) : undefined) !== index.parent) return null;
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
  const mark = (run: RunId) => {
    const job = index.jobOfRun.get(run);
    if (job) invalid.jobs.add(job.id);
  };
  for (const boundary of boundaryChanges) {
    const turn = index.turns.get(boundary.key)!;
    if (turn.boundary.result !== boundary.result || boundary.asks.some((ask, i) => ask !== turn.boundary.asks[i]))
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
      job.runs[job.runs.findIndex(item => item.id === run.id)] = run;
      job.runs.sort(byTime);
      mark(run.id);
    }
  }
  return invalid;
}
