import type { Query as QueryRecord, QueryClient, QueryKey } from '@tanstack/react-query';
import { admitsRead, captureReadBoundary, readIndex, readMarker, readQuery, readRefused } from './read-model';
import { assessRead, onReadEvent, resources } from './resources';
import { useConnection } from './connection';

type Query = QueryRecord<any, any, any, any>;
/**
 * Why a read is asked for ahead of its reader, the strongest first: a pointer resting on it, the next card, or a held
 * read gone old.
 */
type Intent = 'pointed' | 'next' | 'required';
const RANK: Record<Intent, number> = { pointed: 0, next: 1, required: 2 };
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
 * The one owner of reading ahead. Opened tasks are read first. Pointer intent, the reader's next cards, and new
 * versions of already acquired views and histories can each ask for reads, one at a time, while the feed is live
 * and the tab is visible. An unread or closed History window is read ahead as its newest events alone.
 */
export function startReadScheduler(client: QueryClient, host: Window = window): () => void {
  const wanted = new Map<string, Wanted>();
  const markers = new WeakMap<Query, string | null>();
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
  // A held view or History whose required version rose, and that no reader shows now, is read again ahead of its reader.
  // A folder's files are not: a working Task's list moves every few seconds, and a held one is shown while opening reads it.
  const stopLive = onReadEvent(client, event => {
    if (event.kind === 'clear') { host.clearTimeout(nextTimer); wanted.clear(); return; }
    if (event.kind !== 'live') return;
    const index = readIndex(client);
    if (!index) return;
    for (const query of client.getQueryCache().getAll()) {
      const kind = query.queryKey[0];
      if (kind !== 'task' && kind !== 'task-history' || query.queryKey[1] !== index.root || query.state.data === undefined) continue;
      const marker = readMarker(index, query.queryKey), before = markers.get(query);
      markers.set(query, marker);
      if (before === undefined || before === marker || query.isActive()) continue;
      if (assessRead(client, query).needsRead) want(query.queryKey, 'required');
    }
    void pump();
  });
  // What each read was made against, recorded as it lands, so the next index can say whether that moved.
  const stopCache = client.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    const index = readIndex(client), kind = event.query.queryKey[0];
    if (index && (kind === 'task' || kind === 'task-history')) markers.set(event.query, readMarker(index, event.query.queryKey));
  });
  const resume = () => { if (host.document.visibilityState !== 'hidden') void pump(); };
  host.document.addEventListener('visibilitychange', resume);
  const stopConnection = useConnection.subscribe(resume);
  schedulers.set(client, scheduler);
  return () => {
    scheduler.stop(); stopLive(); stopCache(); stopConnection(); host.document.removeEventListener('visibilitychange', resume);
    if (schedulers.get(client) === scheduler) schedulers.delete(client);
  };
}
