import { analysisTurnTextSchema } from '@alpacawork/contract/analysis';
import { commandRoute } from '@alpacawork/contract/command-path';
import { TURNS_READ_MAX, taskRunStatsSchema, taskTurnsSchema, type TurnWork } from '@alpacawork/contract';
import { keepPreviousData, queryOptions } from '@tanstack/react-query';
import { ApiError } from './client';
import { api } from './resources';

type Waiter = { turn: string; signal: AbortSignal; resolve: (work: TurnWork | null) => void; reject: (error: unknown) => void };
/** Transport only: the turns asked for in the same turn of the loop go out as one read (the feed brings several into view at once). */
const queued = new Map<string, Waiter[]>();
function readTurn(task: string, turn: string, signal: AbortSignal): Promise<TurnWork | null> {
  return new Promise((resolve, reject) => {
    let waiting = queued.get(task);
    if (!waiting) { queued.set(task, waiting = []); queueMicrotask(() => flush(task)); }
    waiting.push({ turn, signal, resolve, reject });
  });
}
function flush(task: string) {
  const waiting = (queued.get(task) ?? []).filter(waiter => !waiter.signal.aborted);
  queued.delete(task);
  for (let at = 0; at < waiting.length; at += TURNS_READ_MAX) {
    const some = waiting.slice(at, at + TURNS_READ_MAX), controller = new AbortController();
    // The read is given up only when every turn waiting on it is.
    const dropped = () => { if (some.every(waiter => waiter.signal.aborted)) controller.abort(); };
    for (const waiter of some) waiter.signal.addEventListener('abort', dropped);
    const turns = [...new Set(some.map(waiter => waiter.turn))];
    api.request(`task/turns?${new URLSearchParams({ task, turns: turns.join(',') })}`, taskTurnsSchema, controller.signal)
      .then(answer => { for (const waiter of some) waiter.resolve(answer.turns[waiter.turn] ?? null); }, error => { for (const waiter of some) waiter.reject(error); })
      .finally(() => { for (const waiter of some) waiter.signal.removeEventListener('abort', dropped); });
  }
}

export const turnResources = {
  /**
   * The work of one turn, which says its own version: a turn that ended is read once, and one still going is read again
   * only when History says another version. What did not change in it stays the object it was. null: it is gone.
   */
  work: (root: string, task: string, turn: string) => queryOptions({
    queryKey: ['task-turn', root, task, turn] as const,
    queryFn: ({ signal }) => readTurn(task, turn, signal),
    staleTime: Infinity, retry: (count, error) => count < 2 && error instanceof ApiError && error.retry === 'later',
  }),
  /** A request's whole words, read when it is opened: an accepted request never changes. */
  request: (root: string, task: string, turn: string, job: string) => queryOptions({
    queryKey: ['analysis-turn-job', root, task, turn, job] as const,
    queryFn: ({ signal }) => api.request(`${commandRoute('analysis/turn')}?${new URLSearchParams({ task, turn, job })}`, analysisTurnTextSchema, signal),
    staleTime: Infinity, retry: false,
  }),
  /** The Task's figures over its ended Runs, read again for each `version` of what they used. */
  stats: (root: string, task: string, scope: 'self' | 'subtree', version: string) => queryOptions({
    queryKey: ['task-run-stats', root, task, scope, version] as const,
    queryFn: ({ signal }) => api.request(`task/run-stats?${new URLSearchParams({ task, scope })}`, taskRunStatsSchema, signal),
    staleTime: Infinity, placeholderData: keepPreviousData, retry: false,
  }),
};
