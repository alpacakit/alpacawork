import { test } from 'node:test';
import { changeFixture } from './helpers/change-fixture.ts';
import assert from 'node:assert/strict';
import {
  assertControlQuiescent, ChangeLog, ControlStore, controlDatabasePath, controlWriteMark, currentControlConnection, holdControlWriter, keepControlChanges,
  openControlDatabase, openServerWriter, recordSequence, serverWriter, touch, type ChangeSeq,
} from '@alpacawork/db';
import { renameSync, rmSync } from 'node:fs';
import { RunStore } from '@alpacawork/runs';
import { DatabaseSync } from 'node:sqlite';
import { PlacementStore } from '@alpacawork/backend/test-dist/control/placements.js';
import { retryBusy } from '@alpacawork/backend/test-dist/runs/scheduler.js';

test('prepared reads keep caller configuration and active iterators private', t => {
  const { root, after } = changeFixture(t), store = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
  after(() => store.close());
  const db = store.connection, sql = 'SELECT CAST(? AS INTEGER) AS number';
  const earlier = db.prepare(sql), configured = db.prepare(sql); configured.setReadBigInts(true);
  assert.equal(earlier.get(7)!.number, 7, 'a previously prepared holder keeps its number mode');
  assert.equal(configured.get(7)!.number, 7n);
  assert.equal(db.prepare(sql).get(7)!.number, 7);
  const rows = 'SELECT external_id FROM tasks ORDER BY external_id';
  const all = db.prepare(rows).all();
  const held = db.prepare(rows), cursor = db.prepare(rows);
  for (const row of cursor.iterate()) {
    assert.deepEqual(held.all(), all, 'a previously prepared holder cannot invalidate this cursor');
    assert.deepEqual(db.prepare(rows).all(), all);
    assert(all.some(item => item.external_id === row.external_id));
  }
});


test('commits publish once, savepoints merge only released keys, and asynchronous writes use the same scope', async t => {
  const { root, after } = changeFixture(t), journal = keepControlChanges(root), log = journal.log;
  after(journal.close);
  const stop = log.register('projection', 0 as ChangeSeq); after(stop);
  const store = new ControlStore(root); after(() => store.close());
  const notices: number[] = [], unsubscribe = log.subscribe(seq => notices.push(seq)); after(unsubscribe);
  await store.writeOperationAsync({ opId: 'scope-test', operation: 'test', fingerprint: 'one' }, async () => {
    touch(store.connection, { kind: 'task', id: 'P1' });
    const nested = new ControlStore(root);
    try {
      nested.write(db => {
        db.prepare("UPDATE tasks SET title='Committed title' WHERE external_id='P1'").run();
        touch(db, { kind: 'task', id: 'P1' });
      });
      assert.throws(() => nested.write(db => {
        db.prepare("UPDATE tasks SET title='Rolled back title' WHERE external_id='P1'").run();
        touch(db, { kind: 'task', id: 'discarded' });
        throw new Error('rollback child');
      }), /rollback child/);
    } finally { nested.close(); }
    await Promise.resolve();
    const observed = { kind: 'config' as const, id: root };
    touch(store.connection, observed);
    observed.id = 'changed after touch';
    assert.equal(log.latest, 0, 'no notice escapes before the outer commit');
    return { status: 200, body: 'committed' };
  });
  assert.deepEqual(notices, [1], 'the notice is synchronous with successful outer commit');
  assert.deepEqual(log.read('projection'), { kind: 'changes', through: 1, batches: [{ seq: 1, keys: [
    { kind: 'task', id: 'P1' }, { kind: 'config', id: root },
  ] }] });
  assert.equal(store.connection.prepare("SELECT title FROM tasks WHERE external_id='P1'").get()!.title, 'Committed title');
  assert.throws(() => store.write(db => {
    db.prepare("UPDATE tasks SET title='Lost outer' WHERE external_id='P1'").run();
    touch(db, { kind: 'task', id: 'P1' });
    throw new Error('rollback outer');
  }), /rollback outer/);
  assert.equal(log.latest, 1);
  await assert.rejects(store.writeOperationAsync({ opId: 'scope-failure', operation: 'test', fingerprint: 'two' }, async () => {
    touch(store.connection, { kind: 'task', id: 'lost async' });
    throw new Error('rollback async');
  }), /rollback async/);
  assert.equal(log.latest, 1);
  const exec = store.connection.exec;
  const fault = t.mock.method(store.connection, 'exec', sql => {
    if (sql === 'COMMIT') throw new Error('commit failed');
    return exec(sql);
  });
  try {
    assert.throws(() => store.write(db => {
      db.prepare("UPDATE tasks SET title='Uncommitted' WHERE external_id='P1'").run();
      touch(db, { kind: 'task', id: 'P1' });
    }), /commit failed/);
    assert.equal(log.latest, 1, 'a failed COMMIT publishes no keys');
  } finally { fault.mock.restore(); }
  assert.equal(store.connection.prepare("SELECT title FROM tasks WHERE external_id='P1'").get()!.title, 'Committed title');
});

