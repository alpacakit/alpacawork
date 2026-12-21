import { deepFreeze } from '@alpacawork/core';
import { isRunEnded, valuesText, type RunId } from '@alpacawork/contract';
import { latestResetPosition, sameResetPosition, type ResetPosition } from '@alpacawork/runs';
import { taskEnd } from '../analysis/rules.js';
import { closingsOf } from '../control/return-rules.js';
import type { ProjectedSummaryReader, TaskBundle, TaskDerived, TaskId, TaskSummary, TaskSummaryFacts } from './projection-contract.js';

/** The latest accepted user-reset Request position on one Task, delegated to the runs rules Owner. */
export function resetPosition(bundle: TaskBundle | undefined): ResetPosition | null {
  return bundle ? latestResetPosition(bundle.requests) : null;
}

/** Preserve previous ResetPosition object identity across updates, freeze, and thaw when its value is unchanged. */
export function heldResetPosition(previous: ResetPosition | null | undefined, next: ResetPosition | null): ResetPosition | null {
  return sameResetPosition(previous, next) ? (previous ?? null) : (next && deepFreeze(next));
}

export function summarizeTask(bundle: Pick<TaskBundle, 'task' | 'fileVersion'>): TaskSummary {
  const { path, meta, settings } = bundle.task;
  const { id, parentId, kind, lifecycle, state, baseState, hold, title, userRequested, analysisSubject } = meta;
  return { id, parentId, kind, lifecycle, state, baseState, hold, title, userRequested, analysisSubject, path,
    color: settings?.color, alias: settings?.alias, fileVersion: bundle.fileVersion };
}

/** Facts that may scan the bundle are evaluated only by readers that need them. */
const taskFacts: { [K in keyof TaskSummaryFacts]: (bundle: TaskBundle) => TaskSummaryFacts[K] } = {
  unfinished: bundle => bundle.runs.some(run => !isRunEnded(run.state)),
  menuRunning: bundle => bundle.runs.some(run => run.state === 'running'),
  watchedRuns: bundle => bundle.runs.flatMap(({ id, state }) => state === 'running' || state === 'failed' ? [{ id, state }] : []),
  searchText: bundle => valuesText(bundle.task.values),
  finishedAt: ({ task }) => taskEnd(task.meta.log, task.meta.baseState).finishedAt,
  reset: bundle => resetPosition(bundle),
  closings: ({ task }) => closingsOf(task.meta.log),
};

export function taskFactOf<K extends keyof TaskSummaryFacts>(bundle: TaskBundle | undefined, fact: K): TaskSummaryFacts[K] | undefined {
  return bundle && taskFacts[fact](bundle);
}

export const runErrorCauseOfTask = (bundle: TaskBundle | undefined, run: RunId) => bundle?.runFiles?.get(run)?.errorCause;

/** Close over the frame's holding table so a spread or a detached read sees the same immutable values. */
export function projectedSummaryOf(values: Pick<ReadonlyMap<TaskId, TaskDerived>, 'get'>): ProjectedSummaryReader['projectedSummary'] {
  return id => values.get(id);
}
