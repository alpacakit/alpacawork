import { readQuery, readIndex, serverReadFacts, hasServerReadIndex, getReadProof, subscribeReads } from './read-model';
import { readWriteBasis } from './connection';
import type { ProjectedIndexDTO } from '@alpacawork/contract/control';
import type { TaskRowDTO } from '@alpacawork/contract/control';
import { noticeReadAckSchema, noticeStateResponseSchema, withNoticeRead, type NoticeRead } from '@alpacawork/contract';
import { isCancelledError } from '@tanstack/react-query';
import { createStore } from 'zustand/vanilla';
import { createApi, retryOf } from './client';
import { queryClient } from './query-client';
import { resources, fetchAcceptedResource, acceptPersonalRead, beginPersonalWrite, captureResourceRead, confirmPersonalRead, readState, sameReadScope, indexKey } from './resources';

import { canSendWrites, useConnection } from './connection';
import { recordFailure } from '@/lib/notify';
import { NOTICE_VERSION, taskBaseline, taskEvents, unseen, type FirstSeen, type NoticeCheckpoint, type NoticeSaved, type TaskBaseline } from './notice-model';

const baselinesFor = (tasks: TaskRowDTO[]) => Object.fromEntries(tasks.map((task) => [task.id, taskBaseline(task)]));
const sameBaseline = (a: TaskBaseline | undefined, b: TaskBaseline | undefined) =>
  a === b || !!a && !!b && a.log === b.log && a.state === b.state && a.body === b.body && a.turnKey === b.turnKey;
function sameReads(a: Record<string, TaskBaseline>, b: Record<string, TaskBaseline>) {
  if (a === b) return true;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameBaseline(a[key], b[key]));
}

/** true: confirmed effect; false: confirmed missing effect. Cancellation and uncertainty are not failure. */
export type NoticeReadResult = boolean | 'cancelled' | 'unconfirmed';

type NoticeAction = { kind: 'read'; task: TaskRowDTO }
  | { kind: 'confirm'; tasks: TaskRowDTO[] } | { kind: 'undo'; prior: NoticeSaved; revision: string };
type NoticeStore = {
  root?: string;
  status: 'idle' | 'loading' | 'ready' | 'error';
  revision: string | null;
  fresh: boolean;
  serverRevision: string | null;
  checkpoint?: NoticeCheckpoint;
  reads: Record<string, TaskBaseline>;
  undo?: { prior: NoticeSaved; revision: string };
  firstSeen: ReadonlyMap<string, FirstSeen>;
  tasks: TaskRowDTO[];
  bind: (root: string) => void;
  receive: (root: string, tasks: TaskRowDTO[], revision: string | null) => void;
  reload: () => Promise<void>;
  confirm: (tasks: TaskRowDTO[]) => Promise<NoticeReadResult>;
  undoAllRead: () => Promise<boolean>;
  read: (task: TaskRowDTO) => Promise<NoticeReadResult>;
};

