/** What happened to an agent's conversation: each compaction its agent said, and each new conversation. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { setup } from './runs-runtime.fixture.ts';

test('a Task view counts the compaction an agent made on its own and a later new conversation, and the turn\'s work tells them', async t => {
  const h = await setup(t);
  const compacting = h.create('claude', { compact: { before: 610_000, after: 140_000 } });
  await h.tick();
  await h.waitState(compacting, 'succeeded');
  const kept = h.store.get(compacting.id)!.compactions;
  assert.deepEqual(kept?.map(({ beforeTokens, afterTokens, trigger }) => ({ beforeTokens, afterTokens, trigger })),
    [{ beforeTokens: 610_000, afterTokens: 140_000, trigger: 'agent' }], 'its agent compacted it on its own');
  // The same agent's next Run that resumes nothing starts its conversation anew.
  const anew = h.create('claude');
  await h.tick();
  await h.waitState(anew, 'succeeded');
  const app = await startServer(h.root, 0);
  try {
    const history = await (await fetch(new URL(`/api/task/history?mode=latest&task=${h.taskId}`, app.url))).json();
    const keys = [...new Set(history.events.map((event: { turn: { key: string } }) => event.turn.key))].join();
    const { turns } = await (await fetch(new URL(`/api/task/turns?task=${h.taskId}&turns=${keys}`, app.url))).json();
    const told = Object.values(turns as Record<string, { notes: { kind: string; change?: { change: string; beforeTokens?: number } }[] }>).flatMap(work => work.notes)
      .flatMap(note => note.kind === 'conversation' ? [[note.change!.change, note.change!.beforeTokens ?? null]] : []);
    assert.deepEqual(told.sort(), [['compacted', 610_000], ['new', null]], 'the first conversation is not a new one');
    // The task view counts and totals the same changes, for the context meter's list.
    const view = await (await fetch(new URL(`/api/task/view?task=${h.taskId}`, app.url))).json();
    assert.deepEqual({ ...view.conversations, changes: view.conversations.changes.map((change: { change: string }) => change.change) },
      { anew: 1, compacted: 1, cutTokens: 470_000, changes: ['compacted', 'new'] });
  } finally { await app.close(); }
});

test('a new conversation is a later Run that resumes nothing, never the next AI taking over a failed Run', async () => {
  const { newConversationStarts } = await import('@alpacawork/contract/run');
  const run = (id: string, placementId: string, at: string, more: object = {}) =>
    ({ id, placementId, resumes: null, state: 'succeeded' as const, startedAt: at, ...more });
  const starts = newConversationStarts([
    run('R1', 'a', '2026-11-26T00:00:00Z'),
    run('R2', 'a', '2026-11-26T00:01:00Z', { resumes: 'R1' }),
    run('R3', 'a', '2026-11-26T00:02:00Z', { state: 'failed', supersededBy: 'R4' }),
    run('R4', 'a', '2026-11-26T00:03:00Z'),
    run('R5', 'a', '2026-11-26T00:04:00Z'),
    run('R6', 'b', '2026-11-26T00:05:00Z'),
    run('R7', 'a', '2026-11-26T00:06:00Z', { state: 'joined' }),
  ]);
  assert.deepEqual(starts.map(each => each.id), ['R3', 'R5']);
});

test('a Run keeps a compaction against the window in use at the time', async t => {
  const h = await setup(t);
  const run = h.create('codex', { contexts: [
    { usedTokens: 247_840, windowTokens: 258_400, compacted: false },
    { usedTokens: 38_052, windowTokens: 258_400, compacted: true },
    { usedTokens: 32_760, windowTokens: 475_000, compacted: false },
  ] });
  await h.tick();
  await h.waitState(run, 'succeeded');
  assert.deepEqual(h.store.get(run.id)?.compactions?.map(({ beforeTokens, afterTokens, windowTokens }) =>
    ({ beforeTokens, afterTokens, windowTokens })), [{ beforeTokens: 247_840, afterTokens: 38_052, windowTokens: 258_400 }]);
});
