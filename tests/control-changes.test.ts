import { test } from 'node:test';
import { changeFixture } from './helpers/change-fixture.ts';
import assert from 'node:assert/strict';
import { ChangeLog, ControlStore, keepControlChanges, recordSequence, touch, type ChangeSeq } from '@alpacawork/db';
import { PlacementStore } from '@alpacawork/backend/test-dist/control/placements.js';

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
  const beforeSeq = recordSequence(store.connection);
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
  const afterSeq = recordSequence(store.connection);
  assert.deepEqual(notices, [1], 'the notice is synchronous with successful outer commit');
  assert.deepEqual(log.read('projection'), { kind: 'changes', through: 1, batches: [{ seq: 1, keys: [
    { kind: 'task', id: 'P1' }, { kind: 'config', id: root },
  ], records: [beforeSeq, afterSeq] }] });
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
  assert.deepEqual(log.read('projection'), { kind: 'changes', through: later, batches: [{ seq: later, keys: [{ kind: 'task', id: 'T2' }], records: null }] },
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
    batches: [{ seq: three, keys: [{ kind: 'task', id: 'T3' }], records: null }] });
  log.acknowledge('routing', two);
  log.acknowledge('projection', three);
  assert.equal(log.read('routing').kind, 'changes');
  assert.throws(() => log.acknowledge('projection', one), /backwards/);
  log.acknowledge('routing', three);
  assert.deepEqual(log.read('routing'), { kind: 'changes', through: three, batches: [] });
  projection(); routing();
});

test('controlTransaction declares the exact record_changes range across nested savepoints, rollbacks, async writes, and non-ledger writes', async t => {
  const { root, after } = changeFixture(t), journal = keepControlChanges(root), log = journal.log;
  after(journal.close);
  const stop = log.register('projection', 0 as ChangeSeq); after(stop);
  const store = new ControlStore(root); after(() => store.close());
  const seqsIn = (afterSeq: number, throughSeq: number) =>
    store.connection.prepare('SELECT seq FROM record_changes WHERE seq > ? AND seq <= ? ORDER BY seq').all(afterSeq, throughSeq).map(r => Number(r.seq));

  // 1. Single write with key.
  const start1 = recordSequence(store.connection);
  store.write(db => {
    db.prepare("UPDATE tasks SET title='Range one' WHERE external_id='P1'").run();
    touch(db, { kind: 'task', id: 'P1' });
  });
  const read1 = log.read('projection');
  assert.equal(read1.kind, 'changes');
  if (read1.kind === 'changes') {
    assert.equal(read1.batches.length, 1);
    const range = read1.batches[0]!.records;
    assert.ok(range);
    assert.equal(range[0], start1);
    assert.equal(range[1], recordSequence(store.connection));
    assert.deepEqual(seqsIn(range[0], range[1]), [range[1]]);
    log.acknowledge('projection', read1.through);
  }

  // 2. Nested committed savepoint + nested rolled-back savepoint share one outer range matching committed rows.
  const start2 = recordSequence(store.connection);
  store.write(db => {
    db.prepare("UPDATE tasks SET title='Outer write' WHERE external_id='P1'").run();
    touch(db, { kind: 'task', id: 'P1' });
    const nested = new ControlStore(root);
    try {
      nested.write(inner => {
        inner.prepare("UPDATE tasks SET title='Nested committed' WHERE external_id='T2'").run();
        touch(inner, { kind: 'task', id: 'T2' });
      });
      assert.throws(() => nested.write(inner => {
        inner.prepare("UPDATE tasks SET title='Nested rolled back' WHERE external_id='T2'").run();
        throw new Error('abort nested');
      }), /abort nested/);
    } finally { nested.close(); }
  });
  const read2 = log.read('projection');
  assert.equal(read2.kind, 'changes');
  if (read2.kind === 'changes') {
    assert.equal(read2.batches.length, 1);
    const range = read2.batches[0]!.records;
    assert.ok(range);
    assert.equal(range[0], start2);
    assert.equal(range[1], recordSequence(store.connection));
    const rows = store.connection.prepare('SELECT seq, tbl, new_pk FROM record_changes WHERE seq > ? ORDER BY seq').all(start2);
    assert.equal(rows.length, 2);
    assert.deepEqual(seqsIn(range[0], range[1]), rows.map(r => Number(r.seq)));
    log.acknowledge('projection', read2.through);
  }

  // 3. Outer rollback publishes no batch and leaves recordSequence unchanged.
  const start3 = recordSequence(store.connection);
  const seqBeforeRollback = log.latest;
  assert.throws(() => store.write(db => {
    db.prepare("UPDATE tasks SET title='Rolled back outer' WHERE external_id='P1'").run();
    touch(db, { kind: 'task', id: 'P1' });
    throw new Error('abort outer');
  }), /abort outer/);
  assert.equal(log.latest, seqBeforeRollback);
  assert.equal(recordSequence(store.connection), start3);

  // 4. Asynchronous writeOperationAsync declares one range covering writes before and after await.
  const start4 = recordSequence(store.connection);
  await store.writeOperationAsync({ opId: 'range-async', operation: 'test', fingerprint: 'range' }, async () => {
    store.connection.prepare("UPDATE tasks SET title='Async before' WHERE external_id='P1'").run();
    touch(store.connection, { kind: 'task', id: 'P1' });
    await Promise.resolve();
    store.connection.prepare("UPDATE tasks SET title='Async after' WHERE external_id='T2'").run();
    touch(store.connection, { kind: 'task', id: 'T2' });
    return { status: 200, body: 'ok' };
  });
  const read4 = log.read('projection');
  assert.equal(read4.kind, 'changes');
  if (read4.kind === 'changes') {
    assert.equal(read4.batches.length, 1);
    const range = read4.batches[0]!.records;
    assert.ok(range);
    assert.equal(range[0], start4);
    assert.equal(range[1], recordSequence(store.connection));
    assert.equal(seqsIn(range[0], range[1]).length, 2);
    log.acknowledge('projection', read4.through);
  }

  // 5. Ledger write with zero touch() keys still publishes a batch carrying its declared range (P7).
  const start5 = recordSequence(store.connection);
  store.write(db => {
    db.prepare("UPDATE tasks SET title='Forgot touch' WHERE external_id='P1'").run();
  });
  const read5 = log.read('projection');
  assert.equal(read5.kind, 'changes');
  if (read5.kind === 'changes') {
    assert.equal(read5.batches.length, 1);
    assert.deepEqual(read5.batches[0]!.keys, []);
    assert.deepEqual(read5.batches[0]!.records, [start5, recordSequence(store.connection)]);
    log.acknowledge('projection', read5.through);
  }

  // 6. Non-ledger write without touch publishes no batch; with touch publishes records: null.
  const seqBeforeNonLedger = log.latest;
  store.write(db => {
    db.prepare("INSERT INTO agents(id,created_at) VALUES ('range-agent','2026-11-16T00:00:00.000Z')").run();
  });
  assert.equal(log.latest, seqBeforeNonLedger);
  store.write(db => {
    db.prepare("DELETE FROM agents WHERE id='range-agent'").run();
    touch(db, { kind: 'config', id: 'agents' });
  });
  const read6 = log.read('projection');
  assert.equal(read6.kind, 'changes');
  if (read6.kind === 'changes') {
    assert.equal(read6.batches.length, 1);
    assert.equal(read6.batches[0]!.records, null);
    log.acknowledge('projection', read6.through);
  }
});