/** The single client projection of the server's per-reader checkpoint. */
export function createNoticeStore() {
  const api = createApi();
  let queue = Promise.resolve();
  let syncSeen = () => {};
  const unreadReads = (tasks: TaskRowDTO[], state: NoticeSaved | null) => {
    if (!state) return tasks;
    const baselines = { ...state.checkpoint.tasks, ...state.reads };
    const current = new Map(serverReadFacts(queryClient)?.tasks.map(task => [task.id, task]));
    return tasks.filter(task => {
      const latest = current.get(task.id);
      // A later visit on another device may already have read newer facts. An old queued intent cannot undo it.
      return unseen(task, baselines) && !(latest && latest.version > task.version && !unseen(latest, baselines));
    });
  };
  type PendingRead = { source: Pick<ProjectedIndexDTO, 'root' | 'generation'>; tasks: TaskRowDTO[]; promise?: Promise<NoticeReadResult> };
  type Control = Omit<NoticeStore, 'checkpoint' | 'reads' | 'revision' | 'fresh'> & { pendingReads?: PendingRead[] };
  let pendingUndos = 0;
  const controls = createStore<Control>((set, getControl) => {
    // Persistence and conflict recovery always use confirmed Query data, never the optimistic projection.
    const get = () => snapshot(false);
    const accept = () => {
      // A revision names one saved state, so a reload that finds the same one changes nothing.
      if (getControl().status !== 'ready') set({ status: 'ready' });
      updateSeen();
    };
    const updateSeen = () => {
      const { tasks, checkpoint, reads } = get();
      if (!checkpoint) return;
      const firstSeen = new Map(get().firstSeen);
      const now = Date.now();
      const visible = [...taskEvents(tasks, checkpoint.tasks), ...taskEvents(tasks, { ...checkpoint.tasks, ...reads })];
      const ids = new Set(visible.map((event) => event.id));
      let changed = false;
      for (const id of firstSeen.keys()) if (!ids.has(id)) { firstSeen.delete(id); changed = true; }
      for (const event of visible) if (!firstSeen.has(event.id)) { firstSeen.set(event.id, { at: now }); changed = true; }
      if (changed) set({ firstSeen });
    };
    const needsInitialization = () => queryClient.getQueryData<{ state: NoticeSaved | null }>(resources.notices(get().root ?? '').queryKey)?.state === null;
    syncSeen = () => { updateSeen(); if (get().root && needsInitialization() && get().fresh) void refresh(false); };
    const fetchState = async (force = false): Promise<{ state: NoticeSaved | null; revision: string | null;
      initialBaselines?: Record<string, TaskBaseline> }> => {
      const options = resources.notices(get().root ?? '');
      if (force) await queryClient.invalidateQueries({ queryKey: options.queryKey, exact: true, refetchType: 'none' });
      return fetchAcceptedResource(queryClient, options);
    };
    const saveState = async (target: NoticeSaved, expectedRevision: string | null, read?: NoticeRead) => {
      const root = get().root;
      const key = resources.notices(root ?? '').queryKey;
      const started = captureResourceRead(queryClient, key);
      const basis = readWriteBasis(key, expectedRevision);
      const finishWrite = beginPersonalWrite(queryClient, key);
      let adopted = false;
      try {
        const saved = read
          ? { state: target, ...await api.request('person/notices/save', noticeReadAckSchema, undefined, { state: read, expectedRevision }, undefined, basis) }
          : await api.request('person/notices/save', noticeStateResponseSchema, undefined, { state: target, expectedRevision }, undefined, basis) as { state: NoticeSaved; revision: string };
        // The server compares the exact base revision before applying a read. Its ack certifies the locally derived target.
        adopted = !!root && get().root === root && [expectedRevision, saved.revision].includes(get().revision)
          && acceptPersonalRead(queryClient, key, saved, started);
        return { saved, adopted };
      } finally {
        finishWrite(adopted);
      }
    };
    const refreshDirect = async (force: boolean) => {
      const root = get().root;
      const source = readIndex(queryClient);
      if (!root) return;
      // A revision reload keeps the ready checkpoint on screen; only a first load or retry shows loading.
      if (get().status !== 'ready') set({ status: 'loading' });
      try {
        let latest = await fetchState(force);
        if (get().root !== root) return;
        if (!latest.state && get().fresh) {
          const initial: NoticeSaved = { version: NOTICE_VERSION, checkpoint: { at: new Date().toISOString(),
            tasks: latest.initialBaselines ?? baselinesFor(get().tasks) }, reads: {} };
          try { const receipt = await saveState(initial, null); if (!receipt.adopted) return; latest = receipt.saved; }
          catch (error) { if (retryOf(error) !== 'reread') throw error; recordFailure(error, 'notices first save'); latest = await fetchState(true); }
        }
        if (get().root !== root) return;
        if (!latest.state) { set({ status: 'ready' }); return; }
        accept();
      } catch (error) { if (isCancelledError(error)) return; recordFailure(error, 'notices load'); if (get().root === root && (!source || sameReadScope(queryClient, source))) set({ status: 'error' }); }
    };
    const refresh = (force = true) => {
      if (!queryClient.getQueryData(resources.notices(get().root ?? '').queryKey)) set({ status: 'loading' });
      const result = queue.then(() => refreshDirect(force));
      queue = result.then(() => undefined, () => undefined);
      return result;
    };
    const apply = (state: NoticeSaved, action: Exclude<NoticeAction, { kind: 'read' }>): NoticeSaved => {
      if (action.kind === 'confirm') return { version: NOTICE_VERSION, checkpoint: { at: new Date().toISOString(), tasks: {
        ...state.checkpoint.tasks, ...state.reads, ...baselinesFor(action.tasks),
      } }, reads: {} };
      return action.prior;
    };
    const commit = (action: NoticeAction): Promise<NoticeReadResult> => {
      const satisfied = (state: NoticeSaved | null, target?: NoticeSaved) => {
        if (!state) return false;
        if (action.kind === 'read') return unreadReads([action.task], state).length === 0;
        return target !== undefined && JSON.stringify(state) === JSON.stringify(target);
      };
      // Admission precedes queue/pause: an offline action cannot turn into a future send.
      const confirmed = get();
      if (!confirmed.fresh) return Promise.resolve('cancelled');
      const source = readIndex(queryClient);
      if (action.kind === 'read' && pendingUndos === 0 && confirmed.status === 'ready' && confirmed.checkpoint) {
        const confirmedState: NoticeSaved = { version: NOTICE_VERSION, checkpoint: confirmed.checkpoint, reads: confirmed.reads };
        if (satisfied(confirmedState)) return Promise.resolve(true);
        if (source) {
          for (const existing of getControl().pendingReads ?? []) {
            if (existing.promise && existing.source.root === source.root && existing.source.generation === source.generation) {
              const projected: NoticeSaved = { ...confirmedState, reads: { ...confirmedState.reads, ...baselinesFor(existing.tasks) } };
              if (satisfied(projected)) return existing.promise;
            }
          }
        }
      }
      const pending: PendingRead | undefined = source && confirmed.status === 'ready' && confirmed.checkpoint && action.kind === 'read'
        ? { source: { root: source.root, generation: source.generation }, tasks: [action.task] } : undefined;
      if (action.kind === 'undo') pendingUndos++;
      const work = async (): Promise<NoticeReadResult> => {
        const root = get().root;
        if (source && !sameReadScope(queryClient, source)) return 'cancelled';
        if (!root || !get().fresh || get().status !== 'ready' || !get().checkpoint) return 'cancelled';
        let latest = { state: { version: NOTICE_VERSION, checkpoint: get().checkpoint!, reads: get().reads }, revision: get().revision };
        const previous = latest.state;
        const left = () => get().root !== root || !!source && !sameReadScope(queryClient, source);
        /** The check itself failed: whether the save landed is unknown, unless this scope is gone. */
        const lostVerify = (error: unknown): NoticeReadResult => {
          recordFailure(error, 'notices verify');
          if (left()) return 'cancelled';
          set({ status: 'error' });
          return 'unconfirmed';
        };
        // A feed GET may overtake a committed POST. Verify its effect, not transport adoption or whole-state equality.
        const verify = async (target: NoticeSaved): Promise<NoticeReadResult> => {
          try {
            const verified = await fetchState(true);
            if (left()) return 'cancelled';
            confirmPersonalRead(queryClient, resources.notices(root).queryKey, verified);
            accept();
            const confirmed = satisfied(verified.state, target);
            if (confirmed && action.kind === 'confirm' && verified.revision)
              set({ undo: { prior: previous, revision: verified.revision } });
            else if (confirmed && action.kind === 'undo') set({ undo: undefined });
            return confirmed;
          } catch (error) { return lostVerify(error); }
        };
        for (let attempt = 0; attempt < 2; attempt++) {
          // The same news predicate owns normal reads, conflict recovery and uncertain delivery.
          if (satisfied(latest.state)) return true;
          if (action.kind === 'undo' && action.revision !== latest.revision) { set({ undo: undefined }); return false; }
          const read = action.kind === 'read' ? { task: action.task.id, baseline: taskBaseline(action.task) } : undefined;
          const target = action.kind === 'read' ? withNoticeRead(latest.state, read!) : apply(latest.state, action);
          try {
            const receipt = await saveState(target, latest.revision, read);
            if (left()) return 'cancelled';
            if (!receipt.adopted) return await verify(target);
            const saved = receipt.saved;
            accept();
            if (action.kind === 'confirm') set({ undo: { prior: previous, revision: saved.revision } });
            else if (action.kind === 'undo') set({ undo: undefined });
            return true;
          } catch (error) {
            recordFailure(error, `notices ${action.kind}`);
            if (retryOf(error) === 'reread') {
              try { latest = await fetchState(true) as typeof latest; }
              catch (verifyError) { return lostVerify(verifyError); }
              if (left()) return 'cancelled';
              confirmPersonalRead(queryClient, resources.notices(root).queryKey, latest);
              if (!latest.state) return false;
              accept();
              continue;
            }
            return await verify(target);
          }
        }
        return satisfied(latest.state);
      };
      const result = queue.then(work).finally(() => {
        if (action.kind === 'undo') pendingUndos--;
        // Retire only this intent: a failure must not undo another queued click or a remote confirmed read.
        if (pending) set(state => ({ pendingReads: state.pendingReads?.filter(each => each !== pending) }));
      });
      if (pending) {
        pending.promise = result;
        // Opening is optimistic.
        // Publish before the first queue microtask, so the click's render already has its read mark.
        set(state => ({ pendingReads: [...state.pendingReads ?? [], pending] }));
      }
      queue = result.then(() => undefined, () => undefined);
      return result;
    };
    // Scope selects the existing personal Query; it never imports Task baselines from display rows.
    const bind = (root: string) => {
      if (get().root !== root) set({ root, tasks: [], serverRevision: null, undo: undefined, firstSeen: new Map(), status: 'loading' });
    };
    return {
      status: 'idle', serverRevision: null, firstSeen: new Map(), tasks: [], pendingReads: [], bind,
      receive: (root, tasks, revision) => {
        bind(root);
        const previous = getControl();
        if (previous.tasks !== tasks || previous.serverRevision !== revision) {
          set({ tasks, serverRevision: revision });
          updateSeen();
        }
        if (needsInitialization() && get().fresh) void refresh(false);
      },
      reload: () => refresh(),
      confirm: (tasks) => commit({ kind: 'confirm', tasks }),
      undoAllRead: () => { const undo = get().undo; return undo ? commit({ kind: 'undo', ...undo }).then(result => result === true) : Promise.resolve(false); },
      read: (task) => commit({ kind: 'read', task }),
    };
  });
  const emptyReads: Record<string, TaskBaseline> = {};
  type Snapshot = { control: Control; queryState: unknown; indexState: unknown; connection: unknown; view: NoticeStore };
  const snapshots: { confirmed?: Snapshot; projected?: Snapshot } = {};
  function snapshot(project = true): NoticeStore {
    const slot = project ? 'projected' : 'confirmed', previous = snapshots[slot];
    const control = controls.getState();
    const query = readQuery(queryClient, resources.notices(control.root ?? '').queryKey);
    const indexState = queryClient.getQueryState(['index']), connection = useConnection.getState();
    if (previous?.control === control && previous.queryState === query?.state && previous.indexState === indexState && previous.connection === connection) return previous.view;
    const read = readState<{ state: NoticeSaved | null; revision: string | null; initialBaselines?: Record<string, TaskBaseline> }>(queryClient, resources.notices(control.root ?? '').queryKey);
    const data = read.data;
    const { pendingReads = [], ...display } = control;
    let reads = data?.state?.reads ?? emptyReads;
    if (project) for (const pending of pendingReads) {
      // A list/personal refresh may be temporarily stale, but the acknowledged facts stay read in this scope.
      if (pending.source.root === control.root && sameReadScope(queryClient, pending.source)) {
        const unread = unreadReads(pending.tasks, data?.state ?? null);
        if (unread.length) reads = { ...reads, ...baselinesFor(unread) };
      }
    }
    if (previous && sameReads(reads, previous.view.reads)) reads = previous.view.reads;
    const view: NoticeStore = { ...display, revision: data?.revision ?? null, checkpoint: data?.state?.checkpoint ?? (data?.initialBaselines && query ? { at: new Date(getReadProof(query)?.acquiredAt ?? 0).toISOString(), tasks: data.initialBaselines } : undefined),
      reads, status: read.status === 'idle' && control.status !== 'ready' ? control.status : read.status,
      fresh: read.assessment.project && canSendWrites() && hasServerReadIndex(queryClient) };
    // An initial checkpoint is derived anew; share it only with the same time and actual baselines.
    if (previous && data?.state == null && data?.initialBaselines
      && view.checkpoint?.at === previous.view.checkpoint?.at && view.checkpoint?.tasks === previous.view.checkpoint?.tasks)
      view.checkpoint = previous.view.checkpoint;
    const kept = previous && Object.keys(view).length === Object.keys(previous.view).length
      && (Object.keys(view) as (keyof NoticeStore)[]).every(key => Object.is(view[key], previous!.view[key])) ? previous.view : view;
    snapshots[slot] = { control, queryState: query?.state, indexState, connection, view: kept }; return kept;
  }
  // Receipts update the store once regardless of how many parts of the screen read it.
  let observers = 0;
  let stopReceipts: (() => void) | undefined;
  // This is a UI projection over QueryCache. No setter can replace the checkpoint or reads independently.
  return { getState: () => snapshot(), getInitialState: controls.getInitialState, setState: controls.setState,
    subscribe: (changed: () => void) => {
      if (observers++ === 0) stopReceipts = queryClient.getQueryCache().subscribe(event => {
        if (event.type !== 'updated' || event.action.type !== 'success' && event.action.type !== 'setState') return;
        const [kind, root] = event.query.queryKey;
        if (kind === 'person-notices' && root === controls.getState().root) syncSeen();
      });
      let stopControls: (() => void) | undefined = controls.subscribe(changed);
      const stopReads = subscribeReads(queryClient, changed), stopConnection = useConnection.subscribe(changed);
      return () => {
        if (!stopControls) return;
        stopControls();
        stopControls = undefined;
        stopReads();
        stopConnection();
        if (--observers === 0) {
          stopReceipts?.();
          stopReceipts = undefined;
        }
      };
    } };
}
