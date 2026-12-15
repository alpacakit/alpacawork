/** Arrival floors, immutable publication and bounded-log recovery are the projection's observable contract. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { Session } from 'node:inspector/promises';
import { DatabaseSync } from 'node:sqlite';
import { ChangeLog, ControlStore, controlDatabasePath, keepControlChanges, openControlDatabase, prepareControlConnection, touch, type ChangeKey, type ChangeSeq } from '@alpacawork/db';
import { productWrite, rawControlWrite } from './helpers/product-write.ts';
import { coordinatorRecord } from './runs-fixtures.ts';
import { writeDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { writeChecklist } from '@alpacawork/backend/test-dist/control/checklist-commands.js';
import { checklistView } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { emptyWorkspaceRecords } from '@alpacawork/backend/test-dist/receiver/workspace-records.js';
import { recordWatchIntact } from '@alpacawork/backend/test-dist/receiver/workspace-records-sql.js';
import { historyCursor } from '@alpacawork/contract';
import type { ProjectedIndexDTO } from '@alpacawork/contract/control';
import type { PublishedFrame, RoutingWorkSet } from '@alpacawork/backend/test-dist/receiver/projection-contract.js';
import { FrozenRecordsMoved, withFrozenReads } from '@alpacawork/backend/test-dist/receiver/frozen-records.js';
import { ProjectionOwner } from '@alpacawork/backend/test-dist/receiver/projection-owner.js';
import { deriveTask } from '@alpacawork/backend/test-dist/receiver/screen-derive.js';
import { randomUUID } from 'node:crypto';
import { RunStore } from '@alpacawork/runs';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { ReturnRouter } from '@alpacawork/backend/test-dist/control/return-router.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { requireListedTask } from '@alpacawork/backend/test-dist/receiver/task-read-entries.js';
import { ProjectedHistory, projectedView as buildView } from '@alpacawork/backend/test-dist/receiver/task-reads.js';
import { createOriginal, copyWorkspace, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';
import { taskFlow } from './task-flow.fixture.ts';

const projectedView = (...args: Parameters<typeof buildView>) => withFrozenReads(() => buildView(...args));
const readBundle = (frame: PublishedFrame, id: string) => withFrozenReads(() => frame.records.bundle(id));
const readDerived = (frame: PublishedFrame, id: string) => withFrozenReads(() => frame.derived(id));
const readHistory = (history: ProjectedHistory, ...args: Parameters<ProjectedHistory['read']>) =>
  withFrozenReads(() => history.read(...args));

test('reads bypass batching, preserve old frames and recover every resource after journal overflow', async t => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-owner-')));
  const original = createOriginal({ tasks: 160, logs: 320, runs: 7, seed: 'projection-owner' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const store = new ControlStore(root), log = new ChangeLog(2);
  const journal = keepControlChanges(root, log);
  const frames: PublishedFrame[] = [];
  let failPersonal = false, changeDuringPersonal = false, personalRevision: string | null = null;
  const owner = new ProjectionOwner({ root, generation: 'synthetic-generation', log, locations: () => ({}),
    personal: async () => { if (failPersonal) throw new Error('Synthetic personal read failed');
      const heldRevision = personalRevision;
      if (changeDuringPersonal) { changeDuringPersonal = false; personalRevision = 'a'.repeat(64); title('Synthetic concurrent personal change'); }
      return {
      person: { settings: heldRevision, notices: null, snippets: null, coordinator: null }, presence: { state: 'away', until: null }, host: null, coordinatorWork: null,
    }; }, published: frame => { frames.push(frame); } });
  t.after(async () => { await owner.close(); journal.close(); store.close(); removeWorkspace(root); removeWorkspace(original.root); rmSync(area, { recursive: true, force: true }); });
  await owner.start();
  const first = owner.current!, other = readBundle(first, 'T14'), originalTitle = readBundle(first, 'T5')!.task.meta.title;
  function title(value: string) {
    productWrite(store, [{ kind: 'task', id: 'T5' }], db => {
      db.prepare("UPDATE tasks SET title=?,revision=revision+1 WHERE external_id='T5'").run(value);
    });
    return log.latest;
  }
  const floor = title('Synthetic newer title');
  const updated = await owner.read(floor);
  assert.ok(updated.applied >= floor);
  assert.equal(readBundle(updated, 'T5')!.task.meta.title, 'Synthetic newer title');
  assert.equal(first.records.summary('T5')!.title, originalTitle);
  assert.throws(() => readBundle(first, 'T5'), FrozenRecordsMoved);
  assert.deepEqual(readBundle(updated, 'T14'), other, 'an unrelated bundle has the same facts');
  assert.ok(updated.requiredPv.view.T5! > (first.requiredPv.view.T5 ?? 0));
  assert.equal(updated.requiredPv.view.T14, first.requiredPv.view.T14);
  assert.equal(updated.patch?.tasks.upsert.find(row => row.id === 'T5')?.title, 'Synthetic newer title');

  const held = owner.current!;
  const faultFloor = title('Synthetic unread publication'); failPersonal = true;
  const retained = await owner.read(faultFloor);
  assert.equal(retained.records, held.records, 'a failed assembly never publishes part of its new facts');
  assert.equal(retained.applied, held.applied);
  assert.equal(retained.pv, held.pv);
  assert.equal(retained.requiredPv, held.requiredPv);
  assert.ok(JSON.parse(owner.index()).staleIds.includes('T5'));
  assert.match(JSON.parse(owner.index()).errors[0].message, /Synthetic personal/);
  failPersonal = false;
  await owner.catchUp(true);
  await owner.read(faultFloor);

  // Exceed the bounded journal before yielding to the projection's fixed 25 ms batch timer.
  title('Synthetic overflow one'); title('Synthetic overflow two'); const resyncFloor = title('Synthetic at R');
  const building = owner.catchUp();
  let during: PublishedFrame | undefined;
  const mutation = turn().then(() => {
    during = owner.current;
    title('Synthetic after R');
  });
  await Promise.all([building, mutation]);
  const resync = frames.find(frame => frame.applied >= resyncFloor)!;
  assert.ok(resync, 'the full rebuild covers the lost range');
  assert.notEqual(during, resync, 'publication waits for the complete assembly');
  assert.equal(resync.applied, resyncFloor);
  assert.equal(resync.records.summary('T5')!.title, 'Synthetic at R');
  assert.equal(frames.filter(frame => frame.applied >= resyncFloor).length, 1);
  assert.equal(resync.patch, null, 'recovery requires a complete index');
  assert.ok(resync.requiredPv.view.T14! > (held.requiredPv.view.T14 ?? 0), 'recovery raises unchanged resources too');
  const final = await owner.read(log.latest);
  assert.ok(final.applied > resync.applied, 'the write during assembly reaches its own publication');
  assert.equal(readBundle(final, 'T5')!.task.meta.title, 'Synthetic after R');
  assert.equal(JSON.parse(owner.index()).sourcePv, final.pv);
  changeDuringPersonal = true;
  const personalFloor = title('Synthetic before asynchronous personal read');
  await owner.read(personalFloor);
  assert.equal(JSON.parse(owner.index()).person.settings, personalRevision,
    'metadata prepared before an intervening commit cannot claim its later arrival floor');
});

const personal = async () => ({ person: { settings: null, notices: null, snippets: null, coordinator: null },
  presence: { state: 'away' as const, until: null }, host: null, coordinatorWork: null });

function workspace(t: TestContext, seed: string) {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-failure-')));
  const original = createOriginal({ tasks: 16, logs: 32, runs: 2, seed }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const db = new DatabaseSync(controlDatabasePath(root));
  prepareControlConnection(db);
  db.exec('PRAGMA busy_timeout = 1000');
  const store = new ControlStore(root), log = new ChangeLog(100);
  const journal = keepControlChanges(root, log);
  const owners: ProjectionOwner[] = [];
  t.after(async () => {
    const closed = await Promise.allSettled(owners.map(owner => owner.close()));
    journal.close(); store.close(); db.close(); removeWorkspace(root); removeWorkspace(original.root); rmSync(area, { recursive: true, force: true });
    const failed = closed.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  });
  const write = <T = void>(keys: readonly ChangeKey[], mutate: (conn: DatabaseSync) => T) => productWrite(store, keys, mutate);
  const title = (id: string, value: string) => {
    write([{ kind: 'task', id }], conn => {
      conn.prepare('UPDATE tasks SET title=?,revision=revision+1 WHERE external_id=?').run(value, id);
    });
    return log.latest;
  };
  return { root, db, store, log, title, productWrite: write, personal, own: (owner: ProjectionOwner) => { owners.push(owner); return owner; } };
}

test('a replaced frame is released, so memory does not grow with every publication', async t => {
  const h = workspace(t, 'projection-release');
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'release', locations: () => ({}), published: () => {} }));
  await owner.start();
  const first = new WeakRef(owner.current!);
  for (const value of ['Synthetic one', 'Synthetic two']) await owner.read(h.title('T5', value));
  const session = new Session();
  session.connect();
  try { for (let attempt = 0; attempt < 10 && first.deref(); attempt++) { await turn(); await session.post('HeapProfiler.collectGarbage'); } }
  finally { session.disconnect(); }
  assert.ok(first.deref() === undefined, 'the current frame must not keep the frames it replaced reachable');
});

test('deliverable writes refresh only the owning view even in a mixed batch', async t => {
  const h = workspace(t, 'projection-deliverable');
  const store = h.store;
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'deliverables', locations: () => ({}), published: () => {} }));
  await owner.start();
  const first = owner.current!;
  assert.equal(projectedView(first, 'T5').deliverableCount, 0);
  const write = async (input: Parameters<typeof writeDeliverable>[3], count: number) => {
    const previous = owner.current!.pv;
    const result = await writeDeliverable(store, { kind: 'human' }, randomUUID(), input);
    if (input.kind === 'update') h.log.append([{ kind: 'task', id: 'T14' }]);
    const frame = await owner.read(h.log.latest);
    assert.ok(frame.pv > previous);
    assert.deepEqual(frame.patch?.requiredPv.view.upsert, { T5: frame.pv });
    assert.equal(projectedView(frame, 'T5').deliverableCount, count);
    assert.throws(() => projectedView(first, 'T5'), FrozenRecordsMoved);
    return result.body.id;
  };
  const id = await write({ kind: 'declare', task: 'T5', name: 'Draft' }, 1);
  await write({ kind: 'update', id, name: 'Report' }, 1);
  await write({ kind: 'drop', id, reason: 'Archived' }, 0);
  await write({ kind: 'update', id, restore: true }, 1);
  await write({ kind: 'add', target: { id }, parts: [{ kind: 'url', role: 'whole', label: 'Report', ref: 'https://example.org/' }] }, 1);
});

test('a renamed deliverable changes every checklist that inspected its version in the same publication', async t => {
  const flow = await taskFlow(t), human = { kind: 'human' } as const;
  const reviewer = await flow.work(await flow.task('Verify the result'));
  const producer = await flow.plan('Provide the result');
  const store = new ControlStore(flow.root), journal = keepControlChanges(flow.root);
  const reader = new ControlStore(flow.root, { busyTimeoutMs: 0 }, true);
  const owner = new ProjectionOwner({ root: flow.root, generation: 'checklist-deliverables', log: journal.log,
    locations: () => ({}), published: () => {}, personal: async () => ({
      person: { settings: null, notices: null, snippets: null, coordinator: null },
      presence: { state: 'away', until: null }, host: null, coordinatorWork: null,
    }) });
  const write = (input: Parameters<typeof writeDeliverable>[3]) => writeDeliverable(store, human, randomUUID(), input);
  try {
    const versions = [];
    for (const task of [reviewer.id, producer]) {
      const { body } = await write({ kind: 'add', target: { task, name: 'Draft' },
        parts: [{ kind: 'url', role: 'whole', label: 'Report', ref: 'https://example.test/report' }] });
      versions.push(body.id);
    }
    const actor = { kind: 'placement', placementId: reviewer.placementId } as const;
    const caller = { kind: 'run', runId: reviewer.runId, taskId: reviewer.id, placementId: reviewer.placementId,
      role: 'owner', responsible: true } as const;
    await writeChecklist(flow.root, reviewer.id, { kind: 'add', input: { text: 'Check the reports', pass: 'Both match', how: 'self' } },
      actor, caller, randomUUID());
    await writeChecklist(flow.root, reviewer.id, { kind: 'ok', input: { item: 'C1', saw: versions.map(id => `D${id}@1`) } },
      actor, caller, randomUUID());
    await flow.report(reviewer, 'done');
    flow.end(reviewer);
    await owner.start();

    const checklist = (records: PublishedFrame['records']) => withFrozenReads(() => {
      const bundle = records.bundle(reviewer.id)!;
      return checklistView(bundle.checklist!, bundle.runs, bundle.checklistVerdictVersions);
    });
    const names = (view: ReturnType<typeof checklist>) => Object.values(view.verdictVersions ?? {}).flat()
      .map(({ version, name }) => [version, name]);
    let frame = owner.current!;
    const expected = versions.map(id => [`D${id}@1`, 'Draft']);
    assert.deepEqual(names(checklist(frame.records)), expected);
    for (const [index, id] of versions.entries()) {
      const old = frame;
      const oldNames = checklist(old.records);
      await write({ kind: 'update', id, name: 'Reviewed report' });
      frame = await owner.read(journal.log.latest);
      expected[index]![1] = 'Reviewed report';
      assert.deepEqual(names(checklist(frame.records)), expected);
      assert.notDeepEqual(checklist(frame.records), oldNames);
      assert.throws(() => checklist(old.records), FrozenRecordsMoved);
      assert.equal(frame.requiredPv.view[reviewer.id], frame.pv);
      assert.ok(frame.requiredPv.view[reviewer.id]! > old.requiredPv.view[reviewer.id]!);
      const full = emptyWorkspaceRecords(flow.root).load(reader.connection, frame.pv);
      assert.deepEqual(checklist(frame.records), checklist(full));
    }

    await write({ kind: 'drop', id: versions[1]!, reason: 'Withdrawn' });
    frame = await owner.read(journal.log.latest);
    assert.deepEqual(names(checklist(frame.records)), expected, 'a dropped deliverable keeps its reviewed version and name');
    assert.deepEqual(checklist(frame.records), checklist(emptyWorkspaceRecords(flow.root).load(reader.connection, frame.pv)));
  } finally {
    await owner.close();
    reader.close();
    store.close();
    journal.close();
  }
});

test('failed acquisition serves explicitly stale old facts and retries with backoff instead of spinning on reads', async t => {
  const h = workspace(t, 'projection-acquisition-backoff');
  let failed = false, attempts = 0, reported = 0, now = Date.now();
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'failure-generation', locations: () => ({}), published: () => {},
    personal: async () => { attempts++; if (failed) throw new Error('Synthetic acquisition failure'); return h.personal(); },
    fault: () => { reported++; } }));
  await owner.start();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Date, 'now', () => now);
  const first = owner.current!;
  failed = true;
  const floor = h.title('T5', 'Not acquired yet');
  const stale = await owner.read(floor);
  assert.equal(stale.records, first.records);
  assert.equal(stale.applied, first.applied);
  assert.equal(stale.requiredPv, first.requiredPv);
  assert.equal(stale.pv, first.pv);
  assert.ok(stale.applied < floor);
  const index = JSON.parse(owner.index());
  assert.ok(index.staleIds.includes('T5'));
  assert.match(index.errors[0].message, /acquisition failure/);
  for (let i = 0; i < 10; i++) assert.equal(await owner.read(floor), stale);
  assert.equal(attempts, 2, 'current reads reuse the marked old frame throughout backoff');
  const advance = async (ms: number) => { now += ms; t.mock.timers.tick(ms); await turn(); };
  await advance(249); assert.equal(attempts, 2);
  await advance(1); assert.equal(attempts, 3);
  assert.equal(reported, 1, 'the same fault is reported once while its diagnostic remains published');
  await advance(499); assert.equal(attempts, 3);
  failed = false;
  await advance(1);
  const current = await owner.read(floor);
  assert.ok(current.applied >= floor);
  assert.equal(readBundle(current, 'T5')!.task.meta.title, 'Not acquired yet');
  assert.deepEqual(JSON.parse(owner.index()).staleIds, []);
  assert.deepEqual(JSON.parse(owner.index()).errors, []);
});

test('one failed derivation retains only that Task and its contribution while fresh records and other Tasks publish', async t => {
  const h = workspace(t, 'projection-task-isolation');
  h.db.prepare("UPDATE tasks SET base_state='doing',hold=0 WHERE external_id='T5'").run();
  let failed = false;
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'derive-generation', locations: () => ({}), published: () => {},
    derive: (records, id) => { if (failed && id === 'T5') throw new Error('Synthetic Task derivation failure'); return deriveTask(records, id); } }));
  await owner.start();
  const first = owner.current!, old = readDerived(first, 'T5'), untouched = readDerived(first, 'T6');
  failed = true;
  h.title('T5', 'Failed derived title'); const floor = h.title('T14', 'Independent fresh title');
  const current = await owner.read(floor);
  assert.equal(current.applied, floor, 'the records were successfully acquired at this boundary');
  assert.equal(readBundle(owner.current!, 'T5')!.task.meta.title, 'Failed derived title');
  assert.deepEqual(readDerived(current, 'T5'), old);
  assert.equal(readDerived(current, 'T14')!.row.title, 'Independent fresh title');
  assert.deepEqual(readDerived(current, 'T6'), untouched);
  assert.equal(current.requiredPv.view.T5, current.pv, 'the old derived value does not suppress the invalidation');
  const index = JSON.parse(owner.index());
  assert.deepEqual(index.staleIds, ['T5']);
  assert.ok(index.errors.some(error => error.path === 'tasks/T5' && error.message.includes('derivation failure')));
  failed = false;
  const now = Date.now(); t.mock.method(Date, 'now', () => now + 250);
  await owner.catchUp();
  assert.equal(readDerived(owner.current!, 'T5')!.row.title, 'Failed derived title');
  assert.deepEqual(JSON.parse(owner.index()).staleIds, []);
  assert.deepEqual(JSON.parse(owner.index()).errors, []);
});

test('a failed thaw leaves the listed row and references at their last successful title until recovery', async t => {
  const h = workspace(t, 'projection-readability-reconciliation');
  h.db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id='T5'").run();
  h.db.prepare("UPDATE tasks SET base_state='doing',parent_id=(SELECT id FROM tasks WHERE external_id='T5') WHERE external_id='T14'").run();
  let fail = false;
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'failed-thaw', locations: () => ({}), published() {},
    derive: (records, id) => {
      if (fail && id === 'T5') throw new Error('Synthetic derivation failure');
      return deriveTask(records, id);
    } }));
  await owner.start();
  const first = owner.current!;
  const title = projectedView(first, 'T5').task.title;
  fail = true;
  h.title('T5', 'A title the projection could not assemble');
  const frame = await owner.read(h.title('T14', 'Unrelated successful change'));
  assert.equal(frame.projectedSummary('T5')!.row.title, title);
  assert.equal(JSON.parse(owner.index()).tasks.find((row: { id: string }) => row.id === 'T5').title, title);
  assert.equal(projectedView(frame, 'T14').ancestors.find(task => task.id === 'T5')!.title, title);
  assert.equal(projectedView(frame, 'T14').task.title, 'Unrelated successful change');
  assert.deepEqual(frame.meta.staleIds, ['T5']);
  assert.throws(() => requireListedTask(frame, 'T5'), { code: 'unavailable', reason: { kind: 'task_publication_unavailable' } });
  assert.throws(() => projectedView(first, 'T5'), FrozenRecordsMoved);

  fail = false;
  const restored = await owner.read(h.title('T5', 'Published title'));
  assert.doesNotThrow(() => requireListedTask(restored, 'T5'));
  assert.equal(projectedView(restored, 'T5').task.title, 'Published title');
  assert.equal(projectedView(restored, 'T14').ancestors.find(task => task.id === 'T5')!.title, 'Published title');
  assert.ok(restored.requiredPv.history.T5! > frame.requiredPv.history.T5!);
});

test('a task whose first assembly failed cannot be opened even if it has finished', async t => {
  const h = workspace(t, 'projection-readability-reconciliation');
  h.db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id='T5'").run();
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'failed-first-assembly', locations: () => ({}), published() {},
    derive: (records, id) => {
      if (id === 'T5') throw new Error('Synthetic startup failure');
      return deriveTask(records, id);
    } }));
  const { collectHttpRoutes } = await import('@alpacakit/channels/http');
  const { screenTree } = await import('@alpacawork/backend/test-dist/receiver/entries.js');
  await owner.start();
  assert.equal(owner.current!.projectedSummary('T5'), undefined);
  const reads: Promise<void>[] = [];
  collectHttpRoutes(screenTree).forEach(route => {
    if (route.path !== '/task/view' && route.path !== '/task/history') return;
    const values = route.input.parseQuery(route.path.endsWith('history') ? { task: ['T5'], mode: ['latest'] } : { task: ['T5'] });
    const handler = route.handler as (input: unknown, context: unknown) => unknown;
    reads.push(assert.rejects(async () => handler(values, { readFrame: () => owner.read() }),
      { code: 'unavailable', reason: { kind: 'task_publication_unavailable' } }));
  });
  assert.equal(reads.length, 2);
  await Promise.all(reads);
});

test('a Task the index cannot send never precedes a shown home row, at startup or after its project leaves the list', async t => {
  const h = workspace(t, 'projection-unsent-predecessor');
  const tasks = new ControlTaskCommands(h.root, { kind: 'human' });
  const nested = (await tasks.create({ kind: 'project', color: '#39659b', parentId: 'P1', userRequested: null, tasks: [{ title: 'Nested' }] })).tasks[0]!;
  const make = async (parentId: string, title: string) => (await tasks.create({ parentId, userRequested: false, tasks: [{ title }] })).tasks[0]!;
  // The failing Task sorts first (Error before Not started), so a stale order would name it before the healthy one.
  const failing = await make(nested.id, 'Fails to read'); await make('P1', 'Healthy');
  h.db.prepare("UPDATE tasks SET base_state='error' WHERE external_id=?").run(failing.id);
  let fail = true;
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'unsent-predecessor', locations: () => ({}), published: () => {},
    derive: (records, id) => { if (fail && id === failing.id) throw new Error('Synthetic derivation failure'); return deriveTask(records, id); } }));
  const shownFollowShown = (label: string) => {
    const ids = new Set<string>(JSON.parse(owner.index()).home.map((row: { taskId: string }) => row.taskId));
    for (const id of ids) { const after = owner.current!.aggregate.homeAfter(id); assert.ok(after === null || ids.has(after!), `${label}: ${id} follows unsent ${after}`); }
  };
  await owner.start();
  shownFollowShown('first read failed');
  fail = false;
  const now = Date.now(); t.mock.method(Date, 'now', () => now + 250);
  await owner.catchUp();
  fail = true;
  h.productWrite([{ kind: 'task', id: nested.id }], db => {
    db.prepare("UPDATE tasks SET lifecycle='archived',revision=revision+1 WHERE external_id=?").run(nested.id);
  });
  await owner.read(h.log.latest);
  shownFollowShown('project left the list while the Task kept its last read');
});

test('home shows work from the moment a question is answered or a review is sent back', async t => {
  const flow = await taskFlow(t);
  const asking = await flow.work(await flow.task('Choose the plan', { userRequested: true }));
  const question = await flow.ask(asking);
  flow.end(asking);
  const reviewing = await flow.work(await flow.task('Review the result', { userRequested: true }));
  await flow.report(reviewing, 'done');
  flow.end(reviewing);

  const journal = keepControlChanges(flow.root);
  const owner = new ProjectionOwner({ root: flow.root, generation: 'home-continuations', log: journal.log, personal,
    locations: () => ({}), published: () => {} });
  const home = (id: string) => (JSON.parse(owner.index()) as ProjectedIndexDTO).home.find(row => row.taskId === id);
  const read = () => owner.read(journal.log.latest);
  try {
    await owner.start();
    await t.test('answer before routing, while queued and while running', async () => {
      assert.equal(home(asking.id)?.section, 'review');
      const previous = readBundle(owner.current!, asking.id)!;
      await flow.answer(asking.id, question);
      const answered = await read();
      const bundle = readBundle(answered, asking.id)!;
      assert.deepEqual(bundle.runs, previous.runs, 'the answer has not written any Runs');
      assert.deepEqual(bundle.requests, previous.requests, 'the wake Request has not been written');
      assert.ok(bundle.returns.some(row => row.outcome === 'answer'));
      assert.equal(answered.patch?.home.upsert.find(({ row }) => row.taskId === asking.id)?.row.section, 'doing',
        'the answer alone moves the home row in the incremental patch');
      assert.equal(home(asking.id)?.section, 'doing');

      const routed = await new ReturnRouter(flow.root).pass(undefined, { project: flow.project });
      const [wake] = routed.acceptedRequestIds;
      assert.ok(wake);
      const runId = flow.store(store => store.getRequest(wake)?.runId);
      assert.ok(runId);
      const resumed = { ...asking, runId };
      await read();
      assert.equal(flow.run(resumed).state, 'queued');
      assert.equal(home(asking.id)?.section, 'doing');
      flow.start(resumed);
      await read();
      assert.equal(home(asking.id)?.section, 'doing');
    });

    await t.test('send-back while queued', async () => {
      assert.equal(home(reviewing.id)?.section, 'review');
      const human = { kind: 'human' } as const;
      const revision = flow.store(store => store.getPlacement(reviewing.placementId)!.revision);
      const { outcome } = await new TaskRequestService(flow.root).request({ task: reviewing.id,
        body: 'Revise the result', decision: 'fix', cause: 'shortfall', result: reviewing.runId, opId: randomUUID(),
        expectedTaskHash: (await flow.get(reviewing.id)).hash, expectedPlacementRevision: revision }, human, human);
      assert.equal(outcome.kind, 'request_accepted');
      assert.equal(flow.run({ ...reviewing, runId: outcome.request.runId }).state, 'queued');
      await read();
      assert.equal(home(reviewing.id)?.section, 'doing');
    });
  } finally {
    await owner.close();
    journal.close();
  }
});

test("a child's answer counts as work for its idle parent once the automatic limit allows it", async t => {
  const flow = await taskFlow(t);
  const parent = await flow.work(await flow.task('Parent with no remaining work'));
  const child = await flow.work(await flow.task('Child with a question', { parentId: parent.id }), parent);
  const question = await flow.ask(child, 'user');
  flow.end(child);
  await flow.report(parent, 'doing');
  flow.end(parent);

  const config = join(flow.root, 'config.yaml');
  const settings = readFileSync(config, 'utf8');
  writeFileSync(config, 'limits:\n  automatic_per_placement: 0\n' + settings);
  const journal = keepControlChanges(flow.root);
  const owner = new ProjectionOwner({ root: flow.root, generation: 'home-blocked-continuation', log: journal.log, personal,
    locations: () => ({}), published: () => {} });
  try {
    const home = (id: string) => (JSON.parse(owner.index()) as ProjectedIndexDTO).home.find(row => row.taskId === id)?.section;
    await owner.start();
    assert.equal(home(parent.id), 'awaited');
    assert.equal(home(child.id), 'review');
    await flow.answer(child.id, question);
    await owner.read(journal.log.latest);
    assert.equal(home(child.id), 'error');
    assert.equal(home(parent.id), 'awaited', 'the blocked answer does not count as work for the parent');

    writeFileSync(config, settings);
    const unblocked = await owner.read(journal.log.append([{ kind: 'config', id: 'agents' }]));
    assert.equal(unblocked.patch?.home.upsert.find(({ row }) => row.taskId === parent.id)?.row.section, 'doing');
    assert.equal(home(child.id), undefined, "the parent now lists the work from the child's answer");
  } finally {
    await owner.close();
    journal.close();
  }
});

test('a queued child below a parent in review gets its own home row when its dependencies finish', async t => {
  const h = workspace(t, 'projection-queued-child');
  const at = '2026-11-16T00:00:00.000Z';
  h.db.prepare("UPDATE tasks SET base_state='waiting' WHERE external_id='T2'").run();
  h.db.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry)
    SELECT 'fixture-review',task_id,max(ordinal)+1,? FROM task_log
    WHERE task_id=(SELECT id FROM tasks WHERE external_id='T2') GROUP BY task_id`).run(JSON.stringify({
    id: 'fixture-review', kind: 'reported', at, actor: { kind: 'human' },
    fromState: 'done', toState: 'waiting', title: 'Synthetic submission', description: null,
  }));
  h.db.prepare("UPDATE tasks SET base_state='todo',parent_id=(SELECT id FROM tasks WHERE external_id='T2') WHERE external_id='T3'").run();
  h.db.prepare("INSERT INTO task_dependencies(task_id,after_task_id) VALUES ('T3','T4')").run();
  const updateRun = h.db.prepare(`UPDATE runs
    SET record=json_set(record,'$.state',?,'$.started_at',?,'$.ended_at',NULL,'$.exit',NULL),result=NULL,result_state='pending'
    WHERE id=2`);
  updateRun.run('queued', null);
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'queued-child-generation', locations: () => ({}), published: () => {} }));
  const section = (id: string) => (JSON.parse(owner.index()).home as { taskId: string; section: string }[]).find(row => row.taskId === id)?.section;
  await owner.start();
  assert.equal(section('T2'), 'review');
  assert.equal(section('T3'), undefined, 'a dependency-blocked child has no separate home row');
  assert.equal(owner.current!.aggregate.position('T3'), 'todo');

  h.productWrite([{ kind: 'task', id: 'T4' }], db => {
    db.prepare("UPDATE tasks SET base_state='done' WHERE external_id='T4'").run();
  });
  await owner.read(h.log.latest);
  assert.equal(section('T2'), 'review');
  assert.equal(section('T3'), 'doing', 'the queued child becomes visible when its dependency is satisfied');

  h.productWrite([{ kind: 'task', id: 'T4' }, { kind: 'task', id: 'T3' }, { kind: 'run', id: 'R2' }], db => {
    db.prepare("UPDATE tasks SET base_state='doing' WHERE external_id='T3'").run();
    db.prepare(`UPDATE runs
      SET record=json_set(record,'$.state',?,'$.started_at',?,'$.ended_at',NULL,'$.exit',NULL),result=NULL,result_state='pending'
      WHERE id=2`).run('running', at);
  });
  await owner.read(h.log.latest);
  assert.equal(section('T2'), 'review');
  assert.equal(section('T3'), 'doing');
});

test('a missing parent retains the last usable Task across publications while independent Tasks stay current', async t => {
  const h = workspace(t, 'projection-missing-parent');
  h.db.prepare("UPDATE tasks SET base_state='doing',hold=0 WHERE external_id='T5'").run();
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'missing-parent-generation', locations: () => ({}), published: () => {} }));
  await owner.start();
  const first = owner.current!, old = readDerived(first, 'T5');
  const parent = h.db.prepare("SELECT parent_id FROM tasks WHERE external_id='T5'").get()!.parent_id;
  // Ordinary writes cannot create this state. Bypass the synthetic database's guards only to inject storage corruption.
  const guard = String(h.db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='tasks_shape_update'").get()!.sql);
  h.db.exec('DROP TRIGGER tasks_shape_update');
  h.db.exec('PRAGMA foreign_keys=OFF');
  try { h.db.prepare("UPDATE tasks SET parent_id='missing-synthetic-parent',title='Temporarily orphaned Task',revision=revision+1 WHERE external_id='T5'").run(); }
  finally { h.db.exec('PRAGMA foreign_keys=ON'); h.db.exec(guard); }
  h.log.append([{ kind: 'task', id: 'T5' }]);
  const floor = h.title('T14', 'Independent facts after missing parent');
  const current = await owner.read(floor);
  assert.equal(current.applied, floor);
  assert.deepEqual(readDerived(current, 'T5'), old);
  assert.equal(readBundle(owner.current!, 'T5')!.task.meta.title, 'Temporarily orphaned Task');
  assert.equal(readDerived(current, 'T14')!.row.title, 'Independent facts after missing parent');
  assert.equal(projectedView(current, 'T5').task.title, old!.row.title);
  assert.doesNotThrow(() => readHistory(new ProjectedHistory(), current, 'T5'));
  let index = JSON.parse(owner.index());
  assert.ok(index.staleIds.includes('T5'));
  assert.equal(index.tasks.find((row: { id: string }) => row.id === 'T5').title, old!.row.title);
  assert.ok(index.errors.some((error: { path: string }) => error.path === 'tasks/T5'));

  // The next frame's records already contain the orphan. Recovery facts must survive beyond the first held frame.
  const nextFloor = h.title('T15', 'Another independent publication');
  const now = Date.now(); t.mock.method(Date, 'now', () => now + 250);
  const next = await owner.read(nextFloor);
  assert.equal(next.applied, nextFloor);
  assert.equal(readDerived(next, 'T5'), old);
  assert.equal(readDerived(next, 'T15')!.row.title, 'Another independent publication');
  index = JSON.parse(owner.index());
  assert.ok(index.staleIds.includes('T5'));

  h.productWrite([{ kind: 'task', id: 'T5' }], db => {
    db.prepare("UPDATE tasks SET parent_id=?,revision=revision+1 WHERE external_id='T5'").run(parent);
  });
  await owner.catchUp(true);
  assert.equal(readDerived(owner.current!, 'T5')!.row.title, 'Temporarily orphaned Task');
  assert.deepEqual(JSON.parse(owner.index()).staleIds, []);
});

test('a missing parent after a frozen task changes does not block independent updates', async t => {
  const h = workspace(t, 'projection-missing-parent');
  h.db.prepare("UPDATE tasks SET base_state='done',hold=0 WHERE external_id='T5'").run();
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'missing-parent-generation', locations: () => ({}), published: () => {} }));
  await owner.start();
  const first = owner.current!, old = readDerived(first, 'T5');
  const parent = h.db.prepare("SELECT parent_id FROM tasks WHERE external_id='T5'").get()!.parent_id;
  // Ordinary writes cannot create this state. Bypass the synthetic database's guards only to inject storage corruption.
  const guard = String(h.db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='tasks_shape_update'").get()!.sql);
  h.db.exec('DROP TRIGGER tasks_shape_update');
  h.db.exec('PRAGMA foreign_keys=OFF');
  try { h.db.prepare("UPDATE tasks SET parent_id='missing-synthetic-parent',title='Temporarily orphaned Task',revision=revision+1 WHERE external_id='T5'").run(); }
  finally { h.db.exec('PRAGMA foreign_keys=ON'); h.db.exec(guard); }
  h.log.append([{ kind: 'task', id: 'T5' }]);
  const floor = h.title('T14', 'Independent facts after missing parent');
  const current = await owner.read(floor);
  assert.equal(current.applied, floor);
  assert.equal(current.projectedSummary('T5')!.row.title, old!.row.title);
  assert.equal(readBundle(owner.current!, 'T5')!.task.meta.title, 'Temporarily orphaned Task');
  assert.equal(readDerived(current, 'T14')!.row.title, 'Independent facts after missing parent');
  assert.throws(() => requireListedTask(current, 'T5'), { code: 'unavailable', reason: { kind: 'task_publication_unavailable' } });
  const index = JSON.parse(owner.index());
  assert.ok(index.staleIds.includes('T5'));
  assert.ok(index.errors.some((error: { path: string }) => error.path === 'tasks/T5'));

});

test('Run readability changes preserve reconciliation for Tasks whose own facts changed', async t => {
  const h = workspace(t, 'projection-readability-reconciliation');
  let work: RoutingWorkSet | undefined;
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'readability-generation', locations: () => ({}),
    published: (_frame, _previous, next) => { work = next; } }));
  await owner.start();
  const row = h.db.prepare('SELECT record FROM runs WHERE id=1').get()!;
  h.productWrite([{ kind: 'run', id: 'R1' }], db => {
    db.prepare("UPDATE runs SET record=json_set(record,'$.agent','Not An Agent') WHERE id=1").run();
  });
  const floor = h.title('T5', 'Fresh facts during degraded execution');
  const degraded = await owner.read(floor);
  assert.equal(readDerived(degraded, 'T5')!.row.title, 'Fresh facts during degraded execution');
  assert.ok(JSON.parse(owner.index()).errors.some((error: { code: string }) => error.code === 'runs_unavailable'));
  assert.ok(work!.tasks.has('T5'), 'degraded execution does not discard the Task mutation from reconciliation');
  // Every Task's Runs leave its strip while they cannot be read, not only the written Task's.
  h.productWrite([{ kind: 'run', id: 'R1' }], db => {
    db.prepare('UPDATE runs SET record=? WHERE id=1').run(row.record);
  });
  const recovered = await owner.read(h.log.latest);
  assert.equal(recovered.applied, h.log.latest);
  assert.deepEqual(JSON.parse(owner.index()).errors, []);
  assert.ok(work!.tasks.has('T2'), 'the recovered Run owner remains eligible for reconciliation');
});

test('writes during assembly do not prevent a finished Task from reaching its publication', async t => {
  const h = workspace(t, 'projection-concurrent-finished');
  const id = 'T14';
  h.db.prepare(`UPDATE tasks SET base_state='done',hold=0,user_requested=1,
    parent_id=(SELECT id FROM tasks WHERE external_id='P1') WHERE external_id=?`).run(id);
  h.db.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry) SELECT 'fixture-accepted',id,
    (SELECT COALESCE(MAX(ordinal),0)+1 FROM task_log WHERE task_id=tasks.id),? FROM tasks WHERE external_id=?`).run(
    JSON.stringify({ id: 'fixture-accepted', kind: 'review_approved', at: new Date().toISOString(), title: 'Accepted',
      description: 'Synthetic acceptance', actor: { kind: 'human' }, fromState: 'waiting', toState: 'done' }), id);
  const frames: PublishedFrame[] = [];
  let writing = false, writes = 0;
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'concurrent-finished', locations: () => ({}),
    published: frame => { frames.push(frame); },
    derive(records, task) {
      if (writing && task === id) h.title(id, `Later write ${++writes}`);
      return deriveTask(records, task);
    },
  }));
  await owner.start();
  assert.ok(owner.current!.records.frozenVersion(id));
  const marksVersion = owner.current!.meta.finishedMarksPv;
  const floor = h.title(id, 'Captured write');
  writing = true;
  await owner.catchUp();
  writing = false;
  assert.ok(writes > 0);
  const captured = frames.find(frame => frame.applied === floor);
  assert.equal(captured?.records.summary(id)?.title, 'Captured write');
  assert.throws(() => projectedView(captured!, id), FrozenRecordsMoved);
  const latest = await owner.read(h.log.latest);
  assert.equal(projectedView(latest, id).task.title, `Later write ${writes}`);
  assert.ok(owner.current!.meta.finishedMarksPv > marksVersion);
});

test('quiesce stops reservations, applies the final committed range once outside admission, then stays stopped', async t => {
  const h = workspace(t, 'projection-final-drain');
  let admitted = true, admissions = 0, publications = 0;
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'drain-generation', locations: () => ({}),
    published: () => { publications++; }, run: async work => { admissions++; assert.equal(admitted, true); await work(); } }));
  await owner.start();
  owner.pause(); admitted = false;
  const floor = h.title('T5', 'Committed during quiesce');
  await owner.drain();
  assert.equal(owner.current!.applied, floor);
  assert.equal(readDerived(owner.current!, 'T5')!.row.title, 'Committed during quiesce');
  assert.equal(admissions, 1, 'the final assembly is owned by quiesce, outside ordinary admission');
  const held = publications;
  h.title('T5', 'Too late');
  await owner.drain(); await turn();
  assert.equal(publications, held, 'drain cannot run twice or reserve another assembly');
  await assert.rejects(owner.read(h.log.latest), /closed/);
});


test('startup isolates a failed parent derivation while its healthy children retain their tree and counts', async t => {
  const h = workspace(t, 'projection-startup-failed-parent');
  h.db.prepare("UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE external_id='T5'),base_state='todo',hold=0 WHERE external_id IN ('T14','T15')").run();
  let failed = true;
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'startup-failure-generation', locations: () => ({}), published: () => {},
    derive: (records, id) => { if (failed && id === 'T5') throw new Error('Synthetic parent derivation failure'); return deriveTask(records, id); } }));
  await owner.start();
  const first = await owner.read(), index = JSON.parse(owner.index());
  assert.deepEqual(index.staleIds, ['T5']);
  assert.ok(index.errors.some((error: { path: string; message: string }) => error.path === 'tasks/T5'
    && error.message.includes('parent derivation failure')));
  for (const id of ['T14', 'T15']) {
    assert.ok(index.tasks.some((task: { id: string }) => task.id === id));
    assert.equal(readDerived(first, id)!.contribution.parentId, 'T5');
    assert.equal(projectedView(first, id).task.parentId, 'T5');
  }
  const children = first.aggregate.children('T5');
  assert.ok(children && children.live + children.finished >= 2);
  assert.ok(index.tasks.some((task: { id: string }) => task.id === 'T6'));
  failed = false;
  const now = Date.now(); t.mock.method(Date, 'now', () => now + 250);
  await owner.catchUp();
  assert.ok(readDerived(owner.current!, 'T5'));
  assert.deepEqual(owner.current!.aggregate.children('T5')?.live, first.aggregate.children('T5')?.live,
    'recovery replaces the structural node while retaining each child exactly once');
  assert.deepEqual(owner.current!.aggregate.counts().tasks, first.aggregate.counts().tasks,
    'recovery does not count the failed Task twice');
  assert.deepEqual(JSON.parse(owner.index()).staleIds, []);
  assert.deepEqual(first.aggregate.children('T5'), children, 'the held startup snapshot remains readable after recovery');
});

test('a failed Task backs off its own retries while independent writes immediately reach their arrival floors', async t => {
  const h = workspace(t, 'projection-independent-retry-backoff');
  let failed = false, attempts = 0, now = Date.now();
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'independent-retry-generation', locations: () => ({}), published: () => {},
    derive: (records, id) => {
      if (id === 'T5') { attempts++; if (failed) throw new Error('Synthetic persistent Task failure'); }
      return deriveTask(records, id);
    } }));
  await owner.start();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Date, 'now', () => now);
  failed = true;
  await owner.read(h.title('T5', 'Retained until derivation recovers'));
  assert.equal(attempts, 2);
  const independent = async (title: string) => {
    const floor = h.title('T14', title), current = await owner.read(floor);
    assert.ok(current.applied >= floor);
    assert.equal(readDerived(current, 'T14')!.row.title, title);
    assert.deepEqual(JSON.parse(owner.index()).staleIds, ['T5']);
  };
  await independent('Healthy write during first retry delay');
  assert.equal(attempts, 2, 'unrelated changes do not retry the failed derivation');
  const advance = async (ms: number) => { now += ms; t.mock.timers.tick(ms); await turn(); };
  const scheduledFloor = h.title('T14', 'A new change advances the waiting timer');
  await advance(25);
  assert.ok(owner.current!.applied >= scheduledFloor, 'publication does not wait for the failed Task retry');
  assert.equal(readDerived(owner.current!, 'T14')!.row.title, 'A new change advances the waiting timer');
  await advance(224); assert.equal(attempts, 2);
  await advance(1); assert.equal(attempts, 3);
  await independent('Healthy write during longer retry delay');
  assert.equal(attempts, 3);
  await advance(499); assert.equal(attempts, 3);
  await advance(1); assert.equal(attempts, 4);
  await independent('Healthy write while failure keeps backing off');
  assert.equal(attempts, 4);
  failed = false;
  const repaired = await owner.read(h.title('T5', 'Changed failed Task can recover immediately'));
  assert.equal(readDerived(repaired, 'T5')!.row.title, 'Changed failed Task can recover immediately');
  assert.deepEqual(JSON.parse(owner.index()).staleIds, []);
});

test('stopped admission avoids ordinary catch-up diagnostics until the one final drain', async t => {
  const h = workspace(t, 'projection-admission-stop');
  let accepting = true, admissions = 0, faults = 0;
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'admission-stop-generation', locations: () => ({}), published: () => {},
    accepting: () => accepting, fault: () => { faults++; },
    run: async work => { admissions++; assert.equal(accepting, true); await work(); } }));
  await owner.start();
  const held = owner.current!;
  const floor = h.title('T5', 'Final committed value');
  const reserved = owner.catchUp();
  accepting = false;
  await reserved;
  const stopping = await owner.read(floor);
  assert.equal(stopping, held);
  assert.equal(admissions, 1);
  assert.equal(faults, 0);
  await owner.drain();
  assert.equal(owner.current!.applied, floor);
  assert.equal(readDerived(owner.current!, 'T5')!.row.title, 'Final committed value');
  assert.equal(admissions, 1);
  assert.equal(faults, 0);
});

test('a child starting and finishing invalidates the live turn in both History windows', async t => {
  const h = workspace(t, 'projection-live-history');
  const child = 'T3', parent = 'T2';
  const runRow = h.db.prepare("SELECT id FROM runs WHERE json_extract(record, '$.task')=? LIMIT 1").get(child);
  assert.ok(runRow);
  const runId = `R${runRow.id}`;
  h.db.prepare("UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE external_id=?) WHERE external_id=?").run(parent, child);
  h.db.prepare("UPDATE requests SET author=json_set(author,'$.kind','placement','$.placementId','fixture-placement-2') WHERE task_id=?").run(child);
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'gen-live', locations: () => ({}), published: () => {} }));
  await owner.start();
  const history = new ProjectedHistory();
  const initial = owner.current!;
  for (const task of [parent, child]) assert.equal(readHistory(history, initial, task).live, null);

  h.productWrite([{ kind: 'task', id: child }, { kind: 'run', id: runId }], db => {
    db.prepare("UPDATE tasks SET base_state='doing' WHERE external_id=?").run(child);
    db.prepare(`UPDATE runs
      SET record=json_set(record,'$.state','running','$.started_at',?,'$.ended_at',NULL,'$.exit',NULL),result=NULL,result_state='pending'
      WHERE id=?`).run('2026-11-16T00:00:00.000Z', runRow.id);
  });
  const running = await owner.read(h.log.latest);
  const runningIndex = JSON.parse(owner.index());
  for (const task of [parent, child]) {
    assert.ok((running.requiredPv.history[task] ?? 0) > (initial.requiredPv.history[task] ?? 0));
    const page = readHistory(history, running, task);
    assert.ok(page.live?.head.live, `active turn in ${task}`);
    assert.deepEqual(runningIndex.liveTurnStarts[task], { key: page.live.key, from: page.live.head.from },
      `SSE liveTurnStarts matches History live turn in ${task}`);
    const older = readHistory(history, running, task, { mode: 'older', before: historyCursor(page.events.at(-1)!), limit: 1 });
    assert.deepEqual(older.live, page.live);
  }
  assert.ok(!('workingTurns' in runningIndex));

  h.productWrite([{ kind: 'task', id: child }, { kind: 'run', id: runId }], db => {
    db.prepare("UPDATE tasks SET base_state='done' WHERE external_id=?").run(child);
    db.prepare(`UPDATE runs
      SET record=json_set(record,'$.state','succeeded','$.ended_at',?,'$.exit',0),result='Final output',result_state='present'
      WHERE id=?`).run('2026-11-16T00:01:00.000Z', runRow.id);
  });
  const finished = await owner.read(h.log.latest);
  const finishedIndex = JSON.parse(owner.index());
  for (const task of [parent, child]) {
    assert.ok((finished.requiredPv.history[task] ?? 0) > (running.requiredPv.history[task] ?? 0));
    assert.equal(readHistory(history, finished, task).live, null);
    assert.equal(finishedIndex.liveTurnStarts[task], undefined, `liveTurnStarts clears when ${task} finishes`);
  }
});

test('liveTurnStarts matches History live turn when a newer instruction arrives while a Run waits on an open question', async t => {
  const h = workspace(t, 'projection-live-turn-disagreement');
  const task = 'T2';
  const runRow = h.db.prepare("SELECT id, json_extract(record, '$.requestId') AS requestId FROM runs WHERE json_extract(record, '$.task')=? LIMIT 1").get(task) as { id: number; requestId: string } | undefined;
  assert.ok(runRow);
  const runId = `R${runRow.id}`;
  const reqRow = h.db.prepare("SELECT placement_id, placement_revision, task_hash, submitted_at FROM requests WHERE id=?").get(runRow.requestId) as { placement_id: string; placement_revision: number; task_hash: string; submitted_at: string } | undefined;
  assert.ok(reqRow);
  const t1 = reqRow.submitted_at;
  const t2 = new Date(Date.parse(t1) + 60_000).toISOString();
  const t3 = new Date(Date.parse(t1) + 120_000).toISOString();
  const t4 = new Date(Date.parse(t1) + 180_000).toISOString();
  // Anchor the active Run on request A at t1, asked an open user question Q at t2, then a newer user instruction B at t3 arrives without answering Q.
  h.db.prepare("UPDATE tasks SET base_state='doing' WHERE external_id=?").run(task);
  h.db.prepare(`UPDATE runs
    SET record=json_set(record,'$.state','running','$.started_at',?,'$.ended_at',NULL,'$.exit',NULL),result=NULL,result_state='pending'
    WHERE id=?`).run(t1, runRow.id);
  h.db.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry)
    SELECT 'L-open-q',task_id,coalesce(max(ordinal),-1)+1,? FROM task_log
    WHERE task_id=(SELECT id FROM tasks WHERE external_id=?) GROUP BY task_id`).run(JSON.stringify({
    id: 'L-open-q', kind: 'asked', at: t2, actor: { kind: 'placement', placementId: reqRow.placement_id }, runId,
    fromState: null, toState: null, title: 'Approve step A?', description: 'Waiting on your answer.',
    askedTo: null, decide: [{ decide_kind: 'choose', decide_question: 'Approve step A?' }],
  }), task);
  h.db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
    VALUES (?,?,?,?,?,'continue','New instruction B while Q stays open','instruction','{"kind":"human"}',?,'queued')`)
    .run('req-instruction-b', task, reqRow.placement_id, reqRow.placement_revision, reqRow.task_hash, t3);

  const owner = h.own(new ProjectionOwner({ ...h, generation: 'gen-disagreement', locations: () => ({}), published: () => {} }));
  await owner.start();
  const history = new ProjectedHistory();
  const frame = owner.current!;
  const page = readHistory(history, frame, task);
  const view = projectedView(frame, task);
  const index = JSON.parse(owner.index());
  assert.ok(t1 < t2 && t2 < t3);
  assert.ok(view.requestHeads.some(req => req.id === 'req-instruction-b' && req.submittedAt === t3),
    'the newer instruction B at t3 is present in requestHeads while Q stays open');
  assert.ok(page.live, 'History projects a live turn for the working Run');
  assert.equal(page.live.head.from, t1, 'History live turn stays on request A (t1), not the later instruction B (t3)');
  assert.deepEqual(index.liveTurnStarts[task], { key: page.live.key, from: page.live.head.from },
    'SSE liveTurnStarts agrees with History live.head.from under the disagreement scenario');

  // Finishing the Run clears liveTurnStarts via incremental patch.
  h.productWrite([{ kind: 'task', id: task }, { kind: 'run', id: runId }], db => {
    db.prepare("UPDATE tasks SET base_state='done' WHERE external_id=?").run(task);
    db.prepare(`UPDATE runs
      SET record=json_set(record,'$.state','succeeded','$.ended_at',?,'$.exit',0),result='Done',result_state='present'
      WHERE id=?`).run(t4, runRow.id);
  });
  const finished = await owner.read(h.log.latest);
  assert.ok(finished.patch?.liveTurnStarts.remove.includes(task));
  assert.equal(JSON.parse(owner.index()).liveTurnStarts[task], undefined);
});

test('catchUp delta-vs-full matrix matches fresh full load across every product write and manual write case (P1-P7, H1-H17)', async t => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-matrix-')));
  const original = createOriginal({ tasks: 12, logs: 20, runs: 5, seed: 'projection-matrix' }, join(area, 'originals'));
  t.after(() => { removeWorkspace(original.root); rmSync(area, { recursive: true, force: true }); });
  const at = '2026-11-16T00:00:00.000Z';

  type Verdict = 'delta' | 'full' | 'noop';
  type MatrixContext = {
    root: string;
    store: ControlStore;
    log: ChangeLog;
    owner: ProjectionOwner;
    timings: Record<string, unknown>[];
    logged: unknown[][];
    p1Uuid: string;
    t96Uuid: string;
    t97Uuid: string;
    convId: string;
    agentId: string;
    replaceAgentId: string;
    sampleRun: Record<string, unknown>;
    detachJournal: () => () => void;
    product: (keys: readonly ChangeKey[], fn: (db: DatabaseSync) => void) => void;
    manual: (fkOn: boolean, fn: (db: DatabaseSync) => void) => void;
  };

  function seedWorkspace(root: string) {
    const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
    try {
      const p1Uuid = String(db.prepare("SELECT id FROM tasks WHERE external_id='P1'").get()!.id);
      const t95Uuid = randomUUID(), t96Uuid = randomUUID(), t97Uuid = randomUUID(), convId = randomUUID(), agentId = 'matrix-agent', replaceAgentId = 'matrix-replace-agent';
      const baseRun = JSON.parse(String(db.prepare('SELECT record FROM runs WHERE id=4').get()!.record)) as Record<string, unknown>;
      db.prepare('INSERT INTO agents(id,created_at) VALUES (?,?)').run(agentId, at);
      db.prepare('INSERT INTO agents(id,created_at) VALUES (?,?)').run(replaceAgentId, at);
      db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
        VALUES (?,'task',95,?,?,'Matrix peer','active','doing',0,0,NULL,NULL,1,?,?)`).run(t95Uuid, p1Uuid, p1Uuid, at, at);
      db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
        VALUES (?,'task',96,?,?,'Matrix parent','active','doing',0,0,NULL,NULL,1,?,?)`).run(t96Uuid, p1Uuid, p1Uuid, at, at);
      db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
        VALUES (?,'task',97,?,?,'Matrix child','active','todo',0,0,NULL,NULL,1,?,?)`).run(t97Uuid, t96Uuid, p1Uuid, at, at);
      db.prepare(`INSERT INTO task_values(task_id,field_id,value) VALUES (?,'notes','"Initial note"')`).run(t96Uuid);
      db.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry) VALUES ('m-log-95',?,0,?)`).run(
        t95Uuid, JSON.stringify({ id: 'm-log-95', kind: 'reported', at, actor: { kind: 'human' }, title: 'Initial log', description: 'Seed', fromState: null, toState: null }),
      );
      db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at) VALUES ('pl-95','T95',?,'default',1,1,?)`).run(agentId, at);
      db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at) VALUES ('pl-97','T97',?,'default',0,1,?)`).run(agentId, at);
      db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at) VALUES ('pl-replace','T95',?,'default',0,1,?)`).run(replaceAgentId, at);
      db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
        VALUES ('req-95','T95','pl-95',1,'h95','new','Peer work','instruction','{"kind":"human"}',?,'queued')`).run(at);
      db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
        VALUES ('req-97','T97','pl-97',1,'h97','new','Child work','instruction','{"kind":"human"}',?,'queued')`).run(at);
      db.prepare("INSERT INTO runs(id,record,prompt,result,result_state) VALUES (95,?,'Seed 95','Done 95','present')")
        .run(JSON.stringify({ ...baseRun, id: 'R95', task: 'T95', placementId: 'pl-95', requestId: 'req-95', state: 'succeeded', caller: null }));
      db.prepare("INSERT INTO runs(id,record,prompt,result,result_state) VALUES (97,?,'Seed 97','Done 97','present')")
        .run(JSON.stringify({ ...baseRun, id: 'R97', task: 'T97', placementId: 'pl-97', requestId: 'req-97', state: 'succeeded', caller: null }));
      db.prepare("INSERT INTO run_usage_observations(run_no,evidence) VALUES (95,'{\"tokens\":95}')").run();
      db.prepare("INSERT INTO run_usage_observations(run_no,evidence) VALUES (97,'{\"tokens\":97}')").run();
      db.prepare("INSERT INTO coordinator_conversations(id,started_at,memo_text) VALUES (?,?,'Matrix memo')").run(convId, at);
      db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state,coordinator_turn_no)
        VALUES ('creq-96',?,'new','Hello','instruction','{"kind":"human"}',?,'queued',1)`).run(convId, at);
      db.prepare("INSERT INTO runs(id,record,prompt) VALUES (98,?,'Seed conv')")
        .run(JSON.stringify(coordinatorRecord('R98', { requestId: 'creq-96', conversationId: convId })));
      return { p1Uuid, t96Uuid, t97Uuid, convId, agentId, replaceAgentId, sampleRun: baseRun };
    } finally { db.close(); }
  }

  function snapshotFrame(frame: PublishedFrame, db: DatabaseSync) {
    const records = frame.records;
    const taskIds = [...records.taskIds()].sort();
    const convIds = [...records.conversationIds()].sort();
    return {
      taskIds,
      summaries: Object.fromEntries(taskIds.map(id => [id, records.summary(id)])),
      projected: Object.fromEntries(taskIds.map(id => [id, frame.projectedSummary(id)])),
      convIds,
      conversations: Object.fromEntries(convIds.map(cid => [cid, {
        row: records.conversation(cid),
        verified: records.verifyConversation(db, cid),
      }])),
    };
  }

  async function runCase(
    label: string,
    expected: Verdict,
    run: (ctx: MatrixContext) => Promise<void> | void,
    options: { checkLog?: (logged: unknown[][]) => void; offline?: boolean } = {},
  ) {
    const root = copyWorkspace(original.root, join(area, `case-${randomUUID()}`)).root;
    const seed = seedWorkspace(root);
    const logged: unknown[][] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => { logged.push(args); };
    const log = new ChangeLog(100);
    let journal = keepControlChanges(root, log);
    const store = new ControlStore(root);
    const timings: Record<string, unknown>[] = [];
    const owner = new ProjectionOwner({
      root, generation: `matrix-${label}`, log, personal,
      locations: () => ({}), published: () => {},
      timing: facts => { timings.push(facts); },
    });
    const manual = (fkOn: boolean, fn: (db: DatabaseSync) => void) => {
      rawControlWrite(root, db => {
        assert.equal(db.prepare('PRAGMA trusted_schema').get()!.trusted_schema, 0, `${label}: trusted_schema must be OFF`);
        fn(db);
      }, { foreignKeys: fkOn, trustedSchema: false });
    };
    const ctx: MatrixContext = {
      root, store, log, owner, timings, logged, ...seed,
      detachJournal: () => {
        journal.close();
        return () => { journal = keepControlChanges(root, log); };
      },
      product: (keys, fn) => productWrite(store, keys, fn),
      manual,
    };
    try {
      await owner.start();
      timings.length = 0;
      logged.length = 0;

      await run(ctx);

      if (options.offline) {
        await owner.close();
        const restartedTimings: Record<string, unknown>[] = [];
        const restarted = new ProjectionOwner({
          root, generation: `matrix-restarted-${label}`, log: new ChangeLog(100), personal,
          locations: () => ({}), published: () => {},
          timing: facts => { restartedTimings.push(facts); },
        });
        try {
          await restarted.start();
          const startTiming = restartedTimings.find(entry => entry.step === 'catchUp');
          assert.ok(startTiming, `${label}: expected startup catchUp timing`);
          assert.equal(startTiming.full, true, `${label}: offline edit must rebuild full on startup`);
          const fresh = new ProjectionOwner({ root, generation: `fresh-${label}`, log: new ChangeLog(100), personal, locations: () => ({}), published: () => {} });
          try {
            await fresh.start();
            assert.deepEqual(snapshotFrame(restarted.current!, store.connection), snapshotFrame(fresh.current!, store.connection),
              `${label}: restarted frame must match fresh full load`);
          } finally { await fresh.close(); }
        } finally { await restarted.close(); }
        return;
      }

      await owner.catchUp();
      const catchUp = timings.filter(entry => entry.step === 'catchUp');
      if (expected === 'noop') {
        assert.equal(catchUp.length, 0, `${label}: expected noop catchUp, got ${JSON.stringify(catchUp)}`);
      } else {
        assert.equal(catchUp.length, 1, `${label}: expected 1 catchUp timing, got ${JSON.stringify(catchUp)}`);
        assert.equal(catchUp[0]!.full, expected === 'full', `${label}: expected full=${expected === 'full'}, got ${JSON.stringify(catchUp[0])}`);
      }
      options.checkLog?.(logged);

      const fresh = new ProjectionOwner({ root, generation: `fresh-${label}`, log: new ChangeLog(100), personal, locations: () => ({}), published: () => {} });
      try {
        await fresh.start();
        await fresh.catchUp(true);
        assert.deepEqual(snapshotFrame(owner.current!, store.connection), snapshotFrame(fresh.current!, store.connection),
          `${label}: catchUp() frame must deeply match fresh full load`);
      } finally { await fresh.close(); }
    } finally {
      console.error = origError;
      await owner.close();
      journal.close();
      store.close();
      removeWorkspace(root);
    }
  }

  // P1-P7: Product writes
  await runCase('P1 product INSERT/UPDATE/DELETE', 'delta', ctx => {
    ctx.product([{ kind: 'task', id: 'T96' }, { kind: 'task', id: 'T99' }, { kind: 'task_value', id: 'T96' }], db => {
      db.prepare("UPDATE tasks SET title='P1 updated', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
      db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
        VALUES (?,'task',99,?,?,'P1 inserted','active','todo',0,0,NULL,NULL,1,?,?)`).run(randomUUID(), ctx.p1Uuid, ctx.p1Uuid, at, at);
      db.prepare("DELETE FROM task_values WHERE task_id=? AND field_id='notes'").run(ctx.t96Uuid);
    });
  });

  await runCase('P2 product upsert', 'delta', ctx => {
    ctx.product([{ kind: 'task_value', id: 'T96' }], db => {
      db.prepare(`INSERT INTO task_values(task_id,field_id,value) VALUES (?,'notes','"P2 upserted"')
        ON CONFLICT(task_id,field_id) DO UPDATE SET value=excluded.value`).run(ctx.t96Uuid);
    });
  });

  await runCase('P3 product FK cascade DELETE', 'delta', ctx => {
    ctx.product([{ kind: 'run', id: 'R97' }], db => {
      db.prepare('DELETE FROM runs WHERE id=97').run();
    });
  });

  await runCase('P4 product trigger writes another ledger table', 'delta', ctx => {
    ctx.product([{ kind: 'log', id: 'p4-log' }, { kind: 'request', id: 'p4-creq' }], db => {
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,1,?)').run(
        'p4-log', ctx.t96Uuid,
        JSON.stringify({ id: 'p4-log', kind: 'reported', at, actor: { kind: 'human' }, title: 'P4', description: 'Trigger', fromState: null, toState: null }),
      );
      db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state,coordinator_turn_no)
        VALUES ('p4-creq',?,'new','Second msg','instruction','{"kind":"human"}',?,'queued',2)`).run(ctx.convId, at);
    });
  });

  // P5 (INSERT OR REPLACE) is forbidden in product code and enforced by tests/control-db-baseline.test.ts.

  await runCase('P6 product updates fixed column (op=X -> full + log)', 'full', ctx => {
    ctx.product([{ kind: 'task', id: 'T96' }, { kind: 'task', id: 'T98' }], db => {
      db.prepare('UPDATE tasks SET number=98, revision=revision+1 WHERE id=?').run(ctx.t96Uuid);
    });
  }, {
    checkLog: logged => assert.ok(
      logged.some(args => args[0] === 'Projection rebuilt because delta preconditions were not met'
        && (args[1] as { reason?: string })?.reason === 'fixed-column-changed'),
      'P6 must log fixed-column-changed rebuild',
    ),
  });

  await runCase('P7 product forgets touch() (delta + undeclared log)', 'delta', ctx => {
    ctx.product([], db => {
      db.prepare("UPDATE tasks SET title='P7 forgot touch', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
    });
  }, {
    checkLog: logged => assert.ok(
      logged.some(args => args[0] === 'Projection recovered undeclared database change'),
      'P7 must log undeclared database change',
    ),
  });

  await runCase('P8 server prune of resolved record_changes rows (noop)', 'noop', ctx => {
    const through = ctx.owner.resolvedRecordChangeSeq;
    assert.ok(through > 0, 'P8 requires resolved record_changes rows');
    ctx.store.write(db => {
      db.prepare('DELETE FROM record_changes WHERE seq <= ?').run(through);
    });
  });

  await runCase('P7+H14 product forgets touch and manual edit occurs', 'full', ctx => {
    ctx.product([], db => {
      db.prepare("UPDATE tasks SET title='P7+H14 product', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
    });
    ctx.manual(true, db => {
      db.prepare("UPDATE tasks SET title='P7+H14 manual', revision=revision+1 WHERE id=?").run(ctx.t97Uuid);
    });
  });

  await runCase('P6+H14 manual deletion of row inside declared product range (rows-missing)', 'full', ctx => {
    ctx.product([{ kind: 'task', id: 'T96' }], db => {
      db.prepare("UPDATE tasks SET title='P6+H14 declared', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
    });
    ctx.manual(true, db => {
      db.prepare('DELETE FROM record_changes WHERE seq > ?').run(ctx.owner.resolvedRecordChangeSeq);
    });
  }, {
    checkLog: logged => assert.ok(
      logged.some(args => args[0] === 'Projection rebuilt because delta preconditions were not met'
        && (args[1] as { reason?: string; missing?: number })?.reason === 'rows-missing'
        && (args[1] as { missing?: number })?.missing === 1),
      'P6+H14 must log rows-missing with missing=1',
    ),
  });

  // H1-H17: Manual writes with PRAGMA trusted_schema=OFF (both FK ON and FK OFF where applicable)
  for (const fkOn of [true, false]) {
    const fk = fkOn ? 'FK=ON' : 'FK=OFF';

    await runCase(`H1 manual normal UPDATE/INSERT/DELETE (${fk})`, 'full', ctx => {
      ctx.manual(fkOn, db => {
        db.prepare("UPDATE tasks SET title='H1 edited', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
        db.prepare(`INSERT INTO task_values(task_id,field_id,value) VALUES (?,'goal','"H1 goal"')`).run(ctx.t96Uuid);
      });
    });

    await runCase(`H2 manual parent number change T96->T98 with child T97 (${fk})`, 'full', ctx => {
      ctx.manual(fkOn, db => {
        db.prepare('UPDATE tasks SET number=98, revision=revision+1 WHERE id=?').run(ctx.t96Uuid);
      });
    });

    await runCase(`H3 manual delete-and-recreate same task number T97 (${fk})`, 'full', ctx => {
      ctx.manual(fkOn, db => {
        db.prepare('DELETE FROM run_usage_observations WHERE run_no=97').run();
        db.prepare('DELETE FROM runs WHERE id=97').run();
        db.prepare("DELETE FROM requests WHERE id='req-97'").run();
        db.prepare("DELETE FROM placements WHERE id='pl-97'").run();
        db.prepare('DELETE FROM tasks WHERE id=?').run(ctx.t97Uuid);
        db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
          VALUES (?,'task',97,?,?,'Reused number 97','active','done',0,0,NULL,NULL,1,?,?)`).run(randomUUID(), ctx.p1Uuid, ctx.p1Uuid, at, at);
      });
    });

    await runCase(`H4 manual INSERT OR REPLACE with recursive_triggers=OFF (${fk})`, 'full', ctx => {
      ctx.manual(fkOn, db => {
        assert.equal(db.prepare('PRAGMA recursive_triggers').get()!.recursive_triggers, 0);
        db.prepare(`INSERT OR REPLACE INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at)
          VALUES ('pl-replace','T97',?,'default',0,2,?)`).run(ctx.replaceAgentId, at);
      });
    });

    await runCase(`H5 manual INSERT OR REPLACE with recursive_triggers=ON (${fk})`, 'full', ctx => {
      ctx.manual(fkOn, db => {
        db.exec('PRAGMA recursive_triggers=ON');
        db.prepare(`INSERT OR REPLACE INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at)
          VALUES ('pl-replace','T97',?,'default',0,2,?)`).run(ctx.replaceAgentId, at);
      });
    });

    await runCase(`H6 manual UPDATE OR REPLACE colliding rowid with recursive_triggers=OFF (${fk})`, 'full', ctx => {
      ctx.manual(fkOn, db => {
        assert.equal(db.prepare('PRAGMA recursive_triggers').get()!.recursive_triggers, 0);
        db.prepare('UPDATE OR REPLACE run_usage_observations SET rowid=95 WHERE rowid=97').run();
      });
    });

    await runCase(`H7 manual upsert (${fk})`, 'full', ctx => {
      ctx.manual(fkOn, db => {
        db.prepare(`INSERT INTO task_values(task_id,field_id,value) VALUES (?,'notes','"H7 upserted"')
          ON CONFLICT(task_id,field_id) DO UPDATE SET value=excluded.value`).run(ctx.t96Uuid);
      });
    });

    await runCase(`H10 manual rowid-only UPDATE without replacement (${fk})`, 'full', ctx => {
      ctx.manual(fkOn, db => {
        db.prepare("UPDATE placements SET rowid=rowid+1000 WHERE id='pl-95'").run();
      });
    });

    await runCase(`H11 manual non-ledger column visible_turns UPDATE (${fk})`, 'noop', ctx => {
      ctx.manual(fkOn, db => {
        db.prepare('UPDATE coordinator_conversations SET visible_turns=visible_turns+1 WHERE id=?').run(ctx.convId);
      });
    });

    await runCase(`H13 mixed product write + manual write in same window (${fk})`, 'full', ctx => {
      ctx.product([{ kind: 'task', id: 'T97' }], db => {
        db.prepare("UPDATE tasks SET title='H13 product before', revision=revision+1 WHERE id=?").run(ctx.t97Uuid);
      });
      ctx.manual(fkOn, db => {
        db.prepare("UPDATE tasks SET title='H13 manual middle', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
      });
      ctx.product([{ kind: 'task', id: 'T97' }], db => {
        db.prepare("UPDATE tasks SET title='H13 product after', revision=revision+1 WHERE id=?").run(ctx.t97Uuid);
      });
    });

    await runCase(`H14 manual write followed by DELETE FROM record_changes (${fk})`, 'full', ctx => {
      ctx.manual(fkOn, db => {
        db.prepare("UPDATE tasks SET title='H14 wiped log', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
        db.exec('DELETE FROM record_changes');
      });
    });

    await runCase(`H17 rolled-back manual write (${fk})`, 'noop', ctx => {
      ctx.manual(fkOn, db => {
        db.exec('BEGIN');
        db.prepare("UPDATE tasks SET title='H17 rolled back', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
        db.exec('ROLLBACK');
      });
    });
  }

  // H2b: tasks.id UUID change (FK=OFF)
  await runCase('H2b manual tasks.id UUID change (FK=OFF)', 'full', ctx => {
    ctx.manual(false, db => {
      const nextUuid = randomUUID();
      db.prepare('UPDATE tasks SET id=? WHERE id=?').run(nextUuid, ctx.t96Uuid);
      db.prepare('UPDATE tasks SET parent_id=? WHERE id=?').run(nextUuid, ctx.t97Uuid);
      db.prepare('UPDATE task_values SET task_id=? WHERE task_id=?').run(nextUuid, ctx.t96Uuid);
    });
  });

  // H8 (FK=OFF delete leaving orphan) & H9 (FK=ON cascading delete)
  await runCase('H8 manual DELETE with foreign_keys=OFF leaving orphan', 'full', ctx => {
    ctx.manual(false, db => {
      db.prepare('DELETE FROM runs WHERE id=97').run();
      assert.equal(Number(db.prepare('SELECT count(*) AS n FROM run_usage_observations WHERE run_no=97').get()!.n), 1);
    });
  });

  await runCase('H9 manual DELETE with foreign_keys=ON cascading', 'full', ctx => {
    ctx.manual(true, db => {
      db.prepare('DELETE FROM runs WHERE id=97').run();
      assert.equal(Number(db.prepare('SELECT count(*) AS n FROM run_usage_observations WHERE run_no=97').get()!.n), 0);
    });
  });

  // H12: separate ControlStore whose range does not reach this server's ChangeLog
  await runCase('H12 separate ControlStore write outside server ChangeLog', 'full', ctx => {
    const restore = ctx.detachJournal();
    try {
      ctx.store.write(db => {
        db.prepare("UPDATE tasks SET title='H12 external store', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
        touch(db, { kind: 'task', id: 'T96' });
      });
    } finally { restore(); }
  });

  // H15: schema changes (DROP TRIGGER + write, VACUUM, ALTER TABLE)
  await runCase('H15a manual DROP TRIGGER + write + recreate', 'full', ctx => {
    ctx.manual(true, db => {
      const triggerSql = String(db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='record_changes_tasks_u'").get()!.sql);
      db.exec('DROP TRIGGER record_changes_tasks_u');
      db.prepare("UPDATE tasks SET title='H15 dropped trigger', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
      db.exec(triggerSql);
    });
  });

  await runCase('H15b manual VACUUM while server runs', 'full', ctx => {
    ctx.manual(true, db => { db.exec('VACUUM'); });
  });

  await runCase('H15c manual ALTER TABLE while server runs', 'full', ctx => {
    ctx.manual(true, db => { db.exec('ALTER TABLE agents ADD COLUMN scratch_note TEXT'); });
  });

  // H16: offline edit -> full rebuild on startup
  await runCase('H16 offline manual edit before startup', 'full', ctx => {
    ctx.manual(true, db => {
      db.prepare("UPDATE tasks SET title='H16 offline edit', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
    });
  }, { offline: true });

  // H18-H21, H24: direct tampering with record_changes, sqlite_sequence, and unrelated triggers
  await runCase('H18 manual delete of already-resolved record_changes rows (noop)', 'noop', ctx => {
    const through = ctx.owner.resolvedRecordChangeSeq;
    assert.ok(through > 0);
    ctx.manual(true, db => {
      db.prepare('DELETE FROM record_changes WHERE seq <= ?').run(through);
    });
  });

  await runCase('H19 manual UPDATE of record_changes row fires self-guard X trigger', 'full', ctx => {
    ctx.product([{ kind: 'task', id: 'T96' }], db => {
      db.prepare("UPDATE tasks SET title='H19 seed', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
    });
    ctx.manual(true, db => {
      db.prepare("UPDATE record_changes SET tbl='tasks' WHERE seq > ?").run(ctx.owner.resolvedRecordChangeSeq);
    });
  });

  await runCase('H20a manual INSERT into record_changes at next seq', 'full', ctx => {
    ctx.manual(true, db => {
      db.prepare("INSERT INTO record_changes(tbl, op, new_pk) VALUES ('tasks', 'U', 'T96')").run();
    });
  });

  await runCase('H20b manual delete and re-insert at missing seq < max(seq) fires self-guard X trigger', 'full', ctx => {
    ctx.product([{ kind: 'task', id: 'T96' }, { kind: 'task', id: 'T97' }], db => {
      db.prepare("UPDATE tasks SET title='H20b one', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
      db.prepare("UPDATE tasks SET title='H20b two', revision=revision+1 WHERE id=?").run(ctx.t97Uuid);
    });
    ctx.manual(true, db => {
      const firstSeq = Number((db.prepare('SELECT min(seq) AS s FROM record_changes WHERE seq > ?').get(ctx.owner.resolvedRecordChangeSeq) as { s: number }).s);
      db.prepare('DELETE FROM record_changes WHERE seq = ?').run(firstSeq);
      db.prepare("INSERT INTO record_changes(seq, tbl, op, new_pk) VALUES (?, 'tasks', 'U', 'T96')").run(firstSeq);
    });
  });

  await runCase('H21a manual lower sqlite_sequence (sequence-rewound)', 'full', ctx => {
    assert.ok(ctx.owner.resolvedRecordChangeSeq > 0);
    ctx.manual(true, db => {
      db.prepare("UPDATE sqlite_sequence SET seq = seq - 1 WHERE name = 'record_changes'").run();
    });
  }, {
    checkLog: logged => assert.ok(
      logged.some(args => args[0] === 'Projection rebuilt because delta preconditions were not met'
        && (args[1] as { reason?: string })?.reason === 'sequence-rewound'),
      'H21a must log sequence-rewound',
    ),
  });

  await runCase('H21b manual delete sqlite_sequence row (sequence-rewound)', 'full', ctx => {
    assert.ok(ctx.owner.resolvedRecordChangeSeq > 0);
    ctx.manual(true, db => {
      db.prepare("DELETE FROM sqlite_sequence WHERE name = 'record_changes'").run();
    });
  });

  await runCase('H21c manual raise sqlite_sequence (undeclared-changes)', 'full', ctx => {
    ctx.manual(true, db => {
      db.prepare("UPDATE sqlite_sequence SET seq = seq + 5 WHERE name = 'record_changes'").run();
    });
  });

  await runCase('H24 extra non-ledger trigger rebuilds once then returns to delta', 'full', async ctx => {
    ctx.manual(true, db => {
      db.exec('CREATE TRIGGER user_extra_h24 AFTER INSERT ON agents BEGIN SELECT 1; END');
    });
  }, {
    checkLog: logged => assert.ok(
      logged.some(args => args[0] === 'Projection rebuilt because delta preconditions were not met'
        && (args[1] as { reason?: string })?.reason === 'schema-changed'),
      'H24 must log schema-changed',
    ),
  });

  // Verify H24 returns to delta on the following product write (separate from runCase single-catchUp assertion).
  {
    const root = copyWorkspace(original.root, join(area, `case-h24-followup-${randomUUID()}`)).root;
    const seed = seedWorkspace(root);
    const log = new ChangeLog(100);
    const journal = keepControlChanges(root, log);
    const store = new ControlStore(root);
    const timings: Record<string, unknown>[] = [];
    const owner = new ProjectionOwner({
      root, generation: 'matrix-h24-followup', log, personal,
      locations: () => ({}), published: () => {},
      timing: facts => { timings.push(facts); },
    });
    try {
      await owner.start();
      timings.length = 0;
      rawControlWrite(root, db => {
        db.exec('CREATE TRIGGER user_extra_h24_next AFTER INSERT ON agents BEGIN SELECT 1; END');
      }, { foreignKeys: true, trustedSchema: false });
      await owner.catchUp();
      assert.equal(timings.filter(e => e.step === 'catchUp').map(e => e.full)[0], true);
      timings.length = 0;
      productWrite(store, [{ kind: 'task', id: 'T96' }], db => {
        db.prepare("UPDATE tasks SET title='H24 next delta', revision=revision+1 WHERE id=?").run(seed.t96Uuid);
      });
      await owner.catchUp();
      assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [false],
        'H24 must return to delta on the product write following schema-changed rebuild');
    } finally {
      await owner.close();
      journal.close();
      store.close();
      removeWorkspace(root);
    }
  }
});

test('periodic audit schedules and publishes full rebuild for outside edits (H14 and H15) without direct catchUp', async t => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-audit-autosched-')));
  const original = createOriginal({ tasks: 12, logs: 12, runs: 2, seed: 'audit-autosched' }, join(area, 'originals'));
  t.after(() => { removeWorkspace(original.root); rmSync(area, { recursive: true, force: true }); });
  const personal = async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } });

  const waitForPublish = (pending: { resolve?: () => void }) => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for scheduled publication after audit()')), 5_000);
    pending.resolve = () => { clearTimeout(timer); resolve(); };
  });

  for (const scenario of ['H14', 'H15'] as const) {
    const root = copyWorkspace(original.root, join(area, `case-${scenario}`)).root;
    const log = new ChangeLog(100);
    const journal = keepControlChanges(root, log);
    const store = new ControlStore(root);
    const t1Uuid = String((store.connection.prepare("SELECT id FROM tasks WHERE kind='task' ORDER BY number LIMIT 1").get() as { id: string }).id);
    const t1Ext = String((store.connection.prepare('SELECT external_id FROM tasks WHERE id=?').get(t1Uuid) as { external_id: string }).external_id);
    const publishedFulls: boolean[] = [];
    const waiter: { resolve?: () => void } = {};
    const owner = new ProjectionOwner({
      root, generation: `audit-autosched-${scenario}`, log, personal,
      locations: () => ({}),
      published: (_frame, _prev, _work, full) => {
        publishedFulls.push(full);
        waiter.resolve?.();
      },
    });
    const origError = console.error;
    console.error = () => {};
    try {
      await owner.start();
      publishedFulls.length = 0;

      const published = waitForPublish(waiter);
      rawControlWrite(root, db => {
        if (scenario === 'H14') {
          db.prepare("UPDATE tasks SET title='Audit auto H14', revision=revision+1 WHERE id=?").run(t1Uuid);
          db.exec('DELETE FROM record_changes');
        } else {
          db.exec('ALTER TABLE agents ADD COLUMN audit_scratch TEXT');
          db.prepare("UPDATE tasks SET title='Audit auto H15', revision=revision+1 WHERE id=?").run(t1Uuid);
        }
      }, { foreignKeys: true, trustedSchema: false });

      await owner.audit();
      await published;

      assert.deepEqual(publishedFulls, [true], `${scenario}: audit() alone must trigger scheduled full publication`);
      assert.equal(owner.current!.records.summary(t1Ext)?.title, `Audit auto ${scenario}`);

      const fresh = new ProjectionOwner({ root, generation: `fresh-${scenario}`, log: new ChangeLog(100), personal, locations: () => ({}), published: () => {} });
      try {
        await fresh.start();
        assert.deepEqual(
          [...owner.current!.records.taskIds()].map(id => owner.current!.records.summary(id)),
          [...fresh.current!.records.taskIds()].map(id => fresh.current!.records.summary(id)),
          `${scenario}: auto-rebuilt frame must match fresh full load`,
        );
      } finally { await fresh.close(); }
    } finally {
      console.error = origError;
      await owner.close();
      journal.close();
      store.close();
      removeWorkspace(root);
    }
  }
});

test('tampered watch (dropped trigger, altered trigger, recreated record_changes) rebuilds once, repairs watch, and returns to delta', async t => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-watch-repair-')));
  const original = createOriginal({ tasks: 12, logs: 12, runs: 2, seed: 'watch-repair' }, join(area, 'originals'));
  t.after(() => { removeWorkspace(original.root); rmSync(area, { recursive: true, force: true }); });
  const personal = async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } });

  const tampers: Array<{ readonly name: string; readonly apply: (db: DatabaseSync) => void }> = [
    {
      name: 'H22a-drop-trigger',
      apply: db => { db.exec('DROP TRIGGER record_changes_tasks_u'); },
    },
    {
      name: 'H22b-alter-trigger',
      apply: db => {
        db.exec('DROP TRIGGER record_changes_tasks_u');
        db.exec('CREATE TRIGGER record_changes_tasks_u AFTER UPDATE ON tasks BEGIN SELECT 1; END');
      },
    },
    {
      name: 'H23-recreate-record-changes',
      apply: db => {
        db.exec('DROP TABLE record_changes');
        db.exec('CREATE TABLE record_changes (seq INTEGER PRIMARY KEY, tbl TEXT NOT NULL, op TEXT NOT NULL, old_pk TEXT, new_pk TEXT, old_link TEXT, new_link TEXT) STRICT');
      },
    },
  ];

  for (const tamper of tampers) {
    for (const trigger of ['audit', 'write'] as const) {
      const label = `${tamper.name}/${trigger}`;
      const root = copyWorkspace(original.root, join(area, `case-${tamper.name}-${trigger}`)).root;
      const log = new ChangeLog(100);
      const journal = keepControlChanges(root, log);
      const store = new ControlStore(root);
      const t1Row = store.connection.prepare("SELECT id, external_id FROM tasks WHERE kind='task' ORDER BY number LIMIT 1").get() as { id: string; external_id: string };
      const timings: Record<string, unknown>[] = [];
      const logged: unknown[][] = [];
      let onPublish: (() => void) | undefined;
      const owner = new ProjectionOwner({
        root, generation: `watch-${label}`, log, personal,
        locations: () => ({}),
        published: () => { onPublish?.(); },
        timing: facts => { timings.push(facts); },
      });
      const origError = console.error;
      console.error = (...args: unknown[]) => { logged.push(args); };
      try {
        await owner.start();
        timings.length = 0;
        logged.length = 0;

        rawControlWrite(root, tamper.apply, { foreignKeys: true, trustedSchema: false });
        assert.equal(recordWatchIntact(store.connection), false, `${label}: tamper must break watch integrity`);

        if (trigger === 'audit') {
          const waited = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`${label}: timed out waiting for repair publish`)), 5_000);
            onPublish = () => { clearTimeout(timer); onPublish = undefined; resolve(); };
          });
          await owner.audit();
          await waited;
        } else {
          productWrite(store, [{ kind: 'task', id: t1Row.external_id }], db => {
            db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run(`Write under ${label}`, t1Row.id);
          });
          await owner.catchUp();
        }

        const repairCatchUps = timings.filter(entry => entry.step === 'catchUp');
        assert.equal(repairCatchUps.length, 1, `${label}: expected exactly 1 catchUp for repair`);
        assert.equal(repairCatchUps[0]!.full, true, `${label}: repair catchUp must be full`);
        assert.equal(
          logged.filter(args => args[0] === 'Projection rebuilt because delta preconditions were not met'
            && (args[1] as { reason?: string })?.reason === 'record-triggers-missing').length,
          1,
          `${label}: must log record-triggers-missing exactly once`,
        );
        assert.equal(recordWatchIntact(store.connection), true, `${label}: watch must be restored to match ledger`);

        // Subsequent product write must return to delta mode.
        timings.length = 0;
        logged.length = 0;
        productWrite(store, [{ kind: 'task', id: t1Row.external_id }], db => {
          db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run(`Delta after ${label}`, t1Row.id);
        });
        await owner.read(log.latest);
        const nextCatchUps = timings.filter(entry => entry.step === 'catchUp');
        assert.equal(nextCatchUps.length, 1, `${label}: expected 1 catchUp after restore`);
        assert.equal(nextCatchUps[0]!.full, false, `${label}: subsequent write must return to delta mode`);
        assert.equal(owner.current!.records.summary(t1Row.external_id)?.title, `Delta after ${label}`);
      } finally {
        console.error = origError;
        await owner.close();
        journal.close();
        store.close();
        removeWorkspace(root);
      }
    }
  }
});
