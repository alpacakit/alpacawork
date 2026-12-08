import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { admitsRead, captureReadBoundary, readIndex, readQuery, readRefused } from './read-model';
import { assessRead, heldReadIsCurrent, onReadEvent, recheckHeldRead, resources } from './resources';
import { useConnection } from './connection';

/** Read ahead on pointer intent or for the next card, in that order. */
type Intent = 'pointed' | 'next';
const RANK: Record<Intent, number> = { pointed: 0, next: 1 };
type Wanted = { key: QueryKey; intent: Intent };
// Leave time for the opened card to draw before fetching cards the user might open next.
const NEXT_CARD_PAUSE_MS = 650;

export type ReadScheduler = {
  /** A Task was opened in the reader: its view and files, and its History on the reports pane, are read now, before anything ahead. */
  opened(id: string, history: boolean): void;
  /** The cards that come next (the list's next row, the next questions): read ahead, after what is open. */
  next(ids: readonly string[]): void;
  /** A pointer rests on (or a key or finger chose) a Task's link: what opening it shows, its view, files and History, is read ahead first. */
  pointed(id: string): void;
  stop(): void;
};

const schedulers = new WeakMap<QueryClient, ReadScheduler>();
/** The client's one scheduler; a client without a started one reads nothing ahead. */
export const readScheduler = (client: QueryClient): ReadScheduler | undefined => schedulers.get(client);

/**
 * The one owner of reading ahead. Opened tasks are read first. Pointer intent and the reader's next cards can ask
 * for reads one at a time, while the feed is live and the tab is visible. A closed reader keeps its acquired data
 * and catches up when opened. A History is read ahead as its newest events alone.
 */
export function startReadScheduler(client: QueryClient, host: Window = window): () => void {
  const wanted = new Map<string, Wanted>();
  let opening: Promise<unknown> | undefined, running = false, stopped = false;
  let nextTimer: number | undefined;
  const hash = (key: QueryKey) => JSON.stringify(key);
  const root = () => readIndex(client)?.root;
  const viewKey = (id: string) => resources.taskView(root() ?? '', id).queryKey;
  const historyKey = (id: string) => resources.history(root() ?? '', id).queryKey;
  const filesKey = (id: string) => resources.taskFiles(root() ?? '', id).queryKey;
  /** What opening a Task shows: its view and its folder's files, and its History where asked. */
  const opens = (id: string, history = true) => [viewKey(id), filesKey(id), ...(history ? [historyKey(id)] : [])];
  const read = (key: QueryKey) => {
    const held = readQuery(client, key);
    // The feed cannot vouch for a held read while it is not live (a return to the page, a restored copy): read it now
    // even where it matches the retained list. A live feed leaves a current read alone.
    if (held && !heldReadIsCurrent(client, held)) return recheckHeldRead(client, key);
    const [kind, at, id] = [key[0], String(key[1]), String(key[2])];
    const options = kind === 'task' ? resources.taskView(at, id) : kind === 'task-files' ? resources.taskFiles(at, id) : resources.history(at, id);
    return client.prefetchQuery({ ...options, retry: false } as Parameters<typeof client.prefetchQuery>[0]);
  };
  /** A queued read is only useful while its query still needs the resource. */
  const due = ({ key }: Wanted) => {
    const query = readQuery(client, key);
    if (!admitsRead(client, key, captureReadBoundary(client))) return false;
    return !query || !readRefused(query) && query.state.fetchStatus === 'idle' && assessRead(client, query).needsRead;
  };
  const allowed = () => !stopped && host.document.visibilityState !== 'hidden' && !useConnection.getState().offline
    && useConnection.getState().state === 'live';
  const want = (key: QueryKey, intent: Intent) => {
    if (!root() || key[1] !== root()) return;
    const at = hash(key), held = wanted.get(at);
    if (held && RANK[held.intent] <= RANK[intent]) return;
    wanted.set(at, { key, intent });
  };
  async function pump() {
    if (running) return;
    running = true;
    try {
      while (allowed() && wanted.size) {
        if (opening) { await opening; continue; }
        const [at, next] = [...wanted].sort(([, a], [, b]) => RANK[a.intent] - RANK[b.intent])[0]!;
        wanted.delete(at);
        if (!due(next)) continue;
        // One at a time; Query owns the result and its error, so nothing is retried here.
        await read(next.key).catch(() => {});
      }
    } finally { running = false; }
  }
  const scheduler: ReadScheduler = {
    opened(id, history) {
      const index = readIndex(client);
      if (stopped || !index) return;
      const keys = opens(id, history);
      for (const key of keys) wanted.delete(hash(key));
      const reads = Promise.allSettled(keys.map(key => read(key)));
      const mine = opening = reads.finally(() => { if (opening === mine) opening = undefined; void pump(); });
    },
    next(ids) {
      host.clearTimeout(nextTimer);
      for (const [key, queued] of wanted) if (queued.intent === 'next') wanted.delete(key);
      if (stopped || !ids.length) return;
      nextTimer = host.setTimeout(() => {
        for (const id of ids) for (const key of opens(id)) want(key, 'next');
        void pump();
      }, NEXT_CARD_PAUSE_MS);
    },
    pointed(id) {
      // The pointer has moved on: what it rested on before and is still unread is no longer what is opened next.
      for (const [at, queued] of wanted) if (queued.intent === 'pointed') wanted.delete(at);
      for (const key of opens(id)) want(key, 'pointed');
      void pump();
    },
    stop() { stopped = true; host.clearTimeout(nextTimer); wanted.clear(); },
  };
  const stopLive = onReadEvent(client, event => {
    if (event.kind === 'clear') { host.clearTimeout(nextTimer); wanted.clear(); }
    if (event.kind === 'live') void pump();
  });
  const resume = () => { if (host.document.visibilityState !== 'hidden') void pump(); };
  host.document.addEventListener('visibilitychange', resume);
  const stopConnection = useConnection.subscribe(resume);
  schedulers.set(client, scheduler);
  return () => {
    scheduler.stop(); stopLive(); stopConnection(); host.document.removeEventListener('visibilitychange', resume);
    if (schedulers.get(client) === scheduler) schedulers.delete(client);
  };
}
