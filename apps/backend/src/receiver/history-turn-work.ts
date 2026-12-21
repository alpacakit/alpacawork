import { placedLaunchModel } from '../control/placement-launch-values.js';
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { createHash } from 'node:crypto';
import { historyCursor, historyEventKey, noteSpeaks, requestHeading, RESULT_HEAD_LENGTH, turnTakenLine, type TurnFollow, type TurnHead, type TurnJob, type TurnNote, type TurnOutcome,
  type TurnInterruption, type TurnSeat, type TurnSeatRole, type TurnVerdict, type TurnWork } from '@alpacawork/contract';
import { isRunEnded, isRunMoving, isRunStopped, runReplyAt } from '@alpacawork/contract/run';
import { runUsage, runUsageSource, sumRunUsage, totalTokenCounters, type UsageTotal } from '@alpacawork/contract';
import { runFailureKind } from '@alpacawork/contract/run-failure';
import { runErrorCause } from '../runs/error-cause.js';
import { resultHeadOf } from './workspace-records.js';
import { excerpt, historyRequestLength, reportWords, runReportWords } from './history-turn-words.js';
import type { Decision } from '../control/recorded-verdicts.js';
import type { HistoryTurnRecords, TurnJobRecords, TurnRun } from './history-turn-records.js';
import { sameInstant } from './history-turn-causes.js';
import type { RunTallyCache } from './history-turn-tallies.js';
import type { RunId } from '@alpacawork/contract';
import { settlesResult, type TaskActor, type TaskLog } from '@alpacawork/raw';
import type { StoredRequestFacts } from '@alpacawork/runs';
import type { HistoryEvent } from './task-reads.js';
import type { Boundary } from './history-turn-boundaries.js';

const order: TurnSeatRole[] = ['user', 'coordinator', 'parent', 'owner', 'member', 'child'];
/** `here`: whose line it is, those who only asked from it included; `placements`: whose work it lists. */
type Seat = { row: TurnSeat; placements: Set<string>; here: Set<string>; runs: TurnRun[] };
type Inputs = { work: TurnWork; jobs: Map<string, readonly TurnRun[]>; seats: Map<string, Seat>; facts: ReturnType<typeof turnFacts> };
type Summary = { head: TurnHead; dependencies: ReadonlySet<string>; readiness: ReadonlyMap<RunId, boolean> };

const heading = (event: HistoryEvent) => ({ text: event.title,
  ...(event.note?.title != null && { noteTitle: event.note.title }),
  ...(event.kind === 'answer' && { answer: event.quote || event.answerText || event.summary }),
});
const replyHead = (event: HistoryEvent) => ({ key: historyEventKey(event), cursor: historyCursor(event), heading: heading(event) });

const started = (run: TurnRun) => run.started_at ?? run.created_at;
const sentBack = (verdict: Pick<TurnVerdict, 'code'> | undefined) => verdict?.code === 'fix' || verdict?.code === 'redo';
const by = (kind: Decision['fact']['actor']): TurnVerdict['by'] =>
  kind === 'agent' ? 'asker' : kind;
const elapsed = (from: string, to: string) => Math.max(0, Date.parse(to) - Date.parse(from));
const latest = (a: string, b: string) => Date.parse(a) < Date.parse(b) ? b : a;
export const turnLaunch = (run: TurnRun) => runUsage(runUsageSource(run));
export const sumRuns = (runs: readonly TurnRun[]) => sumRunUsage(runs.map(turnLaunch), null);
export const tokenTotal = (total: Pick<UsageTotal, 'tokens'>) => total.tokens ? totalTokenCounters(total.tokens) : null;
const noLaunchModel = { modelId: null, effort: null };

function recorded(index: HistoryTurnRecords, run: TurnRun | undefined) {
  if (!run || run.state === 'failed' || run.state === 'cancelled') return undefined;
  return index.verdicts.of({ id: run.id, request: run.requestId, supersededBy: run.supersededBy });
}

function verdictOf(decision: Decision, next: TurnFollow | null): TurnVerdict {
  const { taken, fact, answer } = decision;
  return { code: taken.code, cause: taken.cause, aspects: taken.aspects, note: taken.note ?? null, at: fact.at, next,
    by: by(fact.actor), ...(fact.actorTask && { actorTask: fact.actorTask }),
    origin: fact.origin, ...(fact.origin === 'own_done' && { source: fact.source }),
    ...(answer && { question: answer.question }) };
}

function outcome(index: HistoryTurnRecords, job: TurnJobRecords, run: TurnRun | undefined,
  decision: Decision | undefined, since?: string): TurnOutcome {
  const released = placementOf(index, job)?.endedAt;
  const ending = run && runEnding(index, run);
  if (ending?.kind === 'failed') return { end: 'failed', at: run!.ended_at };
  if (run && ending) return { end: 'interrupted', at: endingAt(index, run), interruption: ending };
  if (released && !run) return { end: 'interrupted', at: released, interruption: { kind: 'cancelled' } };
  // Asking for more says nothing of the result: it ends as reported, never as adopted.
  if (decision && settlesResult(decision.taken.code))
    return { end: sentBack(decision.taken) ? 'sentBack' : decision.taken.code === 'dropped' ? 'dropped' : 'adopted', at: decision.entry.at };
  const report = run?.task != null && index.reportOf(run);
  if (report && (!since || sameInstant(report.at, since) >= 0)) return { end: 'reported', at: report.at };
  if (!run || !isRunEnded(run.state)) return { end: 'working', at: run?.started_at ?? job.requests[0]?.submittedAt ?? null };
  return { end: 'reported', at: run.ended_at };
}

