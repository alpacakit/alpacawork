import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { historyWindow, type HistoryData } from './history-window';
import { admitsRead, captureReadBoundary, readIndex, readQuery, readRefused, subscribeReads } from './read-model';
import { assessRead, heldReadIsCurrent, onReadEvent, recheckHeldRead, resources, taskShownOptions } from './resources';
import { turnResources } from './turns';
import { useConnection } from './connection';

/** Read ahead on pointer intent or for the next card, in that order. */
type Intent = 'pointed' | 'next';
const RANK: Record<Intent, number> = { pointed: 0, next: 1 };
type Wanted = { key: QueryKey; intent: Intent };
// What is in view reads next as it draws (its checklist, a turn's work), from where the screen last read: reading ahead
// goes only once the screen has read nothing for this long, and waits again from any read that starts first.
const READ_AHEAD_PAUSE_MS = 650;
// Bounded to one batched `task/turns` request (<= TURNS_READ_MAX) for the newest visible turns on an opened History pane.
const OPENING_TURNS_PREFETCH_MAX = 8;

export type ReadScheduler = {
  /** A Task was opened in the reader: its view and files, and its History on the reports pane, are read now, before anything ahead. */
  opened(id: string, history: boolean): void;
  /** The reader closed (or left its task): late History responses no longer prefetch turn work for it. */
  closed(): void;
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
 * The one owner of reading ahead. Opened tasks are read first. Pointer intent and the reader's next cards can ask for
 * reads one at a time, while the feed is live and the tab is visible, and only once the screen has read nothing for the
 * pause: what the opened Task goes on to read (its checklist, a turn's work, its pictures) keeps the whole line and
 * starts the pause again, so reading ahead never makes what is in view wait. A read that repeats by itself (a host's
 * status, the agents' limits) is not waited for: it comes again, and holding what is read ahead for it would stall it
 * whenever one is out. A closed reader keeps its acquired data and catches up when opened. A History is read ahead as
 * its newest events alone.
 */
export function startReadScheduler(client: QueryClient, host: Window = window): () => void {
  const wanted = new Map<string, Wanted>();
  let running = false, stopped = false;
  // The screen has read nothing since the pause began: only then does what is ahead go. `pauseTimer` runs the pause.
  let free = false, pauseTimer: number | undefined, ours: QueryKey | undefined;
  let openedHistory: { root: string; id: string } | null = null;
  const hash = (key: QueryKey) => JSON.stringify(key);
  const root = () => readIndex(client)?.root;
  const viewKey = (id: string) => resources.taskView(root() ?? '', id).queryKey;
  const historyKey = (id: string) => resources.history(root() ?? '', id).queryKey;
  const filesKey = (id: string) => resources.taskFiles(root() ?? '', id).queryKey;
  /** What opening a Task shows: its view and its folder's files, and its History where asked. */
  const opens = (id: string, history = true) => [viewKey(id), filesKey(id), ...(history ? [historyKey(id)] : [])];
  const read = (key: QueryKey) => {
    const held = readQuery(client, key);
    // A held read the feed cannot vouch for is checked again even where it matches the retained list. One with nothing
    // held is read as before, so a prefetch that failed is asked again when it is wanted.
    if (held && held.state.data !== undefined && !heldReadIsCurrent(client, held)) return recheckHeldRead(client, key);
    return client.prefetchQuery({ ...taskShownOptions(key), retry: false } as Parameters<typeof client.prefetchQuery>[0]);
  };
  /** A queued read is only useful while its query still needs the resource. */
  const due = ({ key }: Wanted) => {
    const query = readQuery(client, key);
    if (!admitsRead(client, key, captureReadBoundary(client))) return false;
    return !query || !readRefused(query) && query.state.fetchStatus === 'idle' && assessRead(client, query).needsRead;
  };
  const allowed = () => !stopped && host.document.visibilityState !== 'hidden' && !useConnection.getState().offline
    && useConnection.getState().state === 'live';
  /** The screen's pictures still coming: they take the same line as a read, and nothing here started them. A picture
   * counts once its first data is in: one out of sight that has not been asked for yet (a lazy one, in some browsers)
   * would otherwise hold the line for ever. */
  const pictures = () => Array.from(host.document.images).filter(image => image.naturalWidth > 0 && !image.complete);
  /** Whether the screen is still reading what is in view: its reads, or its pictures. The read this scheduler has out is
   * not one of them (waiting for it would hold a card's own reads behind itself, one pause apart), and a read the screen
   * asks for again and again (a host's status, the agents' limits) comes back on its own: nothing waits for it. */
  const reading = () => {
    const own = ours && readQuery(client, ours);
    return client.isFetching({ predicate: query => query !== own && !query.observers.some(observer => observer.options.refetchInterval) }) > 0
      || pictures().length > 0;
  };
  /** A read began again: the screen's pause starts over from when it next reads nothing. */
  const hold = () => {
    free = false;
    host.clearTimeout(pauseTimer);
    pauseTimer = undefined;
  };
  /** It reads nothing now: what is ahead may go once it has read nothing for the pause. */
  const rest = () => {
    if (free || pauseTimer !== undefined) return;
    pauseTimer = host.setTimeout(() => { pauseTimer = undefined; free = true; void pump(); }, READ_AHEAD_PAUSE_MS);
  };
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
        // What is in view reads first, and what is ahead waits for the pause: the screen is quiet as it draws, and what
        // it reads next takes that quiet back.
        if (screenReads() || !free) return;
        const [at, next] = [...wanted].sort(([, a], [, b]) => RANK[a.intent] - RANK[b.intent])[0]!;
        wanted.delete(at);
        if (!due(next)) continue;
        // One at a time; Query owns the result and its error, so nothing is retried here. This read is the scheduler's
        // own, not one the screen waits on, so the one after it goes on at once.
        ours = next.key;
        await read(next.key).catch(() => {});
        ours = undefined;
      }
    } finally { running = false; }
  }
  /** Woken when a read or a picture begins or is in, `pump` asks again whether the line is free: a read that began
   * starts the pause over. */
  const woken = () => {
    if (stopped) return;
    screenReads();
    void pump();
  };
  /** The pictures still coming are watched for their end (`once`: the same watch on the same picture is added once, and
   * a picture asked for again is watched again). */
  const expectPictures = () => {
    for (const picture of pictures()) {
      picture.addEventListener('load', woken, { once: true });
      picture.addEventListener('error', woken, { once: true });
    }
  };
  /** What the screen is reading, as the pause counts it: with a read or a picture out, the pause starts over; with none it
   * runs. True while one is out. */
  const screenReads = () => {
    if (reading()) { hold(); expectPictures(); return true; }
    rest();
    return false;
  };
  /**
   * Prefetch the newest worked turns as soon as an opened task's History arrives, so `TurnWork` attaches to an
   * in-flight or resolved batched `task/turns` read instead of waiting for feed mount and intersection observation.
   */
  const prefetchOpeningTurns = (id: string, expectedRoot: string) => {
    if (stopped || useConnection.getState().offline) return;
    if (!openedHistory || openedHistory.id !== id || openedHistory.root !== expectedRoot || root() !== expectedRoot) return;
    const query = readQuery(client, resources.history(expectedRoot, id).queryKey);
    if (!query || query.state.status === 'error') return;
    const turns = historyWindow(query.state.data as HistoryData | undefined)?.turns;
    if (!turns) return;
    const top = Object.entries(turns)
      .filter(([, head]) => head.seats > 0)
      .sort(([, a], [, b]) => (Date.parse(b.from) - Date.parse(a.from)) || b.from.localeCompare(a.from))
      .slice(0, OPENING_TURNS_PREFETCH_MAX);
    for (const [turnKey, head] of top) {
      const options = turnResources.work(expectedRoot, id, turnKey);
      const existing = readQuery(client, options.queryKey);
      if (existing?.state.fetchStatus === 'fetching') continue;
      const held = existing?.state.data as { work?: { version?: string } | null } | undefined;
      if (held !== undefined && (held.work?.version ?? '') === head.version) continue;
      void client.prefetchQuery({
        ...options,
        ...(held !== undefined ? { staleTime: 0 } : {}),
        retry: false,
      }).catch(() => {});
    }
  };
  const scheduler: ReadScheduler = {
    opened(id, history) {
      const index = readIndex(client);
      if (stopped || !index) return;
      openedHistory = history ? { root: index.root, id } : null;
      // Opening is the screen reading what it opens, even where that is all held already and asks for nothing: what is
      // ahead waits for the pause after it.
      hold();
      const keys = opens(id, history);
      const historyReadKey = history ? keys[2] : undefined;
      for (const key of keys) wanted.delete(hash(key));
      // The screen's own opening goes now; what is ahead waits in `pump` for it to settle. All of it held already, the
      // pause starts here rather than at the next notification.
      for (const key of keys) {
        const pending = read(key);
        if (key === historyReadKey) void pending.then(() => prefetchOpeningTurns(id, index.root), () => {});
        else void pending.catch(() => {});
      }
      screenReads();
      void pump();
    },
    closed() {
      openedHistory = null;
    },
    next(ids) {
      for (const [key, queued] of wanted) if (queued.intent === 'next') wanted.delete(key);
      if (stopped || !ids.length) return;
      for (const id of ids) for (const key of opens(id)) want(key, 'next');
      void pump();
    },
    pointed(id) {
      // The pointer has moved on: what it rested on before and is still unread is no longer what is opened next.
      for (const [at, queued] of wanted) if (queued.intent === 'pointed') wanted.delete(at);
      for (const key of opens(id)) want(key, 'pointed');
      void pump();
    },
    stop() { stopped = true; openedHistory = null; hold(); wanted.clear(); },
  };
  const stopQuiet = subscribeReads(client, woken);
  const stopLive = onReadEvent(client, event => {
    if (event.kind === 'clear') { openedHistory = null; wanted.clear(); }
    if (event.kind === 'live') void pump();
  });
  const resume = () => { if (host.document.visibilityState !== 'hidden') woken(); };
  host.document.addEventListener('visibilitychange', resume);
  const stopConnection = useConnection.subscribe(resume);
  schedulers.set(client, scheduler);
  return () => {
    scheduler.stop(); stopQuiet(); stopLive(); stopConnection(); host.document.removeEventListener('visibilitychange', resume);
    if (schedulers.get(client) === scheduler) schedulers.delete(client);
  };
}
