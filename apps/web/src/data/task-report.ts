import { userTurn } from '@alpacawork/contract';
import { i18n } from '@alpacawork/i18n';
import { ApiError } from './client';
import type { Task } from './types';
import { crewOf, type PeopleIndex } from '@/domain/people';
import { REPORT_STATE, stateChoices, type StateChoice } from '@/domain/tasks';

/** The Task and people shown together, with the facts that define the report's target. */
export function taskReportTarget(task: Task, people: PeopleIndex) {
  const responsible = crewOf(task.id, people).responsible;
  return { task, people, facts: {
    task: task.id, hash: task.hash, state: task.state,
    turn: userTurn(task.ball)?.key ?? null,
    review: userTurn(task.ball)?.reason === 'review' ? userTurn(task.ball)?.key ?? null : null,
    placement: responsible?.id ?? null, revision: responsible?.revision ?? null,
    restoreState: task.hold ? task.baseState : null, choices: stateChoices(task),
  } };
}
export type TaskReportTarget = ReturnType<typeof taskReportTarget>;

/** Compare report meaning, rather than object identity or unrelated people/Run updates. */
export const sameTaskReportTarget = (opening: TaskReportTarget, current: TaskReportTarget) =>
  JSON.stringify(opening.facts) === JSON.stringify(current.facts);

/** Translate only this captured target. Never supplement it with a later Task, placement, or Run. */
export function reportRequest(target: TaskReportTarget, choice: StateChoice, memo?: string) {
  const facts = target.facts;
  if (!facts.choices.includes(choice)) throw new ApiError(() => i18n.t('forms:reportForm.chooseAgain'), 'conflict', 'reread');
  const state = choice === 'unhold' ? facts.restoreState : REPORT_STATE[choice];
  if (state === null) throw new ApiError(() => i18n.t('forms:reportForm.chooseAgain'), 'conflict', 'reread');
  const description = memo?.trim();
  const body = { task: facts.task, expectedTaskHash: facts.hash, ...(description && { description }),
    ...(facts.revision === null ? {} : { expectedPlacementRevision: facts.revision }) };
  if (choice === 'approve' && target.task.baseState === 'waiting') return { ...body, decision: 'adopted' as const,
    ...(facts.review ? { result: facts.review } : {}) };
  return { ...body, state };
}
