import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { TurnHead } from '@alpacawork/contract';
import type { IndexPatchDTO, ProjectedIndexDTO, TaskRowDTO } from '@alpacawork/contract/control';
import { readScheduler, startReadScheduler, useOpeningWait } from '../src/data/read-scheduler';
import { applyConnection, useConnection } from '../src/data/connection';
import { observeReadProofs } from '../src/data/read-model';
import { indexKey, receiveFullIndex, receivePatch, recheckHeldRead, recheckShownReads, resources } from '../src/data/resources';
import { mediaSize } from '../src/features/reader/media-size';
import { useViewStore } from '../src/state/view-store';
import { at, dto, historyFixture, homeFixture, indexOf, taskFixture, tree, userBall, viewsOf } from './fixtures';

// The real scheduler, resources and Query; fetch answers each read when the test lets it, and records the order.
const clients: QueryClient[] = [];
afterEach(() => { for (const client of clients.splice(0)) client.clear(); vi.restoreAllMocks(); setVisible(true); });
const eventually = (check: () => void) => vi.waitFor(check, { interval: 1, timeout: 2000 });
let visibility: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
function setVisible(visible: boolean) { visibility = visible ? 'visible' : 'hidden'; document.dispatchEvent(new Event('visibilitychange')); }
const ids = ['T1', 'T2', 'T3', 'T4'];
const plain = tree({ tasks: ids.map(id => dto({ id })) });

