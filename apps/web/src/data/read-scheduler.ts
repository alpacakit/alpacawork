import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { historyWindow, type HistoryData } from './history-window';
import { readIndex, readQuery } from './read-model';
import { heldReadIsCurrent, onReadEvent, recheckHeldRead, resources, taskShownOptions } from './resources';
import { turnResources } from './turns';
import { useConnection } from './connection';

// At most one batched read for the newest worked turns of the opened History.
const OPENING_TURNS_PREFETCH_MAX = 8;

type ReadScheduler = {
  opened(id: string, history: boolean): void;
  closed(): void;
};

const schedulers = new WeakMap<QueryClient, ReadScheduler>();
export const readScheduler = (client: QueryClient): ReadScheduler | undefined => schedulers.get(client);

/** Start reading the selected Task before its reader draws. The reader's Queries join these reads. */
export function startReadScheduler(client: QueryClient): () => void {
  type Opening = { root: string; id: string; pendingTurns: Set<QueryKey> };
  let openedHistory: Opening | null = null;
  const read = (key: QueryKey) => {
    const held = readQuery(client, key);
    if (held && held.state.data !== undefined && !heldReadIsCurrent(client, held)) return recheckHeldRead(client, key);
    return client.prefetchQuery({ ...taskShownOptions(key), retry: false } as Parameters<typeof client.prefetchQuery>[0]);
  };
  /**
   * Prefetch the newest worked turns as soon as an opened task's History arrives, so `TurnWork` attaches to an
   * in-flight or resolved batched `task/turns` read instead of waiting for feed mount and intersection observation.
   */
  const prefetchOpeningTurns = (opening: Opening) => {
    const { id, root, pendingTurns } = opening;
    if (useConnection.getState().offline || document.visibilityState === 'hidden') return;
    if (openedHistory !== opening || readIndex(client)?.root !== root) return;
    const query = readQuery(client, resources.history(root, id).queryKey);
    if (!query || query.state.status === 'error') return;
    const turns = historyWindow(query.state.data as HistoryData | undefined)?.turns;
    if (!turns) return;
    const top = Object.entries(turns)
      .filter(([, head]) => head.seats > 0)
      .sort(([, a], [, b]) => (Date.parse(b.from) - Date.parse(a.from)) || b.from.localeCompare(a.from))
      .slice(0, OPENING_TURNS_PREFETCH_MAX);
    for (const [turnKey, head] of top) {
      const options = turnResources.work(root, id, turnKey);
      const existing = readQuery(client, options.queryKey);
      if (existing?.state.fetchStatus === 'fetching') continue;
      const held = existing?.state.data as { work?: { version?: string } | null } | undefined;
      if (held !== undefined && (held.work?.version ?? '') === head.version) continue;
      pendingTurns.add(options.queryKey);
      void client.prefetchQuery({
        ...options,
        ...(held !== undefined ? { staleTime: 0 } : {}),
        retry: false,
      }).finally(() => pendingTurns.delete(options.queryKey));
    }
  };
  const close = () => {
    const closing = openedHistory;
    openedHistory = null;
    if (!closing) return;
    // A mounted History owns any read it joined; its observers release it when they unmount.
    for (const key of closing.pendingTurns) {
      if (!readQuery(client, key)?.isActive()) void client.cancelQueries({ queryKey: key, exact: true });
    }
  };
  const visibility = () => { if (document.visibilityState === 'hidden') close(); };
  document.addEventListener('visibilitychange', visibility);
  schedulers.set(client, {
    opened(id, history) {
      const root = readIndex(client)?.root;
      if (!root) return;
      close();
      const opening = history ? { root, id, pendingTurns: new Set<QueryKey>() } : null;
      openedHistory = opening;
      void read(resources.taskView(root, id).queryKey).catch(() => {});
      void read(resources.taskFiles(root, id).queryKey).catch(() => {});
      if (opening) void read(resources.history(root, id).queryKey).then(() => prefetchOpeningTurns(opening), () => {});
    },
    closed: close,
  });
  const stop = onReadEvent(client, event => { if (event.kind === 'clear') close(); });
  return () => {
    close();
    stop();
    document.removeEventListener('visibilitychange', visibility);
    schedulers.delete(client);
  };
}
