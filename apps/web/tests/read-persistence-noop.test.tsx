import { afterEach,expect,test,vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { QueryClient,QueryObserver } from '@tanstack/react-query';
import { getReadProof,readAcquisition,readIndex,readQuery,recordReadProof,READ_TASK_AGE } from '../src/data/read-model';
import { applyReadEvidence,onReadEvent,receiveFullIndex,resources } from '../src/data/resources';
import { restoreReadPersistence,startReadPersistence,useReadPersistence } from '../src/data/read-persistence';
import { checkpointFixture } from './checkpoint-fixture';
import { dto,indexOf,tree,viewsOf } from './fixtures';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).reverse().forEach(stop => stop()); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const slot = (disk: any, kind = 'task') => disk.slots.find((value: any) => value.key[0] === kind);
const client = () => {
  const value = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  cleanup.push(() => value.clear()); return value;
};
function start(value: QueryClient) {
  const registration = vi.spyOn(window, 'addEventListener');
  const stop = startReadPersistence(value, changed => onReadEvent(value, changed));
  const flush = registration.mock.calls.find(([type]) => type === 'pagehide')![1] as () => void;
  registration.mockRestore(); cleanup.push(stop); return { flush, stop };
}
async function fixture() {
  let now = Date.now(); vi.spyOn(Date, 'now').mockImplementation(() => now);
  const storage = checkpointFixture(); vi.stubGlobal('indexedDB', storage.factory);
  const source = tree({ tasks: [dto({ id: 'T1', body: 'ACQUIRED WORDS' })] }), initial = indexOf(source);
  const index = { ...initial, person: { ...initial.person, settings: 'noop-settings' } };
  let view = viewsOf(source).find(value => value.task.id === 'T1')!;
  vi.stubGlobal('fetch', async (input: string) => {
    const path = new URL(String(input), 'http://fixture').pathname;
    if (path === '/api/commands/settings/get') return Response.json({ values: {}, revision: index.person.settings });
    if (path === '/api/person/notices') return Response.json({ state: null, revision: index.person.notices });
    if (path === '/api/task/view') return Response.json(view);
    throw new Error('Unexpected noop fixture HTTP ' + input);
  });
  const value = client(); await restoreReadPersistence(value); receiveFullIndex(value, index);
  await value.fetchQuery(resources.personalSettings(index.root)); await value.fetchQuery(resources.notices(index.root));
  await value.fetchQuery(resources.taskView(index.root, 'T1'));
  const writer = start(value); writer.flush();
  await waitFor(() => expect(slot(storage.read())).toBeDefined());
  const query = readQuery(value, ['task', index.root, 'T1'])!;
  return { storage, value, index, query, writer, advance: (ms = 1000) => { now += ms; return now; },
    changeBody: (body: string) => { view = { ...view, task: { ...view.task, values: { notes: body } } }; } };
}
async function flush(h: { storage: ReturnType<typeof checkpointFixture>; writer: ReturnType<typeof start> }) {
  const before = h.storage.counts(), revision = h.storage.read().control.revision;
  h.writer.flush(); await waitFor(() => expect(h.storage.read().control.revision).toBeGreaterThan(revision)); return before;
}
function writes(h: Awaited<ReturnType<typeof fixture>>, before: ReturnType<ReturnType<typeof checkpointFixture>['counts']>, slots: number) {
  expect(h.storage.counts().committed - before.committed).toBe(1);
  // Each successful writer transaction puts its control once; all other puts are actual slots.
  expect(h.storage.counts().puts - before.puts).toBe(1 + slots);
}

test('an active slot saves usedAt and its fresh serialization time once a step of its lifetime has passed', async () => {
  const h = await fixture(), disk = h.storage.read();
  const observer = new QueryObserver(h.value, { ...resources.taskView(h.index.root, 'T1'), staleTime: Infinity, refetchOnMount: false });
  const stop = observer.subscribe(() => {}); cleanup.push(() => { stop(); observer.destroy(); });
  // In use within the step, the stored read is not written again for its use clock alone.
  h.advance(); writes(h, await flush(h), 0);
  const now = h.advance(10 * 60_000), before = await flush(h); writes(h, before, 1);
  expect(slot(h.storage.read())).toMatchObject({ usedAt: now, query: { dehydratedAt: now } });
  expect(slot(h.storage.read()).acquisitionId).toBe(slot(disk).acquisitionId);
});