test('business statements refuse unmanaged transactions, cached statements and expired async contexts', async t => {
  const { root, after } = changeFixture(t), store = new ControlStore(root), journal = keepControlChanges(root);
  after(() => { journal.close(); store.close(); });
  const db = store.connection, sql = "UPDATE tasks SET title='Unmanaged' WHERE external_id='P1'";
  const cached = db.prepare(sql);
  assert.throws(() => cached.run(), /managed ChangeScope/);
  db.exec('BEGIN');
  try { assert.throws(() => db.exec(sql), /managed ChangeScope/); } finally { db.exec('ROLLBACK'); }
  store.read(() => assert.throws(() => db.prepare(sql + ' RETURNING external_id').get(), /managed ChangeScope/));
  let escaped!: () => void;
  store.write(() => {
    escaped = () => cached.run();
    cached.run();
    touch(db, { kind: 'task', id: 'P1' });
  });
  assert.throws(escaped, /managed ChangeScope/);
  let later!: Promise<unknown>;
  store.write(() => { later = Promise.resolve().then(() => assert.throws(() => cached.run(), /managed ChangeScope/)); });
  await later;
  let iterator!: IterableIterator<unknown>;
  store.write(() => { iterator = db.prepare(sql + ' RETURNING external_id').iterate(); });
  assert.throws(() => iterator.next(), /managed ChangeScope/);
  assert.throws(() => db.prepare("WITH marker AS (SELECT 1) UPDATE tasks SET title='No scope' WHERE external_id='P1' RETURNING external_id").all(),
    /managed ChangeScope/);
});

test('standalone placement writes publish and caught borrowed placement failures roll back their savepoint', t => {
  const { root, after } = changeFixture(t), journal = keepControlChanges(root);
  after(journal.close);
  const log = journal.log, stop = log.register('projection'); after(stop);
  const placements = new PlacementStore(root); after(() => placements.close());
  const { placement } = placements.createAndPlace({ taskId: 'T2', profileKey: 'codex', responsible: false });
  const read = log.read('projection');
  assert.equal(read.kind, 'changes');
  if (read.kind === 'changes') assert.deepEqual(read.batches.flatMap(batch => batch.keys), [{ kind: 'placement', id: placement.id }]);
  const store = new ControlStore(root); after(() => store.close());
  store.write(db => {
    const borrowed = new PlacementStore(root, false, db);
    try {
      assert.throws(() => borrowed.createAndPlace({ taskId: 'T2', profileKey: 'codex', responsible: false }, () => {
        throw new Error('failed placement');
      }), /failed placement/);
    } finally { borrowed.close(); }
  });
  assert.equal(log.latest, 1, 'rolled-back placement and its agent publish no change');
  assert.equal(placements.placements('T2').filter(p => p.profileKey === 'codex' && !p.responsible).length, 1);
});

