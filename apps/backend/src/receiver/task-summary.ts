import type { ControlTask } from '@alpacawork/raw';
import type { ProjectedTaskSummary, PublishedFrame, TaskId, TaskSummary } from './projection-contract.js';

export function summarizeTask({ path, meta }: ControlTask): TaskSummary {
  const { id, parentId, kind, lifecycle, state, baseState, hold, title, userRequested, analysisSubject } = meta;
  return { id, parentId, kind, lifecycle, state, baseState, hold, title, userRequested, analysisSubject, path };
}

/** Read through the frame's existing derived values without retaining an additional per-Task object. */
export function projectedSummary(this: Pick<PublishedFrame, 'derived'>, id: TaskId): ProjectedTaskSummary | undefined {
  const value = this.derived(id);
  return value && { row: value.row, contribution: value.contribution };
}
