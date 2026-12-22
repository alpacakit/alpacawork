import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { deliverableReference } from '@alpacawork/contract/report-media';
import { markdownMedia } from '@/domain/markdown';
import { taskAutomationRunsAhead } from '@/features/automations/home-data';
import { cachedFrameMedia, unansweredFrameReads, type ParsedDeliverableRef } from '@/features/reader/deliverable-data';
import { measureMedia } from '@/features/reader/media-size';
import { taskDeliverablesOptions } from './deliverables';
import { historyWindow, type HistoryData, type HistoryWindow } from './history-window';
import { readIndex, readQuery } from './read-model';
import { cancelResourceRead, heldReadIsCurrent, onReadEvent, recheckHeldRead, resources, taskShownOptions } from './resources';
import { turnResources } from './turns';
import { useConnection } from './connection';

// At most one batched read for the newest worked turns of the opened History.
const OPENING_TURNS_PREFETCH_MAX = 8;
// The deliverable frames of the report that stands open, as many as its first screens hold.
const OPENING_FRAMES_PREFETCH_MAX = 4;

type ReadScheduler = {
  /** The person is about to open this Task (a pointer rests on its row): start what opening it reads. */
  ahead(id: string, history: boolean): void;
  /** The pointer left without opening it: what is still on its way is dropped. */
  passed(): void;
  opened(id: string, history: boolean): void;
  closed(): void;
};

const schedulers = new WeakMap<QueryClient, ReadScheduler>();
export const readScheduler = (client: QueryClient): ReadScheduler | undefined => schedulers.get(client);

/** The deliverables embedded in what stands open when the Task opens: its newest report, and a question still asked. */
function openingFrames({ events }: HistoryWindow) {
  const newest = events.find(event => event.state && event.summary && event.author?.kind !== 'member');
  return events.filter(event => event === newest || event.open)
    .flatMap(event => markdownMedia(event.summary ?? ''))
    .flatMap(medium => 'path' in medium ? deliverableReference(medium.path) ?? [] : []).slice(0, OPENING_FRAMES_PREFETCH_MAX);
}

/**
 * Start reading a Task before its reader draws: the one pointed at, then the one opened, by the same steps. The
 * reader's Queries join these reads, so opening a Task pointed at asks for nothing twice.
 */
export function startReadScheduler(client: QueryClient): () => void {
  type Opening = { root: string; id: string; pending: Set<QueryKey> };
  let shown: Opening | null = null, pointed: Opening | null = null;
  const read = (opening: Opening, key: QueryKey) => {
    const held = readQuery(client, key);
    opening.pending.add(key);
    return (held && held.state.data !== undefined && !heldReadIsCurrent(client, held) ? recheckHeldRead(client, key)
      : client.prefetchQuery({ ...taskShownOptions(key), retry: false } as Parameters<typeof client.prefetchQuery>[0]))
      .finally(() => opening.pending.delete(key));
  };
  const wanted = (opening: Opening) => !useConnection.getState().offline && document.visibilityState !== 'hidden'
    && (shown === opening || pointed === opening) && readIndex(client)?.root === opening.root;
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
  const followFrame = async (opening: Opening, ref: ParsedDeliverableRef) => {
    const from = { root: opening.root, queryClient: client };
    for (let step = 0; step < 2 && wanted(opening); step++)
      await Promise.all(unansweredFrameReads(ref, from).map(options => follow(opening, options)));
    if (wanted(opening)) cachedFrameMedia(ref, from).forEach(measureMedia);
  };
  const followView = (opening: Opening) => {
    const { root, id } = opening;
    if (!wanted(opening)) return;
    const view = readQuery(client, resources.taskView(root, id).queryKey)?.state.data as { deliverableCount?: number } | undefined;
    if (view?.deliverableCount) void follow(opening, taskDeliverablesOptions(root, id));
  };
  /**
   * As soon as the Task's History arrives, read what it draws besides: its checklist, the newest worked turns (one
   * batched `task/turns` read) and the frames of the report standing open. Each would otherwise wait for the feed to
   * mount, and move what is already drawn when it came.
   */
  const followHistory = (opening: Opening) => {
    const { root, id } = opening;
    if (!wanted(opening)) return;
    const query = readQuery(client, resources.history(root, id).queryKey);
    if (!query || query.state.status === 'error') return;
    const window = historyWindow(query.state.data as HistoryData | undefined);
    if (!window) return;
    if (window.checklist !== undefined)
      followVersion<{ of: string }>(opening, turnResources.checklist(root, id, window.checklist), held => held.of, window.checklist);
    const top = Object.entries(window.turns ?? {})
      .filter(([, head]) => head.seats > 0)
      .sort(([, a], [, b]) => (Date.parse(b.from) - Date.parse(a.from)) || b.from.localeCompare(a.from))
      .slice(0, OPENING_TURNS_PREFETCH_MAX);
    for (const [turnKey, head] of top)
      followVersion<{ work?: { version?: string } | null }>(opening, turnResources.work(root, id, turnKey), held => held.work?.version ?? '', head.version);
    for (const frame of openingFrames(window)) void followFrame(opening, frame);
  };
  const start = (opening: Opening, history: boolean) => {
    const { root, id } = opening;
    void read(opening, resources.taskView(root, id).queryKey).then(() => followView(opening), () => {});
    void read(opening, resources.taskFiles(root, id).queryKey).catch(() => {});
    const runs = taskAutomationRunsAhead(client, root, id, readIndex(client)!.automationsVersion);
    if (runs) void follow(opening, runs);
    if (history) void read(opening, resources.history(root, id).queryKey).then(() => followHistory(opening), () => {});
  };
  const leave = (opening: Opening | null) => {
    // A mounted reader owns any read it joined; its observers release it when they unmount.
    for (const key of opening?.pending ?? []) {
      const query = readQuery(client, key);
      if (!query?.isActive()) cancelResourceRead(query);
    }
  };
  const close = () => {
    const left = [shown, pointed];
    shown = pointed = null;
    left.forEach(leave);
  };
  schedulers.set(client, {
    ahead(id, history) {
      const root = readIndex(client)?.root;
      if (!root || pointed?.id === id && pointed.root === root || useConnection.getState().offline) return;
      const left = pointed;
      pointed = { root, id, pending: new Set() };
      leave(left);
      start(pointed, history);
    },
    passed() {
      const left = pointed;
      pointed = null;
      leave(left);
    },
    opened(id, history) {
      const root = readIndex(client)?.root;
      if (!root) return;
      const left = shown;
      shown = [shown, pointed].find(opening => opening?.id === id && opening.root === root) ?? { root, id, pending: new Set() };
      if (shown === pointed) pointed = null;
      if (left !== shown) leave(left);
      start(shown, history);
    },
    closed: close,
  });
  const stop = onReadEvent(client, event => { if (event.kind === 'clear') close(); });
  return () => {
    close();
    stop();
    schedulers.delete(client);
  };
}
