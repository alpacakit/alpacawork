import { readQuery, readIndex, evaluateRead, getReadProof, subscribeReads, taskReadState, serverReadFacts, readEntry, readRefused } from './read-model';
import { liveRead } from './resources';
import { onlineManager, type QueryClient, type QueryKey } from '@tanstack/react-query';

import { validIntentConfirmation, type IntentConfirmation } from './write-intent';
import { create } from "zustand";
import { i18n } from "@alpacawork/i18n";
import type { Connection } from "./feed";

const initialConnection = {
  state: "connecting" as Connection["state"], message: () => i18n.t("workspace.connecting"), failures: 0,
  fresh: false, writable: false, wholes: 0, reconnect: () => {}, refresh: async () => false,
};
/** The feed publishes native/stream reachability together; write access also needs the snapshot. */
type ConnectionStore = Connection & {
  /** Reads stop only where the feed is known out of reach: not merely while a subscription is opening. */
  offline: boolean;
  /** Only resources may publish a live snapshot's write permission. Never restored from disk. */
  fresh: boolean;
  writable: boolean;
  lastReceivedAt?: number;
  /** When the feed last stopped being live: a read received after it was answered under this visit, not a kept copy. */
  leftLiveAt?: number;
  /** How many whole indexes have arrived (a first subscription's, or one `refresh` asked for). */
  wholes: number;
  reconnect: () => void;
  /** Subscribes again for the whole index and reads again what is shown; true once both are in. */
  refresh: () => Promise<boolean>;
};
export const useConnection = create<ConnectionStore>(() => ({
  ...initialConnection,
  offline: offlineOf(initialConnection, initialConnection.fresh, typeof navigator !== "undefined" && navigator.onLine !== false),
}));
/**
 * The feed is out of reach: the browser says it is offline, the feed stopped, or its last try failed. A subscription
 * that is still opening is not out of reach.
 */
export function feedOutOfReach({ state, failures }: Pick<Connection, "state" | "failures">, online: boolean): boolean {
  return state !== "live" && (!online || state === "stopped" || failures > 0);
}
/**
 * The one rule for `offline`: reads stop only where the feed is known out of reach. A browser that says it is
 * offline, a feed that stopped, or a try that failed holds them; so does a session that has not received its first
 * whole index yet (`fresh` is false), because the list the reads belong to is still on its way. After that, a
 * reconnect (a return to the page, a network coming back) sends reads until one of its tries fails.
 */
export function offlineOf(facts: Pick<Connection, "state" | "failures">, fresh: boolean, online: boolean): boolean {
  return feedOutOfReach(facts, online) || facts.state !== "live" && !fresh;
}
type ConnectionFacts = Omit<ConnectionStore, "offline">;
/** Publishes connection facts with `offline` derived by `offlineOf`, so no caller decides it on its own. */
export const applyConnection = (patch: Partial<ConnectionFacts> | ((was: ConnectionFacts) => Partial<ConnectionFacts>)) =>
  useConnection.setState((was) => {
    const next = typeof patch === "function" ? patch(was) : patch;
    const merged = { ...was, ...next };
    // Leaving live starts what a later read must have arrived after to stand for this visit (see heldReadIsCurrent).
    if (was.state === "live" && merged.state !== "live" && next.leftLiveAt === undefined) merged.leftLiveAt = Date.now();
    const offline = offlineOf(merged, merged.fresh, onlineManager.isOnline());
    // Reads that resume without a live feed start anew as well: what was read before the outage is checked again.
    if (was.offline && !offline && merged.state !== "live") merged.leftLiveAt = Date.now();
    const written = merged.leftLiveAt === was.leftLiveAt ? next : { ...next, leftLiveAt: merged.leftLiveAt };
    const changed = (Object.keys(written) as (keyof ConnectionFacts)[]).some((key) => !Object.is(was[key], merged[key]));
    return !changed && Object.is(offline, was.offline) ? was : { ...written, offline };
  });
/** Calls `then` each time the feed is live again: serve is proven in reach, and what was read in vain meanwhile is read again. */
export const onBackInReach = (then: () => void) => useConnection.subscribe((next, before) => {
  if (before.state !== "live" && next.state === "live") then();
});

/** Sending needs a snapshot received in this session and a reachable feed. */
let writeClient: WeakRef<QueryClient> | undefined;
export const bindWriteAccess = (client: QueryClient) => { writeClient = new WeakRef(client); };
export type WriteBasis = { root: string; generation: string } & (
  { kind: 'workspace' } | { kind: 'row'; id: string; expectedHash: string } | { kind: 'detail'; id: string; expectedHash: string }
  | { kind: 'read'; key: QueryKey; expectedRevision: string | null }
  | { kind: 'all'; reads: WriteBasis[] } | { kind: 'confirmation'; confirmation: IntentConfirmation });
