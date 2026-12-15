import { afterEach, expect, test, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { projectedIndexSchema, WEB_BUILD_META } from '@alpacawork/contract/control';
import { acceptPersonalRead, captureResourceRead, onReadEvent, receiveFullIndex, resources } from '../src/data/resources';
import { NOTICE_VERSION, taskBaseline } from '../src/data/notice-model';
import { checkpointStamp, restoreReadPersistence, startReadPersistence, useReadPersistence } from '../src/data/read-persistence';
import { readCodec, readIndex, readQuery, readRefused, refuseRead } from '../src/data/read-model';
import { analysisCodecsModule } from '../src/features/analysis/codecs-lazy';
import { hashKey } from '@tanstack/react-query';
import { checkpointFixture } from './checkpoint-fixture';
import { dto, indexOf, tree, viewsOf } from './fixtures';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).reverse().forEach(stop => stop()); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const source = tree({ tasks: [dto({ id: 'T1', title: 'STORED' })] }), listed = indexOf(source);
const index = { ...listed, person: { ...listed.person, settings: 'stored-settings', notices: 'stored-notices' } };
const view = viewsOf(source).find(item => item.task.id === 'T1')!;
const event = (n: number) => ({ id: `L${String(n).padStart(5, '0')}`, kind: 'comment' as const, taskId: 'T1', fromChild: false,
  at: new Date(Date.UTC(2026, 9, 1) + n * 1000).toISOString(), state: null, by: null, title: '', summary: '' });
let events = [event(1)];
const client = () => {
  const made = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  cleanup.push(() => made.clear()); return made;
};
function serve() {
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(String(url), 'http://fixture').pathname;
    if (path === '/api/commands/settings/get') return Response.json({ values: {}, revision: index.person.settings });
    if (path === '/api/person/notices') return Response.json({ state: null, revision: index.person.notices });
    if (path === '/api/task/view') return Response.json(view);
    if (path === '/api/task/history') return Response.json({ generation: 'a', sourcePv: 0, events: [...events].reverse(),
      live: null, oldestKey: null, hasOlder: false, tasks: {} });
    throw new Error('Unexpected HTTP ' + url);
  });
}
/** A first visit that reads the index, the person's reads and T1's view, and stores them. */
async function firstVisit(storage: ReturnType<typeof checkpointFixture>) {
  const first = client();
  await restoreReadPersistence(first); receiveFullIndex(first, index);
  await first.fetchQuery(resources.personalSettings(index.root)); await first.fetchQuery(resources.notices(index.root));
  await first.fetchQuery(resources.taskView(index.root, 'T1'));
  const stop = startReadPersistence(first, listener => onReadEvent(first, listener)); cleanup.push(stop);
  await waitFor(() => expect(storage.read().slots.some((slot: any) => slot.key[0] === 'task')).toBe(true));
  stop();
}

test('an old checkpoint gives the list and details a clean start from the server', async () => {
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory); serve();
  await firstVisit(storage);
  const previous = storage.read();
  previous.control.format = 20;
  storage.replace(previous);

  const visit = client(), fault = vi.fn();
  await restoreReadPersistence(visit, fault);
  expect(useReadPersistence.getState().restore).toBe('skipped');
  expect(storage.read().control.format).toBe(21);
  expect(readIndex(visit)).toBeUndefined();
  const task = resources.taskView(index.root, 'T1');
  expect(visit.getQueryData(task.queryKey)).toBeUndefined();

  const fresh = tree({ tasks: [dto({ id: 'T1', title: 'FROM SERVER' })] });
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(String(url), 'http://fixture').pathname;
    if (path === '/api/workspace/live') return Response.json(indexOf(fresh));
    if (path === '/api/task/view') return Response.json(viewsOf(fresh).find(item => item.task.id === 'T1'));
    throw new Error('Unexpected HTTP ' + url);
  });
  await visit.fetchQuery(resources.index());
  const detail = await visit.fetchQuery(task);
  expect(readIndex(visit)?.tasks.find(row => row.id === 'T1')?.title).toBe('FROM SERVER');
  expect(detail.task.title).toBe('FROM SERVER');
  expect(fault).not.toHaveBeenCalled();
  expect(useReadPersistence.getState().error).toBeUndefined();
});

