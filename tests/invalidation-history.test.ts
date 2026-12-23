import { test } from 'node:test';
import assert from 'node:assert/strict';
import { invalidationHistory } from './invalidation-history.fixture.ts';
import { handlingFixture } from './return-handling.fixture.ts';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { taskHistoryWindowSchema } from '@alpacawork/contract/control';
import { isRunInTrouble } from '@alpacawork/contract/run';

test('real ancestor invalidation reaches history HTTP with stable Run/Request identity and parent visibility', async t => {
  const h = await invalidationHistory(t), { f, x, y, child, requestId } = h;
  const app = await startServer(f.root, 0);
  const history = async (task: string) => {
    const response = await fetch(new URL(`/api/task/history?task=${task}&mode=latest`, app.url));
    assert.equal(response.status, 200); return taskHistoryWindowSchema.parse(await response.json());
  };
  try {
    const all = await history(y.id), end = all.events.find(e => e.id === child.runId);
    const { turn: _turn, ...row } = end!;
    assert.deepEqual(row, { id: child.runId, kind: 'run_end', taskId: y.id, fromChild: false,
      at: f.run(child).ended_at, state: null, by: null, title: 'scope_invalidated', summary: '',
      // The Run that ended writes its row, by what it ran with (the fake agent records no model).
      author: { kind: 'owner', profileKey: 'fake', modelId: null, effort: null } });
    assert.equal(all.events.filter(e => e.id === child.runId).length, 1);
    assert.equal(all.events.find(e => e.id === requestId)!.kind, 'request');
    assert.equal(all.events.find(e => e.id === requestId)!.summary, 'Do the work');
    assert.equal(isRunInTrouble(f.run(child).state), false);
    assert.equal((await f.get(y.id)).meta.baseState, 'todo');
    const parent = await history(x.id);
    const { turn: _parentTurn, ...seen } = parent.events.find(e => e.id === child.runId)!;
    assert.deepEqual(seen, { ...row, fromChild: true });
    assert.deepEqual((await history(y.id)).events, all.events, 'same read and demand do not duplicate terminal facts');
  } finally { await app.close(); }
});

test('normal worker stays quiet while failed and needs_review retain their existing error history', async t => {
  const h = await handlingFixture(t), owner = await h.human(); await h.start(owner.runId);
  const success = await h.delegate(owner.runId); await h.start(success.runId); h.end(success.runId);
  const failed = await h.delegate(owner.runId, h.worker, 'adopted'); await h.start(failed.runId); h.end(failed.runId, 'failed');
  const pending = await h.delegate(owner.runId, h.worker, 'adopted'); await h.start(pending.runId);
  h.store.write(tx => tx.update({ ...tx.get(pending.runId)!, state: 'needs_review', reason: 'manager_lost' }));
  const app = await startServer(h.root, 0);
  try {
    const response = await fetch(new URL(`/api/task/history?task=${h.task.id}&mode=latest`, app.url));
    const events = taskHistoryWindowSchema.parse(await response.json()).events;
    assert.ok(!events.some(e => e.id === success.runId));
    assert.equal(events.find(e => e.id === failed.runId)!.kind, 'error');
    assert.equal(events.find(e => e.id === failed.runId)!.title, 'output');
    assert.equal(events.find(e => e.id === pending.runId)!.kind, 'error');
    assert.equal(events.find(e => e.id === pending.runId)!.title, 'manager_lost');
    assert.equal(events.filter(e => e.kind === 'run_end').length, 0);
  } finally { await app.close(); }
});
