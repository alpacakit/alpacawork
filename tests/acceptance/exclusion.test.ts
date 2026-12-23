/** Current Request boundary refuses a stale draft without recording a Run. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setup } from './harness.ts';

test('C: stale Request facts reject without reserving another Run', async t => {
  const h = await setup(t);
  assert.ok(h.task && h.placement);
  const observed = await h.currentTask();
  const common = { taskId: observed.id, expectedPlacementRevision: h.placement.revision };
  const first = await h.request({ ...common, expectedTaskHash: observed.hash,
    mode: 'new', body: 'First', requestId: randomUUID() });
  const current = await h.currentTask();
  assert.notEqual(current.hash, observed.hash);
  for (const [facts, reason] of [
    [{ expectedTaskHash: observed.hash, expectedHeadRunId: first.runId }, 'task_or_placement_changed'],
    [{ expectedTaskHash: current.hash, expectedHeadRunId: null }, 'conversation_head_changed'],
  ] as const) {
    await assert.rejects(h.request({ ...common, ...facts, mode: 'continue',
      body: 'Stale draft', requestId: randomUUID() }), {
      code: 'conflict', reason: { kind: reason },
      detail: { currentTaskHash: current.hash, currentPlacementRevision: h.placement.revision,
        currentHeadRunId: first.runId, preserveDraft: true },
    });
    assert.equal(h.records().length, 1);
    assert.equal(h.getStore().readRequests().length, 1);
    assert.equal((await h.currentTask()).hash, current.hash);
  }
  h.integrity();
});