test('marking a task read before the first checkpoint still saves an offline copy', async () => {
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory); serve();
  const visit = client(); await restoreReadPersistence(visit); receiveFullIndex(visit, index);
  await visit.fetchQuery(resources.personalSettings(index.root));
  await visit.fetchQuery(resources.notices(index.root));
  await visit.fetchQuery(resources.taskView(index.root, 'T1'));
  const key = resources.notices(index.root).queryKey;
  const baseline = taskBaseline(index.tasks.find(task => task.id === 'T1')!);
  const saved = { revision: 'marked-read', state: { version: NOTICE_VERSION,
    checkpoint: { at: new Date().toISOString(), tasks: {} }, reads: { T1: baseline } } };
  expect(acceptPersonalRead(visit, key, saved, captureResourceRead(visit, key))).toBe(true);
  cleanup.push(startReadPersistence(visit, listener => onReadEvent(visit, listener)));
  await waitFor(() => {
    const slots = storage.read().slots;
    expect(slots.find((slot: any) => slot.key[0] === 'person-notices')?.query.state.data).toEqual(saved);
    expect(slots.find((slot: any) => slot.key[0] === 'task')?.query.state.data.task.id).toBe('T1');
  });
});

test('a restore that lands after this visit was refused a Task does not bring the stored copy back', async () => {
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory); serve();
  await firstVisit(storage);
  // The next visit starts without waiting for the restore, and is refused T1 before the stored copy comes back.
  const next = client(), key = resources.taskView(index.root, 'T1').queryKey;
  refuseRead(next.getQueryCache().build(next, { queryKey: key }));
  await restoreReadPersistence(next);
  expect(useReadPersistence.getState().restore).toBe('restored');
  expect(next.getQueryData(key)).toBeUndefined();
  expect(readRefused(readQuery(next, key)!)).toBe(true);
});

test('an open History is stored when its reader closes it, not on every change while it is read', async () => {
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory); serve();
  events = [event(1)];
  const visit = client();
  await restoreReadPersistence(visit); receiveFullIndex(visit, index);
  await visit.fetchQuery(resources.personalSettings(index.root)); await visit.fetchQuery(resources.notices(index.root));
  const observer = new QueryObserver(visit, resources.history(index.root, 'T1'));
  const close = observer.subscribe(() => {});
  await waitFor(() => expect(visit.getQueryData(resources.history(index.root, 'T1').queryKey)).toBeDefined());
  cleanup.push(startReadPersistence(visit, listener => onReadEvent(visit, listener)));
  const stored = () => storage.read().slots.filter((slot: any) => slot.key[0] === 'task-history');
  await waitFor(() => expect(storage.read().slots.some((slot: any) => slot.key[0] === 'index')).toBe(true));
  await new Promise(resolve => setTimeout(resolve, 400));
  expect(stored()).toEqual([]);
  close();
  await waitFor(() => expect(stored().map((slot: any) => slot.query.state.data.pages[0].events.length)).toEqual([1]));
});

