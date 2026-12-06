import type { TurnHead, TurnWork } from '@alpacawork/contract';
import type { LiveWorkingTurnDTO } from '@alpacawork/contract/control';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

export type StreamedTurn = { readonly head: TurnHead; readonly work: TurnWork; readonly pv: number };
const STREAMED_TURNS_MAX = 64;
const EMPTY_TASK_TURNS: ReadonlyMap<string, StreamedTurn> = new Map();
const turnEntryKey = (root: string, task: string, turn: string) => `${root}\0${task}\0${turn}`;
const taskScopeKey = (root: string, task: string) => `${root}\0${task}`;
let readActiveHistoryTask: (() => string | null) | null = null;
const liveStores = new Set<WeakRef<StreamedTurnStore>>();

/** Register a live reader for the task currently open on the History pane (null on other panes or when closed). */
export function setActiveHistoryReader(read: () => string | null) {
  readActiveHistoryTask = read;
}

/** Notify all live streamed-turn stores when the active History task changes (e.g. switching to Files or closing reader). */
export function notifyActiveHistoryChange() {
  for (const ref of liveStores) {
    const store = ref.deref();
    if (!store) { liveStores.delete(ref); continue; }
    store.onActiveHistoryChange();
  }
}

class StreamedTurnStore {
  private readonly entries = new Map<string, { root: string; task: string; turn: string; value: StreamedTurn }>();
  private readonly byTask = new Map<string, Map<string, StreamedTurn>>();
  private readonly turnListeners = new Map<string, Set<() => void>>();
  private readonly taskListeners = new Map<string, Set<() => void>>();
  /** Active per-turn reading pins (`pin: true` subscribers) keyed by `turnEntryKey`. */
  private readonly pinnedTurnCounts = new Map<string, number>();
  /** Ref-count of mounted History views that completed initial render, keyed by `taskScopeKey`. */
  private readonly renderedHistory = new Map<string, number>();
  /** Single live turn handed off from WorkingCard to History on an open History pane, keyed by `taskScopeKey`. */
  private readonly handoffTurns = new Map<string, string>();
  private evictQueued = false;

  private isPinned(key: string, scope: string, entry: { task: string; turn: string }): boolean {
    if ((this.pinnedTurnCounts.get(key) ?? 0) > 0) return true;
    const active = readActiveHistoryTask?.() ?? null;
    if (active === null || active !== entry.task) return false;
    // Before History completes its initial render, protect turns needed for first paint (including linked targets).
    if ((this.renderedHistory.get(scope) ?? 0) === 0) return true;
    // After initial render, protect only the single live turn currently handing off from WorkingCard to History.
    return this.handoffTurns.get(scope) === entry.turn;
  }

