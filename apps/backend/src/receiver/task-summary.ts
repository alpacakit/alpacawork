import { isRunEnded, valuesText, type RunId } from '@alpacawork/contract';
import { DELIVERY_STATE } from '@alpacawork/contract/control';
import { speaksForUser } from '@alpacawork/raw';
import { taskEnd } from '../analysis/rules.js';
import type { ProjectedSummaryReader, TaskBundle, TaskDerived, TaskId, TaskSummary, TaskSummaryFacts } from './projection-contract.js';

/**
 * The Requests whose order the automatic limit reads: by submission time, then ID, compared as SQLite compares text
 * (the order the Run snapshot reads them in, `ORDER BY submitted_at, id`).
 */
export const byRequestPosition = (a: { submittedAt: string; id: string }, b: { submittedAt: string; id: string }) =>
  a.submittedAt < b.submittedAt ? -1 : a.submittedAt > b.submittedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** The latest user reset Request position on one Task (`${submittedAt}|${id}`), or empty when none exists. */
export function resetPosition(bundle: TaskBundle | undefined): string {
  const resets = (bundle?.requests ?? []).filter(request => request.deliveryState !== DELIVERY_STATE.aborted &&
    request.deliveryState !== DELIVERY_STATE.recorded_unconfirmed && speaksForUser(request.author)).sort(byRequestPosition);
  const last = resets.at(-1);
  return last ? `${last.submittedAt}|${last.id}` : '';
}

export function summarizeTask(bundle: Pick<TaskBundle, 'task' | 'fileVersion'>): TaskSummary {
  const { path, meta, settings } = bundle.task;
  const { id, parentId, kind, lifecycle, state, baseState, hold, title, userRequested, analysisSubject } = meta;
  return { id, parentId, kind, lifecycle, state, baseState, hold, title, userRequested, analysisSubject, path,
    color: settings?.color, fileVersion: bundle.fileVersion };
}

/** Facts that may scan the bundle are evaluated only by readers that need them. */
const taskFacts: { [K in keyof TaskSummaryFacts]: (bundle: TaskBundle) => TaskSummaryFacts[K] } = {
  unfinished: bundle => bundle.runs.some(run => !isRunEnded(run.state)),
  menuRunning: bundle => bundle.runs.some(run => run.state === 'running'),
  watchedRuns: bundle => bundle.runs.flatMap(({ id, state }) => state === 'running' || state === 'failed' ? [{ id, state }] : []),
  searchText: bundle => valuesText(bundle.task.values),
  finishedAt: ({ task }) => taskEnd(task.meta.log, task.meta.baseState).finishedAt,
  reset: bundle => resetPosition(bundle),
};

export function taskFactOf<K extends keyof TaskSummaryFacts>(bundle: TaskBundle | undefined, fact: K): TaskSummaryFacts[K] | undefined {
  return bundle && taskFacts[fact](bundle);
}

export const runErrorCauseOfTask = (bundle: TaskBundle | undefined, run: RunId) => bundle?.runFiles?.get(run)?.errorCause;

/** Close over the frame's holding table so a spread or a detached read sees the same immutable values. */
export function projectedSummaryOf(values: Pick<ReadonlyMap<TaskId, TaskDerived>, 'get'>): ProjectedSummaryReader['projectedSummary'] {
  return id => values.get(id);
}