/** A request points to the execution that carries its work, even when it was admitted through a join. */
function jobFor(index: HistoryTurnRecords, request: string) {
  const run = index.carrier(request);
  return (run ? index.jobOfRun.get(run) : undefined) ?? index.jobOfRequest.get(request);
}

function continuation(index: HistoryTurnRecords, decision: Decision) {
  if (!decision.answer) {
    const job = jobFor(index, decision.entry.id);
    return job && { job, run: job.run };
  }
  const run = index.receipts?.received(decision.answer);
  const job = run && index.jobOfRun.get(run.id);
  // Read the current Run through its job. The lightweight index can advance without rebuilding the links.
  return job && { job, run: job.run };
}

function after(index: HistoryTurnRecords, decision: Decision, turn: string, dependencies?: Set<string>): TurnFollow | null {
  if (!sentBack(decision.taken)) return null;
  const first = continuation(index, decision);
  if (!first) return null;
  const seen = new Set([decision.entry.id]);
  const follow = ({ job, run }: NonNullable<ReturnType<typeof continuation>>, cause: Decision) => {
    dependencies?.add(job.id);
    const since = cause.entry.at;
    const next = runDecisions(index, run).filter(candidate =>
      !seen.has(candidate.entry.id) && sameInstant(candidate.entry.at, since) >= 0 &&
      (!candidate.answer || sameInstant(candidate.answer.askedAt, since) > 0)).at(-1);
    return { next, outcome: outcome(index, job, run, next, cause.answer ? since : undefined) };
  };
  const initial = follow(first, decision);
  let last = initial;
  while (last.next && last.outcome.end === 'sentBack') {
    const next = last.next;
    seen.add(next.entry.id);
    const work = continuation(index, next);
    if (!work) break;
    last = follow(work, next);
  }
  return { ...initial.outcome, job: first.job.turn === turn ? first.job.id : null, later: first.job.turn !== turn, last: last.outcome };
}

type RunEnding = TurnInterruption | ({ kind: 'failed' } & NonNullable<NonNullable<TurnJob['report']>['failure']>);
type Stopped = Extract<TurnInterruption, { kind: 'stopped' }>;

function stoppingParty(index: HistoryTurnRecords, actor: TaskActor | undefined): Stopped['by'] {
  if (!actor) return null;
  if (actor.kind === 'human') return 'you';
  if (actor.kind === 'main') return 'coordinator';
  if (actor.kind === 'automation') return 'other';
  const placement = index.placements.get(actor.placementId);
  if (!placement) return index.records.placementOwner(actor.placementId) ? 'other' : null;
  if (placement.taskId === index.home) return placement.responsible ? 'self' : 'member';
  if (placement.responsible && placement.taskId === index.parent?.task.id) return 'parent';
  if (placement.responsible && index.records.parent(placement.taskId) === index.home) return 'child';
  return 'other';
}

/** A Task stop applies to work that existed then, except the Run writing the report itself. */
function taskStopOf(index: HistoryTurnRecords, run: TurnRun): TaskLog | undefined {
  let earliest: TaskLog | undefined;
  const time = (log: TaskLog) => log.causeAt ?? log.at;
  for (let task = run.task; task !== null; task = index.records.parent(task)) {
    const source = index.sources.get(task);
    if (!source) break;
    for (const stop of source.taskStops) if (stop.runId !== run.id && sameInstant(time(stop), run.created_at) >= 0 &&
      (!run.ended_at || sameInstant(time(stop), run.ended_at) <= 0) && (!earliest || sameInstant(time(stop), time(earliest)) < 0)) earliest = stop;
  }
  return earliest;
}

/** A placement ending interrupts work still attached to it, including a scope cancellation made when closing it. */
function endedByPlacementAt(index: HistoryTurnRecords, run: TurnRun): string | null {
  const at = run.placementId && index.placements.get(run.placementId)?.endedAt;
  return at && sameInstant(at, started(run)) >= 0 && (!run.ended_at || sameInstant(at, run.ended_at) <= 0) &&
    (!isRunEnded(run.state) || isRunStopped(run) || run.state === 'cancelled' && run.reason === 'scope_invalidated') ? at : null;
}

/** A Run's stop, interruption, or failure as recorded. Successes and work in progress have no such ending. */
function runEnding(index: HistoryTurnRecords, run: TurnRun): RunEnding | null {
  const bundle = run.task ? index.bundles.get(run.task) : undefined;
  const source = run.task ? index.sources.get(run.task) : undefined;
  const placementEnd = run.placementId ? source?.placementEnds.get(run.placementId) : undefined;
  const endedInPlacement = endedByPlacementAt(index, run);
  const stopped = isRunStopped(run);
  if (stopped || endedInPlacement) {
    if (!stopped && !run.started_at) return { kind: 'cancelled' };
    const stop = source?.stops.get(run.id) ?? taskStopOf(index, run);
    // For a handover after the stop, only the last work on the former placement belongs to that handover.
    const replaced = run.role === 'owner' && placementEnd?.action === 'replaced' && (endedInPlacement !== null ||
      sameInstant(placementEnd.log.at, stop?.causeAt ?? stop?.at ?? duration(run)) >= 0 &&
      !bundle?.runs.some(later => later.placementId === run.placementId && later.id !== run.id && later.started_at &&
        sameInstant(later.started_at, duration(run)) >= 0 && sameInstant(later.started_at, placementEnd.log.at) < 0));
    const cause = stop ?? (endedInPlacement !== null || replaced ? placementEnd?.log : undefined);
    return { kind: 'stopped', by: stoppingParty(index, cause?.actor), started: run.started_at !== null, replaced };
  }
  if (run.state === 'needs_review') return { kind: 'needs_review', reason: run.reason };
  if (run.reason === 'conversation_busy') return { kind: 'busy' };
  if (run.state === 'queued' && run.placementId && bundle?.inputs.uncertain.get(run.placementId)?.has(run.id))
    return { kind: 'unconfirmed' };
  if (run.state === 'cancelled') return { kind: 'cancelled' };
  if (run.state !== 'failed') return null;
  if (run.reason === 'timeout' || run.reason === 'launch') return { kind: run.reason };
  const cause = runErrorCause(run.availability, bundle?.runFiles?.get(run.id)?.errorCause)?.cause;
  return cause ? { kind: runFailureKind(cause), cause } : { kind: 'failed', reason: run.reason ?? run.state };
}

