import { controlTaskHead } from './task-dto.js';
/**
 * task request: an instruction to one Task or an answer to its question. The actor is authorize's, which alone says who may request; this routes the input and checks the
 * Task's facts only.
 */
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { RequestReceipt, taskRequestResultSchema } from '@alpacawork/contract/control';
import type { taskAnswerInput, taskRequestInput } from '@alpacawork/contract/inputs';
import { hasOpenUserQuestion, questionsOf, type TaskActor, type TaskBaseState } from '@alpacawork/raw';
import { questionSnapshot, replyQuestion, assertQuestionReplyApplicable } from './question-rules.js';
import type { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import type { Caller } from './authorize.js';
import { RequestService } from './requests.js';

import { answer } from './task-questions.js';
import { ControlTaskStore, readTask, TaskRepository } from './task-store.js';
import { withControlWrite } from './task-transition.js';
import { automationTaskWriteConflict } from '../automations/automation-task.js';
import {
  automationRunTouchedTaskIds,
  CommittedRefusal,
  hasAutomationTaskBudget,
  readCoordinatorRunContext,
  recordCoordinatorLimitRefusal,
} from '../automations/automation-task-records.js';

/** A request as its entry parsed it (the contract's taskRequestInput). */
type TaskRequestInput = Omit<z.output<typeof taskRequestInput>, 'instruction'> & { body: string; opId: string };
/** The committed Task with the Request's receipt or the answer (the contract's taskRequestResultSchema). */
type TaskRequestResult = z.output<typeof taskRequestResultSchema>;

type TaskAnswerInput = Omit<z.output<typeof taskAnswerInput>, 'instruction' | 'task'> & { task: string; body: string; opId: string };

export class TaskRequestService {
  constructor(readonly root: string) {}
  async answer(input: TaskAnswerInput, actor: TaskActor, caller: Caller): Promise<TaskRequestResult> {
      const questionId = input.question;
      return withControlWrite(this.root, (tx, db) => {
        const { runs } = tx, tasks = new TaskRepository(this.root, db), task = tasks.get(input.task);
        const question = replyQuestion(task.id, task.meta.log, questionId);
        const closing = question.closing;
        const isAnswer = closing === null || closing.id === input.opId && closing.kind === 'answered';
        if (!isAnswer) assertQuestionReplyApplicable(task.id, question, questionSnapshot(tasks.related(task.id).tasks));
        // The same answer replay stays an answer, even though its first commit closed the question.
        if (isAnswer) {
          answer(tx, { actor, taskId: input.task, questionId, body: input.body, opId: input.opId, decision: input, actorRun: caller.kind === 'run' ? caller.runId : null },
            screenAnswer(db, actor, task.id, questionId));
          return { task: controlTaskHead(tasks.get(input.task)), outcome: { kind: 'answered' as const, opId: input.opId } };
        }
        const previous = runs.getRequest(input.opId), placement = runs.responsiblePlacement(task.id);
        if (!placement) throw new Problem(PROBLEM_CODE.responsibleMissing, 'Task needs a responsible placement',
          { task: task.id, questions: questionsOf(task.meta.log).filter(q => q.closing === null).map(q => q.asked.id) },
          { reason: { kind: 'task_needs_responsible_placement' } });
        let request: RequestReceipt;
        try { request = new RequestService(this.root).requestIn({ taskId: input.task, body: input.body, requestId: input.opId,
          expectedTaskHash: previous?.taskHash ?? task.hash,
          expectedPlacementRevision: previous?.placementRevision ?? placement.revision },
        { purpose: 'instruction', actor, actorRunId: caller.kind === 'run' ? caller.runId : undefined,
          answersQuestion: { id: questionId, title: question.asked.title!, asked: question.asked, decision: input,
            state: closing.kind === 'answered' ? 'answered' : 'withdrawn' } }, db);
        } catch (error) {
          if (!(error instanceof Problem)) throw error;
          throw new Problem(error.code, error.message, {
            ...(typeof error.detail === 'object' && error.detail !== null ? error.detail : {}),
            task: task.id, questions: questionsOf(task.meta.log).filter(q => q.closing === null).map(q => q.asked.id) },
          { cause: error, reason: error.reason, issues: error.issues });
        }
        return { task: controlTaskHead(tasks.get(input.task)),
          outcome: { kind: 'request_accepted' as const, opId: input.opId, request, answers: questionId } };
      });
  }

  async request(input: TaskRequestInput, actor: TaskActor, caller: Caller): Promise<TaskRequestResult> {
    const { expectedTaskHash, expectedPlacementRevision } = input;
    if (caller.kind === 'automation_coordinator_run') {
      const outcome = withControlWrite(this.root, (_tx, db) => {
        // Direct-creation ownership is already enforced by `authorize` (`automation_direct`); check state conflicts here.
        const row = db.prepare(`SELECT lifecycle, base_state, hold, user_requested
          FROM tasks WHERE external_id = ?`).get(input.task);
        if (!row) {
          throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', { task: input.task },
            { reason: { kind: 'task_does_not_exist' } });
        }
        const conflict = automationTaskWriteConflict({
          lifecycle: String(row.lifecycle),
          baseState: String(row.base_state) as TaskBaseState,
          hold: Boolean(row.hold),
          userRequested: Boolean(row.user_requested),
          openUserQuestion: hasOpenUserQuestion(readTask(db, input.task, 'none').meta.log),
        }, 'instruction');
        if (conflict !== null) {
          throw new Problem(PROBLEM_CODE.conflict, 'This task cannot accept an automation request in its current state',
            { task: input.task, reason: conflict });
        }
        const { tasksPerRun } = readCoordinatorRunContext(db, caller);
        const touched = automationRunTouchedTaskIds(db, caller.automationId, caller.runNumber);
        if (!hasAutomationTaskBudget(touched, tasksPerRun, { existingTaskId: input.task })) {
          recordCoordinatorLimitRefusal(db, caller);
          return { limitRefused: true as const, limit: tasksPerRun };
        }
        const { ignoredDecision, ...request } = new RequestService(this.root).requestIn({
          taskId: input.task, body: input.body, requestId: input.opId,
          expectedTaskHash, expectedPlacementRevision, expectedHeadRunId: input.expectedHeadRun,
          targetPlacementId: input.agent, review: input.review, mode: input.newConversation ? 'new' : undefined,
          ...(input.compact ? { compact: { focus: input.compactFocus ?? null } } : {}),
          selected: input.selected, aiStack: input.aiStack, cwd: input.cwd,
        }, {
          purpose: 'instruction', actor,
          reasons: { decision: input.decision, result: input.result, cause: input.cause, aspects: input.aspects, note: input.note,
            placedAs: input.placedAs, placedNote: input.placedNote },
        }, db);
        return { limitRefused: false as const, ignoredDecision, request, task: controlTaskHead(new TaskRepository(this.root, db).get(input.task)) };
      });
      if (outcome.limitRefused) {
        throw new CommittedRefusal(PROBLEM_CODE.conflict, 'Automation run reached its task limit (tasksPerRun)',
          { reason: 'tasks_per_run_limit', limit: outcome.limit, task: input.task });
      }
      return { task: outcome.task, ...(outcome.ignoredDecision && { ignoredDecision: true }),
        outcome: { kind: 'request_accepted', opId: input.opId, request: outcome.request } };
    }
    const { ignoredDecision, ...request } = await new RequestService(this.root).request({ taskId: input.task, body: input.body, requestId: input.opId,
      expectedTaskHash, expectedPlacementRevision, expectedHeadRunId: input.expectedHeadRun,
      targetPlacementId: input.agent, review: input.review, mode: input.newConversation ? 'new' : undefined,
      ...(input.compact ? { compact: { focus: input.compactFocus ?? null } } : {}),
      selected: input.selected, aiStack: input.aiStack, cwd: input.cwd },
    { purpose: 'instruction', actor, actorRunId: caller.kind === 'run' ? caller.runId : undefined,
      reasons: { decision: input.decision, result: input.result, cause: input.cause, aspects: input.aspects, note: input.note,
        placedAs: input.placedAs, placedNote: input.placedNote } });
    const task = await new ControlTaskStore(this.root).get(input.task);
    return { task: controlTaskHead(task), ...(ignoredDecision && { ignoredDecision: true }),
      outcome: { kind: 'request_accepted', opId: input.opId, request } };
  }
}

/**
 * The person's own words when a coordinator passes on their answer from the screen: the screen message the
 * coordinator says it acts for (`--source-request`), when that message answers this question and no other (with two, its
 * words do not say which of its `<n>-<word>` labels is whose).
 */
function screenAnswer(db: DatabaseSync, actor: TaskActor, task: string, question: string): string | null {
  if (actor.kind !== 'main' || !actor.message) return null;
  // The first Run holds the message's admission metadata.
  const row = db.prepare(`SELECT q.body AS body, json_extract(r.record, '$.message.answers') AS answers FROM requests q
    JOIN runs r ON r.request_id = q.id AND r.attempt = 0 WHERE q.id = ? AND q.conversation_id IS NOT NULL`).get(actor.message);
  if (!row || typeof row.answers !== 'string') return null;
  const answers = JSON.parse(row.answers) as { task: string; question: string }[];
  return answers.length === 1 && answers[0]!.task === task && answers[0]!.question === question ? String(row.body) : null;
}
