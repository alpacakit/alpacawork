import type { TurnHead, TurnWork } from '@alpacawork/contract';
import type { LiveWorkingTurnDTO } from '@alpacawork/contract/control';
import { useCallback, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

export type StreamedTurn = { readonly head: TurnHead; readonly work: TurnWork; readonly pv: number };
const STREAMED_TURNS_MAX = 64;
const EMPTY_TASK_TURNS: ReadonlyMap<string, StreamedTurn> = new Map();
const turnEntryKey = (root: string, task: string, turn: string) => `${root}\0${task}\0${turn}`;
const taskScopeKey = (root: string, task: string) => `${root}\0${task}`;

class StreamedTurnStore {
  private readonly entries = new Map<string, { root: string; task: string; turn: string; value: StreamedTurn }>();
  private readonly byTask = new Map<string, Map<string, StreamedTurn>>();
  private readonly turnListeners = new Map<string, Set<() => void>>();
  private readonly taskListeners = new Map<string, Set<() => void>>();

  record(root: string, pv: number, turns: Iterable<readonly [string, LiveWorkingTurnDTO]>, notify = true): () => void {
    const notifyTurns = new Set<string>(), notifyTasks = new Set<string>();
    for (const [task, dto] of turns) {
      const key = turnEntryKey(root, task, dto.key), scope = taskScopeKey(root, task);
      const prior = this.entries.get(key)?.value;
      if (prior && prior.pv >= pv && prior.head.version === dto.head.version && prior.work.version === dto.work.version) continue;
      const value: StreamedTurn = { head: dto.head, work: dto.work, pv };
      this.entries.delete(key);
      this.entries.set(key, { root, task, turn: dto.key, value });
      const nextTask = new Map(this.byTask.get(scope));
      nextTask.set(dto.key, value);
      this.byTask.set(scope, nextTask);
      notifyTurns.add(key);
      notifyTasks.add(scope);
    }
    while (this.entries.size > STREAMED_TURNS_MAX) {
      const oldestKey = this.entries.keys().next().value!;
      const oldest = this.entries.get(oldestKey)!;
      this.entries.delete(oldestKey);
      const scope = taskScopeKey(oldest.root, oldest.task);
      const existing = this.byTask.get(scope);
      if (existing) {
        const nextTask = new Map(existing);
        nextTask.delete(oldest.turn);
        if (nextTask.size) this.byTask.set(scope, nextTask);
        else this.byTask.delete(scope);
        notifyTasks.add(scope);
      }
      notifyTurns.add(oldestKey);
    }
    const flush = () => {
      for (const key of notifyTurns) this.turnListeners.get(key)?.forEach(listener => listener());
      for (const scope of notifyTasks) this.taskListeners.get(scope)?.forEach(listener => listener());
    };
    if (notify) flush();
    return flush;
  }

  clear() {
    if (!this.entries.size) return;
    this.entries.clear();
    this.byTask.clear();
    for (const listeners of this.turnListeners.values()) listeners.forEach(listener => listener());
    for (const listeners of this.taskListeners.values()) listeners.forEach(listener => listener());
  }

  getTurn(root: string, task: string, turn: string): StreamedTurn | null {
    return this.entries.get(turnEntryKey(root, task, turn))?.value ?? null;
  }

  getTaskTurns(root: string, task: string): ReadonlyMap<string, StreamedTurn> {
    return this.byTask.get(taskScopeKey(root, task)) ?? EMPTY_TASK_TURNS;
  }

  subscribeTurn(root: string, task: string, turn: string, listener: () => void) {
    const key = turnEntryKey(root, task, turn);
    const set = this.turnListeners.get(key) ?? new Set();
    this.turnListeners.set(key, set);
    set.add(listener);
    return () => { set.delete(listener); if (!set.size) this.turnListeners.delete(key); };
  }

  subscribeTask(root: string, task: string, listener: () => void) {
    const scope = taskScopeKey(root, task);
    const set = this.taskListeners.get(scope) ?? new Set();
    this.taskListeners.set(scope, set);
    set.add(listener);
    return () => { set.delete(listener); if (!set.size) this.taskListeners.delete(scope); };
  }
}

const streamedStores = new WeakMap<QueryClient, StreamedTurnStore>();
function streamedStore(client: QueryClient): StreamedTurnStore {
  let store = streamedStores.get(client);
  if (!store) streamedStores.set(client, store = new StreamedTurnStore());
  return store;
}

/** Record live or just-settled turn snapshots from the SSE index/patch stream for handoff to history readers. */
export function recordStreamedTurns(client: QueryClient, root: string, pv: number, turns: Iterable<readonly [string, LiveWorkingTurnDTO]>, notify = true): () => void {
  return streamedStore(client).record(root, pv, turns, notify);
}

/** Discard streamed turn snapshots when the workspace scope or cache is cleared. */
export function clearStreamedTurns(client: QueryClient) {
  streamedStores.get(client)?.clear();
}

/** Subscribe to the latest SSE-streamed snapshot of one turn, if any. */
export function useStreamedTurn(root: string, task: string, turn: string): StreamedTurn | null {
  const client = useQueryClient();
  const store = streamedStore(client);
  const subscribe = useCallback((listener: () => void) => root && task && turn ? store.subscribeTurn(root, task, turn, listener) : () => {}, [store, root, task, turn]);
  const snapshot = useCallback(() => root && task && turn ? store.getTurn(root, task, turn) : null, [store, root, task, turn]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Subscribe to all SSE-streamed turn snapshots currently held for one Task. */
export function useTaskStreamedTurns(root: string, task: string): ReadonlyMap<string, StreamedTurn> {
  const client = useQueryClient();
  const store = streamedStore(client);
  const subscribe = useCallback((listener: () => void) => root && task ? store.subscribeTask(root, task, listener) : () => {}, [store, root, task]);
  const snapshot = useCallback(() => root && task ? store.getTaskTurns(root, task) : EMPTY_TASK_TURNS, [store, root, task]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * Resolve one turn's effective head and work across HTTP history/detail reads and SSE streamed snapshots using their
 * canonical projection versions (`sourcePv`) and `TurnWork.version`. Full HTTP detail wins once it matches the target
 * version; otherwise the streamed snapshot bridges the gap without falling back to stale details or a skeleton.
 */
export function resolveTurnWork(input: {
  historyHead?: TurnHead;
  historyPv?: number;
  fetched?: TurnWork | null;
  fetchedPv?: number;
  streamed?: StreamedTurn | null;
}): { head: TurnHead | undefined; work: TurnWork | undefined; gone: boolean } {
  const { historyHead, historyPv, fetched, fetchedPv, streamed } = input;
  const streamedAhead = !!streamed && (!historyHead || historyPv === undefined || streamed.pv > historyPv);
  const head = streamedAhead ? streamed.head : (historyHead ?? streamed?.head);
  const wanted = head?.version;
  let work: TurnWork | undefined;
  if (fetched && wanted !== undefined && fetched.version === wanted) {
    work = fetched;
  } else if (streamed && wanted !== undefined && streamed.work.version === wanted) {
    work = streamed.work;
  } else if (fetched && streamed) {
    work = fetchedPv !== undefined && fetchedPv >= streamed.pv ? fetched : streamed.work;
  } else {
    work = fetched ?? streamed?.work;
  }
  return { head, work, gone: !work && fetched === null };
}
