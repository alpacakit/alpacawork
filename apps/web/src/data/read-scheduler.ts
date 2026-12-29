import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { create } from 'zustand';
import { whenIdle } from '@/lib/later';
import { userTurn } from '@alpacawork/contract';
import { turnRecord, type TaskRowDTO } from '@alpacawork/contract/control';
import { deliverableReference, reportEmbed } from '@alpacawork/contract/report-media';
import { markdownMedia } from '@/domain/markdown';
import { FRAMES_WAIT_MS, frameDrawable, readFrame, type ParsedDeliverableRef } from '@/features/reader/deliverable-data';
import { measureMedia, mediaMeasured } from '@/features/reader/media-size';
import { taskDeliverablesOptions } from './deliverables';
import { taskMediaSource } from '@/features/reader/files/file-media';
import { isImage, isVideo, type TaskFile } from '@/domain/task-files';
import { historyWindow, type HistoryData, type HistoryWindow } from './history-window';
import { readIndex, readQuery } from './read-model';
import { cancelResourceRead, heldReadIsCurrent, onReadEvent, recheckHeldRead, resources, taskShownOptions } from './resources';
import { historyVersion, turnResources } from './turns';
import { useConnection } from './connection';

// At most one batched read for the newest worked turns of the opened History.
const OPENING_TURNS_PREFETCH_MAX = 8;
// The pictures, videos and deliverable frames of the report that stands open, as many as its first screens hold.
const OPENING_MEDIA_PREFETCH_MAX = 4;

// Tasks read before anyone opens them (a new turn of the user's, the next card): how many at once, and how many wait.
const AHEAD_READS_MAX = 2;
const AHEAD_QUEUE_MAX = 8;
// How long the next card's reads wait for an idle moment.
const NEXT_IDLE_LIMIT_MS = 2000;

/**
 * The opened Task its reader does not draw yet: the media of its newest report are still on their way (drawn now,
 * they would move what is under them), or, with `stale`, what is held here was read before the turn the list says is
 * the user's, so neither its view nor its History stands for the Task now.
 */
export const useOpeningWait = create<{ task: string | null; stale: boolean }>(() => ({ task: null, stale: false }));

type ReadScheduler = {
  /** The person is about to open this Task (a pointer rests on its row): start what opening it reads. */
  ahead(id: string, history: boolean): void;
  /** The pointer left without opening it: what is still on its way is dropped. */
  passed(): void;
  /** The Task the reader goes on to after the one it shows: read once that one is. */
  next(id: string): void;
  opened(id: string, history: boolean): void;
  closed(): void;
};

const schedulers = new WeakMap<QueryClient, ReadScheduler>();
export const readScheduler = (client: QueryClient): ReadScheduler | undefined => schedulers.get(client);

/** A deliverable embedded in a text, or a picture or video of the opened Task's folder. */
type OpeningMedium = { ref: ParsedDeliverableRef } | { path: string };

/** What is embedded in what stands open when the Task opens: its newest report, and a question still asked. */
function openingMedia({ events }: HistoryWindow, task: string): OpeningMedium[] {
  const newest = events.find(event => event.state && event.summary && event.author?.kind !== 'member');
  return events.filter(event => event === newest || event.open)
    .flatMap(event => markdownMedia(event.summary ?? '').flatMap((medium): OpeningMedium[] => {
      if (medium.kind !== 'file') return [];
      const ref = deliverableReference(medium.path);
      if (ref) return [{ ref }];
      const embed = event.taskId === task ? reportEmbed(medium.path) : null;
      return embed && (isImage(embed.path) || isVideo(embed.path)) ? [{ path: embed.path }] : [];
    })).slice(0, OPENING_MEDIA_PREFETCH_MAX);
}

/**
 * Start reading a Task before its reader draws: the one pointed at, then the one opened, one whose turn has just become
 * the user's, and the next card, all by the same steps. The reader's Queries join these reads, so opening a Task read
 * ahead asks for nothing twice.
 */
