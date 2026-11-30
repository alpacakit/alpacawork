import { isDeepStrictEqual } from 'node:util';
import { eventOf, type ReadRunRecord, type RunId } from '@alpacawork/contract';
import { carrierOf, compareRunIds, conversationChanges, type ConversationChange } from '@alpacawork/contract/run';
import { isRequestLog, type TaskLog } from '@alpacawork/raw';
import type { StoredRequest } from '@alpacawork/runs';
import { recordedVerdicts } from '../control/recorded-verdicts.js';
import type { Boundary } from './history-turn-boundaries.js';
import type { CoordinatorRunFact, RecordsReader, TaskBundle } from './projection-contract.js';
import { nameConversationReports } from './projected-records.js';
import type { HistoryEvent } from './task-reads.js';

export type CoordinatorExecution = NonNullable<CoordinatorRunFact['execution']>;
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
};

export function listedTurnBundle(records: RecordsReader, id: string) {
  const bundle = records.bundle(id);
  return bundle && records.shelf().of(records.projectOf(id)).listed ? bundle : undefined;
}

export function turnFamily(records: RecordsReader, id: string): TaskBundle[] {
  const root = listedTurnBundle(records, id);
  if (!root) return [];
  const family = [root], pending = [...records.children(id)], seen = new Set([id]);
  while (pending.length) {
    const task = pending.pop()!;
    if (seen.has(task)) continue;
    seen.add(task);
    const bundle = records.bundle(task);
    if (!bundle || bundle.task.meta.kind === 'project' && !records.shelf().of(task).listed) continue;
    family.push(bundle);
    pending.push(...records.children(task));
  }
  return family;
}

const sameInstant = (a: string, b: string) => Date.parse(a) - Date.parse(b);
const byCreated = (a: ReadRunRecord, b: ReadRunRecord) => sameInstant(a.created_at, b.created_at) || compareRunIds(a, b);
const byTime = (a: ReadRunRecord, b: ReadRunRecord) => sameInstant(a.started_at ?? a.created_at, b.started_at ?? b.created_at) || compareRunIds(a, b);

