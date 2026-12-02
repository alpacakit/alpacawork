import { currentReview } from '@alpacawork/contract';
import type { taskDecideInput } from '@alpacawork/contract/inputs';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { hasOpenUserQuestion } from '@alpacawork/raw/questions';
import { now, speaksForUser, type TaskActor } from '@alpacawork/raw';
import type { z } from 'zod';
import type { Caller } from './authorize.js';
import { assertDecisionTarget, recordResultDecision, sourceDecision, subjectOf } from './result-decisions.js';
import { ReviewService } from './review.js';
import { controlTaskHead } from './task-dto.js';
import { assertActive, assertAtHash } from './task-store.js';
import { operationIdUse, tasksIn, withControlWrite } from './task-transition.js';

export async function decideTask(root: string, input: z.output<typeof taskDecideInput>, source: string, actor: TaskActor, caller: Caller) {
  return withControlWrite(root, tx => {
    const tasks = tasksIn(tx), task = tasks.get(input.task);
    assertActive(task);
    if (task.meta.kind !== 'task') throw new Problem(PROBLEM_CODE.invalidInput, 'Only a Task has a result');
    const existing = sourceDecision(tx.store.connection, source, task.id);
    if (existing?.origin === 'standalone') {
      if (existing.taken.code !== input.decision || existing.taken.cause !== (input.cause ?? null) ||
        JSON.stringify(existing.taken.aspects) !== JSON.stringify(input.aspects ?? []) || existing.taken.note !== input.note ||
        existing.actorPlacement !== (actor.kind === 'placement' ? actor.placementId : null))
        throw new Problem(PROBLEM_CODE.idempotencyConflict, 'Decision ID belongs to different input');
      return { task: controlTaskHead(task), outcome: { kind: 'recorded' as const, opId: source } };
    }
    const report = speaksForUser(actor) && input.decision === 'adopted' ? currentReview(task.meta) : null;
    const closesQuestion = speaksForUser(actor) && input.decision === 'adopted' && task.meta.baseState === 'doing' &&
      input.result === undefined && hasOpenUserQuestion(task.meta.log);
    if (report || closesQuestion || existing?.origin === 'review') {
      if (existing && input.decision !== 'adopted')
        throw new Problem(PROBLEM_CODE.idempotencyConflict, 'Decision ID belongs to another operation');
      if (input.result !== undefined)
        assertDecisionTarget(tx.store.connection, input.result, existing ?? (report ? subjectOf(tx, report) : undefined));
      const placement = tx.runs.responsiblePlacement(task.id);
      new ReviewService(root).approve(tx, { taskId: task.id, operationId: source,
        expectedTaskHash: input.expectedTaskHash ?? task.hash,
        expectedPlacementRevision: input.expectedPlacementRevision ?? (report?.runId || existing?.subjectRun ? placement?.revision : undefined),
        aboutRunId: report?.runId ?? existing?.subjectRun ?? undefined, title: input.title, description: input.description }, actor);
      return { task: controlTaskHead(tasks.get(task.id)), outcome: { kind: 'accepted' as const, opId: source } };
    }
    if (input.title !== undefined || input.description !== undefined)
      throw new Problem(PROBLEM_CODE.invalidInput, 'A decision title or description is for a review approval');
    if (input.expectedTaskHash !== undefined) assertAtHash(task, input.expectedTaskHash);
    const used = operationIdUse(tx, source);
    if (used.logged || used.request || tx.store.connection.prepare('SELECT 1 FROM result_decisions WHERE source_id=?').get(source)) throw new Problem(PROBLEM_CODE.idempotencyConflict, 'Decision ID belongs to another operation');
    const targetRun = input.result && /^R[0-9]+$/.test(input.result) ? tx.runs.get(input.result) : null;
    const worker = targetRun?.role === 'worker' && targetRun.task === task.id ? targetRun.placementId : undefined;
    if (caller.kind === 'run' && caller.taskId === task.id && worker === undefined)
      throw new Problem(PROBLEM_CODE.forbidden, 'Specify a member result when deciding on your own Task');
    recordResultDecision(tx, { task, source, at: now(), actor, actorRun: caller.kind === 'run' ? caller.runId : null },
      { origin: 'standalone', options: input, worker });
    return { task: controlTaskHead(task), outcome: { kind: 'recorded' as const, opId: source } };
  });
}