test('non-checkpoint Query updates and observers do not schedule active payload rewrites', async () => {
  const h = await fixture();
  const active = new QueryObserver(h.value, { ...resources.taskView(h.index.root, 'T1'), staleTime: Infinity, refetchOnMount: false });
  const unsubscribe = active.subscribe(() => {}); cleanup.push(() => { unsubscribe(); active.destroy(); });
  h.advance(); await flush(h);
  const before = h.storage.counts(), disk = h.storage.read();
  for (const key of [['host-status', h.index.root], ['task-file-text', h.index.root, 'T1', 'report.md', 'revision'], ['coordinator-skills', h.index.root, 'conversation', 'profile']]) {
    h.value.setQueryData(key, { value: 1 });
    await h.value.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' });
    try { await h.value.fetchQuery({ queryKey: key, queryFn: () => Promise.reject(new Error('Unstored read failed')), retry: false }); } catch {}
    const observer = new QueryObserver(h.value, { queryKey: key, enabled: false });
    const stop = observer.subscribe(() => {}); stop(); observer.destroy();
    h.value.removeQueries({ queryKey: key, exact: true });
  }
  h.advance(); await new Promise(resolve => setTimeout(resolve, 500));
  expect(h.storage.counts()).toEqual(before);
  expect(h.storage.read()).toEqual(disk);
  // A real checkpoint acquisition still schedules automatically, without an explicit pagehide flush.
  const acquisition = readAcquisition(h.query)?.id;
  await h.value.fetchQuery({ ...resources.taskView(h.index.root, 'T1'), staleTime: 0 });
  await waitFor(() => expect(slot(h.storage.read()).acquisitionId).not.toBe(acquisition));
});

test('a new GET of the same data pointer still commits the new acquisition, proof and Query state', async () => {
  const h = await fixture(), disk = h.storage.read(), data = h.query.state.data;
  const now = h.advance(); await h.value.fetchQuery({ ...resources.taskView(h.index.root, 'T1'), staleTime: 0 });
  expect(h.query.state.data).toBe(data); expect(readAcquisition(h.query)?.id).not.toBe(slot(disk).acquisitionId);
  const before = await flush(h); writes(h, before, 1);
  expect(slot(h.storage.read())).toMatchObject({ acquiredAt: now, query: { dehydratedAt: now, state: { dataUpdatedAt: now } } });
  expect(slot(h.storage.read()).acquisitionId).toBe(readAcquisition(h.query)?.id);
  expect(slot(h.storage.read()).slotId).not.toBe(slot(disk).slotId);
});

test('a proof change on the same acquisition is a real metadata write', async () => {
  const h = await fixture(), disk = h.storage.read(), now = h.advance();
  recordReadProof(h.query, { ...getReadProof(h.query)!, uncertain: true }, slot(disk).usedAt);
  const before = await flush(h); writes(h, before, 1);
  expect(slot(h.storage.read())).toMatchObject({ acquisitionId: slot(disk).acquisitionId,
    qualification: { proof: { uncertain: true } }, query: { dehydratedAt: now } });
});

test.each(['body', 'proof'] as const)("another tab's altered %s is inspected again and repaired", async kind => {
  const h = await fixture(), raw = h.storage.read(), saved = slot(raw);
  if (kind === 'proof') saved.qualification.proof.generation = 'foreign';
  else saved.query.state.data.task.values = { notes: 'RAW ALTERED WORDS' };
  raw.control.revision++; // Another writer's commit advances the revision this tab last wrote.
  h.storage.replace(raw); h.advance();
  const before = await flush(h); writes(h, before, 1);
  expect(slot(h.storage.read()).query.state.data.task.values.notes).toBe('ACQUIRED WORDS');
  expect(slot(h.storage.read()).qualification.proof.generation).toBe(h.index.generation);
});