/** Index causality once for a published History version. Per-turn work only touches the jobs indexed for that turn. */
export function historyTurnRecords(records: RecordsReader, id: string, boundaries: readonly Boundary[], parts: ReadonlyMap<HistoryEvent, { key: string }>) {
  const family = turnFamily(records, id);
  const bundles = new Map(family.map(bundle => [bundle.task.id, bundle]));
  const parent = records.parent(id), upstream = parent ? listedTurnBundle(records, parent) : undefined;
  const subjects = upstream ? [...family, upstream] : family;
  const sources = new Map(subjects.map(bundle => [bundle.task.id, sourceOf(bundle)]));
  const turns = new Map<string, TurnRecords>();
  for (const [index, boundary] of boundaries.entries())
    turns.set(boundary.key, { boundary, to: boundaries[index + 1]?.from ?? null, jobs: [], coordinator: [], notes: [] });
  const atTime = (at: string): string | undefined => {
    const time = Date.parse(at);
    let low = 0, high = boundaries.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (Date.parse(boundaries[mid]!.from) <= time) low = mid + 1;
      else high = mid;
    }
    return boundaries[Math.max(0, low - 1)]?.key;
  };
  const eventTurn = new Map<string, string>();
  for (const [event, part] of parts) if (event.kind === 'request' || event.runId === undefined) eventTurn.set(event.id, part.key);
  const requests = new Map(family.flatMap(bundle => bundle.requests.map(request => [request.id, request] as const)));
  const runs = new Map(family.flatMap(bundle => bundle.runs.map(run => [run.id, run] as const)));
  const logByRun = new Map<RunId, TaskLog>();
  const placedById = new Map(family.flatMap(bundle => bundle.placements.map(placement => [placement.id, placement] as const)));
  const reportOf = (run: ReadRunRecord) => logByRun.get(run.id) ?? sources.get(run.task)?.reports.get(run.id);
  const returned = new Map<string, RunId>();
  const placementTask = (placement: string) => placedById.get(placement)?.taskId ?? records.placementOwner(placement);
  const decidedTask = (request: StoredRequest) => request.author.kind === 'placement'
    ? placementTask(request.author.placementId) ?? null : null;
  for (const bundle of subjects) for (const row of bundle.returns) {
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

  // A Run woken by returns goes on with what it had asked them for: the instruction of the Run that sent the newest of
  // the requests they close. With no such record, as any Run that continues, the preceding instruction of its placement.
  const wokenBy = new Map<string, StoredRequest>();
  for (const bundle of family) for (const row of bundle.returns) {
    const closed = row.requestId ? requests.get(row.requestId) : undefined;
    if (closed) for (const { wakeRequestId } of row.deliveries) {
      const held = wokenBy.get(wakeRequestId);
      if (!held || sameInstant(closed.submittedAt, held.submittedAt) > 0) wokenBy.set(wakeRequestId, closed);
    }
  }
  const byPlacement = new Map<string, ReadRunRecord[]>();
  for (const run of runs.values()) {
    const list = byPlacement.get(run.placementId) ?? [];
    list.push(run);
    byPlacement.set(run.placementId, list);
  }
  const instruction = new Map<RunId, string>();
  const creator = new Map<string, ReadRunRecord>();
  for (const list of byPlacement.values()) for (const run of list.sort(byCreated)) if (!creator.has(run.requestId)) creator.set(run.requestId, run);
  for (const list of byPlacement.values()) {
    let prior: string | undefined;
    for (const run of list) {
      if (requests.get(run.requestId)?.purpose !== 'return_continuation') prior = run.requestId;
      const sent = wokenBy.get(run.requestId), caller = sent && creator.get(sent.id)?.caller?.run;
      const asked = (requests.get(run.requestId)?.purpose === 'return_continuation' && caller ? instruction.get(caller) : undefined) ?? prior;
      if (asked) instruction.set(run.id, asked);
    }
  }
  const jobOfRun = new Map<RunId, TurnJobRecords>();
  const jobs = new Map<string, TurnJobRecords>();
  const assigning = new Set<string>();
  const assign = (key: string, run?: ReadRunRecord): TurnJobRecords | undefined => {
    const existing = jobs.get(key);
    if (existing || assigning.has(key)) return existing;
    const request = requests.get(key) ?? null;
    const task = request?.taskId ?? run?.task;
    if (!task) return undefined;
    assigning.add(key);
    const from = creator.get(key) ?? run;
    const caller = from?.caller?.run ? runs.get(from.caller.run) : undefined;
    const via = caller ? assign(instruction.get(caller.id) ?? caller.id, caller) : undefined;
    const turn = task === id ? eventTurn.get(key) ?? via?.turn : via?.turn ?? eventTurn.get(key);
    const selected = turn ?? atTime(request?.submittedAt ?? from!.created_at);
    assigning.delete(key);
    if (!selected) return undefined;
    const job = { id: key, task, request, runs: [], turn: selected };
    jobs.set(key, job);
    turns.get(selected)!.jobs.push(job);
    return job;
  };
  const joinedInstruction = new Map<RunId, StoredRequest>();
  for (const request of requests.values()) {
    if (request.purpose === 'return_continuation' || !request.runId) continue;
    const run = runs.get(request.runId);
    if (run?.state !== 'joined') continue;
    const actual = carrierOf(run, key => runs.get(key));
    if (!actual) continue;
    // The newest Request a Run took in carries what it answered: its own, or one that joined it later.
    const earlier = joinedInstruction.get(actual.id) ?? requests.get(actual.requestId);
    if (!earlier || sameInstant(request.submittedAt, earlier.submittedAt) >= 0) joinedInstruction.set(actual.id, request);
  }
  for (const run of runs.values()) {
    if (run.state === 'joined') continue;
    const key = joinedInstruction.get(run.id)?.id ?? instruction.get(run.id) ?? run.id;
    const job = assign(key, run);
    if (!job) continue;
    job.runs.push(run);
    jobOfRun.set(run.id, job);
  }
  for (const request of requests.values())
    if (request.purpose !== 'return_continuation' && !joinedInstructionFor(request, runs) &&
      request.deliveryState !== 'aborted') assign(request.id);
  for (const job of jobs.values()) job.runs.sort(byTime);

  const coordinators = new Set<RunId>();
  for (const turn of turns.values()) {
    for (const event of turn.boundary.asks) {
      const message = event.message ?? (event.kind === 'dialogue' ? event.id : undefined);
      const execution = message ? records.coordinatorRun(message)?.execution : undefined;
      if (execution && !coordinators.has(execution.id)) {
        turn.coordinator.push(execution);
        coordinators.add(execution.id);
      }
    }
  }
  for (const [task, source] of sources) if (bundles.has(task)) for (const log of source.notes) {
    const via = log.runId ? jobOfRun.get(log.runId) : undefined;
    const key = via?.turn ?? eventTurn.get(log.id) ?? atTime(log.at);
    if (key) turns.get(key)!.notes.push({ task, log });
  }
  return { turns, jobs, jobOfRun, bundles, sources, reportOf, returned, verdicts, records, placements: placedById, parent: upstream };
}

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