test('a commit no key names sends every reader that has not passed it to read everything again', () => {
  const log = new ChangeLog(), projection = log.register('projection'), routing = log.register('routing');
  const named = log.append([{ kind: 'task', id: 'T1' }]);
  log.acknowledge('routing', named);
  let heard: ChangeSeq | undefined;
  const stop = log.subscribe(seq => { heard = seq; });
  const unknown = log.appendUnknown();
  assert.equal(heard, unknown, 'readers are woken as for a named commit');
  assert.deepEqual(log.read('projection'), { kind: 'overflow', through: unknown });
  assert.deepEqual(log.read('routing'), { kind: 'overflow', through: unknown });
  log.acknowledge('projection', unknown);
  const later = log.append([{ kind: 'task', id: 'T2' }]);
  assert.deepEqual(log.read('projection'), { kind: 'changes', through: later, batches: [{ seq: later, keys: [{ kind: 'task', id: 'T2' }] }] },
    'a reader that read everything again goes on with named changes');
  assert.equal(log.read('routing').kind, 'overflow', 'until it passes the unknown commit');
  stop(); projection(); routing();
});

test('journal waits for both readers and reports retention loss until that reader resynchronizes', () => {
  const log = new ChangeLog(2), projection = log.register('projection'), routing = log.register('routing');
  const one = log.append([{ kind: 'task', id: 'T1' }]);
  log.acknowledge('projection', one);
  assert.equal(log.read('routing').kind, 'changes');
  const two = log.append([{ kind: 'task', id: 'T2' }]);
  log.acknowledge('projection', two);
  const three = log.append([{ kind: 'task', id: 'T3' }]);
  assert.deepEqual(log.read('routing'), { kind: 'overflow', through: three });
  assert.deepEqual(log.read('projection'), { kind: 'changes', through: three,
    batches: [{ seq: three, keys: [{ kind: 'task', id: 'T3' }] }] });
  log.acknowledge('routing', two);
  log.acknowledge('projection', three);
  assert.equal(log.read('routing').kind, 'changes');
  assert.throws(() => log.acknowledge('projection', one), /backwards/);
  log.acknowledge('routing', three);
  assert.deepEqual(log.read('routing'), { kind: 'changes', through: three, batches: [] });
  projection(); routing();
});