function screen(value = plain, navigationReady = true, turnsByTask: Record<string, Record<string, TurnHead>> = {}, checklists: Record<string, string> = {}, events: unknown[] = [], files: unknown[] = []) {
  useViewStore.setState({ navigationReady, project: null, query: '', analysis: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client); observeReadProofs(client);
  receiveFullIndex(client, indexOf(value));
  useConnection.setState({ state: 'live', offline: false, fresh: true });
  onTestFinished(startReadScheduler(client));
  const asked: string[] = [], pending: (() => void)[] = [], turnSignals: AbortSignal[] = [];
  let hold = false;
  const failing = new Set<string>();
  vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => new Promise<Response>(resolve => {
    const query = new URL(String(url), 'http://x'), id = query.searchParams.get('task')!;
    const kind = query.pathname.split('/').pop() as 'view' | 'files' | 'history' | 'checklist' | 'turns' | 'turn-index';
    if (kind === 'turns' && init?.signal) turnSignals.push(init.signal);
    const turnKeys = kind === 'turns' ? (query.searchParams.get('turns') ?? '').split(',').filter(Boolean) : [];
    asked.push(kind === 'turns' ? `turns ${id} ${turnKeys.join(',')}` : `${kind} ${id}`);
    const sourcePv = (client.getQueryData<ProjectedIndexDTO>(indexKey)?.sourcePv ?? 0) as number;
    const taskTurns = turnsByTask[id];
    const body = kind === 'view' ? { ...viewsOf(value, sourcePv).find(each => each.task.id === id)! }
      : kind === 'files' ? { generation: 'a', sourcePv, files }
      : kind === 'checklist' ? { summary: { unchecked: 0, ok: 1, ng: 0, excluded: 0 }, senders: {}, groups: [] }
      : kind === 'turn-index' ? { turns: {}, nextBefore: null }
      : kind === 'turns' ? { turns: Object.fromEntries(turnKeys.map(key => [key, { version: taskTurns?.[key]?.version ?? 'v1', ms: 100, tokens: 10, toResult: true, seats: [], jobs: [], notes: [], working: [], verdicts: [] }])) }
      : { generation: 'a', sourcePv, events, live: null, oldestKey: null, hasOlder: false, tasks: {}, ...(taskTurns ? { turns: taskTurns } : {}), ...(checklists[id] ? { checklist: checklists[id] } : {}) };
    const answer = () => resolve(failing.has(`${kind} ${id}`)
      ? new Response(JSON.stringify({ error: { code: 'unavailable', message: 'busy' } }), { status: 503, headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
    if (hold) pending.push(answer); else answer();
  }));
  return { client, scheduler: readScheduler(client)!, asked, pending, failing, turnSignals, hold: (value: boolean) => { hold = value; },
    answerAll: () => { while (pending.length) pending.shift()!(); } };
}
const emptyKeyed = { upsert: {}, remove: [] };
function raise(client: QueryClient, view: Record<string, number>, rows: TaskRowDTO[] = []) {
  const index = client.getQueryData<ProjectedIndexDTO>(indexKey)!, pv = Math.max(index.sourcePv + 1, ...Object.values(view));
  const patch = { rev: index.rev + 1, generation: index.generation, sourcePv: pv, tasks: { upsert: rows, remove: [] },
    placements: { upsert: [], remove: [] }, runs: { upsert: [], remove: [] }, home: { upsert: [], remove: [] },
    liveTurnStarts: emptyKeyed,
    counts: { closed: emptyKeyed, home: emptyKeyed, tasks: emptyKeyed, children: emptyKeyed },
    requiredPv: { view: { upsert: view, remove: [] }, files: emptyKeyed,
      history: rows.length ? { upsert: view, remove: [] } : emptyKeyed, page: emptyKeyed, search: emptyKeyed }, meta: {} };
  expect(receivePatch(client, patch as unknown as IndexPatchDTO)).not.toBeNull();
}
/** The list says the Task now waits on the user's review of the record `report`. */
function turnToUser(client: QueryClient, id: string, report: string) {
  const waiting = tree({ tasks: ids.map(each => each === id ? taskFixture({ id, ball: userBall('review', report, at) }) : dto({ id: each })) });
  const pv = client.getQueryData<ProjectedIndexDTO>(indexKey)!.sourcePv + 1;
  raise(client, { [id]: pv }, [indexOf(waiting).tasks.find(row => row.id === id)!]);
}
const pause = () => new Promise(resolve => setTimeout(resolve, 10));

test('a held view catches up when opened after a live update', async () => {
  const s = screen();
  await s.client.prefetchQuery(resources.taskView('/fixture', 'T1'));
  await s.client.prefetchQuery(resources.taskFiles('/fixture', 'T1'));
  await s.client.prefetchQuery(resources.history('/fixture', 'T1'));
  s.asked.length = 0;
  raise(s.client, { T1: 3 });
  raise(s.client, { T1: 4 });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(s.asked).toEqual([]);

  s.scheduler.opened('T1', true);
  await eventually(() => expect(s.asked).toEqual(['view T1', 'turn-index T1']));
});

test('opening while the feed reconnects reads the held work again, then treats it as current; a failed check leaves it standing', async () => {
  const s = screen();
  s.scheduler.opened('T1', true);
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1', 'turn-index T1', 'history T1']));
  // With the feed live, a held read that matches the list is current: opening it reads nothing.
  s.scheduler.opened('T1', true);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked).toHaveLength(4);

  // Back on the page the feed subscribes again. The held reads still match the retained list, but that list cannot be
  // called the latest until the new subscription is live, so opening the work reads it now.
  applyConnection({ state: 'connecting', failures: 0 });
  s.scheduler.opened('T1', true);
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1', 'turn-index T1', 'history T1',
    'view T1', 'files T1', 'history T1']));
  // A read received after the feed stopped being live was answered under this visit: opening it again reads nothing.
  const settled = () => eventually(() => expect([resources.taskView('/fixture', 'T1'), resources.taskFiles('/fixture', 'T1'), resources.history('/fixture', 'T1')]
    .map(options => s.client.getQueryState(options.queryKey)?.fetchStatus)).toEqual(['idle', 'idle', 'idle']));
  await settled();
  s.scheduler.opened('T1', true);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked).toHaveLength(7);

  // A later return starts a new visit: what is already open on screen is read again, through the same recheck.
  applyConnection({ state: 'connecting', failures: 0, leftLiveAt: Date.now() });
  const view = resources.taskView('/fixture', 'T1');
  const open = new QueryObserver(s.client, view);
  const stopOpen = open.subscribe(() => {});
  recheckShownReads(s.client);
  await eventually(() => expect(s.asked.filter(ask => ask === 'view T1')).toHaveLength(3));
  await settled();
  stopOpen();

  // A check that fails meanwhile keeps what was held, and says nothing: the next live list reads it again.
  applyConnection({ state: 'connecting', failures: 0, leftLiveAt: Date.now() });
  s.failing.add('view T1');
  s.scheduler.opened('T1', false);
  await eventually(() => expect(s.asked.filter(ask => ask === 'view T1')).toHaveLength(4));
  const key = resources.taskView('/fixture', 'T1').queryKey;
  await eventually(() => expect(s.client.getQueryState(key)?.fetchStatus).toBe('idle'));
  expect(s.client.getQueryState(key)).toMatchObject({ status: 'success', error: null });
  expect(s.client.getQueryData(key)).toBeDefined();
});