test('a delayed restore does not refetch an initially absent read and still waits for a later GET to save it', async () => {
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory); serve();
  await firstVisit(storage);
  // Simulate another tab removing a task (T2 absent from storage) while this visit opens before restore settles.
  const t2Source = tree({ tasks: [dto({ id: 'T1', title: 'STORED' }), dto({ id: 'T2', title: 'FRESH T2' })] });
  const t2Index = { ...indexOf(t2Source), rev: index.rev + 1, person: index.person };
  const t2View = viewsOf(t2Source).find(item => item.task.id === 'T2')!;
  let t2Fetches = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    const parsed = new URL(String(url), 'http://fixture');
    if (parsed.pathname === '/api/commands/settings/get') return Response.json({ values: {}, revision: index.person.settings });
    if (parsed.pathname === '/api/person/notices') return Response.json({ state: null, revision: index.person.notices });
    if (parsed.pathname === '/api/task/view' && parsed.searchParams.get('task') === 'T2') { t2Fetches++; return Response.json(t2View); }
    throw new Error('Unexpected HTTP ' + url);
  });

  const release = storage.holdNextRead(); cleanup.push(release);
  const visit = client();
  const restoring = restoreReadPersistence(visit);
  const stop = startReadPersistence(visit, listener => onReadEvent(visit, listener)); cleanup.push(stop);
  receiveFullIndex(visit, t2Index);
  await visit.fetchQuery(resources.personalSettings(t2Index.root));
  await visit.fetchQuery(resources.notices(t2Index.root));
  const observer = new QueryObserver(visit, resources.taskView(t2Index.root, 'T2'));
  const unobserve = observer.subscribe(() => {}); cleanup.push(unobserve);
  await waitFor(() => expect(visit.getQueryData(resources.taskView(t2Index.root, 'T2').queryKey)).toBeDefined());
  expect(t2Fetches).toBe(1);

  release();
  await restoring;
  await new Promise(resolve => setTimeout(resolve, 100));
  // Restore must not trigger a duplicate GET for the initially absent key.
  expect(t2Fetches).toBe(1);

  // Cross-tab erase/refusal ordering: the pre-restore GET stays unsaved until a later GET past basisFloor.
  const beforeRevision = storage.read().control.revision;
  window.dispatchEvent(new Event('pagehide'));
  await waitFor(() => expect(storage.read().control.revision).toBeGreaterThan(beforeRevision));
  expect(storage.read().slots.some((slot: any) => slot.key[0] === 'task' && slot.key[2] === 'T2')).toBe(false);

  // A subsequent actual GET after restore finishes is persisted normally.
  await visit.fetchQuery({ ...resources.taskView(t2Index.root, 'T2'), staleTime: 0 });
  expect(t2Fetches).toBe(2);
  window.dispatchEvent(new Event('pagehide'));
  await waitFor(() => expect(storage.read().slots.some((slot: any) => slot.key[0] === 'task' && slot.key[2] === 'T2')).toBe(true));
});

function setBuildMeta(build: string | null) {
  document.querySelector(`meta[name="${WEB_BUILD_META}"]`)?.remove();
  if (!build) return;
  const meta = document.createElement('meta');
  meta.name = WEB_BUILD_META;
  meta.content = build;
  document.head.appendChild(meta);
  cleanup.push(() => meta.remove());
}

test('a first visit whose restore finishes late still saves required reads without refetching them', async () => {
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory);
  let settingsFetches = 0, noticesFetches = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(String(url), 'http://fixture').pathname;
    if (path === '/api/commands/settings/get') { settingsFetches++; return Response.json({ values: {}, revision: index.person.settings }); }
    if (path === '/api/person/notices') { noticesFetches++; return Response.json({ state: null, revision: index.person.notices }); }
    if (path === '/api/task/view') return Response.json(view);
    throw new Error('Unexpected HTTP ' + url);
  });

  const release = storage.holdNextRead(); cleanup.push(release);
  const visit = client();
  const restoring = restoreReadPersistence(visit);
  cleanup.push(startReadPersistence(visit, listener => onReadEvent(visit, listener)));

  // Index and required reads finish while the first-visit IndexedDB open/restore is still in flight.
  receiveFullIndex(visit, index);
  await visit.fetchQuery(resources.personalSettings(index.root));
  await visit.fetchQuery(resources.notices(index.root));
  await visit.fetchQuery(resources.taskView(index.root, 'T1'));
  expect(settingsFetches).toBe(1);
  expect(noticesFetches).toBe(1);

  release();
  await restoring;
  await waitFor(() => {
    const stored = storage.read();
    expect(stored.control.revision).toBeGreaterThan(0);
    const kinds = new Set(stored.slots.map((slot: any) => slot.key[0]));
    expect(kinds.has('index')).toBe(true);
    expect(kinds.has('person-settings')).toBe(true);
    expect(kinds.has('person-notices')).toBe(true);
    expect(kinds.has('task')).toBe(true);
  });
  expect(useReadPersistence.getState().status).toBe('saved');
  expect(settingsFetches).toBe(1);
  expect(noticesFetches).toBe(1);
});

