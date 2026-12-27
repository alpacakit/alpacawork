/**
 * An owner Run's start and end as its Task's log records them: what a record is named by, which ends there are to
 * write, and whether the log settles one already. The router writes them (task-reports); the reads ask here what it
 * has still to write.
 */
import type { ReadRunRecord } from '@alpacawork/contract/run';
import type { TaskLog } from '@alpacawork/raw';
import { endedOwnWork } from './return-rules.js';

/** What a boundary's record is named by, with its Run's ID. */
export const BOUNDARY_LOG = { started: 'LSTART', ended: 'LEND' } as const;

/** The end an owner Run has to write: none while it goes on, once a later attempt replaced it, or when it joined another. */
export const endBoundary = (run: Pick<ReadRunRecord, 'id' | 'state' | 'ended_at' | 'supersededBy'>) =>
  run.ended_at && run.supersededBy === undefined && endedOwnWork(run.state)
    ? { id: `${BOUNDARY_LOG.ended}${run.id}`, at: run.ended_at, state: run.state } : null;

/** What decides a Task's boundaries, read once per version of its log: the records written, and its latest state change. */
export const logFacts = (task: { meta: { log: readonly TaskLog[] } }) => {
  let latestChange = -Infinity;
  for (const entry of task.meta.log) if (entry.toState !== null) {
    const at = Date.parse(entry.causeAt ?? entry.at);
    if (at > latestChange) latestChange = at;
  }
  return { ids: new Set(task.meta.log.map(entry => entry.id)), latestChange };
};

/** Whether a boundary is written already, or a state change of the Task caused after it decides instead. */
export const boundarySettled = (facts: ReturnType<typeof logFacts>, boundary: { id: string; at: string }) =>
  facts.ids.has(boundary.id) || facts.latestChange > Date.parse(boundary.at);

/** Whether the log of an owner Run's Task is still to record the Run's end. */
export function endUnwritten(run: Parameters<typeof endBoundary>[0], task: Parameters<typeof logFacts>[0] | undefined): boolean {
  const end = endBoundary(run);
  return !!end && !!task && !boundarySettled(logFacts(task), end);
}
