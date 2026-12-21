import { modelPickInputs } from './model-rules.js';
import { controlTaskHead } from './task-dto.js';
/**
 * task request: an instruction to one Task or an answer to its question. The actor is authorize's, which alone says who may request; this routes the input and checks the
 * Task's facts only.
 */
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { RequestReceipt, taskRequestResultSchema } from '@alpacawork/contract/control';
import type { taskAnswerInput, taskRequestInput } from '@alpacawork/contract/inputs';
import { hasOpenUserQuestion, questionsOf, type TaskActor } from '@alpacawork/raw';
import { questionSnapshot, replyQuestion, assertQuestionReplyApplicable } from './question-rules.js';
import type { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import type { Caller } from './authorize.js';
import { RequestService } from './requests.js';

import { answer } from './task-questions.js';
import { ControlTaskStore, readTask, TaskRepository } from './task-store.js';
import { withControlWrite } from './task-transition.js';
import { automationTaskWriteConflict } from '../automations/automation-task.js';
import { withCoordinatorTaskBudget } from '../automations/automation-task-records.js';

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
    const requestInput = {
      taskId: input.task,
      body: input.body,
      requestId: input.opId,
      expectedTaskHash: input.expectedTaskHash,
      expectedPlacementRevision: input.expectedPlacementRevision,
      expectedHeadRunId: input.expectedHeadRun,
      resumeFrom: input.resumeFrom,
      targetPlacementId: input.agent,
      review: input.review,
      mode: input.newConversation ? 'new' as const : undefined,
      ...(input.compact ? { compact: { focus: input.compactFocus ?? null } } : {}),
      selected: input.selected,
      aiStack: input.aiStack,
      ...modelPickInputs(input),
      cwd: input.cwd,
    };
    const requestOptions = {
      purpose: 'instruction' as const,
      actor,
      actorRunId: caller.kind === 'run' ? caller.runId : undefined,
      reasons: {
        decision: input.decision,
        result: input.result,
        cause: input.cause,
        aspects: input.aspects,
        note: input.note,
        placedAs: input.placedAs,
        placedNote: input.placedNote,
      },
    };
    const service = new RequestService(this.root);
    const { task, ignoredDecision, warnings, ...request } = caller.kind === 'automation_coordinator_run'
      ? withCoordinatorTaskBudget(this.root, caller, {
        existingTaskId: input.task,
        task: input.task,
        beforeBudget: (_tx, db) => {
          // Direct-creation ownership is already enforced by `authorize` (`automation_direct`); check state conflicts here.
          const current = readTask(db, input.task, 'none');
          const conflict = automationTaskWriteConflict({
            lifecycle: current.meta.lifecycle,
            baseState: current.meta.baseState,
            hold: current.meta.hold,
            userRequested: current.meta.userRequested,
            openUserQuestion: hasOpenUserQuestion(current.meta.log),
          }, 'instruction');
          if (conflict !== null) {
            throw new Problem(PROBLEM_CODE.conflict, 'This task cannot accept an automation request in its current state',
              { task: input.task, reason: conflict });
          }
        },
      }, (_tx, db) => {
        const receipt = service.requestIn(requestInput, requestOptions, db);
        return { ...receipt, task: controlTaskHead(new TaskRepository(this.root, db).get(input.task)) };
      })
      : {
        ...(await service.request(requestInput, requestOptions)),
        task: controlTaskHead(await new ControlTaskStore(this.root).get(input.task)),
      };
    return {
      task,
      ...(ignoredDecision && { ignoredDecision: true }),
      ...(warnings?.length ? { warnings } : {}),
      outcome: { kind: 'request_accepted', opId: input.opId, request },
    };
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