const duration = (run: TurnRun) => run.ended_at ?? run.started_at ?? run.created_at;
const endingAt = (index: HistoryTurnRecords, run: TurnRun) => endedByPlacementAt(index, run) ?? duration(run);
const cappedAt = (at: string, to: string | null) => to && sameInstant(at, to) > 0 ? to : at;
/** A child lane can charge only time elapsed before the next turn. */
const childEnd = (index: HistoryTurnRecords, run: TurnRun, to: string | null) => {
  const ended = endedByPlacementAt(index, run);
  return to && !ended && run.state === 'running' && run.started_at && run.pids.agent !== null
    ? to : cappedAt(ended ?? duration(run), to);
};
const emptyUses = () => ({ skills: [], mcp: [] });
function seatKey(role: Lane, task: string | null, run?: TurnRun, profile?: string,
  model = run ? launchModelAndEffort(run.launch) : noLaunchModel) {
  return JSON.stringify(role === 'child' ? [role, task] : [role, task, run?.agent ?? profile ?? null, model.modelId, model.effort]);
}

/** The direct child of `home` that `task` is or is under; null when it is not below `home`. */
function childOf(index: HistoryTurnRecords, home: string, task: string): string | null {
  for (let at = task, up = index.records.parent(at); up; at = up, up = index.records.parent(at)) if (up === home) return at;
  return null;
}
/**
 * Whose line a Task's work stands on: the Task's own owner and members each have theirs, and each direct child is one
 * line, the work of its members and of the Tasks below it counted on it ('inside'): who did that is the child's History.
 */
type Lane = TurnSeatRole | 'inside';
const workerRole = (index: HistoryTurnRecords, home: string, task: string, member: boolean): Lane => {
  if (task === home) return member ? 'member' : 'owner';
  const child = childOf(index, home, task);
  return child === null || child === task && !member ? 'child' : 'inside';
};
const placementOf = (index: HistoryTurnRecords, job: TurnJobRecords) =>
  index.placements.get(job.run?.placementId ?? job.requests[0]?.placementId ?? '');
const laneOf = (index: HistoryTurnRecords, home: string, job: TurnJobRecords, placement: ReturnType<typeof placementOf>, representative?: TurnRun) =>
  workerRole(index, home, job.task, representative?.role === 'worker' || !representative && placement?.responsible === false);
const placementTask = (index: HistoryTurnRecords, request: StoredRequestFacts | undefined) =>
  request?.author.kind === 'placement'
    ? index.placements.get(request.author.placementId)?.taskId ?? index.records.placementOwner(request.author.placementId) : undefined;

function subjectRun(index: HistoryTurnRecords, { fact, answer }: Decision) {
  const request = fact.subjectRequest;
  const id = fact.subjectRun ?? answer?.run ?? (request ? index.returned.get(request) ?? index.carrier(request) : undefined);
  return id ? index.jobOfRun.get(id) : undefined;
}

/**
 * Who asked for a job: the Run that sent its request. A Run that went on with the work (woken by an answer, say) was
 * called by the seat's own earlier Run, so only work without a request is told by its first Run's caller.
 */
function jobCaller(index: HistoryTurnRecords, request: StoredRequestFacts) {
  const id = index.sender(request.id), caller = id ? index.jobOfRun.get(id) : undefined;
  return { job: caller, run: caller?.run };
}

const inOrder = (a: Decision, b: Decision) => sameInstant(a.entry.at, b.entry.at);
function runDecisions(index: HistoryTurnRecords, run: TurnRun | undefined, includeAnswers = true): Decision[] {
  const ordinary = recorded(index, run);
  const answers = run && includeAnswers ? index.verdicts.answers.get(run.id) ?? [] : [];
  return ordinary ? [...answers, ordinary].sort(inOrder) : answers;
}

type IndexedTurn = NonNullable<ReturnType<HistoryTurnRecords['turns']['get']>>;
export function turnHeadLabels(index: HistoryTurnRecords, boundary: Boundary) {
  const { order, from, start, asks: [ask], result, waiting, key } = boundary;
  const work = index.turns.get(key);
  const live = !!work && (work.coordinator.some(run => isLiveTurnJobRun(index, run)) ||
    work.jobs.some(({ run }) => run && isLiveTurnJobRun(index, run)));
  return { number: order + 1, from, live, ...(start && { start }), ...(ask && { ask: heading(ask) }),
    ...(result && { result: replyHead(result) }), ...(waiting && waiting !== result && { waiting: replyHead(waiting) }) };
}