test('a matching build stamp skips redundant validation while a new build or missing stamp falls back to full validation', async () => {
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory); serve();
  setBuildMeta('build-alpha');
  await firstVisit(storage);
  expect(storage.read().control.stamp).toBe('build-alpha');
  expect(checkpointStamp()).toBe('build-alpha');

  // 1. Matching build stamp: restores index and task view without running zod codec parses.
  const indexParse = vi.spyOn(projectedIndexSchema, 'safeParse');
  const taskCodec = readCodec(resources.taskView(index.root, 'T1').queryKey)!;
  const taskParse = vi.spyOn(taskCodec, 'safeParse');
  const matched = client();
  await restoreReadPersistence(matched);
  expect(readIndex(matched)?.tasks.find(row => row.id === 'T1')?.title).toBe('STORED');
  expect((matched.getQueryData(resources.taskView(index.root, 'T1').queryKey) as any)?.task?.title).toBe('STORED');
  expect(indexParse).not.toHaveBeenCalled();
  expect(taskParse).not.toHaveBeenCalled();

  // 2. Updated build (same app version, new build hash): falls back to full zod validation and still restores valid records.
  setBuildMeta('build-beta');
  const validFallback = client();
  await restoreReadPersistence(validFallback);
  expect(readIndex(validFallback)?.tasks.find(row => row.id === 'T1')?.title).toBe('STORED');
  expect((validFallback.getQueryData(resources.taskView(index.root, 'T1').queryKey) as any)?.task?.title).toBe('STORED');
  expect(indexParse).toHaveBeenCalled();
  expect(taskParse).toHaveBeenCalled();

  // 3. Updated build with a checkpoint from an older schema missing a required field: full validation rejects the stale slot.
  const stale = storage.readRaw();
  const t1Slot = stale.slots.find((slot: any) => slot.key[0] === 'task');
  const t1Payload = JSON.parse(t1Slot.payload);
  delete t1Payload.deliverableCount;
  t1Slot.payload = JSON.stringify(t1Payload);
  storage.replaceRaw(stale);
  const staleFallback = client();
  await restoreReadPersistence(staleFallback);
  expect(readIndex(staleFallback)?.tasks.find(row => row.id === 'T1')?.title).toBe('STORED');
  expect(staleFallback.getQueryData(resources.taskView(index.root, 'T1').queryKey)).toBeUndefined();

  // 4. Unstamped page (dev mode): always validates in full and rejects corrupted payloads.
  setBuildMeta(null);
  const corrupt = storage.readRaw();
  const idxSlot = corrupt.slots.find((slot: any) => slot.key[0] === 'index');
  const idxPayload = JSON.parse(idxSlot.payload);
  delete idxPayload.migrationVerify;
  idxSlot.payload = JSON.stringify(idxPayload);
  storage.replaceRaw(corrupt);
  const corruptFallback = client();
  await restoreReadPersistence(corruptFallback);
  expect(readIndex(corruptFallback)).toBeUndefined();
});