test('an answer from another server generation is discarded and the held detail stands', async () => {
  const s = screen();
  s.scheduler.opened('T1', true);
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1', 'turn-index T1', 'history T1']));
  const key = resources.taskView('/fixture', 'T1').queryKey;
  await eventually(() => expect(s.client.getQueryState(key)?.status).toBe('success'));
  const held = s.client.getQueryData(key);
  // The server restarted: its answer comes from another generation while the retained list is still the old one.
  vi.mocked(globalThis.fetch).mockImplementationOnce(async () => new Response(JSON.stringify({ ...(held as object), generation: 'b' }),
    { headers: { 'content-type': 'application/json' } }));
  applyConnection({ state: 'connecting', failures: 0 });
  await recheckHeldRead(s.client, key);
  expect(s.client.getQueryData(key)).toBe(held);
  expect(s.client.getQueryState(key)).toMatchObject({ status: 'success', error: null });
});

test('an unread review list issues no detail reads until a task is opened', async () => {
  const reviewIds = Array.from({ length: 41 }, (_, offset) => `T${offset + 1}`);
  const turns = tree({ tasks: reviewIds.map(id => dto({ id })),
    home: homeFixture(reviewIds.map(taskId => ({ taskId, section: 'review' }))) });
  const s = screen(turns, false);
  useViewStore.setState({ navigationReady: true });
  raise(s.client, { T1: 2 });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(s.asked).toEqual([]);

  s.scheduler.opened('T41', true);
  await eventually(() => expect(s.asked).toEqual(['view T41', 'files T41', 'turn-index T41', 'history T41']));
  raise(s.client, { T1: 3 });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(s.asked).toEqual(['view T41', 'files T41', 'turn-index T41', 'history T41']);
});

