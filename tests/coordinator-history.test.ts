import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { stringify } from 'yaml';
import { RunStore } from '@alpacawork/runs';
import { coordinatorMessageDigest, coordinatorMessageResponseSchema, coordinatorMessageStatusSchema,
  coordinatorSnapshotSchema, coordinatorTurnsPageSchema } from '@alpacawork/contract/coordinator';
import { CoordinatorConversation } from '@alpacawork/backend/test-dist/coordinator/conversation.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { createOriginal, copyWorkspace, profiles, removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';

test('coordinator HTTP bounds a thousand turns and acknowledges an answer pushed out of the window', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'coordinator-history-'));
  const original = createOriginal({ ...profiles.small, seed: 'coordinator-history-api' }, join(sandbox, 'cache'));
  const copy = copyWorkspace(original.root, join(sandbox, 'workspace'));
  const root = copy.root;
  try {
    writeFileSync(join(root, 'config.yaml'), stringify({
      agents: { synthetic: { ...fixtureAgentSetting('claude'), params: {}, command: '/usr/bin/false' } },
    }));
    const owner = new CoordinatorConversation(root), conversationId = owner.read().id;
    await owner.seedSeen();
    const ids = Array.from({ length: 1000 }, () => crypto.randomUUID());
    const originalMessage = { conversationId, id: ids[0]!, text: 'Seed synthetic turn', attachments: [] };
    owner.ask(originalMessage);
    const store = new RunStore(root, { busyTimeoutMs: 1000 });
    try {
      const { agent, launch, cwd, message } = store.coordinatorHead(conversationId)!;
      const at = '2026-11-01T00:00:00.000Z';
      const endedAt = '2026-11-01T00:00:01.000Z';
      store.write(tx => {
        for (const [index, id] of ids.entries()) {
          if (index > 0) tx.insertConversationRequest({
            id, conversationId, headRunId: null, mode: 'new', body: `Synthetic turn ${index}`,
            submittedAt: at, deliveryState: 'queued',
          });
          const run = index === 0 ? tx.coordinatorHead(conversationId)! : tx.createCoordinatorRun({
            conversationId, requestId: id, agent, launch, cwd, message, resumes: null, session: null,
          }, 'Synthetic turn');
          tx.update({ ...run, state: 'running', started_at: at });
          tx.finish({ ...run, state: 'succeeded', started_at: at, ended_at: endedAt },
            { state: 'present', text: `Synthetic answer ${index}` });
        }
      });
    } finally { store.close(); }
    const withdrawn = crypto.randomUUID();
    owner.withdraw(conversationId, withdrawn);
    const server = await startServer(root, 0);
    try {
      const get = async (path: string) => {
        const response = await fetch(new URL(path, server.url));
        assert.equal(response.status, 200, await response.clone().text());
        return response.json();
      };
      const first = coordinatorSnapshotSchema.parse(await get('/api/coordinator')).conversation;
      assert.deepEqual(first.turns.map(turn => turn.id), ids.slice(-20));
      assert.deepEqual(first.earlier, { count: 980, before: ids[980] });
      const page = async (query: string) => coordinatorTurnsPageSchema.parse(await get(`/api/coordinator/turns?conversationId=${conversationId}&${query}`));
      const older = await page(`before=${first.earlier!.before}`);
      assert.deepEqual(older.turns.map(turn => turn.id), ids.slice(930, 980));
      assert.ok(older.turns.every(turn => turn.seen));
      const boundary = await page(`around=${ids[980]}`);
      assert.equal(boundary.turns.at(-2)?.seen, true);
      assert.equal(boundary.turns.at(-1)?.seen, false, 'the recent reply remains unread');
      const previous = await page(`before=${older.more}`);
      assert.deepEqual(previous.turns.map(turn => turn.id), ids.slice(880, 930));
      const around = await page(`around=${ids[3]}`);
      assert.deepEqual(around.turns.map(turn => turn.id), ids.slice(0, 4));
      assert.equal(around.more, null);
      const status = async (id: string) => coordinatorMessageStatusSchema.parse(await get(`/api/coordinator/messages/${id}/status`));
      assert.deepEqual(await status(withdrawn), { id: withdrawn, status: 'withdrawn' });
      const missing = crypto.randomUUID();
      assert.deepEqual(await status(missing), { id: missing, status: 'missing' });
      const receipt = await status(originalMessage.id);
      assert.deepEqual(receipt, { id: originalMessage.id, status: 'succeeded', inputDigest: coordinatorMessageDigest(originalMessage) });

      const post = (path: string, input: unknown) => fetch(new URL(path, server.url), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      });
      const replay = await post('/api/coordinator/messages', originalMessage);
      assert.equal(replay.status, 200);
      const replayed = coordinatorMessageResponseSchema.parse(await replay.json());
      assert.deepEqual(replayed.message, receipt);
      assert.ok(!replayed.conversation.turns.some(turn => turn.id === originalMessage.id));
      assert.equal((await post('/api/coordinator/messages', { ...originalMessage, text: 'Other words' })).status, 409);
      const sendRead = (seen: string[]) => post('/api/coordinator/read', { conversationId, seen });
      const confirmed = await sendRead([ids[0]!, ids.at(-1)!]);
      assert.equal(confirmed.status, 200);
      assert.deepEqual(new Set((await confirmed.json()).seen), new Set([ids[0], ids.at(-1)]));
      const changed = coordinatorSnapshotSchema.parse(await get('/api/coordinator')).conversation;
      assert.equal(changed.turns.at(-1)!.seen, true);
      assert.equal((await page(`around=${ids[0]}`)).turns[0]!.seen, true);
      assert.equal((await sendRead([withdrawn])).status, 400);
    } finally { await server.close(); }
  } finally {
    removeWorkspace(root);
    removeWorkspace(original.root);
    rmSync(sandbox, { recursive: true, force: true });
  }
});