  private removeEntry(key: string, notifyTurns: Set<string>, notifyTasks: Set<string>) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    const scope = taskScopeKey(entry.root, entry.task);
    const existing = this.byTask.get(scope);
    if (existing) {
      const nextTask = new Map(existing);
      nextTask.delete(entry.turn);
      if (nextTask.size) this.byTask.set(scope, nextTask);
      else this.byTask.delete(scope);
      notifyTasks.add(scope);
    }
    notifyTurns.add(key);
  }

  private evict(notifyTurns: Set<string>, notifyTasks: Set<string>) {
    while (this.entries.size > STREAMED_TURNS_MAX) {
      let victim: string | undefined;
      for (const [key, entry] of this.entries) {
        if (!this.isPinned(key, taskScopeKey(entry.root, entry.task), entry)) {
          victim = key;
          break;
        }
      }
      if (victim === undefined) break;
      this.removeEntry(victim, notifyTurns, notifyTasks);
    }
  }

  private evictAndFlush() {
    const notifyTurns = new Set<string>(), notifyTasks = new Set<string>();
    this.evict(notifyTurns, notifyTasks);
    this.flush(notifyTurns, notifyTasks);
  }

  /** Defer eviction after a turn unsubscribes so same-commit WorkingCard -> WorkRow handoff re-pins first. */
  private scheduleEvict() {
    if (this.evictQueued) return;
    this.evictQueued = true;
    queueMicrotask(() => {
      this.evictQueued = false;
      this.evictAndFlush();
    });
  }

  private flush(notifyTurns: Set<string>, notifyTasks: Set<string>) {
    for (const key of notifyTurns) this.turnListeners.get(key)?.forEach(listener => listener());
    for (const scope of notifyTasks) this.taskListeners.get(scope)?.forEach(listener => listener());
  }

  onActiveHistoryChange() {
    const active = readActiveHistoryTask?.() ?? null;
    for (const scope of [...this.handoffTurns.keys()]) {
      const task = scope.slice(scope.indexOf('\0') + 1);
      if (active === null || task !== active) this.handoffTurns.delete(scope);
    }
    this.evictAndFlush();
  }

  markHistoryRendered(root: string, task: string): () => void {
    const scope = taskScopeKey(root, task);
    this.renderedHistory.set(scope, (this.renderedHistory.get(scope) ?? 0) + 1);
    this.evictAndFlush();
    return () => {
      const next = (this.renderedHistory.get(scope) ?? 0) - 1;
      if (next > 0) this.renderedHistory.set(scope, next);
      else this.renderedHistory.delete(scope);
    };
  }

  pinHandoffTurn(root: string, task: string, turn: string) {
    const active = readActiveHistoryTask?.() ?? null;
    if (active !== null && active !== task) return;
    this.handoffTurns.set(taskScopeKey(root, task), turn);
  }

  record(root: string, pv: number, turns: Iterable<readonly [string, LiveWorkingTurnDTO]>, notify = true): () => void {
    const notifyTurns = new Set<string>(), notifyTasks = new Set<string>();
    for (const [task, dto] of turns) {
      const key = turnEntryKey(root, task, dto.key), scope = taskScopeKey(root, task);
      const prior = this.entries.get(key)?.value;
      // Strict monotonic retention: never roll back a streamed turn to an older projection version or churn on identical re-delivery.
      if (prior && (prior.pv > pv || prior.head.version === dto.head.version && prior.head.live === dto.head.live && prior.work.version === dto.work.version)) continue;
      const value: StreamedTurn = { head: dto.head, work: dto.work, pv };
      this.entries.delete(key);
      this.entries.set(key, { root, task, turn: dto.key, value });
      const nextTask = new Map(this.byTask.get(scope));
      nextTask.set(dto.key, value);
      this.byTask.set(scope, nextTask);
      notifyTurns.add(key);
      notifyTasks.add(scope);
    }
    this.evict(notifyTurns, notifyTasks);
    const flush = () => this.flush(notifyTurns, notifyTasks);
    if (notify) flush();
    return flush;
  }

  /** Release a streamed snapshot once both History and HTTP turn detail satisfy the shared caught-up rule. */
  reconcile(root: string, task: string, turn: string, evidence: Omit<TurnWorkComparisonInput, 'streamed'>) {
    const key = turnEntryKey(root, task, turn);
    const entry = this.entries.get(key);
    if (!entry) return;
    if (!assessStreamedTurn({ ...evidence, streamed: entry.value }).canRelease) return;
    const scope = taskScopeKey(root, task);
    if (this.handoffTurns.get(scope) === turn) this.handoffTurns.delete(scope);
    const notifyTurns = new Set<string>(), notifyTasks = new Set<string>();
    this.removeEntry(key, notifyTurns, notifyTasks);
    this.flush(notifyTurns, notifyTasks);
  }

  clear() {
    this.handoffTurns.clear();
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

  subscribeTurn(root: string, task: string, turn: string, listener: () => void, pin = false) {
    const key = turnEntryKey(root, task, turn);
    const set = this.turnListeners.get(key) ?? new Set();
    this.turnListeners.set(key, set);
    set.add(listener);
    if (pin) this.pinnedTurnCounts.set(key, (this.pinnedTurnCounts.get(key) ?? 0) + 1);
    return () => {
      set.delete(listener);
      if (!set.size) this.turnListeners.delete(key);
      if (pin) {
        const next = (this.pinnedTurnCounts.get(key) ?? 0) - 1;
        if (next > 0) this.pinnedTurnCounts.set(key, next);
        else {
          this.pinnedTurnCounts.delete(key);
          this.scheduleEvict();
        }
      }
    };
  }

  /** Heading-only list subscription: observes updates without pinning every turn of the task against eviction. */
  subscribeTask(root: string, task: string, listener: () => void) {
    const scope = taskScopeKey(root, task);
    const set = this.taskListeners.get(scope) ?? new Set();
    this.taskListeners.set(scope, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) this.taskListeners.delete(scope);
    };
  }
}

const streamedStores = new WeakMap<QueryClient, StreamedTurnStore>();
function streamedStore(client: QueryClient): StreamedTurnStore {
  let store = streamedStores.get(client);
  if (!store) {
    store = new StreamedTurnStore();
    streamedStores.set(client, store);
    liveStores.add(new WeakRef(store));
  }
  return store;
}

/** Record live or just-settled turn snapshots from the SSE index/patch stream for handoff to history readers. */
export function recordStreamedTurns(client: QueryClient, root: string, pv: number, turns: Iterable<readonly [string, LiveWorkingTurnDTO]>, notify = true): () => void {
  return streamedStore(client).record(root, pv, turns, notify);
}

/** Release a streamed turn snapshot once HTTP History and turn detail reads satisfy the shared caught-up rule. */
export function reconcileStreamedTurn(client: QueryClient, root: string, task: string, turn: string, evidence: Omit<TurnWorkComparisonInput, 'streamed'>) {
  streamedStores.get(client)?.reconcile(root, task, turn, evidence);
}

