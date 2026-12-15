/**
 * Whose turn a Task waits on (`waitingFor`): derived here and nowhere else from one read point's facts,
 * reusing TASK_POLICY.ball, TASK_POLICY.runEnd, and the single owner-run boundary rules.
 */
import type { DatabaseSync } from 'node:sqlite';
import { DELIVERY_STATE } from '@alpacawork/contract/control';
import type { ControlTask } from '@alpacawork/raw';
import { isRunEnded, type ReadRunRecord, type RunRecord } from '@alpacawork/contract/run';
import { TASK_POLICY, evaluate } from '@alpacawork/contract/task-policy';
import { RunStore, type ReadRunSnapshot, type StoredPlacement } from '@alpacawork/runs';
import { readAgentsSettings } from '../agents-settings.js';
import { ballFactsOf, type BallSource } from './ball.js';
import { questionSnapshot } from './question-rules.js';
import { ReturnLifecycle } from './return-lifecycle.js';
import { arrivingRequests, endedOwnWork, requesterSeat } from './return-rules.js';
import { BOUNDARY_LOG, boundarySettled, logFacts } from './task-reports.js';
import { TaskRepository } from './task-store.js';
import { ownerRunEndBoundary } from './task-transition.js';
import { ownerHead, rowsByTask, seatFactsOf, seatSettings, seatSourceOf } from './wake.js';

export type WaitingFor = 'ai' | 'answer' | 'review' | null;

export type BallCode =
  | 'none'
  | 'review'
  | 'gate'
  | 'question'
  | 'failed_user'
  | 'parent_question'
  | 'failed_parent'
  | 'child'
  | 'owner';

export type WaitingForFacts = {
  ownerRunning: boolean;
  held: boolean;
  ownerQueued: boolean;
  ball: BallCode;
  hasPendingReturn: boolean;
  ownerEndPendingError: boolean;
};

type WaitingForRule = readonly [string, (facts: WaitingForFacts) => boolean, WaitingFor];

/** The 13-row priority table from the SDK specification, evaluated top-down as one rule. */
export const WAITING_FOR_RULES: readonly WaitingForRule[] = [
  ['WF01', f => f.ownerRunning, 'ai'],
  ['WF02', f => f.held, null],
  ['WF03', f => f.ownerQueued, 'ai'],
  ['WF04', f => f.ball === 'none', null],
  ['WF05', f => f.ball === 'review', 'review'],
  ['WF06', f => f.ball === 'gate', null],
  ['WF07', f => f.ball === 'question', 'answer'],
  ['WF08', f => f.ball === 'failed_user' || f.ball === 'failed_parent', null],
  ['WF09', f => f.ball === 'parent_question', 'ai'],
  ['WF10', f => f.ball === 'child', 'ai'],
  ['WF11', f => f.ball === 'owner' && f.hasPendingReturn, 'ai'],
  ['WF12', f => f.ball === 'owner' && f.ownerEndPendingError, 'ai'],
  ['WF13', () => true, null],
];

export function waitingForFromFacts(facts: WaitingForFacts): WaitingFor {
  for (const [, matches, result] of WAITING_FOR_RULES) {
    if (matches(facts)) return result;
  }
  return null;
}

export interface WaitingForSource extends BallSource {
  /** Active (non-superseded, non-aborted) owner Runs of the Task. */
  ownerRuns(taskId: string): readonly ReadRunRecord[];
  /** Whether the Task's latest owner Run ended in a failing boundary not yet settled on the Task log. */
  ownerEndPendingError(taskId: string): boolean;
  /** The Task's latest owner Run (responsible placement's head, or the Task's latest owner Run if released). */
  latestOwnerRun(taskId: string): ReadRunRecord | null;
}

export function waitingForOf(source: WaitingForSource, taskId: string): WaitingFor {
  const task = source.task(taskId);
  if (!task) return null;
  const ownerRuns = source.ownerRuns(taskId);
  const ownerRunning = ownerRuns.some(run => run.state === 'running');
  const held = task.meta.hold;
  const ownerQueued = ownerRuns.some(run => run.state === 'queued');
  if (ownerRunning || held || ownerQueued) {
    return waitingForFromFacts({
      ownerRunning, held, ownerQueued,
      ball: 'owner', hasPendingReturn: false, ownerEndPendingError: false,
    });
  }
  const ball = evaluate(TASK_POLICY.ball, ballFactsOf(source, taskId)).code as BallCode;
  let hasPendingReturn = false;
  let ownerEndPendingError = false;
  if (ball === 'owner') {
    const seat = seatFactsOf(source, taskId);
    hasPendingReturn = seat.pending.length > 0 ||
      arrivingRequests(source.requests, source.facts).some(request => requesterSeat(request, source.facts) === taskId);
    if (!hasPendingReturn) ownerEndPendingError = source.ownerEndPendingError(taskId);
  }
  return waitingForFromFacts({
    ownerRunning, held, ownerQueued, ball, hasPendingReturn, ownerEndPendingError,
  });
}

export type TaskReadPoint = {
  source: WaitingForSource;
  snapshot: ReadRunSnapshot;
  tasksById: ReadonlyMap<string, ControlTask>;
  responsibleByTask: ReadonlyMap<string, StoredPlacement>;
};

/**
 * Assemble one read point for `waitingFor` and owner-run reads over a single SQLite connection.
 * Reads only the related Tasks and Run snapshot once; owner-end boundary facts are evaluated lazily
 * only when row 12 is actually reached.
 */
