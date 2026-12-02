/**
 * The user's completion of a Task: TASK_POLICY decides whether its confirmation needs a review.
 * Only the user's proxy decides (authorize); the shown Task and any required review must still be current.
 */
import { recordResultDecision } from './result-decisions.js';
import { Problem, PROBLEM_CODE, type ProblemReason } from '@alpacawork/core';
import { currentReview, isReviewMark, reviewTarget } from '@alpacawork/contract';
import type { ReviewInput } from '@alpacawork/contract/control';
import type { RunId } from '@alpacawork/contract/fields';
import { now, type ControlTask, type TaskActor } from '@alpacawork/raw';
import { validateReportMedia } from './report-media.js';
import { assertActive } from './task-store.js';
import { TaskTransition, operationFacts, operationFingerprint, operationIdUse, tasksIn, type ControlTx } from './task-transition.js';
import { ownerHead } from './wake.js';
import { evaluate, TASK_POLICY } from '@alpacawork/contract/task-policy';

type Approval = Omit<ReviewInput, 'action' | 'aboutRunId' | 'expectedTaskHash'> & {
  expectedTaskHash?: string;
  /** A review approval can name the submission even after it ceases to be current. */
  review?: { result?: string };
};

const conflict = (message: string, reason: ProblemReason, detail?: Record<string, unknown>) =>
  new Problem(PROBLEM_CODE.conflict, message, detail, { reason });

export function submittedReview(tx: ControlTx, task: ControlTask, result: string) {
  const direct = [...task.meta.log].reverse().find(entry => isReviewMark(entry) && (entry.id === result || entry.runId === result));
  if (direct) return direct;
  const report = tx.runs.getReturn(result)?.causeLogId;
  return report ? task.meta.log.find(entry => entry.id === report && isReviewMark(entry)) : undefined;
}

/**
 * The Run the user confirms, when the review is still the one the user was shown: the Task is active
 * and at the version shown, it awaits review, its responsible placement is at the revision shown, nothing runs on it
 * and the named submission is its reviewTarget. What else keeps
 * a confirmed Task from finishing (Runs below it too) is TaskTransition's confirm's, by TASK_POLICY.finish.
 */
function reviewedRun(tx: ControlTx, task: ControlTask, shown: Approval, needsReview: boolean): RunId | null {
  assertActive(task);
  if (shown.expectedTaskHash === undefined) {
    const message = 'Review approval requires --expected-task-hash as shown for the submission';
    throw new Problem(PROBLEM_CODE.invalidInput, message, undefined, {
      reason: { kind: 'review_requires_expected_task_hash' },
      issues: [{ path: 'expectedTaskHash', code: 'required', message }] });
  }
  if (task.hash !== shown.expectedTaskHash)
    throw conflict('Task changed; reload before review', { kind: 'task_changed_reload_before_review' }, { currentTaskHash: task.hash });
  if (!needsReview) return null;
  const report = currentReview(task.meta);
  if (!report) throw conflict('Task is not waiting for review', { kind: 'task_not_waiting_for_review' });
  const result = shown.review?.result, snapshotReview = report.runId === undefined;
  if (!snapshotReview && (result === undefined || shown.expectedPlacementRevision === undefined)) {
    const message = 'The reviewed result and placement must still be current';
    throw new Problem(PROBLEM_CODE.invalidInput, message, undefined, {
      reason: { kind: 'reviewed_result_and_placement_must_still_be_current' },
      issues: [{ path: 'result', code: 'invalid_combination', message }] });
  }
  const target = result === undefined ? undefined : submittedReview(tx, task, result);
  if (snapshotReview && result !== undefined && target?.id !== report.id) {
    if (/^R\d+$/.test(result))
      throw conflict('A Task snapshot review has no Run target', { kind: 'task_snapshot_review_has_no_run_target' });
    throw conflict('Task changed; reload before review', { kind: 'task_changed_reload_before_review' }, { currentTaskHash: task.hash });
  }
  const { runs } = tx;
  const placement = runs.responsiblePlacement(task.id);
  // A snapshot review's placement revision is optional: the hash includes placement changes.
  if (shown.expectedPlacementRevision !== undefined && placement?.revision !== shown.expectedPlacementRevision)
    throw conflict('Responsible placement changed', { kind: 'responsible_placement_changed' });
  if (runs.unfinishedIn([task.id]).length)
    throw new Problem(PROBLEM_CODE.handoffPending, 'Task still has unfinished Runs', undefined, { reason: { kind: 'task_still_has_unfinished_runs' } });
  // Never infer a Run from a newly assigned responsible.
  if (snapshotReview) return null;
  const head = ownerHead(runs.conversationRuns(placement!.id));
  const run = reviewTarget(task.meta, head);
  if (run === null || target?.id !== report.id) throw conflict('Review Run is not the current completed head', { kind: 'review_run_not_current_completed_head' });
  return run;
}

export class ReviewService {
  constructor(readonly root: string) {}

  /**
   * Confirms the review in the caller's transaction: TaskTransition's confirm of the reviewed Run, recorded under the
   * decision's ID; a retry with the same input changes nothing. The decision and open-question completion paths call it.
   */
  approve(tx: ControlTx, input: Approval, actor: TaskActor): void {
    const task = tasksIn(tx).get(input.taskId);
    const fingerprint = operationFingerprint({ ...input, actor });
    const previous = task.meta.log.find(entry => entry.id === input.operationId);
    if (previous) {
      if (previous.kind !== 'review_approved' || previous.operationFingerprint !== fingerprint)
        throw new Problem(PROBLEM_CODE.idempotencyConflict, 'Review ID belongs to another decision', undefined, { reason: { kind: 'review_id_belongs_another_decision' } });
      return;
    }
    // An operation ID names one record of one Task, so one another Task's log holds is refused.
    const used = operationIdUse(tx, input.operationId);
    if (used.logged)
      throw new Problem(PROBLEM_CODE.idempotencyConflict, 'Review ID belongs to another Task; use a new operation ID', undefined,
        { reason: { kind: 'review_id_belongs_another_task_use_new_operation_id' } });
    // A Request reserves its ID even if delivery is later aborted.
    if (used.request)
      throw new Problem(PROBLEM_CODE.idempotencyConflict, 'Review ID belongs to a Request; use a new operation ID', undefined,
        { reason: { kind: 'review_id_belongs_request_use_new_operation_id' } });
    validateReportMedia(this.root, task.path, input.description);
    const decision = evaluate(TASK_POLICY.transition, operationFacts(task.meta, 'confirm', actor));
    // Unknown/stale confirmations retain the review checks; only an admitted table row can omit them.
    const aboutRun = reviewedRun(tx, task, input, input.review !== undefined || decision.kind === 'reject' || decision.needsReview !== false);
    const at = now(), report = currentReview(task.meta);
    new TaskTransition().apply(tx, { actor, taskId: task.id, at, action: 'confirm', aboutRun,
      record: { id: input.operationId, title: input.title ?? null, description: input.description ?? null,
        operationFingerprint: fingerprint } });
    if (report) recordResultDecision(tx, { task, source: input.operationId, at, actor }, { origin: 'review', report });
  }
}