/** Keep a single live turn protected across WorkingCard -> WorkRow handoff while staying on the task's History pane. */
export function pinHandoffTurn(client: QueryClient, root: string, task: string, turn: string) {
  if (!root || !task || !turn) return;
  streamedStore(client).pinHandoffTurn(root, task, turn);
}

/** Release initial-boot task protection once History has completed its first screen render so only read turns stay pinned. */
export function useHistoryRendered(root: string, task: string, ready: boolean) {
  const client = useQueryClient();
  const store = streamedStore(client);
  useEffect(() => {
    if (!ready || !root || !task) return;
    return store.markHistoryRendered(root, task);
  }, [store, root, task, ready]);
}

/** Discard streamed turn snapshots when the workspace scope or cache is cleared. */
export function clearStreamedTurns(client: QueryClient) {
  streamedStores.get(client)?.clear();
}

/** Subscribe to the latest SSE-streamed snapshot of one turn; pass `pin: true` only for actively read turns. */
export function useStreamedTurn(root: string, task: string, turn: string, pin = false): StreamedTurn | null {
  const client = useQueryClient();
  const store = streamedStore(client);
  const subscribe = useCallback((listener: () => void) => root && task && turn ? store.subscribeTurn(root, task, turn, listener, pin) : () => {}, [store, root, task, turn, pin]);
  const snapshot = useCallback(() => root && task && turn ? store.getTurn(root, task, turn) : null, [store, root, task, turn]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Subscribe to all SSE-streamed turn snapshots currently held for one Task (passive heading observer; does not pin). */
export function useTaskStreamedTurns(root: string, task: string): ReadonlyMap<string, StreamedTurn> {
  const client = useQueryClient();
  const store = streamedStore(client);
  const subscribe = useCallback((listener: () => void) => root && task ? store.subscribeTask(root, task, listener) : () => {}, [store, root, task]);
  const snapshot = useCallback(() => root && task ? store.getTaskTurns(root, task) : EMPTY_TASK_TURNS, [store, root, task]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export type TurnWorkComparisonInput = {
  historyHead?: TurnHead;
  historyPv?: number;
  fetched?: TurnWork | null;
  fetchedPv?: number;
  streamed?: StreamedTurn | null;
};

/**
 * Single shared comparison rule deciding both display preference (`resolveTurnWork`) and store release (`reconcile`):
 * - `historyCaughtUp`: HTTP History either matches the streamed head's exact `(version, live)` state (covering reconnect
 *   re-delivery stamped with a newer global `sourcePv` for an unchanged turn) or is proven at/beyond `streamed.pv`.
 * - `detailCaughtUp`: HTTP turn detail matches `streamed.work.version`, or both History and detail are proven at/beyond `streamed.pv`.
 * - `canRelease`: true only when both History and detail are caught up with authenticated HTTP evidence (never while either
 *   is older, missing, or unproven).
 */
export function assessStreamedTurn(input: TurnWorkComparisonInput): {
  historyCaughtUp: boolean;
  detailCaughtUp: boolean;
  canRelease: boolean;
} {
  const { historyHead, historyPv, fetched, fetchedPv, streamed } = input;
  if (!streamed) return { historyCaughtUp: true, detailCaughtUp: true, canRelease: false };
  const historyMatchesHead = !!historyHead
    && historyHead.version === streamed.head.version
    && historyHead.live === streamed.head.live;
  const historyProvenAtPv = !!historyHead && historyPv !== undefined && historyPv >= streamed.pv;
  const historyCaughtUp = historyMatchesHead || historyProvenAtPv;

  const detailMatchesWork = !!fetched && fetched.version === streamed.work.version;
  const detailProvenAtPv = fetchedPv !== undefined && fetchedPv >= streamed.pv;
  const detailCaughtUp = detailMatchesWork || (historyProvenAtPv && detailProvenAtPv);
  const canRelease = historyCaughtUp && detailCaughtUp && historyPv !== undefined && (fetchedPv !== undefined || detailMatchesWork);
  return { historyCaughtUp, detailCaughtUp, canRelease };
}

/**
 * Resolve one turn's effective head and work across HTTP history/detail reads and SSE streamed snapshots using the shared
 * `assessStreamedTurn` rule. Full HTTP detail wins once it matches the target version; otherwise the streamed snapshot
 * bridges the gap without falling back to stale details or a skeleton.
 */
export function resolveTurnWork(input: TurnWorkComparisonInput): { head: TurnHead | undefined; work: TurnWork | undefined; gone: boolean } {
  const { historyHead, fetched, fetchedPv, streamed } = input;
  const { historyCaughtUp } = assessStreamedTurn(input);
  const head = !historyCaughtUp && streamed ? streamed.head : (historyHead ?? streamed?.head);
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
