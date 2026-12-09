import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { TurnHead } from '@alpacawork/contract';
import type { IndexPatchDTO, ProjectedIndexDTO } from '@alpacawork/contract/control';
import { readScheduler, startReadScheduler } from '../src/data/read-scheduler';
import { applyConnection, useConnection } from '../src/data/connection';
import { observeReadProofs } from '../src/data/read-model';
import { indexKey, receiveFullIndex, receivePatch, recheckHeldRead, recheckShownReads, resources } from '../src/data/resources';
import { turnResources } from '../src/data/turns';
import { useViewStore } from '../src/state/view-store';
import { dto, homeFixture, indexOf, tree, viewsOf } from './fixtures';

// The real scheduler, resources and Query; fetch answers each read when the test lets it, and records the order.
const clients: QueryClient[] = [];
afterEach(() => { for (const client of clients.splice(0)) client.clear(); vi.restoreAllMocks(); setVisible(true); });
const eventually = (check: () => void) => vi.waitFor(check, { interval: 1, timeout: 2000 });
let visibility: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
function setVisible(visible: boolean) { visibility = visible ? 'visible' : 'hidden'; document.dispatchEvent(new Event('visibilitychange')); }
const ids = ['T1', 'T2', 'T3', 'T4'];
const plain = tree({ tasks: ids.map(id => dto({ id })) });

/** The reader's timers, run by the test: what has to wait a length of time is not what the test waits for. */
function clock() {
  const timers = new Map<number, () => void>();
  let last = 0;
  const window = { document, setTimeout: (run: () => void) => { timers.set(++last, run); return last; },
    clearTimeout: (id: number) => { timers.delete(id); } } as unknown as Window;
  return { window, run: () => { for (const [id, run] of [...timers]) { timers.delete(id); run(); } } };
}

