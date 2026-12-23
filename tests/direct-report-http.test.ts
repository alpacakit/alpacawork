import { commandBody } from './helpers/command-fetch.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setupReview } from './review.fixture.ts';
import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { Agent, request } from 'node:http';
import type { Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

test('an idle proxy connection still carries human review reports after the backend default keep-alive expiry', { timeout: 20_000 }, async t => {
  const h = await setupReview(t, { userRequested: true }), server = await h.start();
  const other = (await h.commands.create({ parentId: h.project, userRequested: true,
    tasks: [{ title: 'Stop this task' }] })).tasks[0]!;
  // A reverse proxy can retain an idle connection beyond Node's advertised timeout. Do not let the
  // Node test client's own Keep-Alive hint handling close it first and hide the server's expiry.
  class ProxyPool extends Agent {
    override keepSocketAlive(socket: Socket) {
      socket.setKeepAlive(true, 1000); socket.setTimeout(90_000); socket.unref(); return true;
    }
  }
  const agent = new ProxyPool({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  const send = (input?: Record<string, unknown>) => new Promise<{ status: number; body: any; socket: Socket; reused: boolean }>((resolve, reject) => {
    const req = request(new URL(input ? (input.decision ? '/api/commands/task/decide' : '/api/commands/task/report') : '/api/runtime/readiness', server.url), {
      agent, method: input ? 'POST' : 'GET', signal: AbortSignal.timeout(10_000),
      headers: input ? { 'Content-Type': 'application/json', 'X-Alpacawork-Op-Id': String(input.opId) } : {},
    }, res => {
      const socket = req.socket!, chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
      res.on('end', () => {
        try { resolve({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()), socket, reused: req.reusedSocket }); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject); req.end(input ? JSON.stringify(commandBody(input)) : undefined);
  });
  const warm = await send(); assert.equal(warm.status, 200);
  // Node 24's default is 5 seconds plus its 1 second buffer. Waiting past it makes the old
  // server's failure deterministic; the real expiry/reuse race also loses POSTs with ECONNRESET.
  await delay(6500);
  assert.equal(warm.socket.destroyed, false, 'The backend must leave an idle proxy connection available for its next report');
  for (const state of ['held', 'waiting', 'done', 'stopped']) {
    const task = await new ControlTaskStore(h.root).get(state === 'stopped' ? other.id : h.task.id);
    const input = { task: task.id, expectedTaskHash: task.hash, opId: randomUUID(),
      ...state === 'done' ? { decision: 'adopted', result: h.reviewRun, expectedPlacementRevision: h.expectedPlacementRevision } : { state } };
    const result = await send(input);
    assert.equal(result.status, 200, JSON.stringify(result.body)); assert.equal(result.body.task.state, state);
    assert.equal(result.reused, true); assert.equal(result.socket, warm.socket);
    assert.equal((await new ControlTaskStore(h.root).get(task.id)).meta.state, state);
  }
});
