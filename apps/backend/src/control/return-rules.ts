import { TASK_POLICY, evaluate } from '@alpacawork/contract/task-policy';
import { urgentRecipient } from '@alpacawork/contract/access-boundaries';
/**
 * The return rules: who a Task's requester is, when a Request closed and which Requests a seat still waits on. Pure
 * functions over the facts typed here; the return lifecycle, the ball and the wake rules read them.
 */
import { createHash } from 'node:crypto';
import { deepFreeze, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { hasRequesterSeat, isSeatContinuation, type RETURN_CLOSURES, type RETURN_NOTICES } from '@alpacawork/contract';
import { DELIVERY_STATE, type DeliveryState, type RequestPurpose } from '@alpacawork/contract/control';
import { carrierOf, isRunEnded, runNumber, type ReadRunRecord } from '@alpacawork/contract/run';
import { isRequestLog, speaksForUser, type TaskKind, type TaskLifecycle, type TaskBaseState, type TaskLog, type TaskState, type TaskActor } from '@alpacawork/raw';

/** Where a return or a question goes: a seat's Task ID, or null for the user. */
export type Seat = string | null;
export type ReturnClosure = (typeof RETURN_CLOSURES)[number];
export type ReturnNotice = (typeof RETURN_NOTICES)[number];
/**
 * A Request as these rules read it. One sent with a loan names that loan; once the loan ended, `returnTaskId` names
 * the lender, which holds the Request from then on (read from the loan's end, not stored with the Request).
 */
export type RequestFacts = { id: string; taskId: string; purpose: RequestPurpose; author: TaskActor; submittedAt: string;
  deliveryState: DeliveryState; loanRequestId?: string; returnTaskId?: string };
/** A Run as these rules read it: the Run that carried a Request, and the Run that called it. */
export type RunFacts = Pick<ReadRunRecord, 'id' | 'task' | 'role' | 'requestId' | 'caller' | 'state' | 'reason' | 'into' |
  'stop_requested' | 'ended_at' | 'attempt' | 'supersededBy'>;
/** One log entry that can close a child Request, pre-parsed for `closureOf`. */
export type Closing = { readonly id: string; readonly at: number; readonly outcome: 'moved' | 'succeeded' | 'stopped' | 'failed' };
/** A Task as these rules read it; `responsible` is whether an active responsible placement holds it now. */
export type TaskFacts = { id: string; kind: TaskKind; parentId: string | null; lifecycle: TaskLifecycle;
  userRequested: boolean; closings: readonly Closing[]; responsible: boolean; baseState?: TaskBaseState };
/** Minimal Task metadata needed to construct `TaskFacts`. */
export type TaskMetaForReturnFacts = Pick<TaskFacts, 'id' | 'kind' | 'parentId' | 'lifecycle' | 'userRequested' | 'baseState'> & {
  readonly log: readonly TaskLog[];
};
/** One read point's facts, indexed once: Runs by ID and by the Request each carried, Tasks by ID. */
export type ReturnFacts = { runs: ReadonlyMap<string, RunFacts>; runOf: ReadonlyMap<string, RunFacts>;
  tasks: ReadonlyMap<string, TaskFacts>; closedRequests: ReadonlySet<string> };
/** How a Request closed: a worker's by the Run whose end closed it, a child's by the log that closed it. */
type Closure = { outcome: ReturnClosure; runId: string | null; causeLogId: string | null };

export function returnFacts(tasks: Iterable<TaskFacts>, runs: Iterable<RunFacts>,
  returns: Iterable<{ requestId: string | null }> = []): ReturnFacts {
  const byId = new Map<string, RunFacts>(), byRequest = new Map<string, RunFacts>();
  for (const run of runs) {
    byId.set(run.id, run);
    const previous = byRequest.get(run.requestId);
    if (!previous || runNumber(previous.id) < runNumber(run.id)) byRequest.set(run.requestId, run);
  }
  return { runs: byId, runOf: byRequest, tasks: new Map([...tasks].map(task => [task.id, task])),
    closedRequests: new Set([...returns].flatMap(row => row.requestId === null ? [] : [row.requestId])) };
}

/**
 * The seat that sent a Request, where its closing return goes: a placement's Request's calling Run's Task. A person's,
 * a main conversation's Request came from the user; review purpose keeps its author's requester seat. A continuation is
 * its seat going on by itself.
 */
export function requesterSeat(request: RequestFacts, facts: ReturnFacts): Seat {
  if (isSeatContinuation(request.purpose)) throw new Error('A continuation has no requester seat');
  if (!hasRequesterSeat(request)) return null;
  if (request.returnTaskId !== undefined) return request.returnTaskId;
  const callerId = facts.runOf.get(request.id)?.caller?.run;
  const caller = callerId === undefined ? undefined : facts.runs.get(callerId);
  if (!caller) throw new Error(`Request ${request.id} has no caller seat`);
  return caller.task;
}

/**
 * A Task's requester, where its urgent notes and failure go: the user for a Task the user asked for, or
 * while a Request from the user to its responsible is open; else the seat of the latest open Request to its
 * responsible; else its parent seat, or the user when no project responsible is available. It only chooses the Request:
 * requesterSeat names the seat for its closing return. Questions choose a separate fixed destination. The Task is read
 * from the same facts its Requests' closures are.
 */
export function requesterOf(taskId: string, requests: readonly RequestFacts[], facts: ReturnFacts): Seat {
  const task = facts.tasks.get(taskId);
  if (!task) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', { task: taskId }, { reason: { kind: 'task_does_not_exist' } });
  const open = requests.filter(request => request.taskId === taskId && facts.runOf.get(request.id)?.role === 'owner' && isOpen(request, facts));
  const sent = open.filter(request => requesterSeat(request, facts) !== null), openHuman = sent.length < open.length;
  const latest = latestOf(sent), latestSeat = latest ? requesterSeat(latest, facts) : null;
  const parent = task.parentId === null ? null : facts.tasks.get(task.parentId);
  if (task.parentId !== null && !parent) throw new Problem(PROBLEM_CODE.parentUnavailable, 'Logical parent cannot be read', { task: task.id }, { reason: { kind: 'logical_parent_cannot_read' } });
  const result = evaluate(TASK_POLICY.requester, { userRequested: task.userRequested, openHuman, latestSeat,
    parentId: task.kind === 'task' && parent && (parent.kind === 'task' || canHandleFailure(parent.id, facts)) ? parent.id : null });
  if (result.seat === undefined) throw new Error('Requester policy omitted its destination');
  return result.seat;
}

export function canHandleFailure(seat: Seat, facts: ReturnFacts): boolean {
  if (seat === null) return true;
  const task = facts.tasks.get(seat);
  return !!task?.responsible && task.lifecycle === 'active' && task.baseState !== 'done' && task.baseState !== 'stopped';
}

/** A borrowed Request while its loan is open: its borrower holds it and may still instruct the Task. */
export const isBorrowed = (request: Pick<RequestFacts, 'loanRequestId' | 'returnTaskId'>) =>
  request.loanRequestId !== undefined && request.returnTaskId === undefined;

/**
 * The latest of Requests, whatever order they are given in: the later accepted, and among those of one instant the
 * greater ID. Every read of Requests sorts by the same pair, so the requester, a failure's seat and a loan agree.
 */
function latestOf<R extends RequestFacts>(requests: readonly R[]): R | undefined {
  let latest: { at: number; request: R } | undefined;
  for (const request of requests) {
    const at = Date.parse(request.submittedAt);
    if (!latest || at > latest.at || at === latest.at && request.id > latest.request.id) latest = { at, request };
  }
  return latest?.request;
}

/** The instructions to a Task's responsible that this record of the Task closed (closureOf), open or returned since. */
export function closedBy<R extends RequestFacts>(taskId: string, logId: string, requests: readonly R[], facts: ReturnFacts): R[] {
  return requests.filter(request => request.taskId === taskId && awaitsClosure(request) &&
    facts.runOf.get(request.id)?.role === 'owner' && closureOf(request, facts)?.causeLogId === logId);
}

/**
 * The records of the instructions to the Task that its record `logId` may have closed, from its history alone: those
 * accepted since the last record before it that closed every Request sent until it was written (one without an earlier
 * cause time). Without `logId`, those no record has closed yet. The history must hold the Task's request records
 * (readTask's, not routingHistory's). closedBy decides which of them did; reading only these keeps a read to the
 * Task's latest work.
 */
function closableRecords(log: readonly TaskLog[], logId?: string): TaskLog[] {
  const records: TaskLog[] = [];
  for (let index = (logId === undefined ? log.length : log.findIndex(entry => entry.id === logId)) - 1; index >= 0; index--) {
    const entry = log[index]!;
    if (logClosure(entry) && entry.causeAt === undefined) break;
    if (isRequestLog(entry.kind)) records.push(entry);
  }
  return records;
}
/** closableRecords' Request IDs: a request record's ID is its Request's. */
export const closableBy = (log: readonly TaskLog[], logId: string): string[] => closableRecords(log, logId).map(entry => entry.id);

/**
 * The only Requests userControlsWork can find the user's besides a user's Task: the user's instructions still open, and
 * those the current failure closed. Readers that do not hold every Request of the Task (the permission check, the
 * routing view) add these, so they judge as the ball does.
 */
export const userWorkRequests = (log: readonly TaskLog[], failureId?: string): string[] =>
  [...new Set([...closableRecords(log), ...failureId === undefined ? [] : closableRecords(log, failureId)]
    .filter(entry => speaksForUser(entry.actor)).map(entry => entry.id))];

/**
 * Who decides on a failure: the ball and the failure notice both ask here. The user for their own work, and when no
 * seat instructs the Task now. Else the seat holding the latest instruction the failure closed: the borrower while its
 * loan is open, the lender after, and still that seat after the Task moves (the seat the Task arrives under is told
 * of the move). Else, or when that seat cannot act, the Task's requester now.
 */
export function failureRequester(taskId: string, cause: TaskLog, requests: readonly RequestFacts[], facts: ReturnFacts): Seat {
  if (userControlsWork(taskId, cause.id, requests, facts)) return null;
  const now = requesterOf(taskId, requests, facts);
  if (now === null || !canHandleFailure(now, facts)) return null;
  const closed = latestOf(closedBy(taskId, cause.id, requests, facts));
  const holder = closed ? requesterSeat(closed, facts) : null;
  return holder !== null && canHandleFailure(holder, facts) ? holder : now;
}

/**
 * The seat an urgent comment or done report wakes: the requester. Both commands ask here, so they refuse alike; the
 * user is asked by a question instead.
 */
export function urgentTarget(taskId: string, requests: readonly RequestFacts[], facts: ReturnFacts): string {
  const requester = requesterOf(taskId, requests, facts);
  if (!urgentRecipient.allows(requester)) throw new Problem(PROBLEM_CODE.urgentToUser, 'Cannot send an urgent notification when the requester is the user; ask a question instead');
  return requester;
}

const CHILD_CLOSURES: Partial<Record<TaskState, Closing['outcome']>> = { done: 'succeeded', stopped: 'stopped', error: 'failed' };
/** Whether and how one record of a Task can close an instruction to its responsible. */
function logClosure(entry: TaskLog): Closing['outcome'] | undefined {
  if (entry.stage?.action === 'hold' || entry.stage?.action === 'unhold') return undefined;
  return entry.kind === 'moved' ? 'moved' : entry.toState === null ? undefined : CHILD_CLOSURES[entry.toState];
}

/** Which new task records can change whether an instruction is open. */
export function mayCloseRequest(entry: TaskLog): boolean {
  return logClosure(entry) !== undefined || entry.kind === 'archived' || entry.kind === 'deleted' ||
    entry.placementEffect === 'released' || entry.stage?.boundary === 'settled_end';
}

const EMPTY_CLOSINGS: readonly Closing[] = deepFreeze([]);
const closingCache = new WeakMap<readonly TaskLog[], readonly Closing[]>();

/** The closing candidates of a Task's log in log order (logClosure); frozen log arrays are memoized by identity. */
export function closingsOf(log: readonly TaskLog[]): readonly Closing[] {
  const frozen = Object.isFrozen(log);
  if (frozen) {
    const cached = closingCache.get(log);
    if (cached) return cached;
  }
  let closings: Closing[] | undefined;
  for (const entry of log) {
    const outcome = logClosure(entry);
    // Most history entries cannot close a Request. Parse timestamps only for closing candidates.
    if (outcome) (closings ??= []).push({ id: entry.id, at: Date.parse(entry.causeAt ?? entry.at), outcome });
  }
  const result = closings ? deepFreeze(closings) : EMPTY_CLOSINGS;
  if (frozen) closingCache.set(log, result);
  return result;
}

/** Build `TaskFacts` from Task metadata, extracting closing candidates through `closingsOf`. */
export function taskFactsOf(meta: TaskMetaForReturnFacts, responsible: boolean): TaskFacts {
  return { id: meta.id, kind: meta.kind, parentId: meta.parentId, lifecycle: meta.lifecycle, userRequested: meta.userRequested,
    closings: closingsOf(meta.log), responsible, baseState: meta.baseState };
}

/**
 * Whether and how a Request closed. A worker's closes when its actual Run (a joined one's `into`) ends. A child's
 * responsible's closes at the first done (a review's approval too), stop, failure or move its Task records since the
 * Request came, or when the Task is no longer active or has no responsible; a question or a review wait closes nothing.
 * Work whose admission scope was invalidated also closes its accepted Request at that Run boundary. An aborted admission
 * is excluded by awaitsClosure; ending accepted work must leave its requester this result, even after an ancestor move.
 */
export function closureOf(request: RequestFacts, facts: ReturnFacts): Closure | null {
  const run = facts.runOf.get(request.id);
  if (!run) return null;
  if (run.role === 'worker') {
    const actual = carrierOf(run, id => facts.runs.get(id));
    const outcome = actual ? workerClosure(actual) : null;
    return actual && outcome ? { outcome, runId: actual.id, causeLogId: null } : null;
  }
  const task = facts.tasks.get(request.taskId);
  if (!task) return { outcome: 'closed', runId: null, causeLogId: null };
  const since = Date.parse(request.submittedAt);
  const cancelled = run.state === 'cancelled' && run.reason === 'scope_invalidated' && run.ended_at !== null;
  for (const entry of task.closings) {
    if (!(entry.at < since)) {
      if (cancelled && Date.parse(run.ended_at!) < entry.at) break;
      return { outcome: entry.outcome, runId: null, causeLogId: entry.id };
    }
  }
  if (cancelled) return { outcome: 'stopped', runId: run.id, causeLogId: null };
  return task.lifecycle !== 'active' || !task.responsible ? { outcome: 'closed', runId: null, causeLogId: null } : null;
}

/** Returning a hold restores the existing failure, while an owner boundary can record a new one. */
export function taskFailure(log: readonly TaskLog[]): TaskLog | undefined {
  return [...log].reverse().find(entry => entry.toState === 'error' &&
    (entry.kind !== 'reported' || entry.fromState !== 'held'));
}

/** A user's Task, an open direct instruction, or an instruction closed by the current failure. */
export function userControlsWork(taskId: string, failureId: string | undefined, requests: readonly RequestFacts[], facts: ReturnFacts): boolean {
  return !!facts.tasks.get(taskId)?.userRequested || requests.some(request => request.taskId === taskId &&
    speaksForUser(request.author) && awaitsClosure(request) && facts.runOf.get(request.id)?.role === 'owner' &&
    (isOpen(request, facts) || failureId !== undefined && closureOf(request, facts)?.causeLogId === failureId));
}

/** A Run that ended its own work; a joined Run ended in the Run it joined. */
export const endedOwnWork = (state: ReadRunRecord['state']): state is 'succeeded' | 'failed' | 'cancelled' =>
  isRunEnded(state) && state !== 'joined';

/** A Run that ended by itself in success: a stop asked of it makes its end a stop, whatever state it reached. */
export const ranToSuccess = (run: Pick<RunFacts, 'state' | 'stop_requested'>) => run.state === 'succeeded' && !run.stop_requested;

/** A worker's Run closes its Request when it ends; one that found its conversation busy waits for a person. */
function workerClosure(run: RunFacts): ReturnClosure | null {
  if (run.state === 'needs_review') return run.reason === 'conversation_busy' ? 'needs_review' : null;
  if (!endedOwnWork(run.state)) return null;
  if (run.state === 'failed') return 'failed';
  return ranToSuccess(run) ? 'succeeded' : 'stopped';
}

/**
 * A Request waits for its closing return unless it is a continuation, was aborted, or waits unconfirmed for a person:
 * the return lifecycle writes a closing return only for one that does.
 */
export const awaitsClosure = (request: Pick<RequestFacts, 'purpose' | 'deliveryState'>) => !isSeatContinuation(request.purpose) &&
  request.deliveryState !== DELIVERY_STATE.aborted && request.deliveryState !== DELIVERY_STATE.recorded_unconfirmed;
// The closing return is permanent. Current availability may close a Request
// before routing runs, but restore or reassignment cannot undo a committed close.
export const isOpen = (request: RequestFacts, facts: ReturnFacts) => awaitsClosure(request) &&
  !facts.closedRequests.has(request.id) && closureOf(request, facts) === null;

/**
 * The Requests a seat sent that have not closed: the only derivation of what a seat waits on, read by the ball, the
 * finish conditions and the wake rules (the requester judges a Task's own Requests by the same `isOpen`). A stored
 * cycle's closing time is never read for it. The Requests come back as the caller passed them.
 */
export function openRequests<R extends RequestFacts>(seat: string, requests: readonly R[], facts: ReturnFacts): R[] {
  return requests.filter(request => isOpen(request, facts) && requesterSeat(request, facts) === seat);
}

/**
 * openRequests of every seat at once: the open Requests by the seat that sent them, each Request judged once, so the
 * seats of one read point are not each judged over every Request.
 */
export function openRequestsBySeat<R extends RequestFacts>(requests: readonly R[],
  facts: ReturnFacts): ReadonlyMap<string, readonly R[]> {
  const bySeat = new Map<string, R[]>();
  for (const request of requests) {
    const seat = isOpen(request, facts) ? requesterSeat(request, facts) : null;
    if (seat === null) continue;
    const sent = bySeat.get(seat);
    if (sent) sent.push(request); else bySeat.set(seat, [request]);
  }
  return bySeat;
}

/** Whether every Request of one wait cycle closed; an aborted Request waits on nothing. */
export function cycleClosed(requests: readonly RequestFacts[], facts: ReturnFacts): boolean {
  return !requests.some(request => request.returnTaskId === undefined && isOpen(request, facts));
}

/** A closing return closes its Request once; a notice reaches each of its destinations once for its cause. */
export const returnIdOf = (key: { requestId: string } | { causeLogId: string; outcome: ReturnNotice; toTaskId: string }): string =>
  'RET' + createHash('sha256').update(JSON.stringify('requestId' in key ? [key.requestId] : [key.causeLogId, key.outcome, key.toTaskId]))
    .digest('hex');

/** Closed Requests whose closing return has not been materialized yet, at this same read point. */
export function arrivingRequests(requests: readonly RequestFacts[], facts: ReturnFacts): RequestFacts[] {
  return requests.filter(request => awaitsClosure(request) && !facts.closedRequests.has(request.id) && closureOf(request, facts) !== null);
}