function screen(value = plain, navigationReady = true, turnsByTask: Record<string, Record<string, TurnHead>> = {}) {
  useViewStore.setState({ navigationReady, project: null, query: '', analysis: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const reader = clock();
  clients.push(client); observeReadProofs(client);
  receiveFullIndex(client, indexOf(value));
  useConnection.setState({ state: 'live', offline: false, fresh: true });
  onTestFinished(startReadScheduler(client, reader.window));
  const asked: string[] = [], pending: (() => void)[] = [];
  let hold = false;
  const failing = new Set<string>();
  vi.spyOn(globalThis, 'fetch').mockImplementation(url => new Promise<Response>(resolve => {
    const query = new URL(String(url), 'http://x'), id = query.searchParams.get('task')!;
    const kind = query.pathname.split('/').pop() as 'view' | 'files' | 'history' | 'checklist' | 'turns';
    const turnKeys = kind === 'turns' ? (query.searchParams.get('turns') ?? '').split(',').filter(Boolean) : [];
    asked.push(kind === 'turns' ? `turns ${id} ${turnKeys.join(',')}` : `${kind} ${id}`);
    const sourcePv = (client.getQueryData<ProjectedIndexDTO>(indexKey)?.sourcePv ?? 0) as number;
    const taskTurns = turnsByTask[id];
    const body = kind === 'view' ? { ...viewsOf(value, sourcePv).find(each => each.task.id === id)! }
      : kind === 'files' ? { generation: 'a', sourcePv, files: [] }
      : kind === 'checklist' ? { summary: { unchecked: 0, ok: 1, ng: 0, excluded: 0 }, senders: {}, groups: [] }
      : kind === 'turns' ? { turns: Object.fromEntries(turnKeys.map(key => [key, { version: taskTurns?.[key]?.version ?? 'v1', ms: 100, tokens: 10, toResult: true, seats: [], jobs: [], notes: [], working: [], verdicts: [] }])) }
      : { generation: 'a', sourcePv, events: [], oldestKey: null, hasOlder: false, tasks: {}, ...(taskTurns ? { turns: taskTurns } : {}) };
    const answer = () => resolve(failing.has(`${kind} ${id}`)
      ? new Response(JSON.stringify({ error: { code: 'unavailable', message: 'busy' } }), { status: 503, headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
    if (hold) pending.push(answer); else answer();
  }));
  return { client, scheduler: readScheduler(client)!, asked, pending, failing, hold: (value: boolean) => { hold = value; },
    answerAll: () => { while (pending.length) pending.shift()!(); },
    /** The screen has read nothing for the pause: what is read ahead goes now (the test runs the pause itself). */
    rest: () => reader.run() };
}
const emptyKeyed = { upsert: {}, remove: [] };
function raise(client: QueryClient, view: Record<string, number>) {
  const index = client.getQueryData<ProjectedIndexDTO>(indexKey)!, pv = Math.max(index.sourcePv + 1, ...Object.values(view));
  const patch = { rev: index.rev + 1, generation: index.generation, sourcePv: pv, tasks: { upsert: [], remove: [] },
    placements: { upsert: [], remove: [] }, runs: { upsert: [], remove: [] }, home: { upsert: [], remove: [] },
    workingTurns: emptyKeyed,
    counts: { closed: emptyKeyed, home: emptyKeyed, tasks: emptyKeyed, children: emptyKeyed },
    requiredPv: { view: { upsert: view, remove: [] }, files: emptyKeyed, history: emptyKeyed, page: emptyKeyed, timeline: emptyKeyed, search: emptyKeyed }, meta: {} };
  expect(receivePatch(client, patch as unknown as IndexPatchDTO)).not.toBeNull();
}

test('what is opened is read first; what is ahead waits for it, then goes one at a time, a pointer before the next card', async () => {
  const s = screen();
  s.hold(true);
  s.scheduler.opened('T1', true);
  s.scheduler.next(['T2']);
  s.scheduler.pointed('T3');
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1', 'history T1']));
  s.answerAll();
  // Nothing ahead goes before the screen has read nothing for the pause.
  await eventually(() => { s.rest(); expect(s.asked).toHaveLength(4); });
  // One at a time: nothing else is asked while that one is out.
  expect(s.asked[3]).toBe('view T3');
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked).toHaveLength(4);
  for (let at = 5; at <= 9; at++) { s.answerAll(); await eventually(() => expect(s.asked).toHaveLength(at)); }
  s.answerAll();
  // A pointer reads what opening its task shows: its files and History with its view.
  expect(s.asked.slice(4)).toEqual(['files T3', 'history T3', 'view T2', 'files T2', 'history T2']);
});

test('what is read ahead waits for the read the opened task starts after its History is drawn', async () => {
  const s = screen();
  s.hold(true);
  s.scheduler.opened('T1', true);
  s.scheduler.next(['T2']);
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1', 'history T1']));
  // The last card's pause is spent long before the opening is in: it is counted from where the screen last read.
  s.rest();
  // Its view, files and History come in; the screen is quiet for a moment, and no read of what is ahead takes it.
  for (let at = 0; at < 3; at++) s.pending.shift()!();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(s.asked).toEqual(['view T1', 'files T1', 'history T1']);
  // Then it reads what History says the Task holds, and that read starts the pause over.
  void s.client.prefetchQuery(turnResources.checklist('/fixture', 'T1', '1:0'));
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1', 'history T1', 'checklist T1']));
  s.rest();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(s.asked).toEqual(['view T1', 'files T1', 'history T1', 'checklist T1']);
  // In, the checklist leaves the line and the pause starts over from there: the next card waits it out, then goes.
  s.answerAll();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(s.asked).toEqual(['view T1', 'files T1', 'history T1', 'checklist T1']);
  await eventually(() => { s.rest(); expect(s.asked).toEqual(['view T1', 'files T1', 'history T1', 'checklist T1', 'view T2']); });
});

test('a read that comes again by itself does not hold what is ahead', async () => {
  const s = screen();
  let answered!: () => void;
  // A host's status, the agents' limits: asked again on their own, so what is read ahead does not wait for them.
  const polling = new QueryObserver(s.client, { queryKey: ['host-status', '/fixture'], staleTime: 0, refetchInterval: 10_000,
    queryFn: () => new Promise<void>(resolve => { answered = resolve; }) });
  const stop = polling.subscribe(() => {});
  onTestFinished(stop);
  await eventually(() => expect(typeof answered).toBe('function'));
  s.scheduler.pointed('T2');
  await eventually(() => { s.rest(); expect(s.asked).toEqual(['view T2', 'files T2', 'history T2']); });
  answered();
});

test('the next card waits for the opening to settle, and a now irrelevant card is skipped', async () => {
  const s = screen();
  s.scheduler.opened('T1', true);
  s.scheduler.next(['T2']);
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1', 'history T1']));
  // The current read has returned, but the next card must not compete with its rendering.
  await s.client.getQueryCache().find({ queryKey: resources.history('/fixture', 'T1').queryKey, exact: true })?.promise;
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(s.asked).toEqual(['view T1', 'files T1', 'history T1']);
  s.scheduler.next(['T3']);
  await eventually(() => { s.rest(); expect(s.asked).toEqual(['view T1', 'files T1', 'history T1', 'view T3', 'files T3', 'history T3']); });
});

test('a pointer moving on leaves what it rested on before unread, and reads what it rests on now', async () => {
  const s = screen();
  s.hold(true);
  s.scheduler.opened('T1', false);
  s.scheduler.pointed('T2');
  s.scheduler.pointed('T3');
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1']));
  for (let at = 3; at <= 5; at++) { s.answerAll(); await eventually(() => { s.rest(); expect(s.asked).toHaveLength(at); }); }
  s.answerAll();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked).toEqual(['view T1', 'files T1', 'view T3', 'files T3', 'history T3']);
});

test('in a background tab nothing is read ahead until the tab is shown again', async () => {
  const s = screen();
  setVisible(false);
  s.scheduler.next(['T2']);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked).toEqual([]);
  setVisible(true);
  await eventually(() => { s.rest(); expect(s.asked).toEqual(['view T2', 'files T2', 'history T2']); });
});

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
  await eventually(() => expect(s.asked).toEqual(['view T1']));
});