test('openServerWriter routes ControlStore, RunStore, and PlacementStore writes through S, rejects overlapping async writes, and publishes undeclared ledger batches', async t => {
  const { root, after } = changeFixture(t), journal = keepControlChanges(root), log = journal.log;
  after(journal.close);
  const closeWriter = openServerWriter(root);
  after(closeWriter);
  const writer = serverWriter(root);
  assert.ok(writer, 'server writer must be registered for the workspace root');
  const markStart = controlWriteMark(root);

  const stop = log.register('projection', 0 as ChangeSeq); after(stop);
  const store = new ControlStore(root); after(() => store.close());
  const runs = new RunStore(root, { busyTimeoutMs: 1000 }); after(() => runs.close());
  const placements = new PlacementStore(root); after(() => placements.close());

  // 1. Writes through ControlStore (including nested savepoints), PlacementStore, and RunStore all use S without advancing S's data_version.
  store.write(db => {
    assert.equal(db, writer);
    db.prepare("UPDATE tasks SET title='Via S' WHERE external_id='P1'").run();
    touch(db, { kind: 'task', id: 'P1' });
    const nested = new ControlStore(root);
    try {
      nested.write(inner => {
        assert.equal(inner, writer);
        inner.prepare("UPDATE tasks SET title='Nested via S' WHERE external_id='T2'").run();
        touch(inner, { kind: 'task', id: 'T2' });
      });
    } finally { nested.close(); }
  });
  const { placement } = placements.createAndPlace({ taskId: 'T2', profileKey: 'codex', responsible: false });
  assert.ok(placement.id);
  runs.write(() => {
    assert.equal(runs.connection, writer);
  });
  assert.deepEqual(controlWriteMark(root), markStart, 'writes through S must not advance S data_version');

  const initial = log.read('projection');
  assert.equal(initial.kind, 'changes');
  if (initial.kind === 'changes') log.acknowledge('projection', initial.through);

  // 2. Ledger write without touch() still emits an empty-key batch (P7), whereas non-ledger write without touch() emits nothing.
  store.write(db => {
    db.prepare("UPDATE tasks SET title='Forgot touch' WHERE external_id='P1'").run();
  });
  const p7 = log.read('projection');
  assert.equal(p7.kind, 'changes');
  if (p7.kind === 'changes') {
    assert.equal(p7.batches.length, 1);
    assert.deepEqual(p7.batches[0]!.keys, []);
    log.acknowledge('projection', p7.through);
  }
  const seqBeforeNonLedger = log.latest;
  store.write(db => {
    db.prepare("INSERT INTO agents(id,created_at) VALUES ('non-ledger-agent','2026-11-16T00:00:00.000Z')").run();
  });
  assert.equal(log.latest, seqBeforeNonLedger);
  assert.deepEqual(controlWriteMark(root), markStart);

  // 3. Overlapping write while an async transaction holds S fails as `busy` (`database_busy`) across all stores,
  //    and `retryBusy` succeeds once the async transaction releases S.
  const other = new ControlStore(root); after(() => other.close());
  let entered!: () => void;
  let release!: () => void;
  const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
  const releasePromise = new Promise<void>(resolve => { release = resolve; });
  const pending = store.writeOperationAsync({ opId: 's-busy-test', operation: 'test', fingerprint: 'busy' }, async () => {
    assert.equal(store.connection, writer);
    entered();
    await releasePromise;
    return { status: 200, body: 'ok' };
  });
  await enteredPromise;
  const isDatabaseBusy = (error: unknown) =>
    (error as { code?: string; reason?: { kind?: string } })?.code === 'busy'
    && (error as { reason?: { kind?: string } })?.reason?.kind === 'database_busy';
  assert.throws(() => other.write(db => {
    db.prepare("UPDATE tasks SET title='Overlap' WHERE external_id='P1'").run();
  }), isDatabaseBusy);
  assert.throws(() => runs.write(() => {}), isDatabaseBusy);
  assert.throws(() => placements.createAgent(), isDatabaseBusy);
  // A borrowed store whose connection is outside any transaction still acquires S and reports busy while S is held.
  const borrowedOutsideTx = new RunStore(root, { busyTimeoutMs: 1_000 }, false, other.connection);
  after(() => borrowedOutsideTx.close());
  assert.throws(() => borrowedOutsideTx.write(() => {}), isDatabaseBusy);

  // retryBusy retries after the initial `busy` error and succeeds as soon as S is released.
  let attempts = 0;
  const retried = retryBusy(() => {
    attempts++;
    if (attempts === 1) setTimeout(() => release(), 10);
    return runs.write(() => {
      assert.equal(runs.connection, writer);
      return 'recovered';
    });
  });
  assert.equal(await retried, 'recovered');
  assert.ok(attempts >= 2, `expected retryBusy to retry after busy conflict, got ${attempts} attempt(s)`);
  await pending;
  // Once S is free, a borrowed store starting its own write transaction also routes through S without advancing S's mark.
  borrowedOutsideTx.write(() => {
    const active = currentControlConnection(root);
    assert.equal(active, writer);
    active!.prepare("UPDATE tasks SET title='Borrowed outside tx' WHERE external_id='P1'").run();
  });
  assert.deepEqual(controlWriteMark(root), markStart);
});

test('recordSequence returns 0 without throwing when sqlite_sequence is missing, non-numeric, negative, or unsafe', () => {
  const mem = new DatabaseSync(':memory:');
  try {
    assert.equal(recordSequence(mem), 0, 'table without sqlite_sequence returns 0');
    mem.exec('CREATE TABLE record_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT)');
    assert.equal(recordSequence(mem), 0, 'empty sqlite_sequence returns 0');
    mem.exec("INSERT INTO record_changes(tbl) VALUES ('tasks')");
    assert.equal(recordSequence(mem), 1);
    mem.exec("UPDATE sqlite_sequence SET seq = 'not-a-number' WHERE name = 'record_changes'");
    assert.equal(recordSequence(mem), 0, 'text seq returns 0');
    mem.exec("UPDATE sqlite_sequence SET seq = -5 WHERE name = 'record_changes'");
    assert.equal(recordSequence(mem), 0, 'negative seq returns 0');
    mem.exec("UPDATE sqlite_sequence SET seq = 9223372036854775807 WHERE name = 'record_changes'");
    assert.equal(recordSequence(mem), 0, 'above MAX_SAFE_INTEGER returns 0');
  } finally {
    mem.close();
  }
});