const revisionOf = (query: import('@tanstack/react-query').Query) => {
  const data = query.state.data;
  if (data && typeof data === 'object' && 'revision' in data) return data.revision as string | null;
  if (data && typeof data === 'object' && 'hash' in data) return data.hash as string | null;
  return getReadProof(query)?.marker ?? null;
};
const scope = () => {
  const client = writeClient?.deref(), index = client ? readIndex(client) : undefined;
  return { root: index?.root ?? '', generation: index?.generation ?? '' };
};
/** The live index is a view of the journal's identity; cached reads never authorize a write. */
export function writeRestoreId(root: string): string | null {
  const client=writeClient?.deref(), index=client ? readIndex(client) : undefined;
  return index?.root === root ? index.restoreId : null;
}
export const workspaceWriteBasis = (): WriteBasis => ({ ...scope(), kind: 'workspace' });
export const rowWriteBasis = (id: string, expectedHash?: string): WriteBasis => {
  const client = writeClient?.deref(), index = client ? readIndex(client) : undefined;
  return { ...scope(), kind: 'row', id, expectedHash: expectedHash ?? (client && index ? serverReadFacts(client)?.tasks.find(row => row.id === id)?.hash : undefined) ?? '' };
};
export const detailWriteBasis = (id: string, expectedHash: string): WriteBasis => ({ ...scope(), kind: 'detail', id, expectedHash });
export const readWriteBasis = (key: QueryKey, expectedRevision: string | null): WriteBasis => ({ ...scope(), kind: 'read', key, expectedRevision });
/** UI adapters capture an actual read hash/revision; the predicate never trusts a supplied snapshot. */
export function basisForRead(target?: string | QueryKey): WriteBasis {
  const client = writeClient?.deref(), index = client ? readIndex(client) : undefined;
  if (!client || !index || target === undefined) return workspaceWriteBasis();
  if (typeof target === 'string') return detailWriteBasis(target, taskReadState(client, index.root, target).view?.task.hash ?? '');
  const key = target.length === 1 && target[0] !== 'index' ? [target[0], index.root] : target;
  const query = readQuery(client, key);
  return readWriteBasis(key, query ? revisionOf(query) : null);
}
type WriteAccess = 'allowed' | 'offline' | 'forbidden' | 'conflict';
/** One assessment retains the reason; UI derives disabled and HTTP translates it to retry guidance. */
export function writeAccess(basis: WriteBasis = workspaceWriteBasis()): WriteAccess {
  const state = useConnection.getState();
  if (state.offline || state.state !== 'live' || !state.fresh) return 'offline';
  const client = writeClient?.deref(), index = client ? readIndex(client) : undefined;
  const live = client && liveRead(client);
  if (!client || !index || !live) return 'offline';
  if (!state.writable || !index.writable) return 'forbidden';
  if (live.root !== index.root || live.generation !== index.generation || basis.root !== index.root || basis.generation !== index.generation) return 'conflict';
  if (basis.kind === 'workspace') return 'allowed';
  if (basis.kind === 'confirmation') return validIntentConfirmation(basis.confirmation, index.root) ? 'allowed' : 'conflict';
  if (basis.kind === 'all') {
    for (const read of basis.reads) { const access = writeAccess(read); if (access !== 'allowed') return access; }
    return 'allowed';
  }
  if (basis.kind === 'row') {
    const task = readQuery(client, ['task', index.root, basis.id]);
    if (task && readRefused(task)) return 'forbidden';
    return !index.staleIds.includes(basis.id) && serverReadFacts(client)?.tasks.find(row => row.id === basis.id)?.hash === basis.expectedHash ? 'allowed' : 'conflict';
  }
  if (basis.kind === 'detail') {
    const read = taskReadState(client, index.root, basis.id);
    if (read.assessment.state === 'refused') return 'forbidden';
    return read.assessment.project && read.view?.task.hash === basis.expectedHash ? 'allowed' : 'conflict';
  }
  const query = readQuery(client, basis.key);
  if (query && readRefused(query)) return 'forbidden';
  return query && evaluateRead(index, readEntry(query)).project && revisionOf(query) === basis.expectedRevision ? 'allowed' : 'conflict';
}
export const canSendWrites = (basis?: WriteBasis) => writeAccess(basis) === 'allowed';
/** How long a change taken while nothing can be sent waits for that to end before its save is refused. */
const SEND_WAIT_MS = 10_000;
/** Until `ready`, or for SEND_WAIT_MS: the save that waited then meets its own guard, which refuses it and says so. */
export function waitUntil(ready: () => boolean, subscribe: (changed: () => void) => () => void): Promise<void> {
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    const end = () => { stop(); clearTimeout(timer); resolve(); };
    const stop = subscribe(() => { if (ready()) end(); });
    const timer = setTimeout(end, SEND_WAIT_MS);
  });
}
/** Whether sending only waits for a connection being opened: known out of reach, there is nothing to wait for. */
export const feedOpening = () => useConnection.getState().state !== "live" && !feedOutOfReach(useConnection.getState(), onlineManager.isOnline());
const onSendingChanged = (changed: () => void) => {
  const client = writeClient?.deref(), connection = useConnection.subscribe(changed), reads = client && subscribeReads(client, changed);
  return () => { connection(); reads?.(); };
};
/** Until the workspace takes writes, where only a connection being opened keeps it from that. */
export const waitToSend = () => !feedOpening() ? Promise.resolve() : waitUntil(() => canSendWrites(), onSendingChanged);
/** Until a write can also rest on this read: after a connection was opened, that is once the read is confirmed again. */
export const waitToSendOn = (target: string | QueryKey) => waitUntil(() => canSendWrites(basisForRead(target)), onSendingChanged);