test('opening while the feed reconnects reads the held work again, then treats it as current; a failed check leaves it standing', async () => {
  const s = screen();
  s.scheduler.opened('T1', true);
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1', 'history T1']));
  // With the feed live, a held read that matches the list is current: opening it reads nothing.
  s.scheduler.opened('T1', true);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked).toHaveLength(3);

  // Back on the page the feed subscribes again. The held reads still match the retained list, but that list cannot be
  // called the latest until the new subscription is live, so opening the work reads it now.
  applyConnection({ state: 'connecting', failures: 0 });
  s.scheduler.opened('T1', true);
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1', 'history T1',
    'view T1', 'files T1', 'history T1']));
  // A read received after the feed stopped being live was answered under this visit: opening it again reads nothing.
  const settled = () => eventually(() => expect([resources.taskView('/fixture', 'T1'), resources.taskFiles('/fixture', 'T1'), resources.history('/fixture', 'T1')]
    .map(options => s.client.getQueryState(options.queryKey)?.fetchStatus)).toEqual(['idle', 'idle', 'idle']));
  await settled();
  s.scheduler.opened('T1', true);
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked).toHaveLength(6);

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

test('a prefetch that failed is asked again when the pointer comes back to it', async () => {
  const s = screen();
  s.failing.add('view T1');
  s.scheduler.pointed('T1');
  await eventually(() => { s.rest(); expect(s.asked.filter(ask => ask === 'view T1')).toHaveLength(1); });
  await eventually(() => expect(s.client.getQueryState(resources.taskView('/fixture', 'T1').queryKey)?.status).toBe('error'));
  s.scheduler.pointed('T2');
  await eventually(() => expect(s.asked).toContain('view T2'));
  s.failing.delete('view T1');
  s.scheduler.pointed('T1');
  await eventually(() => expect(s.asked.filter(ask => ask === 'view T1')).toHaveLength(2));
  await eventually(() => expect(s.client.getQueryState(resources.taskView('/fixture', 'T1').queryKey)?.status).toBe('success'));
});

test('an answer from another server generation is discarded and the held detail stands', async () => {
  const s = screen();
  s.scheduler.opened('T1', true);
  await eventually(() => expect(s.asked).toEqual(['view T1', 'files T1', 'history T1']));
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

test('a read already current is not read ahead', async () => {
  const s = screen();
  await s.client.prefetchQuery(resources.taskView('/fixture', 'T1'));
  await s.client.prefetchQuery(resources.taskFiles('/fixture', 'T1'));
  await s.client.prefetchQuery(resources.history('/fixture', 'T1'));
  s.scheduler.pointed('T1');
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked).toEqual(['view T1', 'files T1', 'history T1']);
  // Opened from what is held already it asks for nothing, and what is ahead waits the pause after it all the same.
  s.rest();
  s.scheduler.opened('T1', true);
  s.scheduler.next(['T2']);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(s.asked).toEqual(['view T1', 'files T1', 'history T1']);
  await eventually(() => { s.rest(); expect(s.asked).toEqual(['view T1', 'files T1', 'history T1', 'view T2']); });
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
  await eventually(() => expect(s.asked).toEqual(['view T41', 'files T41', 'history T41']));
  raise(s.client, { T1: 3 });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(s.asked).toEqual(['view T41', 'files T41', 'history T41']);
});

test('opening a task on History prefetches newest worked turns in one batch without prefetching on pointer or next', async () => {
  const headAt = (minute: number, seats: number, version = `v${minute}`): TurnHead => ({
    from: `2026-12-09T10:${String(minute).padStart(2, '0')}:00.000Z`,
    to: null, seats, version, live: false, reasons: [],
  });
  const t1Turns: Record<string, TurnHead> = {
    'turn-empty': headAt(50, 0),
    ...Object.fromEntries(Array.from({ length: 9 }, (_, idx) => [`turn-${idx + 1}`, headAt(idx + 1, 2)])),
  };
  const s = screen(plain, true, { T1: t1Turns, T2: { 'turn-t2': headAt(10, 2) }, T3: { 'turn-t3': headAt(10, 2) }, T4: { 'turn-t4': headAt(10, 2) } });

  // Pointer and next read-ahead fetch History without fetching turns.
  s.scheduler.pointed('T2');
  await eventually(() => { s.rest(); expect(s.asked).toEqual(['view T2', 'files T2', 'history T2']); });
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.asked.some(entry => entry.startsWith('turns '))).toBe(false);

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
});
