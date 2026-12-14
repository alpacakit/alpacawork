import { isRunEnded, valuesText, type RunId } from '@alpacawork/contract';
import type { ProjectionVersion } from '@alpacawork/contract/control';
import { taskEnd } from '../analysis/rules.js';
import type { ProjectedSummaryReader, ProjectedTaskSummary, TaskBundle, TaskDerived, TaskId, TaskSummary, TaskSummaryFacts } from './projection-contract.js';

export function summarizeTask(bundle: TaskBundle, metadataPv?: ProjectionVersion): TaskSummary {
  const { path, meta, settings } = bundle.task;
  const { id, parentId, kind, lifecycle, state, baseState, hold, title, userRequested, analysisSubject } = meta;
  return { id, parentId, kind, lifecycle, state, baseState, hold, title, userRequested, analysisSubject, path,
    color: settings?.color, fileVersion: bundle.fileVersion, metadataPv };
}

/** Facts that may scan the bundle are evaluated only by readers that need them. */
const taskFacts: { [K in keyof TaskSummaryFacts]: (bundle: TaskBundle) => TaskSummaryFacts[K] } = {
  unfinished: bundle => bundle.runs.some(run => !isRunEnded(run.state)),
  menuRunning: bundle => bundle.runs.some(run => run.state === 'running'),
  watchedRuns: bundle => bundle.runs.flatMap(({ id, state }) => state === 'running' || state === 'failed' ? [{ id, state }] : []),
  searchText: bundle => valuesText(bundle.task.values),
  finishedAt: ({ task }) => taskEnd(task.meta.log, task.meta.baseState).finishedAt,
};

export function taskFactOf<K extends keyof TaskSummaryFacts>(bundle: TaskBundle | undefined, fact: K): TaskSummaryFacts[K] | undefined {
  return bundle && taskFacts[fact](bundle);
}

export const runErrorCauseOfTask = (bundle: TaskBundle | undefined, run: RunId) => bundle?.runFiles?.get(run)?.errorCause;

export function summarizeProjection(value: TaskDerived): ProjectedTaskSummary {
  const { row, rowPresentation, contribution, movingRun } = value;
  return { row, rowPresentation, contribution, movingRun };
}

/** Close over the frame's holding table so a spread or a detached read sees the same immutable values. */
export function projectedSummaryOf(values: Pick<ReadonlyMap<TaskId, TaskDerived>, 'get'>): ProjectedSummaryReader['projectedSummary'] {
  return id => {
    const value = values.get(id);
    return value && summarizeProjection(value);
  };
}