function sameTurnRequests(before: readonly StoredRequest[], after: readonly StoredRequest[]) {
  return before === after || before.length === after.length && after.every((request, i) => {
    const old = before[i]!;
    return old === request || request.id === old.id && request.taskId === old.taskId && request.runId === old.runId &&
      request.placementId === old.placementId && request.submittedAt === old.submittedAt && request.purpose === old.purpose &&
      (request.deliveryState === 'aborted') === (old.deliveryState === 'aborted') && request.body === old.body &&
      isDeepStrictEqual(request.author, old.author) && isDeepStrictEqual(request.reason, old.reason);
  });
}

/**
 * A Run already admitted to a request can start or finish without moving a turn boundary or changing causality.
 * Replace only those Runs' jobs and the source's conversation facts. Changes to admissions or links use the indexer.
 */
export function advanceTurnRuns(index: HistoryTurnRecords, records: RecordsReader, id: string,
  boundaries: readonly Boundary[]): { jobs: Set<string>; turns: Set<string> } | null {
  if (boundaries.length !== index.turns.size) return null;
  const boundaryChanges: Boundary[] = [];
  for (const boundary of boundaries) {
    const previous = index.turns.get(boundary.key)?.boundary;
    if (!previous || previous.from !== boundary.from || previous.asks.length !== boundary.asks.length ||
      boundary.asks.some((ask, i) => {
        const old = previous.asks[i]!;
        return old.id !== ask.id || old.message !== ask.message;
      })) return null;
    if (previous !== boundary) boundaryChanges.push(boundary);
  }
  const parent = records.parent(id);
  if ((parent ? listedTurnBundle(records, parent) : undefined) !== index.parent) return null;
  const family = turnFamily(records, id);
  if (family.length !== index.bundles.size) return null;
  const changed = new Map<string, { bundle: TaskBundle; runs: ReadRunRecord[] }>();
  for (const bundle of family) {
    const task = bundle.task.id, previous = index.bundles.get(task);
    if (bundle === previous) continue;
    if (!previous || previous.task !== bundle.task || !sameTurnRequests(previous.requests, bundle.requests) ||
      previous.placements !== bundle.placements || previous.returns !== bundle.returns ||
      previous.runs.length !== bundle.runs.length) return null;
    const runs: ReadRunRecord[] = [];
    for (const [i, run] of bundle.runs.entries()) {
      const old = previous.runs[i]!;
      if (run === old) continue;
      if (run.id !== old.id || run.requestId !== old.requestId || run.placementId !== old.placementId ||
        run.created_at !== old.created_at || run.into !== old.into || !isDeepStrictEqual(run.caller, old.caller) ||
        run.state === 'joined' || old.state === 'joined' || !index.jobOfRun.has(run.id)) return null;
      runs.push(run);
    }
    changed.set(task, { bundle, runs });
  }
  const coordinatorRuns = new Set([...index.turns.values()].flatMap(turn => turn.coordinator));
  for (const { boundary, coordinator } of index.turns.values()) {
    const linked = boundary.asks.flatMap(event => {
      const message = event.message ?? (event.kind === 'dialogue' ? event.id : undefined);
      if (!message) return [];
      const execution = records.coordinatorRun(message)?.execution;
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
    if (turn.boundary.result !== boundary.result || turn.boundary.lastWork !== boundary.lastWork || boundary.asks.some((ask, i) => ask !== turn.boundary.asks[i]))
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