export function readWaitingForPoint(
  root: string,
  db: DatabaseSync,
  taskIds: readonly string[],
): TaskReadPoint {
  const repo = new TaskRepository(root, db);
  const relatedIds = taskIds.length ? repo.relatedIds(taskIds) : [];
  const taskSnapshot = relatedIds.length
    ? repo.snapshot(undefined, relatedIds)
    : { root, tasks: [], fields: { catalog: [], schemas: new Map() } };
  const tasks = taskSnapshot.tasks;
  const tasksById = new Map(tasks.map(task => [task.id, task]));
  const store = new RunStore(root, { busyTimeoutMs: 10_000 }, true, db);
  try {
    const snapshot = store.snapshot(undefined, relatedIds);
    if (!snapshot.records) throw snapshot.runError;
    const records = snapshot.records;
    const settings = seatSettings(readAgentsSettings(root));
    const seats = seatSourceOf(tasks, snapshot, settings);
    const requestsTo = rowsByTask(seats.requests, request => request.taskId);
    const moving = new Set<string>();
    const working = new Set<string>();
    const aborted = new Set(
      snapshot.requests.filter(request => request.deliveryState === DELIVERY_STATE.aborted).map(request => request.id),
    );
    const ownerRunsByTask = new Map<string, RunRecord[]>();
    const byPlacement = new Map(snapshot.placements.map(placement => [placement.id, placement]));
    const byRequest = new Map(snapshot.requests.map(request => [request.id, request]));
    const byRun = new Map(records.map(run => [run.id, run]));
    for (const run of records) {
      if (!isRunEnded(run.state)) moving.add(run.task);
      if (run.state === 'queued' || run.state === 'running') working.add(run.task);
      if (run.role === 'owner' && run.supersededBy === undefined && !aborted.has(run.requestId)) {
        const list = ownerRunsByTask.get(run.task);
        if (list) list.push(run); else ownerRunsByTask.set(run.task, [run]);
      }
    }
    const responsibleByTask = new Map(
      snapshot.placements.filter(placement => placement.active && placement.responsible)
        .map(placement => [placement.taskId, placement]),
    );
    const questions = questionSnapshot(tasks);
    const projectOf = (taskId: string) => repo.projectFor(taskId);

    const latestOwnerRun = (taskId: string): ReadRunRecord | null => {
      const responsible = responsibleByTask.get(taskId);
      if (responsible) return seats.head(responsible.id);
      return ownerHead(ownerRunsByTask.get(taskId) ?? []);
    };

    const ownerEndPendingError = (taskId: string): boolean => {
      const task = tasksById.get(taskId);
      if (!task) return false;
      const head = latestOwnerRun(taskId);
      if (!head || head.ended_at === null || head.supersededBy !== undefined || !endedOwnWork(head.state)) return false;
      const boundaryId = `${BOUNDARY_LOG.ended}${head.id}`;
      if (boundarySettled(logFacts(task), { id: boundaryId, at: head.ended_at })) return false;
      // Evaluate TASK_POLICY.runEnd through the single ownerRunEndBoundary helper on the same connection.
      const runStore = new RunStore(root, { busyTimeoutMs: 10_000 }, true, db);
      try {
        const reads = {
          getRun: (id: RunRecord['id']) => byRun.get(id) ?? runStore.get(id),
          getPlacement: (id: string) => byPlacement.get(id) ?? runStore.getPlacement(id),
          getRequest: (id: string) => byRequest.get(id) ?? runStore.getRequest(id),
          awaiting: (targetTaskId: string, runId: RunRecord['id'], endedAt: string) => {
            const txRuns = {
              getRequests: (ids: readonly string[]) => runStore.getRequests(ids),
              getRequest: (id: string) => runStore.getRequest(id),
              get: (id: RunRecord['id']) => byRun.get(id) ?? runStore.get(id),
              getMany: (ids: readonly RunRecord['id'][]) => runStore.getMany(ids),
              decidingMany: (ids: readonly RunRecord['id'][]) => {
                const found = new Map<RunRecord['id'], RunRecord>();
                const missing: RunRecord['id'][] = [];
                for (const id of ids) {
                  const cached = byRun.get(id);
                  if (cached) found.set(id, cached);
                  else missing.push(id);
                }
                if (missing.length) {
                  for (const [id, run] of runStore.getMany(missing)) found.set(id, run);
                }
                return found;
              },
              requests: (proj?: string, ids?: readonly string[]) => runStore.readRequests(proj, ids),
              returns: (proj?: string) => runStore.readReturns(proj),
              returnRuns: () => records,
              responsiblePlacements: (_proj?: string, ids?: readonly string[]) => (
                ids
                  ? ids.flatMap(id => {
                    const placement = responsibleByTask.get(id);
                    return placement ? [placement] : [];
                  })
                  : [...responsibleByTask.values()]
              ),
            };
            const lifecycle = new ReturnLifecycle(db, txRuns as never, tasks, projectOf(targetTaskId), undefined, root);
            return lifecycle.awaiting(targetTaskId, runId, endedAt);
          },
        };
        const facts = ownerRunEndBoundary(reads, task, {
          id: head.id,
          placementId: head.placementId,
          state: head.state,
          started_at: head.started_at,
          ended_at: head.ended_at,
        });
        return evaluate(TASK_POLICY.runEnd, facts).baseState === 'error';
      } finally {
        runStore.close();
      }
    };

    const source: WaitingForSource = {
      ...seats,
      tasks,
      questions,
      moving: id => moving.has(id),
      working: id => working.has(id),
      requestsTo: id => requestsTo.get(id) ?? [],
      ownerRuns: id => ownerRunsByTask.get(id) ?? [],
      ownerEndPendingError,
      latestOwnerRun,
    };
    return { source, snapshot, tasksById, responsibleByTask };
  } finally {
    store.close();
  }
}
