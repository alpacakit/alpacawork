import { TURNS_READ_MAX, analysisTurnTextSchema, taskChecklistTimelineSchema, taskChecklistViewSchema, taskRunStatsSchema, taskTurnIndexSchema, taskTurnsSchema, type TurnWork } from '@alpacawork/contract';
import { taskHistoryWindowSchema, type ProjectedIndexDTO } from '@alpacawork/contract/control';
import { useEffect, useRef } from 'react';
import { infiniteQueryOptions, queryOptions, type UseQueryResult } from '@tanstack/react-query';
import { ApiError } from './client';
import { useConnection } from './connection';
import { replaceHistory } from './history-window';
import type { z } from 'zod';
import type { heldChecklistSchema, heldRunStatsSchema, heldTurnSchema } from './read-model';
import { api, readResource } from './resources';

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

/** Read when nothing is held, and then only as its reader says it is behind (useKeptUp): what is held stands until the answer is here. */
const HELD = { staleTime: 'static' } as const;

/** The version of a Task's History the list asks for: what its turn index is read for. */
export const historyVersion = (index: Pick<ProjectedIndexDTO, 'generation' | 'requiredPv'>, task: string) => `${index.generation}:${index.requiredPv.history[task] ?? 0}`;

export const turnResources = {
  index: (root: string, task: string, version: string, include?: string) => infiniteQueryOptions({
    queryKey: ['history-turn-index', root, task] as const,
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams({ task });
      if (pageParam !== null) params.set('before', String(pageParam));
      if (include) params.set('include', include);
      const page = await api.request(`task/turn-index?${params}`, taskTurnIndexSchema, signal);
      return { ...page, of: version, ...(include ? { included: include } : {}) };
    },
    getNextPageParam: page => page.nextBefore,
    ...HELD, retry: false,
  }),
  /**
   * The work of one turn, which says its own version: a turn that ended is read once, and one still going is read again
   * only when History says another version. What did not change in it stays the object it was. null: it is gone. Kept as
   * the Task's other reads are, so a Task opened again starts from what it last showed.
   */
  work: (root: string, task: string, turn: string) => queryOptions({
    queryKey: ['history-turn', root, task, turn] as const,
    queryFn: ({ client, queryKey, signal }) => readResource(client, queryKey, async (): Promise<z.infer<typeof heldTurnSchema>> => ({ work: await readTurn(task, turn, signal) })),
    ...HELD, retry: (count, error) => count < 2 && error instanceof ApiError && error.retry === 'later',
  }),
  /** Every record of one turn as a History page, however far below the held window it stands; read again for each version of the History. */
  records: (root: string, task: string, turn: string, version: string) => queryOptions({
    queryKey: ['history-turn-records', root, task, turn] as const,
    queryFn: async ({ signal }) => ({ of: version,
      page: replaceHistory(await api.request(`task/history?${new URLSearchParams({ task, mode: 'turn', turn })}`, taskHistoryWindowSchema, signal)).pages[0]! }),
    ...HELD, retry: false,
  }),
  /** A request's whole words, read when it is opened: an accepted request never changes. */
  request: (root: string, task: string, turn: string, job: string) => queryOptions({
    queryKey: ['history-turn-request', root, task, turn, job] as const,
    queryFn: ({ signal }) => api.request(`task/turns?${new URLSearchParams({ task, turns: turn, job })}`, analysisTurnTextSchema, signal),
    staleTime: Infinity, retry: false,
  }),
  /** The Task's figures over its witnessed Runs, read again for each `version` of what they used. */
  stats: (root: string, task: string, scope: 'self' | 'subtree', version: string) => queryOptions({
    queryKey: ['history-run-stats', root, task, scope] as const,
    queryFn: ({ client, queryKey, signal }) => readResource(client, queryKey, async (): Promise<z.infer<typeof heldRunStatsSchema>> =>
      ({ of: version, stats: await api.request(`task/run-stats?${new URLSearchParams({ task, scope })}`, taskRunStatsSchema, signal) })),
    ...HELD, retry: false,
  }),
  /** The Task's checklist with every result, read again for each version History says it has. */
  checklist: (root: string, task: string, last: string | undefined) => queryOptions({
    queryKey: ['history-checklist', root, task] as const,
    queryFn: ({ client, queryKey, signal }) => readResource(client, queryKey, async (): Promise<z.infer<typeof heldChecklistSchema>> =>
      ({ of: last ?? '', checklist: await api.request(`task/checklist?${new URLSearchParams({ task })}`, taskChecklistViewSchema, signal) })),
    enabled: last !== undefined,
    ...HELD, retry: false,
  }),
  /** On-demand recorded timeline around one opened checklist item; refetches when reopened or when checklist updates. */
  checklistTimeline: (root: string, task: string, item: string, seq: number) => queryOptions({
    queryKey: ['history-checklist-timeline', root, task, item, seq] as const,
    queryFn: ({ signal }) => api.request(`task/checklist/timeline?${new URLSearchParams({ task, item })}`, taskChecklistTimelineSchema, signal),
    staleTime: 0, refetchOnMount: 'always', retry: false,
  }),
};

/**
 * What is held was read for another version than `wanted`: read again once for each, the last standing until then. One
 * that was out of reach, or given up as reach was lost, is asked when it is back.
 */
export function useKeptUp(read: Pick<UseQueryResult, 'refetch' | 'isFetching'>, held: string | undefined, wanted: string | undefined, enabled: boolean) {
  const { refetch, isFetching } = read, offline = useConnection(state => state.offline), asked = useRef<string | undefined>(undefined);
  const behind = enabled && held !== undefined && wanted !== undefined && held !== wanted;
  useEffect(() => {
    if (offline) asked.current = undefined;
    if (!behind || offline || isFetching || asked.current === wanted) return;
    asked.current = wanted;
    void refetch({ cancelRefetch: false });
  }, [behind, wanted, isFetching, offline, refetch]);
}