test('recreating an incompatible checkpoint keeps the pre-restore basis fence for this tab and concurrent tabs', async () => {
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory); serve();
  await firstVisit(storage);
  // Older-format checkpoint (e.g. written or erased by an older tab version).
  const previous = storage.read();
  previous.control.format = 18;
  storage.replace(previous);

  // Tab A starts while restore is still in flight and fetches T1 before restore replaces the older record.
  const releaseA = storage.holdNextRead(); cleanup.push(releaseA);
  const tabA = client();
  const restoringA = restoreReadPersistence(tabA);
  cleanup.push(startReadPersistence(tabA, listener => onReadEvent(tabA, listener)));
  receiveFullIndex(tabA, index);
  await tabA.fetchQuery(resources.taskView(index.root, 'T1'));

  releaseA();
  await restoringA;

  // Fetch required reads after restore so Tab A can commit a checkpoint; pre-restore T1 must stay unsaved.
  await tabA.fetchQuery(resources.personalSettings(index.root));
  await tabA.fetchQuery(resources.notices(index.root));
  window.dispatchEvent(new Event('pagehide'));
  await waitFor(() => expect(storage.read().slots.some((slot: any) => slot.key[0] === 'index')).toBe(true));
  expect(storage.read().slots.some((slot: any) => slot.key[0] === 'task' && slot.key[2] === 'T1')).toBe(false);

  // A post-restore GET of T1 is saved normally.
  await tabA.fetchQuery({ ...resources.taskView(index.root, 'T1'), staleTime: 0 });
  window.dispatchEvent(new Event('pagehide'));
  await waitFor(() => expect(storage.read().slots.some((slot: any) => slot.key[0] === 'task' && slot.key[2] === 'T1')).toBe(true));

  // Tab B opening against a freshly recreated (empty) store also fences pre-restore reads.
  const recreated = storage.read();
  recreated.control.format = 18;
  storage.replace(recreated);
  const resetTab = client();
  await restoreReadPersistence(resetTab);
  expect(storage.read().slots).toEqual([]);

  const releaseB = storage.holdNextRead(); cleanup.push(releaseB);
  const tabB = client();
  const restoringB = restoreReadPersistence(tabB);
  cleanup.push(startReadPersistence(tabB, listener => onReadEvent(tabB, listener)));
  receiveFullIndex(tabB, index);
  await tabB.fetchQuery(resources.taskView(index.root, 'T1'));

  releaseB();
  await restoringB;
  await tabB.fetchQuery(resources.personalSettings(index.root));
  await tabB.fetchQuery(resources.notices(index.root));
  window.dispatchEvent(new Event('pagehide'));
  await waitFor(() => expect(storage.read().slots.some((slot: any) => slot.key[0] === 'index')).toBe(true));
  expect(storage.read().slots.some((slot: any) => slot.key[0] === 'task' && slot.key[2] === 'T1')).toBe(false);
});

test('a deferred codec chunk failure during restore skips only that kind and keeps saving other reads', async () => {
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory); serve();
  await firstVisit(storage);
  const stored = storage.read();
  const template = stored.slots.find((slot: any) => slot.key[0] === 'task');
  const analysisKey = ['analysis-view', index.root, 'tasks', 'period=today'];
  const analysisHash = hashKey(analysisKey);
  stored.slots.push({
    ...template,
    slotId: 'analysis-slot',
    key: analysisKey,
    hash: analysisHash,
    payload: JSON.stringify({ head: { today: '2026-11-25' } }),
    query: {
      ...template.query,
      queryKey: analysisKey,
      queryHash: analysisHash,
    },
  });
  storage.replace(stored);
  const beforeRevision = stored.control.revision;

  vi.spyOn(analysisCodecsModule, 'load').mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'));
  const visit = client(), fault = vi.fn();
  await restoreReadPersistence(visit, fault);
  expect(fault).not.toHaveBeenCalled();
  expect(useReadPersistence.getState().restore).toBe('restored');
  expect(useReadPersistence.getState().error).toBeUndefined();
  expect(readIndex(visit)?.root).toBe(index.root);
  expect(visit.getQueryData(analysisKey)).toBeUndefined();

  // Subsequent saves must keep advancing revision instead of halting persistence.
  cleanup.push(startReadPersistence(visit, listener => onReadEvent(visit, listener)));
  receiveFullIndex(visit, { ...index, rev: index.rev + 1 });
  window.dispatchEvent(new Event('pagehide'));
  await waitFor(() => expect(storage.read().control.revision).toBeGreaterThan(beforeRevision));
});
