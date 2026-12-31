/** Arrival floors, immutable publication and bounded-log recovery are the projection's observable contract. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { AsyncResource } from 'node:async_hooks';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as turn, setTimeout as delay } from 'node:timers/promises';
import { Session } from 'node:inspector/promises';
import { constants, DatabaseSync } from 'node:sqlite';
import {
  ChangeLog, ControlStore, controlDatabasePath, controlSchemaFingerprint, keepControlChanges, openControlDatabase,
  openReadPointObserver, openServerWriter, prepareControlConnection, serverWriter, shippedControlSchemaFingerprint, type ChangeKey, type ChangeSeq,
} from '@alpacawork/db';
import { productWrite, rawControlWrite } from './helpers/product-write.ts';
import { coordinatorRecord } from './runs-fixtures.ts';
import { writeDeliverable } from '@alpacawork/backend/test-dist/control/deliverables.js';
import { appendVersion, prepareVersion } from '@alpacawork/backend/test-dist/control/deliverable-versions.js';
import { deliverableVersionSources, taskTurnVersions } from '@alpacawork/backend/test-dist/control/deliverable-reads.js';
import { writeChecklist } from '@alpacawork/backend/test-dist/control/checklist-commands.js';
import { checklistView } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { emptyWorkspaceRecords } from '@alpacawork/backend/test-dist/receiver/workspace-records.js';
import { CoordinatorConversation } from '@alpacawork/backend/test-dist/coordinator/conversation.js';
import { historyCursor } from '@alpacawork/contract';
import type { ProjectedIndexDTO } from '@alpacawork/contract/control';
import type { PublishedFrame, RoutingWorkSet } from '@alpacawork/backend/test-dist/receiver/projection-contract.js';
import { FrozenRecordsMoved, withFrozenReads } from '@alpacawork/backend/test-dist/receiver/frozen-records.js';
import { ProjectionOwner } from '@alpacawork/backend/test-dist/receiver/projection-owner.js';
import { deriveTask } from '@alpacawork/backend/test-dist/receiver/screen-derive.js';
import { randomUUID } from 'node:crypto';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { comment } from '@alpacawork/backend/test-dist/control/task-questions.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { ReturnRouter } from '@alpacawork/backend/test-dist/control/return-router.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { answerOnFrame, requireListedTask } from '@alpacawork/backend/test-dist/receiver/task-read-entries.js';
import { ProjectedHistory } from '@alpacawork/backend/test-dist/receiver/task-reads.js';
import { RunTallyCache } from '@alpacawork/backend/test-dist/receiver/history-turn-tallies.js';
import { projectedView as buildView } from './helpers/projected-view.ts';
import { createOriginal, copyWorkspace, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';
import { taskFlow } from './task-flow.fixture.ts';
import { setScopedSettings } from './helpers/scoped-settings.ts';

const projectedView = (...args: Parameters<typeof buildView>) => withFrozenReads(() => buildView(...args));
const readBundle = (frame: PublishedFrame, id: string) => withFrozenReads(() => frame.records.bundle(id));
const readDerived = (frame: PublishedFrame, id: string) => withFrozenReads(() => frame.derived(id));
const readHistory = (history: ProjectedHistory, ...args: Parameters<ProjectedHistory['read']>) =>
  withFrozenReads(() => history.read(...args));

test('reads bypass batching, preserve old frames and recover every resource after journal overflow', async t => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-owner-')));
  const original = createOriginal({ tasks: 160, logs: 320, runs: 7, seed: 'projection-owner' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const closeWriter = openServerWriter(root);
  const store = new ControlStore(root), log = new ChangeLog(2);
  const journal = keepControlChanges(root, log);
  const frames: PublishedFrame[] = [];
  let failPersonal = false, changeDuringPersonal = false, personalRevision: string | null = null;
  const owner = new ProjectionOwner({ root, generation: 'synthetic-generation', log, locations: () => ({}),
    personal: async () => { if (failPersonal) throw new Error('Synthetic personal read failed');
      const heldRevision = personalRevision;
      if (changeDuringPersonal) { changeDuringPersonal = false; personalRevision = 'a'.repeat(64); title('Synthetic concurrent personal change'); }
      return {
      person: { settings: heldRevision, notices: null, snippets: null, practice: null, coordinator: null }, presence: { state: 'away', until: null }, host: null, coordinatorWork: null,
    }; }, published: frame => { frames.push(frame); } });
  t.after(async () => { await owner.close(); journal.close(); store.close(); closeWriter(); removeWorkspace(root); removeWorkspace(original.root); rmSync(area, { recursive: true, force: true }); });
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

const personal = async () => ({ person: { settings: null, notices: null, snippets: null, practice: null, coordinator: null },
  presence: { state: 'away' as const, until: null }, host: null, coordinatorWork: null });

function workspace(t: TestContext, seed: string) {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-failure-')));
  const original = createOriginal({ tasks: 16, logs: 32, runs: 2, seed }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const closeWriter = openServerWriter(root);
  const db = new DatabaseSync(controlDatabasePath(root));
  prepareControlConnection(db);
  db.exec('PRAGMA busy_timeout = 1000');
  const store = new ControlStore(root), log = new ChangeLog(100);
  const journal = keepControlChanges(root, log);
  const owners: ProjectionOwner[] = [];
  t.after(async () => {
    const closed = await Promise.allSettled(owners.map(owner => owner.close()));
    journal.close(); store.close(); db.close(); closeWriter(); removeWorkspace(root); removeWorkspace(original.root); rmSync(area, { recursive: true, force: true });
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
  const closeWriter = openServerWriter(flow.root);
  const store = new ControlStore(flow.root), journal = keepControlChanges(flow.root);
  const reader = new ControlStore(flow.root, { busyTimeoutMs: 0 }, true);
  const owner = new ProjectionOwner({ root: flow.root, generation: 'checklist-deliverables', log: journal.log,
    locations: () => ({}), published: () => {}, personal: async () => ({
      person: { settings: null, notices: null, snippets: null, practice: null, coordinator: null },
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
      return checklistView(bundle.checklist!, bundle.runs, bundle.checklistStarts, bundle.checklistVerdictVersions);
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
      const observer = openReadPointObserver(flow.root);
      try {
        const full = emptyWorkspaceRecords(flow.root).load(reader.connection, frame.pv, observer.marks());
        assert.deepEqual(checklist(frame.records), checklist(full));
      } finally { observer.close(); }
    }

    await write({ kind: 'drop', id: versions[1]!, reason: 'Withdrawn' });
    frame = await owner.read(journal.log.latest);
    assert.deepEqual(names(checklist(frame.records)), expected, 'a dropped deliverable keeps its reviewed version and name');
    const dropObserver = openReadPointObserver(flow.root);
    try {
      assert.deepEqual(checklist(frame.records), checklist(emptyWorkspaceRecords(flow.root).load(reader.connection, frame.pv, dropObserver.marks())));
    } finally { dropObserver.close(); }
  } finally {
    await owner.close();
    reader.close();
    store.close();
    journal.close();
    closeWriter();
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

test('a frozen task whose re-derivation failed can still be opened', async t => {
  const h = workspace(t, 'projection-frozen-derivation-failure');
  h.db.prepare("UPDATE tasks SET base_state='doing',hold=0 WHERE external_id='T5'").run();
  h.db.prepare("UPDATE tasks SET base_state='done',hold=0,parent_id=(SELECT id FROM tasks WHERE external_id='T5') WHERE external_id='T14'").run();
  let fail = false;
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'frozen-derivation-failure', locations: () => ({}), published() {},
    derive: (records, id) => {
      if (fail && id === 'T14') throw new Error('Synthetic frozen derivation failure');
      return deriveTask(records, id);
    } }));
  await owner.start();
  const title = projectedView(owner.current!, 'T14').task.title;
  fail = true;
  const frame = await owner.read(h.title('T5', 'Updated parent title'));
  assert.deepEqual(frame.meta.staleIds, ['T14']);
  assert.doesNotThrow(() => requireListedTask(frame, 'T14'));
  assert.equal(projectedView(frame, 'T14').task.title, title);

  fail = false;
  const now = Date.now(); t.mock.method(Date, 'now', () => now + 250);
  await owner.catchUp();
  assert.deepEqual(owner.current!.meta.staleIds, []);
  assert.equal(projectedView(owner.current!, 'T14').ancestors.find(task => task.id === 'T5')!.title, 'Updated parent title');
});

test('the turns of a Task with a finished child are read once, follow the child, and stay in memory for a few Tasks only', async t => {
  const h = workspace(t, 'projection-finished-child-turns');
  const child = 'T14', parents = ['T2', 'T3', 'T4', 'T5', 'T6'], parent = parents[0]!;
  h.db.prepare(`UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE external_id='P1'),base_state='doing',hold=0
    WHERE external_id IN ('T2','T3','T4','T5','T6')`).run();
  parents.forEach((id, n) => h.db.prepare(`UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE external_id=?),base_state='done',hold=0
    WHERE external_id=?`).run(id, `T${14 - n}`));
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'finished-child-turns', locations: () => ({}), published: () => {} }));
  await owner.start();
  assert.ok(owner.current!.records.frozenVersion(child));
  const history = new ProjectedHistory(), cache = new RunTallyCache();
  const answer = async (reads: ProjectedHistory, id: string) => {
    const frame = owner.current!;
    const index = await withFrozenReads(() => reads.turnIndex(frame, id));
    const work = await withFrozenReads(() => reads.work(frame, id, Object.keys(index.turns), cache));
    return { index, work, page: readHistory(reads, frame, id) };
  };
  const reads = async (id: string) => {
    const read = t.mock.method(owner.current!.records, 'recordParts');
    try { await withFrozenReads(() => history.turnIndex(owner.current!, id)); return read.mock.callCount(); }
    finally { read.mock.restore(); }
  };
  const first = await answer(history, parent);
  assert.ok(Object.keys(first.index.turns).length, 'the Task has turns to read');
  assert.equal(await reads(parent), 0, 'the next read of the same Task assembles nothing');

  const follow = async (step: string) => {
    history.published(owner.current!);
    assert.deepEqual(await answer(history, parent), await answer(new ProjectedHistory(), parent), step);
    assert.equal(await reads(parent), 0, `${step}: held again`);
  };
  await owner.read(h.title('T9', 'Unrelated title'));
  history.published(owner.current!);
  assert.equal(await reads(parent), 0, 'another Task changing keeps the turns');
  await follow('another Task changed');
  await owner.read(h.title(child, 'Renamed after it finished'));
  await follow('the finished child changed');
  for (const state of ['doing', 'done']) {
    h.productWrite([{ kind: 'task', id: child }], db => { db.prepare('UPDATE tasks SET base_state=? WHERE external_id=?').run(state, child); });
    await owner.read(h.log.latest);
    assert.equal(owner.current!.records.isFrozen(child), state === 'done');
    await follow(`the child is ${state}`);
  }

  for (const id of parents.slice(1)) assert.ok(await reads(id) > 0, `${id} is read for the first time`);
  assert.equal(await reads(parents.at(-1)!), 0);
  assert.ok(await reads(parent) > 0, 'the Task read longest ago left memory');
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

  const closeWriter = openServerWriter(flow.root);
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
    closeWriter();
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

  setScopedSettings(flow.root, { 'limits.automatic_per_placement': 0 });
  const closeWriter = openServerWriter(flow.root);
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

    setScopedSettings(flow.root, { 'limits.automatic_per_placement': 20 });
    const unblocked = await owner.read(journal.log.latest);
    assert.equal(unblocked.patch?.home.upsert.find(({ row }) => row.taskId === parent.id)?.row.section, 'doing');
    assert.equal(home(child.id), undefined, "the parent now lists the work from the child's answer");
  } finally {
    await owner.close();
    journal.close();
    closeWriter();
  }
});

test('home and History keep work going between a Run ending and the return that continues it being written', async t => {
  const flow = await taskFlow(t);
  const parent = await flow.work(await flow.task('Parent waiting for its child', { userRequested: true }));
  const child = await flow.work(await flow.task('Child that finishes', { parentId: parent.id }), parent);
  flow.end(parent);
  await flow.report(child, 'done');
  flow.end(child);

  const closeWriter = openServerWriter(flow.root);
  const journal = keepControlChanges(flow.root);
  const owner = new ProjectionOwner({ root: flow.root, generation: 'home-arriving-return', log: journal.log, personal,
    locations: () => ({}), published: () => {} });
  try {
    const home = () => (JSON.parse(owner.index()) as ProjectedIndexDTO).home.find(row => row.taskId === parent.id)?.section;
    await owner.start();
    assert.deepEqual(readBundle(owner.current!, parent.id)!.returns, [], 'the router has not written the return');
    assert.equal(home(), 'doing');
    const history = new ProjectedHistory();
    const atWork = async () => [(await readHistory(history, owner.current!, parent.id)).live?.head.live ?? false,
      parent.id in (JSON.parse(owner.index()) as ProjectedIndexDTO).liveTurnStarts];
    assert.deepEqual(await atWork(), [true, true], 'History holds the turn the return will reach at work');

    setScopedSettings(flow.root, { 'limits.automatic_per_placement': 0 });
    await owner.read(journal.log.latest);
    assert.equal(home(), 'awaited', 'a continuation that cannot start is not work');
    assert.deepEqual(await atWork(), [false, false]);
  } finally {
    await owner.close();
    journal.close();
    closeWriter();
  }
});

test("History keeps a turn going while the work below its child changes hands, as long as the child's work goes on", async t => {
  const flow = await taskFlow(t);
  const parent = await flow.work(await flow.task('Parent waiting for its child', { userRequested: true }));
  const child = await flow.work(await flow.task('Child with work below', { parentId: parent.id }), parent);
  flow.end(parent);
  const grandchild = await flow.work(await flow.task('Grandchild that finishes', { parentId: child.id }), child);
  flow.end(child);
  await flow.report(grandchild, 'done');
  flow.end(grandchild);

  const closeWriter = openServerWriter(flow.root);
  const journal = keepControlChanges(flow.root);
  const owner = new ProjectionOwner({ root: flow.root, generation: 'history-child-handover', log: journal.log, personal,
    locations: () => ({}), published: () => {} });
  try {
    await owner.start();
    const history = new ProjectedHistory();
    // No Run is moving anywhere: the child's responsible person is still to be woken by the grandchild's return.
    const atWork = async () => {
      const index = JSON.parse(owner.index()) as ProjectedIndexDTO;
      const facts = index.tasks.find(row => row.id === child.id)!.rowFacts;
      return [facts.goesOn, facts.resumes, (await readHistory(history, owner.current!, parent.id)).live?.head.live ?? false,
        parent.id in index.liveTurnStarts];
    };
    assert.deepEqual(await atWork(), [true, true, true, true]);

    setScopedSettings(flow.root, { 'limits.automatic_per_placement': 0 });
    await owner.read(journal.log.latest);
    assert.deepEqual(await atWork(), [false, false, false, false], 'a child that will not be woken carries no work');
  } finally {
    await owner.close();
    journal.close();
    closeWriter();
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

  const parentHistory = owner.current!.requiredPv.history.T2!;
  h.productWrite([{ kind: 'task', id: 'T4' }], db => {
    db.prepare("UPDATE tasks SET base_state='done' WHERE external_id='T4'").run();
  });
  await owner.read(h.log.latest);
  assert.equal(section('T2'), 'review');
  assert.equal(section('T3'), 'doing', 'the queued child becomes visible when its dependency is satisfied');
  assert.ok(owner.current!.requiredPv.history.T2! > parentHistory, "the parent's History is read again, its child's work now going on");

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

test('a child Run can start without invalidating the parent deliverable’s working status', async t => {
  const h = workspace(t, 'projection-live-history');
  const child = 'T3', parent = 'T2';
  const runRow = h.db.prepare("SELECT id FROM runs WHERE json_extract(record, '$.task')=? LIMIT 1").get(child);
  assert.ok(runRow);
  const runId = `R${runRow.id}`;
  h.db.prepare("UPDATE tasks SET parent_id=(SELECT id FROM tasks WHERE external_id=?) WHERE external_id=?").run(parent, child);
  h.db.prepare("UPDATE requests SET author=json_set(author,'$.kind','placement','$.placementId','fixture-placement-2') WHERE task_id=?").run(child);
  const writer = h.db.prepare("SELECT id, json_extract(record,'$.created_at') AS at FROM runs WHERE task_id=?").get(parent)!;
  const { body: { id } } = await writeDeliverable(h.store, { kind: 'human' }, randomUUID(), { kind: 'declare', task: parent, name: 'Payment guide' });
  const prepared = prepareVersion(h.root, { change: 'First draft' });
  h.productWrite([{ kind: 'deliverable', id: String(id) }], db =>
    appendVersion(db, id, prepared, Number(writer.id), String(writer.at), () => {}));
  const sources = deliverableVersionSources(h.db, [id]);
  const owner = h.own(new ProjectionOwner({ ...h, generation: 'gen-live', locations: () => ({}), published: () => {} }));
  await owner.start();
  const history = new ProjectedHistory();
  const initial = owner.current!;
  for (const task of [parent, child]) assert.equal(readHistory(history, initial, task).live, null);
  const version = async (frame: PublishedFrame) => {
    const assigned = (await withFrozenReads(() => history.versionTurns(frame, parent, sources))).get(sources[0]!.key);
    assert.ok(assigned?.number != null);
    return assigned;
  };
  const initialVersion = await version(initial);
  assert.equal(initialVersion.live, false);

  const noted = await owner.read(h.title(child, 'Notes for the payment guide'));
  assert.ok(noted.requiredPv.history[parent]! > (initial.requiredPv.history[parent] ?? 0));
  assert.equal(noted.requiredPv.view[parent], initial.requiredPv.view[parent]);

  h.productWrite([{ kind: 'task', id: child }, { kind: 'run', id: runId }], db => {
    db.prepare("UPDATE tasks SET base_state='doing' WHERE external_id=?").run(child);
    db.prepare(`UPDATE runs
      SET record=json_set(record,'$.state','running','$.started_at',?,'$.ended_at',NULL,'$.exit',NULL),result=NULL,result_state='pending'
      WHERE id=?`).run('2026-11-16T00:00:00.000Z', runRow.id);
  });
  const running = await owner.read(h.log.latest);
  assert.equal(running.requiredPv.view[parent], noted.requiredPv.view[parent]);
  assert.deepEqual(await version(running), { ...initialVersion, live: true });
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

  h.productWrite([{ kind: 'run', id: runId }], db => {
    db.prepare(`UPDATE runs
      SET record=json_set(record,'$.state','succeeded','$.ended_at',?,'$.exit',0),result='Final output',result_state='present'
      WHERE id=?`).run('2026-11-16T00:01:00.000Z', runRow.id);
  });
  const finished = await owner.read(h.log.latest);
  assert.deepEqual(await version(finished), initialVersion);
  const finishedIndex = JSON.parse(owner.index());
  for (const task of [parent, child]) {
    assert.ok((finished.requiredPv.history[task] ?? 0) > (running.requiredPv.history[task] ?? 0));
    assert.equal(readHistory(history, finished, task).live, null);
    assert.equal(finishedIndex.liveTurnStarts[task], undefined, `liveTurnStarts clears when ${task} finishes`);
  }

  const renamed = await owner.read(h.title(child, 'Archived notes for the payment guide'));
  assert.ok(renamed.requiredPv.history[parent]! > finished.requiredPv.history[parent]!);
  assert.equal(renamed.requiredPv.view[parent], finished.requiredPv.view[parent]);
});

test('task writes refresh its deliverable turns as work starts, reports and continues', async t => {
  const flow = await taskFlow(t);
  const task = await flow.task('Publish the guide', { userRequested: true });
  const child = await flow.plan('Collect feedback', { parentId: task.id });
  await flow.person(child, 'stopped');
  const closeWriter = openServerWriter(flow.root);
  const journal = keepControlChanges(flow.root);
  const store = new ControlStore(flow.root);
  const owner = new ProjectionOwner({ root: flow.root, generation: 'deliverable-turns', log: journal.log,
    personal, locations: () => ({}), published: () => {} });
  try {
    await owner.start();
    let frame = owner.current!;
    const refresh = async <T>(write: () => T | Promise<T>) => {
      const before = frame.requiredPv.view[task.id] ?? 0;
      const value = await write();
      frame = await owner.read(journal.log.latest);
      assert.ok(frame.requiredPv.view[task.id]! > before);
      return value;
    };

    const run = await refresh(() => flow.request(task));
    await refresh(() => flow.start(run));
    const caller = { kind: 'run', runId: run.runId, taskId: task.id, placementId: run.placementId,
      role: 'owner', responsible: true } as const;
    const add = (target: { task: string; name: string } | { id: number }, change: string) =>
      writeDeliverable(store, caller, randomUUID(), { kind: 'add', target, ...prepareVersion(flow.root, { change }) });
    const { body: { id } } = await refresh(() => add({ task: task.id, name: 'Usage guide' }, 'First draft'));
    const history = new ProjectedHistory();
    const read = async () => {
      const sources = store.read(db => deliverableVersionSources(db, [id]));
      const turns = await withFrozenReads(() => history.versionTurns(frame, task.id, sources));
      return store.read(db => taskTurnVersions(db, sources, turns).get(id)!.map(({ number, turn }) => [number, turn]));
    };
    assert.deepEqual(await read(), [[1, 1]]);

    await refresh(() => flow.report(run, 'done'));
    // A version and its report can otherwise have the same millisecond timestamp.
    await delay(2);
    await refresh(() => add({ id }, 'Updated examples after the report'));
    assert.deepEqual(await read(), [[2, null], [1, 1]]);
    await refresh(() => flow.end(run));
    assert.deepEqual(await read(), [[2, null], [1, 1]]);

    const before = frame;
    const childHash = (await flow.get(child)).hash;
    withControlWrite(flow.root, tx => comment(tx, { actor: { kind: 'human' }, runId: null, taskId: child,
      opId: randomUUID(), expectedTaskHash: childHash, title: 'Feedback recorded' }));
    frame = await owner.read(journal.log.latest);
    assert.ok(frame.requiredPv.history[task.id]! > before.requiredPv.history[task.id]!);
    assert.equal(frame.requiredPv.view[task.id], before.requiredPv.view[task.id]);

    await refresh(() => flow.request(task));
    assert.deepEqual(await read(), [[2, 2], [1, 1]]);
  } finally {
    await owner.close();
    store.close();
    journal.close();
    closeWriter();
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
    sampleRun: Record<string, unknown>;
    detachJournal: () => () => void;
    product: (keys: readonly ChangeKey[], fn: (db: DatabaseSync) => void) => void;
    manual: (fkOn: boolean, fn: (db: DatabaseSync) => void) => void;
  };

  function seedWorkspace(root: string) {
    const db = openControlDatabase(root, { busyTimeoutMs: 1000 });
    try {
      const p1Uuid = String(db.prepare("SELECT id FROM tasks WHERE external_id='P1'").get()!.id);
      const t95Uuid = randomUUID(), t96Uuid = randomUUID(), t97Uuid = randomUUID(), convId = randomUUID(), agentId = 'matrix-agent';
      const baseRun = JSON.parse(String(db.prepare('SELECT record FROM runs WHERE id=4').get()!.record)) as Record<string, unknown>;
      db.prepare('INSERT INTO agents(id,created_at) VALUES (?,?)').run(agentId, at);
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
      return { p1Uuid, t96Uuid, t97Uuid, convId, agentId, sampleRun: baseRun };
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
    let closeWriter: (() => void) | undefined = openServerWriter(root);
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

      if (options.offline) {
        await owner.close();
        closeWriter?.();
        closeWriter = undefined;
      }

      await run(ctx);

      if (options.offline) {
        closeWriter = openServerWriter(root);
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
          const fresh = new ProjectionOwner({ root, generation: `fresh-${label}`, log: new ChangeLog(100), personal, locations: () => ({}), published: () => {}, readOnly: () => true });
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

      const fresh = new ProjectionOwner({ root, generation: `fresh-${label}`, log: new ChangeLog(100), personal, locations: () => ({}), published: () => {}, readOnly: () => true });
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
      closeWriter?.();
      removeWorkspace(root);
    }
  }

  // S writes: delta for normal mutations, full on fixed-column update (c), delta+log on missed touch, noop on prune.
  await runCase('S normal INSERT/UPDATE/DELETE', 'delta', ctx => {
    ctx.product([{ kind: 'task', id: 'T96' }, { kind: 'task', id: 'T99' }, { kind: 'task_value', id: 'T96' }], db => {
      db.prepare("UPDATE tasks SET title='P1 updated', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
      db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
        VALUES (?,'task',99,?,?,'P1 inserted','active','todo',0,0,NULL,NULL,1,?,?)`).run(randomUUID(), ctx.p1Uuid, ctx.p1Uuid, at, at);
      db.prepare("DELETE FROM task_values WHERE task_id=? AND field_id='notes'").run(ctx.t96Uuid);
    });
  });

  await runCase('S upsert', 'delta', ctx => {
    ctx.product([{ kind: 'task_value', id: 'T96' }], db => {
      db.prepare(`INSERT INTO task_values(task_id,field_id,value) VALUES (?,'notes','"P2 upserted"')
        ON CONFLICT(task_id,field_id) DO UPDATE SET value=excluded.value`).run(ctx.t96Uuid);
    });
  });

  await runCase('S FK cascade DELETE', 'delta', ctx => {
    ctx.product([{ kind: 'run', id: 'R97' }], db => {
      db.prepare('DELETE FROM runs WHERE id=97').run();
    });
  });

  await runCase('S trigger writes another ledger table', 'delta', ctx => {
    ctx.product([{ kind: 'log', id: 'p4-log' }, { kind: 'request', id: 'p4-creq' }], db => {
      db.prepare('INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,1,?)').run(
        'p4-log', ctx.t96Uuid,
        JSON.stringify({ id: 'p4-log', kind: 'reported', at, actor: { kind: 'human' }, title: 'P4', description: 'Trigger', fromState: null, toState: null }),
      );
      db.prepare(`INSERT INTO requests(id,conversation_id,mode,body,purpose,author,submitted_at,delivery_state,coordinator_turn_no)
        VALUES ('p4-creq',?,'new','Second msg','instruction','{"kind":"human"}',?,'queued',2)`).run(ctx.convId, at);
    });
  });

  await runCase('S updates fixed column (op=X -> full via rule c)', 'full', ctx => {
    ctx.product([{ kind: 'task', id: 'T96' }, { kind: 'task', id: 'T98' }], db => {
      db.prepare('UPDATE tasks SET number=98, revision=revision+1 WHERE id=?').run(ctx.t96Uuid);
    });
  }, {
    checkLog: logged => assert.ok(
      logged.some(args => args[0] === 'Projection rebuilt because delta preconditions were not met'
        && (args[1] as { reason?: string })?.reason === 'fixed-column-changed'),
      'fixed-column update must log fixed-column-changed rebuild',
    ),
  });

  await runCase('S forgets touch() (delta + undeclared log)', 'delta', ctx => {
    ctx.product([], db => {
      db.prepare("UPDATE tasks SET title='P7 forgot touch', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
    });
  }, {
    checkLog: logged => assert.ok(
      logged.some(args => args[0] === 'Projection recovered undeclared database change'),
      'forgotten touch must log undeclared database change',
    ),
  });

  await runCase('S prune of resolved record_changes rows (noop)', 'noop', async ctx => {
    ctx.product([{ kind: 'task', id: 'T96' }], db => {
      db.prepare("UPDATE tasks SET title='Before prune', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
    });
    await ctx.owner.catchUp();
    ctx.timings.length = 0;
    const through = ctx.owner.resolvedRecordChangeSeq;
    assert.ok(through > 0, 'prune requires resolved record_changes rows');
    ctx.store.write(db => {
      db.prepare('DELETE FROM record_changes WHERE seq <= ?').run(through);
    });
  });

  // Outside writes (trusted_schema=OFF): every committed write triggers full via rule (a); rollback is noop.
  const checkOutsideLog = (logged: unknown[][]) => assert.ok(
    logged.some(args => args[0] === 'Projection rebuilt because delta preconditions were not met'
      && (args[1] as { reason?: string })?.reason === 'outside-write'),
    'outside write must log outside-write rebuild',
  );

  await runCase('outside normal UPDATE/INSERT', 'full', ctx => {
    ctx.manual(true, db => {
      db.prepare("UPDATE tasks SET title='Outside edited', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
      db.prepare(`INSERT INTO task_values(task_id,field_id,value) VALUES (?,'goal','"Outside goal"')`).run(ctx.t96Uuid);
    });
  }, { checkLog: checkOutsideLog });

  await runCase('outside delete-and-recreate same task number T97', 'full', ctx => {
    ctx.manual(true, db => {
      db.prepare('DELETE FROM run_usage_observations WHERE run_no=97').run();
      db.prepare('DELETE FROM runs WHERE id=97').run();
      db.prepare("DELETE FROM requests WHERE id='req-97'").run();
      db.prepare("DELETE FROM placements WHERE id='pl-97'").run();
      db.prepare('DELETE FROM tasks WHERE id=?').run(ctx.t97Uuid);
      db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,analysis_subject,revision,created_at,updated_at)
        VALUES (?,'task',97,?,?,'Reused number 97','active','done',0,0,NULL,NULL,1,?,?)`).run(randomUUID(), ctx.p1Uuid, ctx.p1Uuid, at, at);
    });
  }, { checkLog: checkOutsideLog });

  await runCase('outside rolled-back write', 'noop', ctx => {
    ctx.manual(true, db => {
      db.exec('BEGIN');
      db.prepare("UPDATE tasks SET title='Outside rolled back', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
      db.exec('ROLLBACK');
    });
  });

  await runCase('outside DELETE with FK=OFF leaving orphan', 'full', ctx => {
    ctx.manual(false, db => {
      db.prepare('DELETE FROM runs WHERE id=97').run();
      assert.equal(Number(db.prepare('SELECT count(*) AS n FROM run_usage_observations WHERE run_no=97').get()!.n), 1);
    });
  }, { checkLog: checkOutsideLog });

  await runCase('outside non-S connection write inside same process', 'full', ctx => {
    const separate = new DatabaseSync(controlDatabasePath(ctx.root));
    try {
      prepareControlConnection(separate);
      separate.exec('PRAGMA busy_timeout = 1000');
      separate.prepare("UPDATE tasks SET title='Non-S connection write', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
    } finally { separate.close(); }
  }, { checkLog: checkOutsideLog });

  await runCase('outside VACUUM and ALTER TABLE while server runs', 'full', ctx => {
    ctx.manual(true, db => {
      db.exec('VACUUM');
      db.exec('ALTER TABLE agents ADD COLUMN scratch_note TEXT');
    });
  }, { checkLog: checkOutsideLog });

  await runCase('outside offline edit before startup', 'full', ctx => {
    ctx.manual(true, db => {
      db.prepare("UPDATE tasks SET title='Offline edit', revision=revision+1 WHERE id=?").run(ctx.t96Uuid);
    });
  }, { offline: true });
});

test('outside edits reach the published frame via periodic audit alone and return to delta on the next S write', async t => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-audit-outside-')));
  const original = createOriginal({ tasks: 12, logs: 12, runs: 2, seed: 'audit-outside' }, join(area, 'originals'));
  t.after(() => { removeWorkspace(original.root); rmSync(area, { recursive: true, force: true }); });
  const personal = async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } });

  const waitForPublish = (pending: { resolve?: () => void }) => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for scheduled publication after audit()')), 5_000);
    pending.resolve = () => { clearTimeout(timer); pending.resolve = undefined; resolve(); };
  });

  const scenarios: Array<{
    readonly name: string;
    readonly expectedTitle: string;
    readonly apply: (root: string, t1Uuid: string) => void;
  }> = [
    {
      name: 'default-title-edit',
      expectedTitle: 'Outside default edit',
      apply: (root, t1Uuid) => {
        rawControlWrite(root, db => {
          db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Outside default edit', t1Uuid);
        }, { foreignKeys: true, trustedSchema: false });
      },
    },
    {
      name: 'trigger-disabled-title-edit',
      expectedTitle: 'Outside trigger-disabled edit',
      apply: (root, t1Uuid) => {
        const db = new DatabaseSync(controlDatabasePath(root));
        try {
          db.exec('PRAGMA busy_timeout = 1000');
          db.exec('PRAGMA trusted_schema = OFF');
          const beforeCount = Number(db.prepare('SELECT count(*) AS n FROM record_changes').get()!.n);
          // Disable trigger execution via SQLite authorizer (equivalent to sqlite3 .dbconfig trigger off).
          db.setAuthorizer((_action, _a1, _a2, _dbName, triggerName) =>
            triggerName ? constants.SQLITE_IGNORE : constants.SQLITE_OK);
          db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Outside trigger-disabled edit', t1Uuid);
          db.setAuthorizer(null);
          const afterCount = Number(db.prepare('SELECT count(*) AS n FROM record_changes').get()!.n);
          assert.equal(afterCount, beforeCount, 'trigger-disabled edit must emit zero record_changes rows');
        } finally { db.close(); }
      },
    },
    {
      name: 'restored-record-changes-and-sequence',
      expectedTitle: 'Outside restored log edit',
      apply: (root, t1Uuid) => {
        rawControlWrite(root, db => {
          const priorRows = db.prepare('SELECT seq, tbl, op, old_pk, new_pk, old_link, new_link FROM record_changes ORDER BY seq').all() as Array<Record<string, unknown>>;
          const priorSeqRow = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='record_changes'").get() as { seq: number } | undefined;
          db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Outside restored log edit', t1Uuid);
          db.exec('DELETE FROM record_changes');
          for (const row of priorRows) {
            db.prepare('INSERT INTO record_changes(seq, tbl, op, old_pk, new_pk, old_link, new_link) VALUES (?, ?, ?, ?, ?, ?, ?)')
              .run(row.seq as number, row.tbl as string, row.op as string, row.old_pk as string | null, row.new_pk as string | null, row.old_link as string | null, row.new_link as string | null);
          }
          if (priorSeqRow) {
            db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='record_changes'").run(priorSeqRow.seq);
          } else {
            db.prepare("DELETE FROM sqlite_sequence WHERE name='record_changes'").run();
          }
        }, { foreignKeys: true, trustedSchema: false });
      },
    },
    {
      name: 'dropped-record-changes-table',
      expectedTitle: 'Outside dropped table edit',
      apply: (root, t1Uuid) => {
        rawControlWrite(root, db => {
          db.exec('DROP TABLE record_changes');
          db.exec('DROP TRIGGER record_changes_tasks_u');
          db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Outside dropped table edit', t1Uuid);
        }, { foreignKeys: true, trustedSchema: false });
      },
    },
    {
      name: 'column-missing-record-changes-table',
      expectedTitle: 'Outside malformed table edit',
      apply: (root, t1Uuid) => {
        rawControlWrite(root, db => {
          db.exec('DROP TRIGGER record_changes_tasks_u');
          db.exec('DROP TABLE record_changes');
          db.exec('CREATE TABLE record_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL) STRICT');
          db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Outside malformed table edit', t1Uuid);
        }, { foreignKeys: true, trustedSchema: false });
      },
    },
  ];

  for (const scenario of scenarios) {
    const root = copyWorkspace(original.root, join(area, `case-${scenario.name}`)).root;
    const log = new ChangeLog(100);
    const journal = keepControlChanges(root, log);
    const closeWriter = openServerWriter(root);
    const store = new ControlStore(root);
    const t1Row = store.connection.prepare("SELECT id, external_id FROM tasks WHERE kind='task' ORDER BY number LIMIT 1").get() as { id: string; external_id: string };
    const publishedFulls: boolean[] = [];
    const waiter: { resolve?: () => void } = {};
    const owner = new ProjectionOwner({
      root, generation: `audit-outside-${scenario.name}`, log, personal,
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
      scenario.apply(root, t1Row.id);
      await owner.audit();
      await published;

      assert.deepEqual(publishedFulls, [true], `${scenario.name}: audit() alone must trigger scheduled full publication`);
      assert.equal(owner.current!.records.summary(t1Row.external_id)?.title, scenario.expectedTitle);

      const fresh = new ProjectionOwner({ root, generation: `fresh-${scenario.name}`, log: new ChangeLog(100), personal, locations: () => ({}), published: () => {}, readOnly: () => true });
      try {
        await fresh.start();
        assert.deepEqual(
          [...owner.current!.records.taskIds()].map(id => owner.current!.records.summary(id)),
          [...fresh.current!.records.taskIds()].map(id => fresh.current!.records.summary(id)),
          `${scenario.name}: auto-rebuilt frame must match fresh full load`,
        );
      } finally { await fresh.close(); }

      // Next S write must return to delta mode.
      publishedFulls.length = 0;
      productWrite(store, [{ kind: 'task', id: t1Row.external_id }], db => {
        db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run(`Delta after ${scenario.name}`, t1Row.id);
      });
      await owner.read(log.latest);
      assert.deepEqual(publishedFulls, [false], `${scenario.name}: next S write must be delta`);
      assert.equal(owner.current!.records.summary(t1Row.external_id)?.title, `Delta after ${scenario.name}`);
    } finally {
      console.error = origError;
      await owner.close();
      journal.close();
      store.close();
      closeWriter();
      removeWorkspace(root);
    }
  }
});

test('repeated full rebuild -> prune -> outside edit stays bounded and returns to delta', async () => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-rebuild-prune-')));
  const original = createOriginal({ tasks: 10, logs: 10, runs: 2, seed: 'rebuild-prune' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const log = new ChangeLog(100);
  const journal = keepControlChanges(root, log);
  const closeWriter = openServerWriter(root);
  const store = new ControlStore(root);
  const t1Row = store.connection.prepare("SELECT id, external_id FROM tasks WHERE kind='task' ORDER BY number LIMIT 1").get() as { id: string; external_id: string };
  const publishedFulls: boolean[] = [];
  const waiter: { resolve?: () => void } = {};
  const owner = new ProjectionOwner({
    root, generation: 'rebuild-prune-cycle', log,
    personal: async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } }),
    locations: () => ({}),
    published: (_frame, _prev, _work, full) => { publishedFulls.push(full); waiter.resolve?.(); },
  });
  const origError = console.error;
  console.error = () => {};
  try {
    await owner.start();
    let lastPruned = 0;
    const prune = () => {
      const prunedThrough = owner.resolvedRecordChangeSeq;
      if (prunedThrough === lastPruned) return;
      if (prunedThrough > 0) {
        store.write(db => { db.prepare('DELETE FROM record_changes WHERE seq <= ?').run(prunedThrough); });
      }
      lastPruned = prunedThrough;
    };

    for (let round = 1; round <= 7; round++) {
      // S write before outside edit so record_changes is populated and prune actively deletes rows.
      publishedFulls.length = 0;
      productWrite(store, [{ kind: 'task', id: t1Row.external_id }], db => {
        db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run(`S round ${round}`, t1Row.id);
      });
      await owner.read(log.latest);
      assert.deepEqual(publishedFulls, [false], `round ${round}: S write before outside edit must be delta`);

      // Outside edit -> audit triggers at most 1 full rebuild -> prune.
      publishedFulls.length = 0;
      const published = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`round ${round}: timed out waiting for publish`)), 5_000);
        waiter.resolve = () => { clearTimeout(timer); waiter.resolve = undefined; resolve(); };
      });
      rawControlWrite(root, db => {
        db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run(`Outside round ${round}`, t1Row.id);
      }, { foreignKeys: true, trustedSchema: false });
      await owner.audit();
      await published;
      assert.equal(publishedFulls.filter(full => full).length, 1, `round ${round}: expected <= 1 full rebuild per outside edit`);
      assert.equal(owner.current!.records.summary(t1Row.external_id)?.title, `Outside round ${round}`);
      prune();
    }

    const fresh = new ProjectionOwner({
      root, generation: 'fresh-rebuild-prune', log: new ChangeLog(100),
      personal: async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } }),
      locations: () => ({}), published: () => {}, readOnly: () => true,
    });
    try {
      await fresh.start();
      assert.deepEqual(
        [...owner.current!.records.taskIds()].map(id => owner.current!.records.summary(id)),
        [...fresh.current!.records.taskIds()].map(id => fresh.current!.records.summary(id)),
      );
    } finally { await fresh.close(); }

    publishedFulls.length = 0;
    productWrite(store, [{ kind: 'task', id: t1Row.external_id }], db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Final S delta', t1Row.id);
    });
    await owner.read(log.latest);
    assert.deepEqual(publishedFulls, [false], 'S write after 7 cycles must be delta');
  } finally {
    console.error = origError;
    await owner.close();
    journal.close();
    store.close();
    closeWriter();
    removeWorkspace(root);
    removeWorkspace(original.root);
    rmSync(area, { recursive: true, force: true });
  }
});

test('readOnly mode with broken watch never mutates the DB, does not loop on audit, and recovers to delta once writable', async () => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-readonly-watch-')));
  const original = createOriginal({ tasks: 10, logs: 10, runs: 2, seed: 'readonly-watch' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const origError = console.error;
  console.error = () => {};
  try {
    // Break the watch before starting read-only ProjectionOwner (no server writer open).
    rawControlWrite(root, db => {
      db.exec('DROP TRIGGER record_changes_tasks_u');
      db.exec('DROP TABLE record_changes');
    }, { foreignKeys: true, trustedSchema: false });

    const inspectSchema = () => {
      const reader = openControlDatabase(root, { busyTimeoutMs: 1000 }, true);
      try {
        return reader.prepare('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name').all();
      } finally { reader.close(); }
    };
    const schemaBefore = inspectSchema();
    const t1Row = (() => {
      const reader = openControlDatabase(root, { busyTimeoutMs: 1000 }, true);
      try {
        return reader.prepare("SELECT id, external_id FROM tasks WHERE kind='task' ORDER BY number LIMIT 1").get() as { id: string; external_id: string };
      } finally { reader.close(); }
    })();

    const roTimings: Record<string, unknown>[] = [];
    const roWaiter: { resolve?: () => void } = {};
    const roOwner = new ProjectionOwner({
      root, generation: 'readonly-broken-watch', log: new ChangeLog(100),
      personal: async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } }),
      locations: () => ({}),
      published: () => { roWaiter.resolve?.(); },
      timing: facts => { roTimings.push(facts); },
      readOnly: () => true,
    });
    try {
      await roOwner.start();
      assert.equal(roTimings.filter(e => e.step === 'catchUp').length, 1, 'initial startup runs 1 full load');
      for (let i = 0; i < 3; i++) {
        await roOwner.audit();
        await roOwner.catchUp();
      }
      assert.equal(roTimings.filter(e => e.step === 'catchUp').length, 1, '3 audits without external writes must trigger 0 extra rebuilds');
      assert.deepEqual(inspectSchema(), schemaBefore, 'readOnly mode must not mutate broken schema');

      // An outside edit while readOnly triggers 1 full rebuild only, then subsequent audits do not loop.
      const published = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for readOnly outside edit publish')), 5_000);
        roWaiter.resolve = () => { clearTimeout(timer); roWaiter.resolve = undefined; resolve(); };
      });
      rawControlWrite(root, db => {
        db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('ReadOnly outside edit', t1Row.id);
      }, { foreignKeys: true, trustedSchema: false });
      await roOwner.audit();
      await published;
      assert.equal(roTimings.filter(e => e.step === 'catchUp').length, 2);
      assert.equal(roOwner.current!.records.summary(t1Row.external_id)?.title, 'ReadOnly outside edit');
      await roOwner.audit();
      await roOwner.audit();
      assert.equal(roTimings.filter(e => e.step === 'catchUp').length, 2, 'subsequent audits must not loop in readOnly mode');
      assert.deepEqual(inspectSchema(), schemaBefore, 'readOnly mode must still leave DB watch untouched');
    } finally {
      await roOwner.close();
    }

    // Reopening writable with S resets the watch on startup and returns to delta mode.
    const log = new ChangeLog(100);
    const journal = keepControlChanges(root, log);
    const closeWriter = openServerWriter(root);
    const store = new ControlStore(root);
    const rwTimings: Record<string, unknown>[] = [];
    const rwOwner = new ProjectionOwner({
      root, generation: 'writable-recovered', log,
      personal: async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } }),
      locations: () => ({}), published: () => {},
      timing: facts => { rwTimings.push(facts); },
    });
    try {
      await rwOwner.start();
      assert.equal(controlSchemaFingerprint(serverWriter(root)!), shippedControlSchemaFingerprint(),
        'writable startup must reset broken watch back to shipped schema');
      rwTimings.length = 0;
      productWrite(store, [{ kind: 'task', id: t1Row.external_id }], db => {
        db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Writable delta', t1Row.id);
      });
      await rwOwner.read(log.latest);
      const catchUps = rwTimings.filter(e => e.step === 'catchUp');
      assert.equal(catchUps.length, 1);
      assert.equal(catchUps[0]!.full, false, 'subsequent S write must run in delta mode');
      assert.equal(rwOwner.current!.records.summary(t1Row.external_id)?.title, 'Writable delta');
    } finally {
      await rwOwner.close();
      journal.close();
      store.close();
      closeWriter();
    }
  } finally {
    console.error = origError;
    removeWorkspace(root);
    removeWorkspace(original.root);
    rmSync(area, { recursive: true, force: true });
  }
});

test('writer boundaries: mixed S/outside writes, prune overlap, and extra ledger trigger keeping full mode until removed', async () => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-writer-boundaries-')));
  const original = createOriginal({ tasks: 12, logs: 12, runs: 2, seed: 'writer-boundaries' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const log = new ChangeLog(100);
  const journal = keepControlChanges(root, log);
  const closeWriter = openServerWriter(root);
  const store = new ControlStore(root);
  const taskRows = store.connection.prepare("SELECT id, external_id FROM tasks WHERE kind='task' ORDER BY number LIMIT 2").all() as Array<{ id: string; external_id: string }>;
  const [t1, t2] = [taskRows[0]!, taskRows[1]!];
  const timings: Record<string, unknown>[] = [];
  const logged: unknown[][] = [];
  const owner = new ProjectionOwner({
    root, generation: 'writer-boundaries', log,
    personal: async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } }),
    locations: () => ({}), published: () => {},
    timing: facts => { timings.push(facts); },
  });
  const origError = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  const assertMatchesFresh = async (label: string) => {
    const fresh = new ProjectionOwner({
      root, generation: `fresh-${label}`, log: new ChangeLog(100),
      personal: async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } }),
      locations: () => ({}), published: () => {}, readOnly: () => true,
    });
    try {
      await fresh.start();
      assert.deepEqual(
        [...owner.current!.records.taskIds()].map(id => owner.current!.records.summary(id)),
        [...fresh.current!.records.taskIds()].map(id => fresh.current!.records.summary(id)),
        `${label}: frame must match fresh load`,
      );
    } finally { await fresh.close(); }
  };
  try {
    await owner.start();

    // 1. S + outside + S mixed in one window -> full rebuild, matches fresh, next S is delta.
    timings.length = 0;
    productWrite(store, [{ kind: 'task', id: t1.external_id }], db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Mixed S 1', t1.id);
    });
    rawControlWrite(root, db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Mixed outside', t2.id);
    }, { foreignKeys: true, trustedSchema: false });
    productWrite(store, [{ kind: 'task', id: t1.external_id }], db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Mixed S 2', t1.id);
    });
    await owner.read(log.latest);
    assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [true]);
    await assertMatchesFresh('mixed');

    timings.length = 0;
    productWrite(store, [{ kind: 'task', id: t1.external_id }], db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Delta after mixed', t1.id);
    });
    await owner.read(log.latest);
    assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [false]);

    // 2. Outside write overlapping with S prune -> catchUp rebuilds full, matches fresh, next S is delta.
    const through = owner.resolvedRecordChangeSeq;
    assert.ok(through > 0);
    timings.length = 0;
    rawControlWrite(root, db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Outside during prune', t2.id);
    }, { foreignKeys: true, trustedSchema: false });
    store.write(db => { db.prepare('DELETE FROM record_changes WHERE seq <= ?').run(through); });
    await owner.catchUp();
    assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [true]);
    await assertMatchesFresh('prune-overlap');

    // 3. Extra trigger added to a ledger table: rebuilds on add, AND every subsequent S write stays full via rule (b)
    //    with schema-not-shipped + trigger name logged, until the trigger is dropped.
    timings.length = 0;
    logged.length = 0;
    rawControlWrite(root, db => {
      db.exec(`CREATE TRIGGER user_extra_task_mutate AFTER UPDATE OF title ON tasks
        WHEN NEW.id = '${t1.id}' AND NEW.title != 'Trigger rewritten'
        BEGIN UPDATE tasks SET title = 'Trigger rewritten' WHERE id = '${t2.id}'; END`);
    }, { foreignKeys: true, trustedSchema: false });
    await owner.catchUp();
    assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [true]);

    for (let i = 1; i <= 2; i++) {
      timings.length = 0;
      logged.length = 0;
      productWrite(store, [{ kind: 'task', id: t1.external_id }], db => {
        db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run(`S under extra trigger ${i}`, t1.id);
      });
      await owner.read(log.latest);
      assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [true],
        `S write #${i} while extra trigger exists must stay full via rule (b)`);
      assert.ok(
        logged.some(args => args[0] === 'Projection rebuilt because delta preconditions were not met'
          && (args[1] as { reason?: string; difference?: string[] })?.reason === 'schema-not-shipped'
          && (args[1] as { difference?: string[] })?.difference?.includes('user_extra_task_mutate')),
        `S write #${i} must log schema-not-shipped naming user_extra_task_mutate`,
      );
      await assertMatchesFresh(`extra-trigger-${i}`);
    }

    // Drop the extra trigger -> one rebuild restores shipped schema -> next S write returns to delta.
    timings.length = 0;
    rawControlWrite(root, db => { db.exec('DROP TRIGGER user_extra_task_mutate'); }, { foreignKeys: true, trustedSchema: false });
    await owner.catchUp();
    assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [true]);
    timings.length = 0;
    productWrite(store, [{ kind: 'task', id: t1.external_id }], db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Delta after dropping extra trigger', t1.id);
    });
    await owner.read(log.latest);
    assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [false]);
  } finally {
    console.error = origError;
    await owner.close();
    journal.close();
    store.close();
    closeWriter();
    removeWorkspace(root);
    removeWorkspace(original.root);
    rmSync(area, { recursive: true, force: true });
  }
});

test('ordinary product write flows (task, state, placement, request, run, deliverable, coordinator) all route through S and stay in delta mode', async t => {
  const flow = await taskFlow(t), human = { kind: 'human' } as const;
  const closeWriter = openServerWriter(flow.root);
  const journal = keepControlChanges(flow.root);
  const store = new ControlStore(flow.root);
  const timings: Record<string, unknown>[] = [];
  const owner = new ProjectionOwner({
    root: flow.root, generation: 'product-flows-delta', log: journal.log,
    personal, locations: () => ({}), published: () => {},
    timing: facts => { timings.push(facts); },
  });
  const step = async <T>(label: string, action: () => Promise<T> | T): Promise<T> => {
    timings.length = 0;
    const beforeFloor = journal.log.latest;
    const value = await action();
    assert.ok(journal.log.latest > beforeFloor, `${label}: expected product write to publish on ChangeLog`);
    await owner.read(journal.log.latest);
    const catchUps = timings.filter(e => e.step === 'catchUp');
    assert.ok(catchUps.length >= 1, `${label}: expected catchUp timing`);
    assert.ok(catchUps.every(e => e.full === false), `${label}: product write must stay in delta mode, got ${JSON.stringify(catchUps)}`);
    return value;
  };
  try {
    await owner.start();

    // 1. Create Task via ControlTaskCommands.
    const created = await step('create task', () => flow.task('Delta product flow task', { userRequested: true }));

    // 2. Update Task title/fields via ControlTaskCommands.
    await step('update task', async () => {
      const current = await flow.get(created.id);
      await new ControlTaskCommands(flow.root, human).update({ id: created.id, title: 'Updated product flow task', expectedTaskHash: current.hash });
    });

    // 3. Assign placement + create Request + start Run.
    const working = await step('assign placement and start run', () => flow.work(created));

    // 4. Ask a question (state/report) and finish Run via RunStore.
    const questionId = await step('report question', () => flow.ask(working));
    await step('finish run', () => flow.end(working));

    // 5. Answer question and route return -> wake Request + queued Run -> start Run.
    await step('answer question', () => flow.answer(working.id, questionId));
    const routed = await step('route return', () => new ReturnRouter(flow.root).pass(undefined, { project: flow.project }));
    const [wakeReq] = routed.acceptedRequestIds;
    assert.ok(wakeReq);
    const wakeRunId = flow.store(s => s.getRequest(wakeReq)?.runId);
    assert.ok(wakeRunId);
    await step('start routed run', () => flow.start({ ...working, runId: wakeRunId }));
    await step('record agent launch', () => flow.store(runs => runs.write(tx => tx.update({
      ...tx.get(wakeRunId)!, pids: { manager: 1, agent: 2 },
    }))));
    await step('report done', () => flow.report({ ...working, runId: wakeRunId }, 'done'));
    await step('finish routed run', () => flow.end({ ...working, runId: wakeRunId }));

    // 6. Send-back Request via TaskRequestService.
    await step('send-back request', async () => {
      const revision = flow.store(s => s.getPlacement(working.placementId)!.revision);
      const { outcome } = await new TaskRequestService(flow.root).request({
        task: working.id, body: 'Follow-up check', decision: 'fix', cause: 'shortfall', result: wakeRunId,
        opId: randomUUID(), expectedTaskHash: (await flow.get(working.id)).hash, expectedPlacementRevision: revision,
      }, human, human);
      assert.equal(outcome.kind, 'request_accepted');
    });

    // 7. Deliverable declare + add version via writeDeliverable.
    await step('write deliverable', () => writeDeliverable(store, human, randomUUID(), {
      kind: 'add', target: { task: working.id, name: 'Product report' },
      parts: [{ kind: 'url', role: 'whole', label: 'Report', ref: 'https://example.test/delta' }],
    }));

    // 8. Coordinator conversation open + conversation request write via CoordinatorConversation.
    const coordinator = new CoordinatorConversation(flow.root);
    const conv = await step('open coordinator conversation', () => coordinator.read());
    await step('coordinator conversation request write', () => coordinator.withdraw(conv.id, randomUUID()));
  } finally {
    await owner.close();
    store.close();
    journal.close();
    closeWriter();
  }
});

test('pruning skips while published frame external mark differs from S so undeclared S writes survive into the next delta', async () => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-reset-prune-')));
  const original = createOriginal({ tasks: 10, logs: 10, runs: 2, seed: 'reset-prune' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const log = new ChangeLog(100);
  const journal = keepControlChanges(root, log);
  const closeWriter = openServerWriter(root);
  const store = new ControlStore(root);
  const origError = console.error;
  console.error = () => {};
  const t1 = store.connection.prepare("SELECT id, external_id FROM tasks WHERE kind='task' ORDER BY number LIMIT 1").get() as { id: string; external_id: string };
  let failPostResetAssembly = false;
  let injectDuringAssembly = false;
  let prunedDuringAssembly: number | undefined;
  let rowsAfterPruneDuringAssembly: number | undefined;
  const timings: Record<string, unknown>[] = [];
  let owner: ProjectionOwner;
  // The server invokes pruning from periodic tasks, so bind the call outside assembly's async context.
  const pruneOutsideAssembly = AsyncResource.bind(() => owner.pruneRecordChanges(0));
  owner = new ProjectionOwner({
    root, generation: 'reset-prune', log,
    personal: async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } }),
    derive: (records, id) => {
      if (injectDuringAssembly && id === t1.external_id) {
        injectDuringAssembly = false;
        // S writes an undeclared change (no touch) to the freshly reset watch table (seq = 1) while the old frame
        // still has resolvedRecordChangeSeq >= 1. Pruning must skip while the published external mark differs from S.
        store.write(db => {
          db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Undeclared during rebuild', t1.id);
        });
        prunedDuringAssembly = pruneOutsideAssembly();
        rowsAfterPruneDuringAssembly = Number(store.connection.prepare('SELECT count(*) AS n FROM record_changes').get()!.n);
      }
      return deriveTask(records, id);
    },
    locations: () => {
      // Runs inside assemble() after resetWatch() committed and before publish().
      if (failPostResetAssembly) {
        failPostResetAssembly = false;
        throw new Error('Synthetic post-reset assembly failure');
      }
      return {};
    },
    published: () => {},
    timing: facts => { timings.push(facts); },
  });
  try {
    await owner.start();
    const previousSeq = owner.resolvedRecordChangeSeq;
    // Advance the published frame over an additional write before the watch resets.
    productWrite(store, [{ kind: 'task', id: t1.external_id }], db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Initial S write', t1.id);
    });
    await owner.read(log.latest);
    assert.equal(owner.resolvedRecordChangeSeq, previousSeq + 1);

    // 1. Trigger a full rebuild via external write and fail assembly after resetWatch() committed.
    rawControlWrite(root, db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Outside before fail', t1.id);
    }, { foreignKeys: true, trustedSchema: false });
    failPostResetAssembly = true;
    await assert.rejects(() => owner.catchUp(), /Synthetic post-reset assembly failure/);
    // Assembly failed after resetWatch(): an S write produces seq = 1, and pruneRecordChanges() must NOT delete it.
    store.write(db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Undeclared after failed rebuild', t1.id);
    });
    assert.equal(owner.resolvedRecordChangeSeq, previousSeq + 1, 'old published frame still holds its pre-reset sequence');
    assert.equal(Number(store.connection.prepare('SELECT max(seq) AS s FROM record_changes').get()!.s), 1,
      'resetWatch() must have recreated record_changes before assembly failed');
    assert.equal(owner.pruneRecordChanges(0), 0, 'pruning must remain blocked after a failed rebuild');
    assert.equal(Number(store.connection.prepare('SELECT count(*) AS n FROM record_changes').get()!.n), 1,
      'record_changes row must survive pruning while rebuild is unpublished');

    // 2. Next rebuild succeeds, while an undeclared S write + pruneRecordChanges() interleave inside assemble().
    timings.length = 0;
    injectDuringAssembly = true;
    await owner.catchUp(true);
    assert.equal(prunedDuringAssembly, 0, 'pruning during active rebuild must be blocked');
    assert.equal(rowsAfterPruneDuringAssembly, 1, 'record_changes row written during rebuild must not be pruned');
    assert.equal(owner.current!.records.summary(t1.external_id)?.title, 'Undeclared after failed rebuild',
      'rebuild snapshot predates the S write injected during assembly');

    // 3. The following delta catch-up picks up the preserved undeclared S write from record_changes.
    timings.length = 0;
    await owner.catchUp();
    assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [false],
      'recovery of the preserved undeclared S write must run in delta mode');
    assert.equal(owner.current!.records.summary(t1.external_id)?.title, 'Undeclared during rebuild');
    // A rolled-back prune transaction must not advance lastPruned before COMMIT succeeds.
    const writer = serverWriter(root)!;
    const origExec = writer.exec.bind(writer);
    let failCommitOnce = true;
    writer.exec = (sql: string) => {
      if (failCommitOnce && sql === 'COMMIT') {
        failCommitOnce = false;
        throw new Error('Synthetic prune commit failure');
      }
      return origExec(sql);
    };
    try {
      assert.throws(() => owner.pruneRecordChanges(0), /Synthetic prune commit failure/);
    } finally {
      writer.exec = origExec;
    }
    assert.equal(Number(store.connection.prepare('SELECT count(*) AS n FROM record_changes').get()!.n), 1,
      'rolled-back prune must leave the record_changes row in place');
    assert.equal(owner.pruneRecordChanges(0), 1, 'pruning succeeds once the published frame carries S current external mark');
    assert.equal(Number(store.connection.prepare('SELECT count(*) AS n FROM record_changes').get()!.n), 0);
  } finally {
    console.error = origError;
    await owner.close();
    journal.close();
    store.close();
    closeWriter();
    removeWorkspace(root);
    removeWorkspace(original.root);
    rmSync(area, { recursive: true, force: true });
  }
});

test('an external write committed right after resetWatch() is detected on the next turn instead of marked clean', async () => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-reset-mark-')));
  const original = createOriginal({ tasks: 10, logs: 10, runs: 2, seed: 'reset-mark' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const log = new ChangeLog(100);
  const journal = keepControlChanges(root, log);
  const closeWriter = openServerWriter(root);
  const store = new ControlStore(root);
  const origError = console.error;
  console.error = () => {};
  const t1 = store.connection.prepare("SELECT id, external_id FROM tasks WHERE kind='task' ORDER BY number LIMIT 1").get() as { id: string; external_id: string };
  let injectAfterReset = false;
  const timings: Record<string, unknown>[] = [];
  const owner = new ProjectionOwner({
    root, generation: 'reset-mark', log,
    personal: async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } }),
    write: async work => {
      const result = await work();
      // Runs right after resetWatch() releases S's write lock and before assemblyReader opens its read snapshot.
      if (injectAfterReset) {
        injectAfterReset = false;
        rawControlWrite(root, db => {
          db.exec("INSERT INTO record_changes(tbl, op, old_pk, new_pk) VALUES ('tasks','U','T2','T2')");
          db.exec("UPDATE sqlite_sequence SET seq = 9223372036854775807 WHERE name = 'record_changes'");
        }, { foreignKeys: true, trustedSchema: false });
      }
      return result;
    },
    locations: () => ({}), published: () => {},
    timing: facts => { timings.push(facts); },
  });
  try {
    await owner.start();
    // Trigger a rebuild via an outside edit; inject sqlite_sequence saturation right after resetWatch() commits.
    rawControlWrite(root, db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Trigger reset', t1.id);
    }, { foreignKeys: true, trustedSchema: false });
    injectAfterReset = true;
    await owner.catchUp();

    // Because resetWatch() captured the write mark inside S's write lock before the external commit,
    // the next audit/catch-up detects the outside write and repairs sqlite_sequence with another full rebuild.
    timings.length = 0;
    await owner.catchUp();
    assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [true],
      'external write right after resetWatch() must trigger a full rebuild on the next turn');

    // Ordinary S writes now succeed (not SQLITE_FULL) and stay in delta mode.
    timings.length = 0;
    productWrite(store, [{ kind: 'task', id: t1.external_id }], db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Healthy after repair', t1.id);
    });
    await owner.read(log.latest);
    assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [false]);
    assert.equal(owner.current!.records.summary(t1.external_id)?.title, 'Healthy after repair');
  } finally {
    console.error = origError;
    await owner.close();
    journal.close();
    store.close();
    closeWriter();
    removeWorkspace(root);
    removeWorkspace(original.root);
    rmSync(area, { recursive: true, force: true });
  }
});

test('full rebuild triggered during an in-flight async write waits on the write lane instead of failing', async () => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-ordered-reset-')));
  const original = createOriginal({ tasks: 10, logs: 10, runs: 2, seed: 'ordered-reset' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const log = new ChangeLog(100);
  const journal = keepControlChanges(root, log);
  const closeWriter = openServerWriter(root);
  const store = new ControlStore(root);
  const origError = console.error;
  console.error = () => {};
  const t1 = store.connection.prepare("SELECT id, external_id FROM tasks WHERE kind='task' ORDER BY number LIMIT 1").get() as { id: string; external_id: string };
  let tail: Promise<void> = Promise.resolve();
  const ordered = <T>(work: () => Promise<T> | T): Promise<T> => {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>(resolve => { release = resolve; });
    return previous.then(() => work()).finally(release);
  };
  const faults: unknown[] = [];
  const timings: Record<string, unknown>[] = [];
  const owner = new ProjectionOwner({
    root, generation: 'ordered-reset', log,
    write: work => ordered(work),
    personal: async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } }),
    locations: () => ({}), published: () => {},
    fault: error => { faults.push(error); },
    timing: facts => { timings.push(facts); },
  });
  try {
    await owner.start();
    // Perform an external edit first so the next catch-up must reset the watch on S.
    rawControlWrite(root, db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Outside before async write', t1.id);
    }, { foreignKeys: true, trustedSchema: false });

    let entered!: () => void;
    let releaseWrite!: () => void;
    const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
    const releasePromise = new Promise<void>(resolve => { releaseWrite = resolve; });
    const inFlight = ordered(() => store.writeOperationAsync(
      { opId: 'ordered-reset-inflight', operation: 'test', fingerprint: 'ordered' },
      async () => {
        entered();
        await releasePromise;
        return { status: 200, body: 'ok' };
      },
    ));
    await enteredPromise;

    timings.length = 0;
    let rebuildDone = false;
    const rebuild = owner.catchUp().finally(() => { rebuildDone = true; });
    await turn();
    await turn();
    assert.equal(rebuildDone, false, 'watch reset must wait behind the in-flight async write in the ordered lane');
    assert.deepEqual(faults, [], 'waiting in the write lane must not emit a busy fault');

    releaseWrite();
    await Promise.all([inFlight, rebuild]);
    assert.deepEqual(faults, [], 'rebuild must succeed without publishing a failure');
    assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [true]);
    assert.equal(owner.current!.meta.errors.length, 0);
    assert.equal(owner.current!.meta.staleIds.length, 0);
    assert.equal(owner.current!.records.summary(t1.external_id)?.title, 'Outside before async write');

    timings.length = 0;
    productWrite(store, [{ kind: 'task', id: t1.external_id }], db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Delta after ordered reset', t1.id);
    });
    await owner.read(log.latest);
    assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [false]);
  } finally {
    console.error = origError;
    await owner.close();
    journal.close();
    store.close();
    closeWriter();
    removeWorkspace(root);
    removeWorkspace(original.root);
    rmSync(area, { recursive: true, force: true });
  }
});

test('readOnly mode with broken watch reuses loaded business records on screen metadata updates without extra full rebuilds', async () => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-readonly-meta-')));
  const original = createOriginal({ tasks: 10, logs: 10, runs: 2, seed: 'readonly-meta' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const origError = console.error;
  console.error = () => {};
  let closeWriter: (() => void) | undefined;
  try {
    // Break the watch before starting read-only ProjectionOwner.
    rawControlWrite(root, db => {
      db.exec('DROP TRIGGER record_changes_tasks_u');
      db.exec('DROP TABLE record_changes');
    }, { foreignKeys: true, trustedSchema: false });

    const log = new ChangeLog(100);
    const journal = keepControlChanges(root, log);
    let readOnlyMode = true;
    let presenceState: 'active' | 'away' = 'active';
    const timings: Record<string, unknown>[] = [];
    const owner = new ProjectionOwner({
      root, generation: 'readonly-meta', log,
      personal: async () => ({ person: null, presence: { state: presenceState, until: null }, host: null, coordinatorWork: null }),
      locations: () => ({}), published: () => {},
      timing: facts => { timings.push(facts); },
      readOnly: () => readOnlyMode,
    });
    try {
      await owner.start();
      assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [true]);

      // Send 2 screen metadata/presence updates while readOnly with unchanged DB: 0 extra full rebuilds.
      presenceState = 'away';
      log.append([{ kind: 'person', id: 'presence' }]);
      await owner.read(log.latest);
      assert.deepEqual(owner.current!.meta.presence, { state: 'away', until: null });

      presenceState = 'active';
      log.append([{ kind: 'person', id: 'presence' }]);
      await owner.read(log.latest);
      assert.deepEqual(owner.current!.meta.presence, { state: 'active', until: null });

      const catchUps = timings.filter(e => e.step === 'catchUp');
      assert.deepEqual(catchUps.map(e => e.full), [true, false, false],
        'metadata updates in unchanged readOnly mode must not trigger additional full rebuilds');

      // Switching the same owner to writable with S triggers 1 full rebuild via mark source change and restores delta mode.
      closeWriter = openServerWriter(root);
      readOnlyMode = false;
      timings.length = 0;
      log.append([{ kind: 'person', id: 'migration-verify' }]);
      await owner.read(log.latest);
      assert.deepEqual(timings.filter(e => e.step === 'catchUp').map(e => e.full), [true]);
      assert.equal(controlSchemaFingerprint(serverWriter(root)!), shippedControlSchemaFingerprint());
    } finally {
      await owner.close();
      journal.close();
      closeWriter?.();
    }
  } finally {
    console.error = origError;
    removeWorkspace(root);
    removeWorkspace(original.root);
    rmSync(area, { recursive: true, force: true });
  }
});

test('queued CoordinatorConversation.clear() racing with catchUp and resetWatch publishes the new conversation', async () => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-clear-race-')));
  const original = createOriginal({ tasks: 10, logs: 10, runs: 2, seed: 'clear-race' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const log = new ChangeLog(100);
  const journal = keepControlChanges(root, log);
  const closeWriter = openServerWriter(root);
  const store = new ControlStore(root);
  const coordinator = new CoordinatorConversation(root);
  const origError = console.error;
  console.error = () => {};
  const t1 = store.connection.prepare("SELECT id, external_id FROM tasks WHERE kind='task' ORDER BY number LIMIT 1").get() as { id: string; external_id: string };
  let orderedTail: Promise<void> = Promise.resolve();
  const ordered = <T>(work: () => Promise<T> | T): Promise<T> => {
    const previous = orderedTail;
    let release!: () => void;
    orderedTail = new Promise<void>(resolve => { release = resolve; });
    return previous.then(async () => await work()).finally(release);
  };
  let coordinatorDirty = true;
  let lastDemand = 0 as ChangeSeq;
  const personRevisions: { coordinator: { id: string; revision: string } | null } = { coordinator: null };
  const releaseSub = log.subscribe(() => {
    const range = log.read('projection');
    if (range.kind === 'overflow') { coordinatorDirty = true; }
    else for (const batch of range.batches) if (batch.seq > lastDemand) {
      if (batch.keys.some(key => key.kind === 'conversation' || key.kind === 'dialogue' || key.kind === 'refusal')) {
        coordinatorDirty = true;
      }
    }
    lastDemand = range.through;
  });
  const owner = new ProjectionOwner({
    root, generation: 'clear-race', log,
    write: work => ordered(work),
    personal: async () => {
      if (coordinatorDirty) {
        const snap = coordinator.snapshot('clear-race');
        personRevisions.coordinator = { id: snap.conversation.id, revision: snap.revision };
        coordinatorDirty = false;
      }
      return { person: { ...personRevisions }, presence: { state: 'active', until: null }, host: null, coordinatorWork: null };
    },
    locations: () => ({}), published: () => {},
  });
  try {
    await owner.start();
    const firstId = owner.current!.meta.person.coordinator?.id;
    assert.ok(firstId, 'initial coordinator conversation must be published');

    // 1. Update a Task title, start catchUp(), and immediately queue CoordinatorConversation.clear() on `ordered`.
    productWrite(store, [{ kind: 'task', id: t1.external_id }], db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Title before clear race', t1.id);
    });
    const catchUp1 = owner.catchUp();
    await Promise.resolve();
    const clear1 = ordered(() => coordinator.clear(firstId));
    const [, cleared1] = await Promise.all([catchUp1, clear1]);
    await owner.catchUp();
    await owner.audit();
    await owner.catchUp();

    assert.notEqual(cleared1.id, firstId, 'clear() must open a new conversation');
    assert.equal(owner.current!.meta.person.coordinator?.id, cleared1.id,
      'published projection must show the new conversation after catchUp/clear race');

    // 2. Same race during a full rebuild (resetWatch queued on `ordered`): clear() committed right before resetWatch
    //    advances log.latest while personal was read before resetWatch, so build() must re-read personal.
    const secondId = cleared1.id;
    rawControlWrite(root, db => {
      db.prepare('UPDATE tasks SET title=?, revision=revision+1 WHERE id=?').run('Outside before reset clear race', t1.id);
    }, { foreignKeys: true, trustedSchema: false });
    let holdClear!: () => void;
    const clearQueued = new Promise<void>(resolve => { holdClear = resolve; });
    let cleared2Id = '';
    const blocker = ordered(async () => {
      await clearQueued;
      cleared2Id = coordinator.clear(secondId).id;
    });
    const catchUp2 = owner.catchUp();
    // Let build() finish its initial personal() and queue resetWatch() behind `blocker`, then release clear().
    await turn();
    holdClear();
    await Promise.all([blocker, catchUp2]);
    await owner.catchUp();

    assert.notEqual(cleared2Id, secondId);
    assert.equal(owner.current!.meta.person.coordinator?.id, cleared2Id,
      'published projection must show the new conversation after resetWatch/clear race');
  } finally {
    console.error = origError;
    releaseSub();
    await owner.close();
    journal.close();
    store.close();
    closeWriter();
    removeWorkspace(root);
    removeWorkspace(original.root);
    rmSync(area, { recursive: true, force: true });
  }
});

test('frozen read-point contract across database changes, server states, mixed writes, and readOnly mode', async t => {
  const at = '2026-11-16T00:00:00.000Z';
  type CatchUpKind = 'none' | 'delta' | 'full' | 'full+reset';
  const personal = async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } });

  async function setupTableWorld(st: TestContext, options: { readOnly?: boolean } = {}) {
    const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-readpoint-table-')));
    const original = createOriginal({ tasks: 14, logs: 28, runs: 7, seed: 'readpoint-table' }, join(area, 'originals'));
    const root = copyWorkspace(original.root, join(area, 'working')).root;
    const initDb = openControlDatabase(root, { busyTimeoutMs: 1000 });
    try {
      initDb.prepare("UPDATE tasks SET base_state='doing', hold=0 WHERE external_id='T5'").run();
      initDb.prepare("UPDATE tasks SET base_state='done', hold=0 WHERE external_id IN ('T13','T14')").run();
      const baseRunRow = initDb.prepare("SELECT id, placement_id, record FROM runs WHERE task_id='T5' LIMIT 1").get() as {
        id: number; placement_id: string; record: string;
      };
      const baseRun = JSON.parse(baseRunRow.record) as Record<string, unknown>;
      initDb.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at)
        SELECT 'tbl-pl-t13','T13',agent_id,profile_key,0,1,started_at,? FROM placements WHERE id=?`).run(at, baseRunRow.placement_id);
      initDb.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at,ended_at)
        SELECT 'tbl-pl-t14','T14',agent_id,profile_key,0,1,started_at,? FROM placements WHERE id=?`).run(at, baseRunRow.placement_id);
      initDb.prepare("INSERT INTO wait_cycles(id,task_id,opened_at) VALUES ('tbl-wc-t13','T13',?)").run(at);
      initDb.prepare("INSERT INTO wait_cycles(id,task_id,opened_at) VALUES ('tbl-wc-t14','T14',?)").run(at);
      initDb.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
        SELECT 'tbl-req-t14','T14','tbl-pl-t14',1,task_hash,'tbl-wc-t14',mode,'Initial body','instruction',?,submitted_at,'aborted'
        FROM requests WHERE id='fixture-request-4'`).run(JSON.stringify({ kind: 'placement', placementId: 'tbl-pl-t14' }));
      // Cross-task request on frozen T14 authored by frozen T13 with a Run so knownRecordOwner resolves to T14 (row 22b).
      initDb.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
        SELECT 'tbl-req-t13','T13','tbl-pl-t13',1,task_hash,NULL,mode,'Caller seed','instruction','{"kind":"human"}',submitted_at,'aborted'
        FROM requests WHERE id='fixture-request-4'`).run();
      initDb.prepare("INSERT INTO runs(id,record,prompt) VALUES (90,?,'Synthetic')").run(JSON.stringify({
        ...baseRun, id: 'R90', task: 'T13', placementId: 'tbl-pl-t13', role: 'owner', requestId: 'tbl-req-t13',
        caller: null, state: 'succeeded', ended_at: at,
      }));
      initDb.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
        SELECT 'tbl-req-22b','T14','tbl-pl-t14',1,task_hash,'tbl-wc-t13',mode,'Cross-task body','instruction',?,submitted_at,'aborted'
        FROM requests WHERE id='fixture-request-4'`).run(JSON.stringify({ kind: 'placement', placementId: 'tbl-pl-t13' }));
      initDb.prepare("INSERT INTO runs(id,record,prompt) VALUES (91,?,'Synthetic')").run(JSON.stringify({
        ...baseRun, id: 'R91', task: 'T14', placementId: 'tbl-pl-t14', role: 'owner', requestId: 'tbl-req-22b',
        caller: { run: 'R90' }, state: 'succeeded', ended_at: at,
      }));
      initDb.prepare("INSERT INTO coordinator_conversations(id,started_at,visible_turns) VALUES ('tbl-conv',?,0)").run(at);
    } finally {
      initDb.close();
    }

    const log = new ChangeLog(200);
    const journal = keepControlChanges(root, log);
    const closeWriter = options.readOnly ? undefined : openServerWriter(root);
    const store = options.readOnly ? undefined : new ControlStore(root);
    const timings: Record<string, unknown>[] = [];
    let watchResets = 0;
    const owner = new ProjectionOwner({
      root, generation: 'readpoint-table', log,
      personal, locations: () => ({}), published: () => {},
      readOnly: options.readOnly ? () => true : undefined,
      write: async work => { watchResets++; return await work(); },
      timing: facts => { timings.push(facts); },
    });
    const origError = console.error;
    console.error = () => {};
    st.after(async () => {
      console.error = origError;
      await owner.close();
      journal.close();
      store?.close();
      closeWriter?.();
      removeWorkspace(root);
      removeWorkspace(original.root);
      rmSync(area, { recursive: true, force: true });
    });
    await owner.start();
    assert.equal(owner.current!.records.isFrozen('T5'), false, 'T5 must start resident');
    assert.equal(owner.current!.records.isFrozen('T14'), true, 'T14 must start frozen');
    assert.equal(owner.current!.records.isFrozen('T13'), true, 'T13 must start frozen');

    const resetMetrics = () => { timings.length = 0; watchResets = 0; };
    const observedCatchUp = (): CatchUpKind => {
      const runs = timings.filter(e => e.step === 'catchUp');
      if (runs.length === 0) {
        assert.equal(watchResets, 0, 'unexpected watch reset on noop');
        return 'none';
      }
      assert.equal(runs.length, 1, `expected at most 1 catchUp, saw ${runs.length}: ${JSON.stringify(runs)}`);
      if (runs[0]!.full) return watchResets > 0 ? 'full+reset' : 'full';
      assert.equal(watchResets, 0, 'unexpected watch reset on delta');
      return 'delta';
    };
    const assertMatchesFresh = async (label: string) => {
      const fresh = new ProjectionOwner({
        root, generation: `fresh-${label}`, log: new ChangeLog(100),
        personal, locations: () => ({}), published: () => {}, readOnly: () => true,
      });
      try {
        await fresh.start();
        assert.deepEqual(
          [...owner.current!.records.taskIds()].map(id => owner.current!.records.summary(id)),
          [...fresh.current!.records.taskIds()].map(id => fresh.current!.records.summary(id)),
          `${label}: summaries must match fresh full load`,
        );
        const curT14 = withFrozenReads(() => owner.current!.records.historyRecords('T14')!);
        const freshT14 = withFrozenReads(() => fresh.current!.records.historyRecords('T14')!);
        assert.deepEqual(curT14.returns.map(r => r.id), freshT14.returns.map(r => r.id), `${label}: T14 returns`);
        assert.deepEqual(
          curT14.requests.map(r => [r.id, r.deliveryState]),
          freshT14.requests.map(r => [r.id, r.deliveryState]),
          `${label}: T14 requests`,
        );
        assert.equal(
          withFrozenReads(() => owner.current!.records.closingReturnOwner('tbl-req-t14')),
          withFrozenReads(() => fresh.current!.records.closingReturnOwner('tbl-req-t14')),
          `${label}: closingReturnOwner`,
        );
      } finally {
        await fresh.close();
      }
    };
    const assertNextSWriteDelta = async (label: string) => {
      if (!store) return;
      resetMetrics();
      productWrite(store, [{ kind: 'task', id: 'T5' }], db => {
        db.prepare("UPDATE tasks SET title=?, revision=revision+1 WHERE external_id='T5'").run(`After ${label}`);
      });
      await owner.read(log.latest);
      assert.equal(observedCatchUp(), 'delta', `${label}: next S write must return to delta`);
    };
    const insertClosingReturnT14 = (db: DatabaseSync, id = 'tbl-ret-t14', reqId = 'tbl-req-t14') => {
      db.prepare('INSERT INTO returns(id,to_task_id,outcome,request_id,created_at) VALUES (?,\'T14\',\'succeeded\',?,?)').run(id, reqId, at);
      db.prepare('INSERT INTO return_resolutions(return_id,reason,at) VALUES (?,\'seat_finished\',?)').run(id, at);
    };
    return { root, log, store, owner, timings, resetMetrics, observedCatchUp, assertMatchesFresh, assertNextSWriteDelta, insertClosingReturnT14 };
  }

  type World = Awaited<ReturnType<typeof setupTableWorld>>;
  type TableRow = {
    readonly row: string;
    readonly readOnly?: boolean;
    readonly prepare?: (w: World) => Promise<void>;
    readonly readAndMutate: (w: World) => Promise<{
      readonly consistent: boolean;
      readonly retries: number;
      readonly checkAfter?: () => Promise<void> | void;
    }>;
    readonly expectedRetries: number;
    readonly expectedCatchUp: CatchUpKind;
    readonly expectNextSWriteDelta?: boolean;
  };

  const standardRead = (w: World, mutate: () => Promise<void> | void, expectReturn: boolean) => {
    let attempts = 0;
    let mutated = false;
    return answerOnFrame(
      { readFrame: (floor, retain, after) => w.owner.read(floor, undefined, retain, after) },
      async frame => {
        attempts++;
        const returns = frame.records.historyRecords('T14')!.returns;
        if (!mutated) {
          mutated = true;
          await mutate();
        }
        const closingOwner = frame.records.closingReturnOwner('tbl-req-t14');
        const hasReturn = returns.some(r => r.id === 'tbl-ret-t14');
        return { hasReturn, closingOwner };
      },
    ).then(answer => ({
      consistent: answer.hasReturn === (answer.closingOwner !== undefined)
        && answer.hasReturn === expectReturn
        && answer.closingOwner === (expectReturn ? 'T14' : undefined),
      retries: attempts - 1,
    }));
  };

  const rows: readonly TableRow[] = [
    {
      row: '1 (no commit / rolled-back write)',
      readAndMutate: w => standardRead(w, () => {
        try {
          w.store!.write(db => {
            db.prepare("UPDATE tasks SET title='Rolled back' WHERE external_id='T14'").run();
            throw new Error('intentional rollback');
          });
        } catch { /* rolled back */ }
      }, false),
      expectedRetries: 0,
      expectedCatchUp: 'none',
    },
    {
      row: '2 (S declared write)',
      readAndMutate: w => standardRead(w, () => {
        productWrite(w.store!, [{ kind: 'return', id: 'tbl-ret-t14' }], db => w.insertClosingReturnT14(db));
      }, true),
      expectedRetries: 1,
      expectedCatchUp: 'delta',
    },
    {
      row: '4 (S write declaring only another task)',
      readAndMutate: w => standardRead(w, () => {
        productWrite(w.store!, [{ kind: 'task', id: 'T5' }], db => w.insertClosingReturnT14(db));
      }, true),
      expectedRetries: 1,
      expectedCatchUp: 'delta',
    },
    {
      row: '6 (prune: current frame passes, older frame detects record-rows-missing)',
      readAndMutate: async w => {
        w.owner.pruneRecordChanges(0);
        const olderFrame = w.owner.current!;
        productWrite(w.store!, [{ kind: 'task', id: 'T5' }], db => {
          db.prepare("UPDATE tasks SET title='Before prune', revision=revision+1 WHERE external_id='T5'").run();
        });
        await w.owner.read(w.log.latest);
        w.resetMetrics();
        const res = await standardRead(w, () => {
          assert.equal(w.owner.pruneRecordChanges(0), 1);
        }, false);
        return {
          ...res,
          checkAfter: () => {
            assert.throws(
              () => withFrozenReads(() => olderFrame.records.closingReturnOwner('tbl-req-t14')),
              FrozenRecordsMoved,
              'older frame whose unseen rows were pruned must trip the fence',
            );
          },
        };
      },
      expectedRetries: 0,
      expectedCatchUp: 'none',
    },
    {
      row: '9 (outside connection write)',
      readAndMutate: w => standardRead(w, () => {
        rawControlWrite(w.root, db => w.insertClosingReturnT14(db), { foreignKeys: true, trustedSchema: false });
      }, true),
      expectedRetries: 1,
      expectedCatchUp: 'full+reset',
    },
    {
      row: '9-readOnly (outside connection write in readOnly mode)',
      readOnly: true,
      readAndMutate: w => standardRead(w, () => {
        rawControlWrite(w.root, db => w.insertClosingReturnT14(db), { foreignKeys: true, trustedSchema: false });
      }, true),
      expectedRetries: 1,
      expectedCatchUp: 'full',
    },
    {
      row: '9a (outside replaces request with same ID between list and requestBodies)',
      readAndMutate: async w => {
        let attempts = 0;
        let mutated = false;
        const answer = await answerOnFrame(
          { readFrame: (floor, retain, after) => w.owner.read(floor, undefined, retain, after) },
          async frame => {
            attempts++;
            const req = frame.records.historyRecords('T14')!.requests.find(r => r.id === 'tbl-req-t14')!;
            if (!mutated) {
              mutated = true;
              rawControlWrite(w.root, db => {
                db.prepare("DELETE FROM requests WHERE id='tbl-req-t14'").run();
                db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,wait_cycle_id,mode,body,purpose,author,submitted_at,delivery_state)
                  SELECT 'tbl-req-t14','T14','tbl-pl-t14',1,task_hash,'tbl-wc-t14',mode,'Replaced body','instruction',?,submitted_at,'queued'
                  FROM requests WHERE id='fixture-request-4'`).run(JSON.stringify({ kind: 'placement', placementId: 'tbl-pl-t14' }));
              }, { foreignKeys: true, trustedSchema: false });
            }
            const body = frame.records.requestBodies(['tbl-req-t14']).get('tbl-req-t14');
            return { deliveryState: req.deliveryState, body };
          },
        );
        return {
          consistent: answer.deliveryState === 'queued' && answer.body === 'Replaced body',
          retries: attempts - 1,
        };
      },
      expectedRetries: 1,
      expectedCatchUp: 'full+reset',
    },
    {
      row: '11 (outside drops record_changes: no SQL error before mark comparison)',
      readAndMutate: w => standardRead(w, () => {
        rawControlWrite(w.root, db => { db.exec('DROP TABLE record_changes'); }, { foreignKeys: true, trustedSchema: false });
      }, false),
      expectedRetries: 1,
      expectedCatchUp: 'full+reset',
    },
    {
      row: '13a -> 13b -> 14 (extra ledger trigger: 13a readable with 0 rebuilds, 13b S write full, 14 drop restores delta)',
      prepare: async w => {
        rawControlWrite(w.root, db => {
          db.exec('CREATE TRIGGER user_extra_13a AFTER UPDATE OF title ON tasks WHEN 0 BEGIN SELECT 1; END');
        }, { foreignKeys: true, trustedSchema: false });
        await w.owner.catchUp();
      },
      readAndMutate: async w => ({
        ...(await standardRead(w, () => {}, false)),
        checkAfter: async () => {
          await w.assertMatchesFresh('13a');
          // 13b: while the extra trigger remains, an S write must retry via full rebuild (without watch reset).
          w.resetMetrics();
          const res13b = await standardRead(w, () => {
            productWrite(w.store!, [{ kind: 'return', id: 'tbl-ret-t14' }], db => w.insertClosingReturnT14(db));
          }, true);
          assert.equal(res13b.consistent, true, '13b: read point disagreed within one answer');
          assert.equal(res13b.retries, 1, '13b: S write under extra trigger must retry once');
          assert.equal(w.observedCatchUp(), 'full', '13b: S write under extra trigger must rebuild full without watch reset');
          await w.assertMatchesFresh('13b');

          // 14: dropping the extra trigger from outside restores shipped schema via full+reset, then S writes return to delta.
          w.resetMetrics();
          rawControlWrite(w.root, db => { db.exec('DROP TRIGGER user_extra_13a'); }, { foreignKeys: true, trustedSchema: false });
          await w.owner.catchUp();
          assert.equal(w.observedCatchUp(), 'full+reset', '14: dropping extra trigger must rebuild full with watch reset');
          await w.assertMatchesFresh('14');
          await w.assertNextSWriteDelta('14');
        },
      }),
      expectedRetries: 0,
      expectedCatchUp: 'none',
      expectNextSWriteDelta: false,
    },
    {
      row: '21 (operation straddling watch reset and seq=1 S write on unrelated task)',
      prepare: async w => {
        w.owner.pruneRecordChanges(0);
        // Prune the next write before the watch resets, then reuse a lower sequence after reset.
        productWrite(w.store!, [{ kind: 'task', id: 'T5' }], db => {
          db.prepare("UPDATE tasks SET title='Before watch reset', revision=revision+1 WHERE external_id='T5'").run();
        });
        await w.owner.read(w.log.latest);
        assert.equal(w.owner.pruneRecordChanges(0), 1, 'row 21 prepare: the pre-reset write must prune');
      },
      readAndMutate: async w => {
        let attempts = 0;
        let mutated = false;
        const answer = await answerOnFrame(
          { readFrame: (floor, retain, after) => w.owner.read(floor, undefined, retain, after) },
          async frame => {
            attempts++;
            const returns = frame.records.historyRecords('T14')!.returns;
            if (!mutated) {
              mutated = true;
              // Outside write + catchUp resets watch (seq -> 0), then unrelated S write produces seq = 1.
              rawControlWrite(w.root, db => {
                db.prepare("UPDATE tasks SET title='Outside for 21', revision=revision+1 WHERE external_id='T5'").run();
              }, { foreignKeys: true, trustedSchema: false });
              await w.owner.catchUp();
              assert.equal(w.observedCatchUp(), 'full+reset', 'row 21: outside write must reset watch');
              w.resetMetrics();
              productWrite(w.store!, [{ kind: 'task', id: 'T5' }], db => {
                db.prepare("UPDATE tasks SET title='S seq=1 after reset', revision=revision+1 WHERE external_id='T5'").run();
              });
            }
            const closingOwner = frame.records.closingReturnOwner('tbl-req-t14');
            return { hasReturn: returns.some(r => r.id === 'tbl-ret-t14'), closingOwner };
          },
        );
        return {
          consistent: answer.hasReturn === false && answer.closingOwner === undefined,
          retries: attempts - 1,
          checkAfter: () => {
            assert.equal(w.owner.resolvedRecordChangeSeq, 1, 'row 21: post-reset S write must produce seq=1');
            assert.equal(w.owner.pruneRecordChanges(0), 1, 'row 21: post-reset seq=1 must be pruned, not skipped by pre-reset watermark');
          },
        };
      },
      expectedRetries: 1,
      expectedCatchUp: 'delta',
    },
    {
      row: '22b (cross-task closing return to another frozen task does not leak into P)',
      readAndMutate: async w => {
        let attempts = 0;
        let mutated = false;
        const answer = await answerOnFrame(
          { readFrame: (floor, retain, after) => w.owner.read(floor, undefined, retain, after) },
          async frame => {
            attempts++;
            const returns = frame.records.historyRecords('T14')!.returns;
            if (!mutated) {
              mutated = true;
              productWrite(w.store!, [{ kind: 'return', id: 'tbl-ret-22b' }], db => {
                db.prepare("INSERT INTO returns(id,to_task_id,outcome,request_id,created_at) VALUES ('tbl-ret-22b','T13','succeeded','tbl-req-22b',?)").run(at);
                db.prepare("INSERT INTO return_resolutions(return_id,reason,at) VALUES ('tbl-ret-22b','seat_finished',?)").run(at);
              });
            }
            const closingOwner = frame.records.closingReturnOwner('tbl-req-22b');
            return { hasReturn: returns.some(r => r.id === 'tbl-ret-22b'), closingOwner };
          },
        );
        return {
          consistent: answer.hasReturn === false && answer.closingOwner === undefined,
          retries: attempts - 1,
          checkAfter: () => {
            assert.equal(
              withFrozenReads(() => w.owner.current!.records.closingReturnOwner('tbl-req-22b')),
              'T13',
              'after delta catch-up, closingReturnOwner must report cross-task target T13',
            );
          },
        };
      },
      expectedRetries: 0,
      expectedCatchUp: 'delta',
    },
  ];

  for (const entry of rows) {
    await t.test(`row ${entry.row}`, async st => {
      const w = await setupTableWorld(st, { readOnly: entry.readOnly });
      if (entry.prepare) await entry.prepare(w);
      w.resetMetrics();
      const result = await entry.readAndMutate(w);
      assert.equal(result.consistent, true, `${entry.row}: read point disagreed within one answer`);
      assert.equal(result.retries, entry.expectedRetries, `${entry.row}: retry count`);
      // Run catchUp when retries === 0 so (iii) verifies the catch-up classification for the change.
      if (result.retries === 0) await w.owner.catchUp();
      assert.equal(w.observedCatchUp(), entry.expectedCatchUp, `${entry.row}: catch-up kind`);
      if (result.checkAfter) await result.checkAfter();
      await w.assertMatchesFresh(entry.row);
      if (entry.expectNextSWriteDelta !== false) await w.assertNextSWriteDelta(entry.row);
    });
  }
});

test('fence rejection never loops on noop catchUp (rows, undescribed, in-flight catchUp 20a, rowless described)', async () => {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'projection-no-noop-loop-')));
  const original = createOriginal({ tasks: 14, logs: 28, runs: 7, seed: 'no-noop-loop' }, join(area, 'originals'));
  const root = copyWorkspace(original.root, join(area, 'working')).root;
  const initDb = openControlDatabase(root, { busyTimeoutMs: 1000 });
  try {
    initDb.prepare("UPDATE tasks SET base_state='doing', hold=0 WHERE external_id='T5'").run();
    initDb.prepare("UPDATE tasks SET base_state='done', hold=0 WHERE external_id='T14'").run();
    initDb.prepare("INSERT INTO coordinator_conversations(id,started_at,visible_turns) VALUES ('loop-conv','2026-11-16T00:00:00.000Z',0)").run();
  } finally {
    initDb.close();
  }
  const log = new ChangeLog(100);
  const journal = keepControlChanges(root, log);
  const closeWriter = openServerWriter(root);
  const store = new ControlStore(root);
  const origError = console.error;
  console.error = () => {};
  let holdAfterBuild: Promise<void> | undefined;
  let catchUpEntered = 0;
  let maxCatchUps = 10;
  const owner = new ProjectionOwner({
    root, generation: 'no-noop-loop', log,
    personal: async () => ({ person: null, presence: 'active' as const, host: 'local', coordinatorWork: { active: false, runs: [] } }),
    locations: () => ({}), published: () => {},
    run: async work => {
      catchUpEntered++;
      if (catchUpEntered > maxCatchUps) throw new Error(`noop catchUp loop exceeded bound ${maxCatchUps}`);
      const result = await work();
      if (holdAfterBuild) {
        const gate = holdAfterBuild;
        holdAfterBuild = undefined;
        await gate;
      }
      return result;
    },
  });
  try {
    await owner.start();
    assert.equal(owner.current!.records.isFrozen('T14'), true);

    // 1. Described rows present: 1 catchUp returns a new records object.
    {
      const after = owner.current!.records;
      const floor = log.latest;
      productWrite(store, [], db => {
        db.prepare("UPDATE tasks SET title='Row write 1', revision=revision+1 WHERE external_id='T14'").run();
      });
      assert.throws(() => withFrozenReads(() => after.historyRecords('T14')), FrozenRecordsMoved);
      catchUpEntered = 0; maxCatchUps = 1;
      const next = await owner.read(floor, undefined, undefined, after);
      assert.notEqual(next.records, after);
      assert.equal(catchUpEntered, 1);
      assert.equal(next.records.summary('T14')?.title, 'Row write 1');
    }

    // 2. Undescribed (outside write): 1 catchUp returns a new records object.
    {
      const after = owner.current!.records;
      const floor = log.latest;
      rawControlWrite(root, db => {
        db.prepare("UPDATE tasks SET title='Outside write 2', revision=revision+1 WHERE external_id='T14'").run();
      }, { foreignKeys: true, trustedSchema: false });
      assert.throws(() => withFrozenReads(() => after.historyRecords('T14')), FrozenRecordsMoved);
      catchUpEntered = 0; maxCatchUps = 1;
      const next = await owner.read(floor, undefined, undefined, after);
      assert.notEqual(next.records, after);
      assert.equal(catchUpEntered, 1);
      assert.equal(next.records.summary('T14')?.title, 'Outside write 2');
    }

    // 3. Another catchUp already running (row 20a): read waits for the in-flight noop catchUp,
    //    re-evaluates, and publishes a new records object without looping.
    {
      const after = owner.current!.records;
      const floor = log.latest;
      let releaseGate!: () => void;
      holdAfterBuild = new Promise<void>(resolve => { releaseGate = resolve; });
      catchUpEntered = 0; maxCatchUps = 2;
      const inFlight = owner.catchUp();
      await turn();
      assert.equal(catchUpEntered, 1, 'in-flight noop catchUp must be running');
      productWrite(store, [], db => {
        db.prepare("UPDATE tasks SET title='During in-flight 20a', revision=revision+1 WHERE external_id='T14'").run();
      });
      assert.throws(() => withFrozenReads(() => after.historyRecords('T14')), FrozenRecordsMoved);
      const reading = owner.read(floor, undefined, undefined, after);
      releaseGate();
      const [, next] = await Promise.all([inFlight, reading]);
      assert.notEqual(next.records, after);
      assert.equal(catchUpEntered, 2);
      assert.equal(next.records.summary('T14')?.title, 'During in-flight 20a');
    }

    // 4. Rowless described write (S commits without producing record_changes rows): fence does not trip.
    {
      const current = owner.current!.records;
      store.write(db => {
        db.prepare("UPDATE coordinator_conversations SET visible_turns=visible_turns+1 WHERE id='loop-conv'").run();
      });
      const bundle = withFrozenReads(() => current.historyRecords('T14'));
      assert.ok(bundle, 'rowless described commit must not throw FrozenRecordsMoved');
    }
  } finally {
    console.error = origError;
    await owner.close();
    journal.close();
    store.close();
    closeWriter();
    removeWorkspace(root);
    removeWorkspace(original.root);
    rmSync(area, { recursive: true, force: true });
  }
});