function ownDecisions(index: HistoryTurnRecords, { boundary: { result }, answers }: IndexedTurn) {
  if (!result || result.kind === 'question') return [...answers].sort(inOrder);
  const job = result.runId ? index.jobOfRun.get(result.runId) : undefined;
  const ordinary = recorded(index, job?.run) ?? index.verdicts.onReport.get(result.id);
  return ordinary ? [...answers, ordinary].sort(inOrder) : [...answers].sort(inOrder);
}
/** What of a Run a turn's work reads and a later record of it can change; the rest is fixed with its ID. */
const marks = new WeakMap<TurnRun, string>();
export function runMark(run: TurnRun) {
  let mark = marks.get(run);
  if (mark === undefined) {
    const tokens = run.usage?.run;
    mark = [run.id, run.state, run.reason, run.supersededBy, run.started_at, run.ended_at, run.pids.agent !== null,
      tokens ? `${tokens.input}:${tokens.output}:${tokens.cacheRead}:${tokens.cacheWrite}` : '', JSON.stringify(run.newConversation ?? null), JSON.stringify(run.compactions ?? []), resultHeadOf(run.task === null ? undefined : run) ?? ''].join('\u0001');
    marks.set(run, mark);
  }
  return mark;
}

/** The turn's work, what somebody ran first: a request nobody ran (another's Run took it in, or it still waits) stands on a line already there. */
const ranFirst = (jobs: readonly TurnJobRecords[]) => [...jobs].sort((a, b) => Number(!a.run) - Number(!b.run));
/** As ranFirst, the work inside a child last: it is counted on its child's line, which the child's own work names. */
const linesFirst = (index: HistoryTurnRecords, home: string, jobs: readonly TurnJobRecords[]) => {
  const inside = (job: TurnJobRecords) => Number(laneOf(index, home, job, placementOf(index, job), job.run) === 'inside');
  return ranFirst(jobs).sort((a, b) => inside(a) - inside(b));
};
/** Whose line a record of a reason is on: the Run that wrote it, else the placement it changed. */
const noteWriter = (index: HistoryTurnRecords, log: TaskLog) =>
  log.kind !== 'responsible_changed' && log.runId ? index.jobOfRun.get(log.runId) : undefined;
const noteLane = (index: HistoryTurnRecords, home: string, { task, log }: { task: string; log: TaskLog }) => {
  const acting = noteWriter(index, log)?.run;
  return acting ? workerRole(index, home, acting.task, acting.role === 'worker') : workerRole(index, home, task, log.placementEffect === 'member');
};
const noteOf = ({ action, log: { reason } }: IndexedTurn['notes'][number]) =>
  action !== null || !!reason && (!!reason.trigger && noteSpeaks({ kind: 'trigger', code: reason.trigger.code, note: reason.trigger.note ?? null }) ||
    !!reason.placed && noteSpeaks({ kind: 'placed', code: reason.placed.code, note: reason.placed.note ?? null }));

/** The facts shared by the compact analysis index and the expanded History rows. */
export function turnFacts(index: HistoryTurnRecords, id: string, turn: IndexedTurn) {
  const { boundary } = turn;
  let last = boundary.result?.at ?? boundary.from;
  const mark = (at: string) => { last = latest(last, at); };
  const reasons = new Set<TurnHead['reasons'][number]>();
  const addVerdict = ({ taken }: Decision) => {
    if (taken.cause) reasons.add(`decision:${taken.cause}`);
  };
  const runs = turn.jobs.flatMap(job => job.run ? [job.run] : []);
  for (const ask of boundary.asks) mark(ask.at);
  for (const run of turn.coordinator) {
    mark(duration(run));
    for (const change of run.compactions ?? []) mark(change.at);
  }
  for (const job of turn.jobs) {
    const placement = placementOf(index, job), { run } = job;
    if (!run && !placement) continue;
    const role = laneOf(index, id, job, placement, run);
    // Work inside a child takes the turn's time, and nothing of its own: what was decided in it is the child's History.
    if (role === 'inside') {
      if (run && (!turn.to || sameInstant(started(run), turn.to) < 0)) {
        mark(childEnd(index, run, turn.to));
      }
      continue;
    }
    for (const request of job.requests) if (request.reason?.placed) reasons.add(`placed:${request.reason.placed.code}`);
    if (!run && role === 'owner') continue;
    const markJob = (at: string) => mark(role === 'child' ? cappedAt(at, turn.to) : at);
    for (const request of job.requests) markJob(request.submittedAt);
    if (run) {
      markJob(role === 'child' ? childEnd(index, run, turn.to) : endingAt(index, run));
      for (const change of index.sources.get(run.task)?.changes.get(run.id) ?? []) markJob(change.at);
      runDecisions(index, run, false).forEach(addVerdict);
      if (role === 'child') index.verdicts.answers.get(run.id)?.forEach(addVerdict);
    }
    const log = role !== 'owner' && run && index.reportOf(run);
    if (log) markJob(log.at);
  }
  for (const note of turn.notes) {
    const { log } = note;
    if (noteLane(index, id, note) === 'inside') continue;
    if (log.reason?.trigger) reasons.add(`trigger:${log.reason.trigger.code}`);
    if (log.reason?.placed) reasons.add(`placed:${log.reason.placed.code}`);
    if (noteOf(note)) mark(log.at);
  }
  const decisions = ownDecisions(index, turn);
  decisions.forEach(addVerdict);
  return { ms: elapsed(boundary.from, last), toResult: boundary.result !== null && elapsed(boundary.result.at, last) === 0,
    runs, tokens: tokenTotal(sumRuns(runs)), decisions, reasons: [...reasons].sort() };
}

/** The work's lane follows the successful attempt, but the request's label still names the accepting Run. */
function initialAgent(index: HistoryTurnRecords, role: Lane, request: StoredRequestFacts, run?: TurnRun) {
  if (role !== 'member') return undefined;
  const accepted = index.recipient(request);
  return accepted && accepted.id !== run?.id ? { agent: accepted.agent, ...launchModelAndEffort(accepted.launch) } : undefined;
}