test('opening a task on History prefetches newest worked turns in one batch while History is the selected pane', async () => {
  const headAt = (minute: number, seats: number, version = `v${minute}`, number = minute): TurnHead => ({
    number,
    from: `2026-12-09T10:${String(minute).padStart(2, '0')}:00.000Z`,
    to: null, seats, tokens: null, version, live: false, reasons: [],
  });
  const t1Turns: Record<string, TurnHead> = {
    'turn-empty': headAt(50, 0),
    ...Object.fromEntries(Array.from({ length: 9 }, (_, idx) => [`turn-${idx + 1}`, headAt(idx + 1, 2)])),
  };
  const s = screen(plain, true, { T1: t1Turns, T2: { 'turn-t2': headAt(10, 2) }, T3: { 'turn-t3': headAt(10, 2) }, T4: { 'turn-t4': headAt(10, 2) } });

  // Opening T1 on History prefetches the newest 8 worked turns (skipping seats: 0 and oldest turn-1) in one batch.
  s.scheduler.opened('T1', true);
  await eventually(() => expect(s.asked).toContain('turns T1 turn-9,turn-8,turn-7,turn-6,turn-5,turn-4,turn-3,turn-2'));
  const afterOpen = s.asked.length;

  // Re-opening T1 when cached turn versions already match issues no duplicate turns request.
  s.scheduler.opened('T1', true);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked).toHaveLength(afterOpen);

  // Switching away while T4's History is still in flight cancels T4's opening turn prefetch.
  s.hold(true);
  s.scheduler.opened('T4', true);
  await eventually(() => expect(s.asked).toContain('history T4'));
  s.scheduler.opened('T2', false);
  s.answerAll();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(s.asked.some(entry => entry.startsWith('turns T4'))).toBe(false);

  // Closing the reader while an uncached task's History is still in flight also cancels its opening turn prefetch.
  s.hold(true);
  s.scheduler.opened('T3', true);
  await eventually(() => expect(s.asked).toContain('history T3'));
  s.scheduler.closed();
  s.answerAll();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(s.asked.some(entry => entry.startsWith('turns T3'))).toBe(false);
  // A batched turn read already started for this opening is cancelled if the reader closes before joining it.
  s.scheduler.opened('T2', true);
  await eventually(() => expect(s.asked).toContain('history T2'));
  s.answerAll();
  await eventually(() => expect(s.asked).toContain('turns T2 turn-t2'));
  setVisible(false);
  expect(s.turnSignals.at(-1)?.aborted).toBe(false);
  s.scheduler.closed();
  expect(s.turnSignals.at(-1)?.aborted).toBe(true);
  s.answerAll();
});

test('a Task pointed at is read once, with what its History calls for, and opening it asks for nothing more', async () => {
  const s = screen(plain, true, {}, { T1: 'c1', T2: 'c2' });
  s.scheduler.ahead('T1', true);
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1', 'turn-index T1', 'history T1', 'checklist T1']));
  s.scheduler.opened('T1', true);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked).toHaveLength(5);

  // The pointer went on to another row before T2's History came: T2's reads stop.
  s.hold(true);
  s.scheduler.ahead('T2', true);
  await eventually(() => expect(s.asked).toContain('history T2'));
  s.scheduler.ahead('T3', true);
  expect(s.client.getQueryState(resources.taskView('/fixture', 'T2').queryKey)?.fetchStatus).toBe('idle');
  s.answerAll();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked).not.toContain('checklist T2');
});

test('the opened Task waits for the frames of its open report, no longer than the limit, and not again', async () => {
  const s = screen(plain, true, {}, {}, historyFixture([{ id: 'e1', kind: 'question', open: true, summary: '![Screen](deliverable:D1@1)' }]));
  const waiting = () => useOpeningWait.getState().task;
  s.failing.add('get null');
  s.scheduler.opened('T1', true);
  expect(waiting()).toBe('T1');
  s.hold(true);
  await eventually(() => expect(s.asked).toContain('get null'));
  expect(waiting()).toBe('T1');
  await eventually(() => expect(waiting()).toBeNull());
  expect(s.pending).toHaveLength(1);

  s.hold(false);
  s.answerAll();
  await new Promise(resolve => setTimeout(resolve, 10));
  s.scheduler.opened('T2', true);
  expect(waiting()).toBe('T2');
  await vi.waitFor(() => expect(waiting()).toBeNull(), { interval: 1, timeout: 200 });
  s.scheduler.opened('T1', true);
  expect(waiting()).toBeNull();
});

test('the opened Task waits for a picture its open report shows from the folder, so the text under it does not move', async () => {
  let arrive!: () => void;
  vi.stubGlobal('Image', class { naturalWidth = 824; naturalHeight = 200; onload?: () => void;
    set src(_: string) { arrive = () => this.onload?.(); } });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const s = screen(plain, true, {}, {}, historyFixture([{ id: 'e1', taskId: 'T1', kind: 'question', open: true, summary: '![Screen](wide.png)' }]),
    [{ name: 'wide.png', size: 8, revision: 'rev1', at }]);
  s.scheduler.opened('T1', true);
  await eventually(() => expect(arrive).toBeTypeOf('function'));
  expect(useOpeningWait.getState().task).toBe('T1');
  arrive();
  await vi.waitFor(() => expect(useOpeningWait.getState().task).toBeNull(), { interval: 1, timeout: 200 });
  expect(mediaSize('/api/tasks/T1/file?path=wide.png&v=rev1')).toEqual({ w: 824, h: 200 });
});

