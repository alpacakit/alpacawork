import type { TaskState } from '@alpacawork/raw';
import type { TaskLog } from '@alpacawork/raw/task-log-schema';
import type { RequestPurpose } from './control-contract.js';
import { isSeatContinuation } from './return-outcomes.js';

type StateChange = Pick<TaskLog, 'at' | 'toState'>;
type TaskStateInterval = { from: number; to: number; state: TaskState };

/** Explicit instructions to the responsible person begin a new estimate round; seat continuations do not. */
export const startsEstimateRound = (request: { purpose: RequestPurpose }, run: { role: string }): boolean =>
  !isSeatContinuation(request.purpose) && run.role === 'owner';
/** The repository's derived classification is preserved across every public projection. */
export const invalidatesEstimate = (entry: { startsEstimateRound?: boolean }): boolean =>
  entry.startsEstimateRound === true;

/** Task state, not Run lifetime, owns the clock used by a reported estimate. */
export function taskStateIntervals(log: readonly StateChange[], until: number): TaskStateInterval[] {
  const intervals: TaskStateInterval[] = [];
  let state: TaskState = 'todo';
  for (let index = 0; index < log.length; index++) {
    const entry = log[index]!;
    const from = Date.parse(entry.at);
    if (!Number.isFinite(from)) continue;
    if (entry.toState !== null) state = entry.toState;
    const next = index + 1 < log.length ? Date.parse(log[index + 1]!.at) : until;
    if (Number.isFinite(next) && next > from)
      intervals.push({ from, to: Math.min(next, until), state });
  }
  return intervals;
}

export function taskStateMinutes(intervals: readonly TaskStateInterval[], from: number, to: number,
  state: TaskState): number {
  return intervals.reduce((sum, interval) => interval.state === state
    ? sum + Math.max(0, Math.min(to, interval.to) - Math.max(from, interval.from)) : sum, 0) / 60_000;
}