/** Heads reserve the work rows and version their sources, without extracting text or reading tallies. */
export function turnSummary(index: HistoryTurnRecords, id: string, key: string, generation: string): Summary | undefined {
  const turn = index.turns.get(key);
  if (!turn) return undefined;
  const { boundary } = turn, dependencies = new Set<string>(), versionInputs: unknown[] = [];
  const readiness = new Map<RunId, boolean>();
  const seats = new Map<string, { role: TurnSeatRole; task: string; placements: Set<string> }>();
  const mark = (value: unknown) => versionInputs.push(value);
  const addSeat = (role: Lane, task: string, run?: TurnRun, placement = run && run.task !== null ? run.placementId : undefined, profile?: string): void => {
    if (role === 'inside') { const child = childOf(index, id, task)!; if (!seated('child', child).length) addSeat('child', child); return; }
    const key = seatKey(role, task, run, profile);
    if (!seats.has(key)) {
      seats.set(key, { role, task, placements: new Set() });
      mark(index.bundles.get(task)?.task.meta.title ?? null);
    }
    if (placement) seats.get(key)!.placements.add(placement);
  };
  const seated = (role: Lane, task: string) => [...seats.values()].filter(seat => seat.role === role && seat.task === task);
  const observe = (run: TurnRun) => {
    mark(runMark(run));
    if (!isLiveTurnJobRun(index, run) && run.pids.agent !== null) {
      const ready = index.records.tallyReady?.(run.id) ?? false;
      readiness.set(run.id, ready);
      mark(ready);
    }
  };
  const decide = (decision: Decision) => mark(verdictOf(decision, after(index, decision, key, dependencies)));
  // A server started again may have read more of what a Run used than one that held the same records.
  mark([generation, boundary.order, boundary.from, turn.to, boundary.result?.at, boundary.result?.runId, boundary.asks.map(event => [
    event.id, event.at, event.author?.kind, event.author?.kind === 'parent' ? index.records.summary(event.author.taskId)?.title ?? null : null,
  ])]);
  for (const run of turn.coordinator) observe(run);
  for (const job of linesFirst(index, id, turn.jobs)) {
    dependencies.add(job.id);
    const request = job.requests[0], { run } = job;
    const placement = placementOf(index, job);
    if (!run && !placement) continue;
    const role = laneOf(index, id, job, placement, run);
    const placed = request?.reason?.placed;
    if (!run && role === 'owner') {
      if (request && placed) {
        mark([request.id, placed]);
        if (noteSpeaks({ kind: 'placed', code: placed.code, note: placed.note ?? null }) && !seated(role, job.task).length) addSeat(role, job.task, undefined, placement?.id, placement?.profileKey);
      }
      continue;
    }
    if (run || !seated(role, job.task).some(seat => seat.placements.has(placement!.id))) addSeat(role, job.task, run, placement?.id, placement?.profileKey);
    mark([placement?.profileKey ?? null, placement?.endedAt ?? null]);
    if (run) {
      observe(run);
      runDecisions(index, run, false).forEach(decide);
      if (role !== 'owner') index.verdicts.answers.get(run.id)?.forEach(decide);
      const conversation = index.sources.get(run.task)?.changes.get(run.id);
      if (conversation?.length) mark(conversation);
    }
    const reported = run ? index.reportOf(run) : undefined;
    mark([reported ? [reported.at, reported.title, !!reported.description] : null, run && runEnding(index, run)]);
    const inherited = !job.requests.length && run ? index.requestFor(run.id) : undefined;
    for (const request of inherited ? [inherited] : job.requests) {
      const judgment = index.verdicts.bySource.get(request.id);
      mark([request.id, request.submittedAt, request.reason, index.answeredQuestion(request), judgment?.fact, initialAgent(index, role, request, run)]);
      const subject = judgment && sentBack(judgment.taken) ? subjectRun(index, judgment) : undefined;
      if (subject) {
        dependencies.add(subject.id);
        if (subject.run) mark(index.reportOf(subject.run)?.at ?? subject.run.ended_at);
      }
      // Who asked for work inside a child is no line of this turn's, as the expanded work has none for them either.
      if (role === 'owner' || role === 'inside') continue;
      const caller = jobCaller(index, request);
      if (caller.job) dependencies.add(caller.job.id);
      if (caller.run) {
        addSeat(workerRole(index, id, caller.run.task, caller.run.role === 'worker'), caller.run.task, caller.run);
        mark([caller.run.id, caller.run.agent, launchModelAndEffort(caller.run.launch)]);
      } else {
        const parent = placementTask(index, request);
        const role = parent && workerRole(index, id, parent, false);
        if (parent && role && index.bundles.has(parent)) { if (!seated(role, parent).length) addSeat(role, parent); }
        else if (parent) mark(index.records.summary(parent)?.title ?? null);
      }
    }
  }
  for (const task of turn.questionTasks) addSeat('child', task);
  for (const note of turn.notes) {
    const { task, log } = note;
    if (noteLane(index, id, note) === 'inside') continue;
    const actingJob = noteWriter(index, log);
    const acting = actingJob?.run;
    const role = workerRole(index, id, task, log.placementEffect === 'member');
    if (actingJob) dependencies.add(actingJob.id);
    // A reason that says nothing of its own adds no line for somebody who did nothing here.
    if (noteOf(note)) {
      if (acting) addSeat(workerRole(index, id, acting.task, acting.role === 'worker'), acting.task, acting);
      else if (!seated(role, task).length) addSeat(role, task);
    }
    mark([log.id, log.at, log.reason, log.launchAdapter, log.launchValues, log.placementEffect, log.placementId, note.action]);
  }
  const resultJob = boundary.result?.runId && index.jobOfRun.get(boundary.result.runId);
  if (resultJob) dependencies.add(resultJob.id);
  const facts = turnFacts(index, id, turn);
  facts.decisions.forEach(decide);
  const takenLine = turnTakenLine(facts.decisions.map(decision => decision.taken));
  const version = createHash('sha256').update(JSON.stringify(versionInputs)).digest('base64url');
  const head: TurnHead = { ...turnHeadLabels(index, boundary), to: turn.to, seats: seats.size, tokens: facts.tokens, version, reasons: facts.reasons,
    ...(takenLine && { takenLine }),
  };
  return { head, dependencies, readiness };
}