test('a Task whose turn becomes the user\'s is read before it is opened, two at a time, and not while the screen is hidden', async () => {
  const s = screen();
  const histories = () => s.asked.filter(ask => ask.startsWith('history'));
  await pause();
  expect(s.asked).toEqual([]);

  s.hold(true);
  for (const id of ['T1', 'T2', 'T3']) turnToUser(s.client, id, 'e1');
  await eventually(() => expect(histories()).toEqual(['history T1', 'history T2']));
  await pause();
  expect(histories()).toHaveLength(2);
  s.hold(false);
  s.answerAll();
  await eventually(() => expect(histories()).toEqual(['history T1', 'history T2', 'history T3']));
  await pause();

  const read = s.asked.length;
  s.scheduler.opened('T1', true);
  await pause();
  expect(s.asked).toHaveLength(read);
  s.scheduler.closed();

  setVisible(false);
  turnToUser(s.client, 'T4', 'e1');
  await pause();
  expect(s.asked).toHaveLength(read);
  setVisible(true);
  await eventually(() => expect(histories()).toContain('history T4'));
});

test('of more turns than can wait to be read ahead, the newest, at the top of the list, are kept', async () => {
  const many = Array.from({ length: 9 }, (_, n) => `T${n + 1}`);
  const s = screen(tree({ tasks: many.map(id => dto({ id })) }));
  await pause();
  // T1 turned last and T9 first, the other way round from the order the index gives them in.
  const waiting = tree({ tasks: many.map((id, n) => taskFixture({ id, ball: userBall('review', 'e1', new Date(Date.parse(at) - n * 60_000).toISOString()) })) });
  const pv = s.client.getQueryData<ProjectedIndexDTO>(indexKey)!.sourcePv + 1;
  raise(s.client, Object.fromEntries(many.map(id => [id, pv])), indexOf(waiting).tasks);
  await eventually(() => expect(s.asked.filter(ask => ask.startsWith('history'))).toHaveLength(8));
  expect(s.asked).toContain('history T1');
  expect(s.asked).not.toContain('history T9');
});

test('a History held from before the user\'s turn does not stand for the Task while it is read again', async () => {
  const s = screen(plain, true, {}, {}, historyFixture([{ id: 'e1', kind: 'report' }]));
  s.scheduler.opened('T1', true);
  await eventually(() => expect(s.asked).toContain('history T1'));
  await pause();
  s.scheduler.closed();

  // The report it now waits on is not in what is held, and its read has not come back yet.
  s.hold(true);
  turnToUser(s.client, 'T1', 'e2');
  s.scheduler.opened('T1', true);
  expect(useOpeningWait.getState()).toEqual({ task: 'T1', stale: true });
  s.answerAll();
  await eventually(() => expect(useOpeningWait.getState()).toEqual({ task: null, stale: false }));
  await pause();
  s.scheduler.closed();

  // Another change that leaves the awaited record held shows what is held at once.
  turnToUser(s.client, 'T1', 'e1');
  s.scheduler.opened('T1', true);
  expect(useOpeningWait.getState()).toEqual({ task: null, stale: false });
});

test('the next card is read once the one open is', async () => {
  const s = screen();
  s.hold(true);
  s.scheduler.opened('T1', true);
  s.scheduler.next('T2');
  await eventually(() => expect(s.asked).toContain('history T1'));
  await pause();
  expect(s.asked).not.toContain('view T2');
  s.hold(false);
  s.answerAll();
  await eventually(() => expect(s.asked).toContain('history T2'));
});