test('a save reads back no row this session wrote and still holds, only the ones it let go', async () => {
  const h = await fixture(), disk = h.storage.read();
  h.advance(); receiveFullIndex(h.value, { ...readIndex(h.value)!, writable: false });
  let before = await flush(h); writes(h, before, 1);
  expect(h.storage.counts().rowsRead).toBe(before.rowsRead);
  expect(slot(h.storage.read(), 'index').query.state.data.writable).toBe(false);
  expect(h.storage.read().slots).toHaveLength(disk.slots.length);
  // A Task the page let go and the browser collected: its row alone is read, and stays as it was stored.
  const letGo = h.query.state.data, stored = h.storage.read(), deref = WeakRef.prototype.deref;
  h.value.removeQueries({ queryKey: h.query.queryKey, exact: true });
  vi.spyOn(WeakRef.prototype, 'deref').mockImplementation(function (this: WeakRef<object>) {
    const value = deref.call(this); return value === letGo ? undefined : value;
  });
  h.advance(); before = await flush(h); writes(h, before, 0);
  expect(h.storage.counts().rowsRead - before.rowsRead).toBe(1);
  expect(h.storage.read().slots).toEqual(stored.slots);
});

test('inactive no-ops do not renew the retention deadline', async () => {
  const h = await fixture(); h.advance(READ_TASK_AGE + 1);
  const before = await flush(h); writes(h, before, 0);
  expect(slot(h.storage.read())).toBeUndefined();
});

test('another writer new acquisition is read from the current transaction and cannot be replaced by an older binding', async () => {
  const h = await fixture(), other = client(); await restoreReadPersistence(other);
  h.advance(); receiveFullIndex(other, h.index); h.changeBody('ACQUIRED IN OTHER CONNECTION');
  await other.fetchQuery({ ...resources.taskView(h.index.root, 'T1'), staleTime: 0 });
  const writer = start(other); await flush({ storage: h.storage, writer }); writer.stop();
  const external = h.storage.read(); expect(slot(external).query.state.data.task.values.notes).toBe('ACQUIRED IN OTHER CONNECTION');
  h.advance(); const before = await flush(h); writes(h, before, 0);
  expect(h.storage.read().slots).toEqual(external.slots);
});

test('abort cannot report or retain an uncommitted snapshot and an explicit retry writes the actual changed slot', async () => {
  const h = await fixture(), disk = h.storage.read(); h.advance(); h.changeBody('NEW ACQUIRED WORDS');
  await h.value.fetchQuery({ ...resources.taskView(h.index.root, 'T1'), staleTime: 0 });
  h.storage.failNextWrite(new DOMException('quota', 'QuotaExceededError')); h.writer.flush();
  await waitFor(() => expect(useReadPersistence.getState().status).toBe('unavailable'));
  expect(h.storage.read()).toEqual(disk); expect(h.query.state.data).toMatchObject({ task: { values: { notes: 'NEW ACQUIRED WORDS' } } });
  const now = h.advance(), before = await flush(h); writes(h, before, 1);
  expect(slot(h.storage.read()).query).toMatchObject({ dehydratedAt: now, state: { data: { task: { values: { notes: 'NEW ACQUIRED WORDS' } } } } });
});

test('refusal, root generation and stop still withdraw old writes without a snapshot cache', async () => {
  const h = await fixture(); h.advance(); applyReadEvidence(h.value, { kind: 'refused', query: h.query });
  await waitFor(() => expect(slot(h.storage.read())).toBeUndefined());
  receiveFullIndex(h.value, { ...h.index, generation: 'new-generation', rev: h.index.rev + 1 });
  await h.value.fetchQuery({ ...resources.personalSettings(h.index.root), staleTime: 0 });
  await h.value.fetchQuery({ ...resources.notices(h.index.root), staleTime: 0 }); h.writer.flush();
  await waitFor(() => expect(slot(h.storage.read(), 'index').query.state.data.generation).toBe('new-generation'));
  expect(slot(h.storage.read())).toBeUndefined()
  h.writer.stop(); const disk = h.storage.read(), counts = h.storage.counts(); h.advance(); h.writer.flush();
  await new Promise(resolve => setTimeout(resolve, 0)); expect(h.storage.read()).toEqual(disk); expect(h.storage.counts()).toEqual(counts);
  expect(readIndex(h.value)?.generation).toBe('new-generation');
});