/** Expand the rows of one requested turn, using the sources its head already versioned. */
export function turnInputs(index: HistoryTurnRecords, id: string, key: string, version: string): Inputs | undefined {
  const turn = index.turns.get(key);
  if (!turn) return undefined;
  const seats = new Map<string, Seat>(), jobs: TurnJob[] = [], jobRuns = new Map<string, readonly TurnRun[]>();
  const notes: TurnNote[] = [], working: TurnWork['working'] = [];
  const recordWorking = (lane: Seat, run: TurnRun) => {
    if (!run.started_at || run.pids.agent === null) return;
    const placement = lane.row.role === 'owner' || lane.row.role === 'member' ? run.placementId : undefined;
    const request = run.task !== null ? index.requestFor(run.id)?.id : undefined;
    working.push({ seat: lane.row.key, ...(placement && { placement }), run: run.id, ...(request && { request }),
      from: run.started_at, to: endedByPlacementAt(index, run) ?? run.ended_at });
  };
  const { boundary } = turn;
  const facts = turnFacts(index, id, turn);
  const bodies = index.records.requestBodies(turn.jobs.flatMap(job => job.requests.map(request => request.id)));
  const titleOf = (task: string) => index.bundles.get(task)?.task.meta.title ?? index.records.summary(task)?.title ?? null;
  const seat = (role: Lane, task: string | null, run?: TurnRun, profile?: string): Seat => {
    if (role === 'inside') { const child = childOf(index, id, task!)!; return laneAt('child', child) ?? seat('child', child); }
    const model = role === 'child' || !run ? noLaunchModel : launchModelAndEffort(run.launch);
    const key = seatKey(role, task, run, profile, model);
    let value = seats.get(key);
    if (!value) {
      value = { row: { key, role, task, title: task ? titleOf(task) : null, agent: role === 'child' ? null : run?.agent ?? profile ?? null,
        ...model, agents: 0, ms: 0, tokens: null, aim: role === 'child' && task ? titleOf(task) : null,
        ...emptyUses(), anew: 0, compacted: 0 }, runs: [], placements: new Set(), here: new Set() };
      seats.set(key, value);
    }
    if (run && run.task !== null) value.here.add(run.placementId);
    return value;
  };
  const roleOf = (task: string, member: boolean) => workerRole(index, id, task, member);
  /** A line the turn already has, of that placement where one is named. */
  const laneAt = (role: Lane, task: string, placement?: string): Seat | undefined =>
    [...seats.values()].find(({ row, placements, here }) => row.role === role && row.task === task && (!placement || placements.has(placement) || here.has(placement)));
  /** Whose Run it was is not recorded (one still waits to start): the line of that Task's owner which the turn already has. */
  const ownerSeat = (task: string) => laneAt(roleOf(task, false), task) ?? seat(roleOf(task, false), task);
  const forRun = (run: TurnRun) => run.task === null ? seat('coordinator', null, run) : seat(roleOf(run.task, run.role === 'worker'), run.task, run);
  const coordinator = () => turn.coordinator[0] ? forRun(turn.coordinator[0]) : seat('coordinator', null);
  const bareAsker = (kind: string | undefined, parent?: string) => kind === 'human' ? seat('user', null)
    : kind === 'main' ? coordinator() : kind === 'parent' ? seat('parent', parent ?? null) : undefined;
  for (const event of boundary.asks) {
    bareAsker(event.author?.kind, event.author?.kind === 'parent' ? event.author.taskId : undefined);
    if (event.kind === 'dialogue') coordinator();
  }
  for (const run of turn.coordinator) {
    const lane = forRun(run);
    lane.runs.push(run);
    lane.placements.add(run.conversationId);
    recordWorking(lane, run);
    const changes = [
      ...(run.newConversation && run.started_at ? [{ at: run.started_at, change: { change: 'new' as const, ...run.newConversation } }] : []),
      ...(run.compactions ?? []).map(({ at, ...fill }) => ({ at, change: { change: 'compacted' as const, ...fill } })),
    ];
    for (const [i, change] of changes.entries()) {
      if (change.change.change === 'new') lane.row.anew++; else lane.row.compacted++;
      notes.push({ kind: 'conversation', id: `${run.id}:conversation:${i}`, seat: lane.row.key, run: run.id, ...change });
    }
    // The coordinator's usage belongs to its execution, even when it sent several instructions.
    if (run.pids.agent !== null) {
      jobs.push({ id: run.id, at: started(run), seat: lane.row.key, asker: null, request: null, requests: [], report: null, ending: null, verdicts: [], runs: [run.id],
        ...emptyUses(), conversation: [], placed: null });
      jobRuns.set(run.id, [run]);
    }
  }
  function usageJob(seat: string, run: TurnRun) {
    if (run.pids.agent === null) return;
    const id = `${run.id}:usage`;
    jobs.push({ id, at: started(run), seat, placement: run.placementId ?? undefined, asker: null, request: null, requests: [], report: null, ending: null, verdicts: [], runs: [run.id],
      ...emptyUses(), conversation: [], placed: null });
    jobRuns.set(id, [run]);
  }
  for (const job of linesFirst(index, id, turn.jobs)) {
    const request = job.requests[0], { run } = job;
    const placement = placementOf(index, job);
    const role = laneOf(index, id, job, placement, run);
    if (!run && role === 'owner' && placement && request?.reason?.placed) {
      const placed = request.reason.placed, value = { kind: 'placed' as const, code: placed.code, note: placed.note ?? null };
      const held = laneAt(role, job.task) ?? (noteSpeaks(value) ? seat(role, job.task, undefined, placement.profileKey) : undefined);
      if (held) notes.push({ ...value, id: `${request.id}:placed`, at: request.submittedAt, seat: held.row.key, modelId: held.row.modelId, effort: held.row.effort });
    }
    if (!run && (!placement || role === 'owner')) continue;
    const lane = (run ? undefined : laneAt(role, job.task, request?.placementId)) ?? seat(role, job.task, run, placement?.profileKey);
    if (role === 'inside') {
      // Counted on its child's line, which is drawn while it runs; no request, report or verdict of it is listed.
      if (run) {
        lane.runs.push(run);
        lane.placements.add(run.placementId);
        recordWorking(lane, run);
      }
      continue;
    }
    const own = job.task === id && role === 'owner';
    const ending = run && runEnding(index, run);
    if (request) lane.placements.add(request.placementId);
    const conversation: TurnJob['conversation'] = [];
    if (run) {
      lane.runs.push(run);
      lane.placements.add(run.placementId);
      for (const { run: _run, at, ...change } of index.sources.get(run.task)?.changes.get(run.id) ?? []) {
        if (change.change === 'new') lane.row.anew++; else lane.row.compacted++;
        if (own) notes.push({ kind: 'conversation', id: `${run.id}:conversation:${at}`, at, seat: lane.row.key, run: run.id, placement: run.placementId, change });
        else conversation.push({ at, change });
      }
      // Every seat's line is drawn while one of its Runs works, whichever request that Run was on.
      recordWorking(lane, run);
    }
    const placed = request?.reason?.placed;
    const placedValue = placed ? { code: placed.code, note: placed.note ?? null } : null;
    if (own) {
      if (placedValue && request) notes.push({ kind: 'placed', id: `${request.id}:placed`, at: request.submittedAt, seat: lane.row.key,
        ...placedValue, modelId: lane.row.modelId, effort: lane.row.effort });
      // The task's own reply and request are already present as History events.
      if (!ending) {
        if (run) usageJob(lane.row.key, run);
        continue;
      }
    }
    const askerOf = (instruction: StoredRequestFacts) => {
      const author = instruction.author, { run: caller } = jobCaller(index, instruction), parent = placementTask(index, instruction);
      const asker = author.kind === 'placement' ? caller ? forRun(caller)
        : parent && index.bundles.has(parent) ? ownerSeat(parent) : seat('parent', parent ?? null) : bareAsker(author.kind);
      const placement = author.kind === 'placement' ? author.placementId : undefined;
      return { asker: asker?.row.key ?? null, ...(placement && { askerPlacement: placement }), ...(caller && { askerRun: caller.id }) };
    };
    const inherited = !own && !job.requests.length && run ? index.requestFor(run.id) : undefined;
    const requests = own ? [] : job.requests.map((instruction): NonNullable<TurnJob['request']> => {
      const judgment = index.verdicts.bySource.get(instruction.id);
      const subject = judgment && sentBack(judgment.taken) ? subjectRun(index, judgment) : undefined;
      const earlier = subject?.run;
      const raw = requestHeading(bodies.get(instruction.id)!);
      const accepted = initialAgent(index, role, instruction, run);
      return { id: instruction.id, at: instruction.submittedAt, ...excerpt(raw.words, historyRequestLength, raw.more),
        ...askerOf(instruction), answers: index.answeredQuestion(instruction), ...(accepted && { initialAgent: accepted }),
        again: sentBack(judgment?.taken) ? { at: earlier ? index.reportOf(earlier)?.at ?? earlier.ended_at : null,
          ...(subject && { job: subject.id }) } : null };
    });
    const log = run ? index.reportOf(run) : undefined;
    const logReport = role === 'child';
    const failure = ending?.kind === 'failed' ? { reason: ending.reason } : null;
    const receivedAt = log?.at ?? (!logReport && run ? runReplyAt(run.state, run.ended_at) ?? undefined : undefined);
    const hasReply = run && (failure || receivedAt);
    const decisions = own ? [] : runDecisions(index, run);
    if (run && !requests.length && !hasReply && !ending && !conversation.length && !decisions.length) {
      usageJob(lane.row.key, run);
      continue;
    }
    const holder = run?.placementId ?? request?.placementId;
    const { asker, askerPlacement } = inherited ? askerOf(inherited) : requests[0] ?? { asker: null };
    const report = hasReply ? { run: run.id, at: failure ? duration(run) : receivedAt!, failure, ...(receivedAt && { receivedAt }),
      ...(logReport ? reportWords(log?.title ?? '', log?.title?.length === RESULT_HEAD_LENGTH || !!log?.description)
        : runReportWords(resultHeadOf(run))) } : null;
    const ended = run && ending && ending.kind !== 'failed' ? { run: run.id, at: endingAt(index, run), outcome: ending } : null;
    jobs.push({ id: job.id, ...(run && !requests.length && !report && !ended && { at: started(run) }),
      seat: lane.row.key, asker, ...(askerPlacement && { askerPlacement }), ...(holder && { placement: holder }),
      request: requests[0] ?? null, requests, report, ending: ended,
      verdicts: [...decisions].sort(inOrder).map(decision => verdictOf(decision, after(index, decision, key))), runs: run ? [run.id] : [], ...emptyUses(), conversation, placed: placedValue,
    });
    if (run) jobRuns.set(job.id, [run]);
  }
  for (const task of turn.questionTasks) seat('child', task);
  for (const note of turn.notes) {
    const { task, log, action } = note;
    if (noteLane(index, id, note) === 'inside') continue;
    const acting = noteWriter(index, log)?.run;
    const member = log.placementEffect === 'member';
    const held = acting ? seats.get(seatKey(roleOf(acting.task, acting.role === 'worker'), acting.task, acting)) : laneAt(roleOf(task, member), task);
    const says = noteOf(note);
    if (!held && !says) continue;
    const lane = held ?? (acting ? forRun(acting) : seat(roleOf(task, member), task));
    if (log.reason?.trigger) {
      const { code, fields, note } = log.reason.trigger;
      notes.push({ kind: 'trigger', id: log.id, at: log.at, seat: lane.row.key, code, fields, note: note ?? null });
    }
    if (action && log.placementId) {
      const placed = log.reason?.placed;
      notes.push({ kind: 'responsible', id: log.id, at: log.at, seat: lane.row.key, action, placement: log.placementId,
        placed: placed ? { code: placed.code, note: placed.note ?? null } : null });
    } else if (log.reason?.placed) {
      const { code, note } = log.reason.placed;
      notes.push({ kind: 'placed', id: log.id, at: log.at, seat: lane.row.key, code, note: note ?? null,
        ...placedLaunchModel(log) });
    }
  }
  for (const value of seats.values()) {
    const sum = sumRuns(value.runs);
    value.row.agents = value.placements.size;
    value.row.ms = value.row.role === 'child' && turn.to
      ? value.runs.reduce((ms, run) => {
        const usage = turnLaunch(run);
        return usage ? ms + Math.max(0, Date.parse(childEnd(index, run, turn.to)) - usage.started) : ms;
      }, 0)
      : sum.runMs;
    value.row.tokens = tokenTotal(sum);
  }
  const seatRows = [...seats.values()].map(value => value.row).sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.key.localeCompare(b.key));
  const payload = { ms: facts.ms, toResult: facts.toResult,
    tokens: facts.tokens, seats: seatRows, jobs: jobs.sort((a, b) =>
      (a.report?.at ?? a.ending?.at ?? a.request?.at ?? a.at ?? '').localeCompare(b.report?.at ?? b.ending?.at ?? b.request?.at ?? b.at ?? '')),
    notes: notes.sort((a, b) => a.at.localeCompare(b.at)), working: working.sort((a, b) => a.from.localeCompare(b.from)), verdicts: facts.decisions.map(decision => verdictOf(decision, after(index, decision, key))) };
  return { work: { ...payload, version }, jobs: jobRuns, seats, facts };
}