test('transaction keeps its selected connection for reads and writes across borrowed outside-tx and nested reader cases', t => {
  const { root, after } = changeFixture(t);
  after(openServerWriter(root));
  const writer = serverWriter(root)!;
  const store = new ControlStore(root); after(() => store.close());
  const runs = new RunStore(root, { busyTimeoutMs: 1_000 }); after(() => runs.close());
  const extra = new ControlStore(root); after(() => extra.close());
  const reader = new ControlStore(root, { busyTimeoutMs: 1_000 }, true); after(() => reader.close());

  const reqs = store.read(db =>
    db.prepare("SELECT id, task_id FROM requests WHERE task_id IS NOT NULL ORDER BY id LIMIT 2").all() as { id: string; task_id: string }[],
  );
  assert.equal(reqs.length, 2, 'fixture must contain at least two task requests');
  const [req1, req2] = reqs as [{ id: string; task_id: string }, { id: string; task_id: string }];
  const originalTitle = String(store.read(db =>
    db.prepare('SELECT title FROM tasks WHERE external_id=?').get(req1.task_id)!.title));
  store.write(db => {
    db.prepare("UPDATE requests SET delivery_state='queued' WHERE id IN (?, ?)").run(req1.id, req2.id);
  });

  // Case 1: Borrowed RunStore whose connection is outside any transaction updates a request, reads it back,
  // writes through `store.connection`, rolls back on error, and then commits on retry.
  const borrowed = new RunStore(root, { busyTimeoutMs: 1_000 }, false, extra.connection);
  after(() => borrowed.close());
  assert.throws(() => borrowed.write(tx => {
    tx.updateRequest(req1.id, 'aborted');
    assert.equal(tx.getRequest(req1.id)?.deliveryState, 'aborted',
      'borrowed outside-tx RunStore must read its own uncommitted update on the selected writer');
    assert.equal(borrowed.connection, writer);
    borrowed.connection.prepare('UPDATE tasks SET title=? WHERE external_id=?').run('Rolled back title', req1.task_id);
    throw new Error('force-rollback-1');
  }), /force-rollback-1/);
  assert.equal(runs.getRequest(req1.id)?.deliveryState, 'queued', 'rolled-back update must leave queued');
  assert.equal(store.read(db => db.prepare('SELECT title FROM tasks WHERE external_id=?').get(req1.task_id)!.title), originalTitle);

  borrowed.write(tx => {
    tx.updateRequest(req1.id, 'aborted');
    assert.equal(tx.getRequest(req1.id)?.deliveryState, 'aborted');
    borrowed.connection.prepare('UPDATE tasks SET title=? WHERE external_id=?').run('Committed borrowed title', req1.task_id);
  });
  assert.equal(runs.getRequest(req1.id)?.deliveryState, 'aborted');
  assert.equal(store.read(db => db.prepare('SELECT title FROM tasks WHERE external_id=?').get(req1.task_id)!.title), 'Committed borrowed title');

  // Case 2: Ordinary RunStore updates a request, then reads it back while another store holds a read transaction,
  // rolls back cleanly on error, and commits on retry.
  assert.throws(() => runs.write(tx => {
    tx.updateRequest(req2.id, 'aborted');
    reader.read(() => {
      assert.equal(tx.getRequest(req2.id)?.deliveryState, 'aborted',
        'original RunStore transaction must stay bound to its writer during a nested read on another store');
      assert.equal(runs.connection, writer);
    });
    throw new Error('force-rollback-2');
  }), /force-rollback-2/);
  assert.equal(runs.getRequest(req2.id)?.deliveryState, 'queued', 'rolled-back update must leave queued');

  runs.write(tx => {
    tx.updateRequest(req2.id, 'aborted');
    reader.read(() => {
      assert.equal(tx.getRequest(req2.id)?.deliveryState, 'aborted');
      assert.equal(runs.connection, writer);
    });
  });
  assert.equal(runs.getRequest(req2.id)?.deliveryState, 'aborted');
});