export function startReadScheduler(client: QueryClient): () => void {
  type Opening = {
    root: string; id: string; pending: Set<QueryKey>;
    /** Whether the media its text holds have their size, or are no longer waited for. */
    framed: boolean; giveUp?: ReturnType<typeof setTimeout>;
    /** What was held when it opened predates the user's turn, and its view and History are not read again yet. */
    stale: boolean;
    /** The list of its folder's files has been answered, or failed. */
    files: Promise<unknown>;
    /** Its view and History have been answered, or failed. */
    settled: Promise<unknown>;
  };
  const begin = (root: string, id: string, history: boolean): Opening =>
    ({ root, id, pending: new Set(), framed: !history, stale: false, files: Promise.resolve(), settled: Promise.resolve() });
  let shown: Opening | null = null, pointed: Opening | null = null;
  /** Those read ahead of any opening, and the Tasks waiting for their turn to be. */
  const ahead = new Set<Opening>(), queued = new Set<string>();
  /** The user's turns in the list last looked at, by Task. */
  let seen: { root: string; rows: readonly TaskRowDTO[]; turns: Map<string, string> } | null = null;
  const sayWait = () => useOpeningWait.setState({
    task: shown && (shown.stale || !shown.framed) ? shown.id : null, stale: !!shown?.stale });
  const framed = (opening: Opening) => {
    clearTimeout(opening.giveUp);
    opening.framed = true;
    sayWait();
  };
  const read = (opening: Opening, key: QueryKey) => {
    const held = readQuery(client, key);
    opening.pending.add(key);
    return (held && held.state.data !== undefined && !heldReadIsCurrent(client, held) ? recheckHeldRead(client, key)
      : client.prefetchQuery({ ...taskShownOptions(key), retry: false } as Parameters<typeof client.prefetchQuery>[0]))
      .finally(() => opening.pending.delete(key));
  };
  const watching = () => !useConnection.getState().offline && document.visibilityState !== 'hidden';
  const wanted = (opening: Opening) => watching()
    && (shown === opening || pointed === opening || ahead.has(opening)) && readIndex(client)?.root === opening.root;
  /** Reads what an arrived read says the Task shows next. `again`: what is held was read for another version. */
  const follow = (opening: Opening, options: { queryKey: QueryKey }, again = false) => {
    opening.pending.add(options.queryKey);
    return client.prefetchQuery({ ...options, ...(again ? { staleTime: 0 } : {}), retry: false } as Parameters<typeof client.prefetchQuery>[0])
      .finally(() => opening.pending.delete(options.queryKey));
  };
  /** Follow a read of its own version: held at `version` it stands. */
  const followVersion = <T,>(opening: Opening, options: { queryKey: QueryKey }, versionOf: (held: T) => string, version: string) => {
    const held = readQuery(client, options.queryKey)?.state.data as T | undefined;
    if (held === undefined || versionOf(held) !== version) void follow(opening, options, held !== undefined);
  };
  /** An embedded frame's reads (its version, then what that version calls for), then the size of what it shows. */
  const followFrame = (opening: Opening, ref: ParsedDeliverableRef) =>
    readFrame(ref, { root: opening.root, queryClient: client }, () => wanted(opening), options => follow(opening, options));
  /** A file its text embeds, at the address the text draws it from; null while the folder's list does not hold it. */
  const embeddedFile = ({ root, id }: Opening, path: string) => {
    const held = readQuery(client, resources.taskFiles(root, id).queryKey)?.state.data as { files: TaskFile[] } | undefined;
    const file = held?.files.find(file => file.name === path);
    const src = file && file.readable !== false && taskMediaSource(id, path, file).src;
    return src ? { path, src } : null;
  };
  const mediumDrawable = (opening: Opening, medium: OpeningMedium) => {
    if ('ref' in medium) return frameDrawable(medium.ref, { root: opening.root, queryClient: client });
    const file = embeddedFile(opening, medium.path);
    return !!file && mediaMeasured(file);
  };
  /** What tells the size of an embedded medium: a frame's reads, or the file itself once the folder's list names it. */
  const followMedium = async (opening: Opening, medium: OpeningMedium) => {
    if ('ref' in medium) return followFrame(opening, medium.ref);
    await opening.files;
    const file = wanted(opening) && embeddedFile(opening, medium.path);
    if (file) await measureMedia(file);
  };
  /** Its text is here: nothing is waited for when the media in it are too, and only so long when they are not. */
  const awaitMedia = (opening: Opening) => {
    const window = historyWindow(readQuery(client, resources.history(opening.root, opening.id).queryKey)?.state.data as HistoryData | undefined);
    if (opening.framed || !window) return;
    opening.framed = openingMedia(window, opening.id).every(medium => mediumDrawable(opening, medium));
    if (!opening.framed) opening.giveUp ??= setTimeout(framed, FRAMES_WAIT_MS, opening);
  };
  const followView = (opening: Opening) => {
    const { root, id } = opening;
    if (!wanted(opening)) return;
    const view = readQuery(client, resources.taskView(root, id).queryKey)?.state.data as { deliverableCount?: number } | undefined;
    if (view?.deliverableCount) void follow(opening, taskDeliverablesOptions(root, id));
  };
  /**
   * As soon as the Task's History arrives, read what it and the Overview draw besides: the checklist, the Task's
   * figures, the newest worked turns (one batched `task/turns` read) and the media of the report standing open. Each
   * would otherwise wait for the feed or a card to mount, and move what is already drawn when it came.
   */
  const followHistory = (opening: Opening) => {
    const { root, id } = opening;
    const query = readQuery(client, resources.history(root, id).queryKey);
    const window = query?.state.status === 'error' ? undefined : historyWindow(query?.state.data as HistoryData | undefined);
    if (!wanted(opening) || !window) return framed(opening);
    if (shown === opening) awaitMedia(opening);
    if (window.checklist !== undefined)
      followVersion<{ of: string }>(opening, turnResources.checklist(root, id, window.checklist), held => held.of, window.checklist);
    if (window.figures)
      followVersion<{ of: string }>(opening, turnResources.stats(root, id, 'self', window.figures.self), held => held.of, window.figures.self);
    const top = Object.entries(window.turns ?? {})
      .filter(([, head]) => head.seats > 0)
      .sort(([, a], [, b]) => (Date.parse(b.from) - Date.parse(a.from)) || b.from.localeCompare(a.from))
      .slice(0, OPENING_TURNS_PREFETCH_MAX);
    for (const [turnKey, head] of top)
      followVersion<{ work?: { version?: string } | null }>(opening, turnResources.work(root, id, turnKey), held => held.work?.version ?? '', head.version);
    void Promise.all(openingMedia(window, id).map(medium => followMedium(opening, medium))).then(() => framed(opening), () => framed(opening));
  };
  /** The Task's turns, which its Overview lists its checks by: they wait for no other read. One held is kept up by its reader. */
  const readTurnIndex = (opening: Opening) => {
    const options = turnResources.index(opening.root, opening.id, historyVersion(readIndex(client)!, opening.id));
    opening.pending.add(options.queryKey);
    void client.prefetchInfiniteQuery(options).finally(() => opening.pending.delete(options.queryKey));
  };
  const start = (opening: Opening, history: boolean) => {
    const { root, id } = opening;
    const view = read(opening, resources.taskView(root, id).queryKey).then(() => followView(opening), () => {});
    opening.files = read(opening, resources.taskFiles(root, id).queryKey).catch(() => {});
    if (history) readTurnIndex(opening);
    const past = history && read(opening, resources.history(root, id).queryKey).then(() => followHistory(opening), () => framed(opening));
    opening.settled = Promise.allSettled([view, past]);
  };
  /**
   * Whether the record the user's turn waits on is missing from the History held here, which the list has moved past:
   * what is held is then the Task as it was before that turn. A held History that is current, or none at all, is not.
   */
  const predatesTurn = ({ root, id }: Opening) => {
    const turn = turnRecord(readIndex(client)?.tasks.find(task => task.id === id));
    if (!turn || useConnection.getState().offline) return false;
    const query = readQuery(client, resources.history(root, id).queryKey);
    const window = historyWindow(query?.state.data as HistoryData | undefined);
    return !!window && !window.events.some(event => event.id === turn && event.taskId === id) && !heldReadIsCurrent(client, query!);
  };
  /** Read the queued Tasks, newest last, as far as the limit and the screen being looked at allow. */
  const readQueued = () => {
    const root = readIndex(client)?.root;
    for (const id of queued) {
      if (!root || !watching() || ahead.size >= AHEAD_READS_MAX) return;
      queued.delete(id);
      if (shown?.id === id) continue;
      const opening = begin(root, id, true);
      ahead.add(opening);
      start(opening, true);
      void opening.settled.then(() => { ahead.delete(opening); readQueued(); });
    }
  };
  const queue = (id: string) => {
    queued.delete(id);
    queued.add(id);
    if (queued.size > AHEAD_QUEUE_MAX) queued.delete(queued.values().next().value!);
  };
  /**
   * Queue the Tasks whose turn became the user's since the list was last looked at. The first list only says where
   * things stand, and one that arrives while the screen is hidden is looked at when it is shown.
   */
  const noticeTurns = () => {
    const index = readIndex(client);
    if (!index || !watching()) return;
    if (seen?.root !== index.root || seen.rows !== index.tasks) {
      const turns = index.tasks.flatMap(task => {
        const turn = userTurn(task.ball);
        return turn ? [{ id: task.id, key: turn.key, at: Date.parse(turn.at) }] : [];
      });
      // Oldest first: the queue drops from its front, so past the limit those that stand high in the list stay.
      if (seen?.root === index.root)
        for (const { id, key } of turns.sort((a, b) => a.at - b.at)) if (seen.turns.get(id) !== key) queue(id);
      seen = { root: index.root, rows: index.tasks, turns: new Map(turns.map(({ id, key }) => [id, key])) };
    }
    readQueued();
  };
  const leave = (opening: Opening | null) => {
    clearTimeout(opening?.giveUp);
    // A mounted reader owns any read it joined; its observers release it when they unmount.
    for (const key of opening?.pending ?? []) {
      const query = readQuery(client, key);
      if (!query?.isActive() && ![...ahead].some(other => other.pending.has(key))) cancelResourceRead(query);
    }
  };
  const close = () => {
    const left = [shown, pointed];
    shown = pointed = null;
    left.forEach(leave);
    sayWait();
  };
  schedulers.set(client, {
    ahead(id, history) {
      const root = readIndex(client)?.root;
      if (!root || pointed?.id === id && pointed.root === root || useConnection.getState().offline) return;
      const left = pointed;
      pointed = begin(root, id, history);
      leave(left);
      start(pointed, history);
    },
    passed() {
      const left = pointed;
      pointed = null;
      leave(left);
    },
    next(id) {
      const from = shown;
      // Not on the heels of that one's arrival either: taking the next one in would share the frames that draw it.
      void Promise.resolve(from?.settled).then(() => whenIdle(() => {
        if (shown !== from) return;
        queue(id);
        readQueued();
      }, NEXT_IDLE_LIMIT_MS));
    },
    opened(id, history) {
      const root = readIndex(client)?.root;
      if (!root) return;
      const left = shown;
      shown = [shown, pointed, ...ahead].find(opening => opening?.id === id && opening.root === root) ?? begin(root, id, history);
      if (shown === pointed) pointed = null;
      ahead.delete(shown);
      queued.delete(id);
      if (left !== shown) leave(left);
      shown.stale = history && predatesTurn(shown);
      // The frames to wait for are those of the report being read, not of the one held from before.
      if (shown.stale) {
        clearTimeout(shown.giveUp);
        shown.framed = false;
        shown.giveUp = undefined;
      } else awaitMedia(shown);
      sayWait();
      start(shown, history);
      const opening = shown;
      if (opening.stale) void opening.settled.then(() => { opening.stale = false; sayWait(); });
    },
    closed: close,
  });
  const forget = () => {
    ahead.clear();
    queued.clear();
    seen = null;
    close();
  };
  const stop = onReadEvent(client, event => {
    if (event.kind === 'clear') forget();
    else if (event.kind === 'live') noticeTurns();
  });
  document.addEventListener('visibilitychange', noticeTurns);
  noticeTurns();
  return () => {
    forget();
    document.removeEventListener('visibilitychange', noticeTurns);
    stop();
    schedulers.delete(client);
  };
}