/** Whether a Run in a turn's jobs is actively working and not ended by its placement. */
export function isWorkingTurnJobRun(index: HistoryTurnRecords, run: TurnRun): boolean {
  return !!run.started_at && !run.ended_at && isRunMoving(run.state) && !endedByPlacementAt(index, run);
}

/** Whether a Run in a turn's jobs has not ended and is not ended by its placement. */
export function isLiveTurnJobRun(index: HistoryTurnRecords, run: TurnRun): boolean {
  return !isRunEnded(run.state) && !endedByPlacementAt(index, run);
}

/** A job that says only what its Run used: nothing was asked, came back, ended, was judged, or changed its conversation. */
const usageOnly = (job: TurnWork['jobs'][number]) =>
  !job.requests.length && !job.report && !job.ending && !job.verdicts.length && !job.conversation.length;

/** Synchronous turn work for the live working card, without async skill/MCP tally reads or usage-only jobs. */
export function liveTurnWork(index: HistoryTurnRecords, id: string, key: string, version: string): TurnWork | undefined {
  const inputs = turnInputs(index, id, key, version);
  if (!inputs) return undefined;
  return { ...inputs.work, jobs: inputs.work.jobs.filter(job => !usageOnly(job)) };
}

export async function readTurnUses(inputs: Inputs, cache: RunTallyCache, records: HistoryTurnRecords['records'], screen: boolean) {
  const runs = [...inputs.seats.values()].flatMap(seat => seat.runs);
  const uses = await cache.read(runs, records);
  return {
    seat: (key: string) => cache.combine(inputs.seats.get(key)!.runs, uses, screen),
    job: (id: string) => cache.combine(inputs.jobs.get(id) ?? [], uses, screen),
  };
}

export async function readTurnWork(inputs: Inputs, cache: RunTallyCache, records: HistoryTurnRecords['records']): Promise<TurnWork> {
  const uses = await readTurnUses(inputs, cache, records, true);
  const names = ({ skills, mcp }: ReturnType<typeof uses.seat>) => ({ skills: skills.map(skill => skill.name), mcp });
  return { ...inputs.work,
    seats: inputs.work.seats.map(row => ({ ...row, ...names(uses.seat(row.key)) })),
    jobs: inputs.work.jobs.flatMap(job => {
      const usage = names(uses.job(job.id));
      return usageOnly(job) && !usage.skills.length && !usage.mcp.length ? [] : [{ ...job, ...usage }];
    }),
  };
}