test('borrowed control connections stay inside open transactions and do not leak to ChangeLog subscribers or post-transaction timers', async t => {
  const { root, after } = changeFixture(t);
  const log = new ChangeLog();
  const store = new ControlStore(root); after(() => store.close());
  const scheduleRead = () => new Promise<{ seen: unknown; error: unknown }>(resolve => {
    setTimeout(async () => {
      const seen = currentControlConnection(root);
      const reader = new ControlStore(root, { busyTimeoutMs: 1_000 }, true);
      try {
        await reader.readAsync(async () => { reader.connection.prepare('SELECT 1').get(); });
        resolve({ seen, error: null });
      } catch (error) {
        resolve({ seen, error });
      } finally {
        reader.close();
      }
    }, 0);
  });

  let listenerSeen: unknown = 'not-called';
  let listenerDeferred: ReturnType<typeof scheduleRead> | undefined;
  const unsubscribe = log.subscribe(() => {
    listenerSeen = currentControlConnection(root);
    listenerDeferred = scheduleRead();
  });
  after(unsubscribe);

  let postCommit!: ReturnType<typeof scheduleRead>;
  await store.writeOperationAsync({ opId: 'conn-scope-commit', operation: 'test', fingerprint: 'commit' }, async () => {
    assert.ok(currentControlConnection(root), 'the open write transaction borrows its connection');
    log.append([{ kind: 'person', id: 'snippets' }]);
    postCommit = scheduleRead();
    return { status: 200, body: 'ok' };
  });

  let postRollback!: ReturnType<typeof scheduleRead>;
  await assert.rejects(store.writeOperationAsync({ opId: 'conn-scope-rollback', operation: 'test', fingerprint: 'rollback' }, async () => {
    assert.ok(currentControlConnection(root));
    postRollback = scheduleRead();
    throw new Error('force-rollback');
  }), /force-rollback/);

  const [fromListener, afterCommit, afterRollback] = await Promise.all([listenerDeferred, postCommit, postRollback]);
  assert.equal(listenerSeen, undefined, 'a ChangeLog listener notified during an open write must not see the borrowed connection');
  assert.deepEqual(fromListener, { seen: undefined, error: null });
  assert.deepEqual(afterCommit, { seen: undefined, error: null });
  assert.deepEqual(afterRollback, { seen: undefined, error: null });
});

test('a serving process lends a closed connection again, never one still reading or one on a replaced file, and closes all on stop', t => {
  const { root, after } = changeFixture(t), stop = openServerWriter(root);
  after(stop);
  const open = (readOnly = true) => openControlDatabase(root, { busyTimeoutMs: 1000 }, readOnly);
  const title = (db: DatabaseSync) => db.prepare("SELECT title FROM tasks WHERE external_id='P1'").get()!.title;
  const first = open(); first.close();
  const again = open();
  assert.equal(again, first);
  again.prepare('SELECT external_id FROM tasks').iterate().next();
  again.close();
  assert.equal(again.isOpen, false, 'an unfinished cursor keeps a read point');
  const inside = open(); inside.exec('BEGIN'); inside.close();
  assert.equal(inside.isOpen, false, 'so does a transaction');

  const kept = open(); kept.close();
  const file = controlDatabasePath(root), copy = `${file}.copy`;
  const source = new DatabaseSync(file);
  source.prepare('VACUUM INTO ?').run(copy);
  source.close();
  const restored = new DatabaseSync(copy);
  restored.exec("UPDATE tasks SET title='Restored' WHERE external_id='P1'");
  restored.close();
  for (const suffix of ['-wal', '-shm']) rmSync(file + suffix, { force: true });
  renameSync(copy, file);
  const current = open();
  assert.equal(title(current), 'Restored');
  assert.equal(kept.isOpen, false);

  const lent = open(false), idle = open(false); idle.close();
  stop();
  assert.equal(current.isOpen, true, 'a borrower keeps its connection until it closes it');
  current.close(); lent.close();
  assert.deepEqual([current.isOpen, lent.isOpen, idle.isOpen], [false, false, false]);
  const release = holdControlWriter(root);
  try { assertControlQuiescent(root); } finally { release(); }
});
