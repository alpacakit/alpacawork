import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { alive, cli, cliEntry, http, setup, until } from './harness.ts';
import { connectionPath, readConnection } from '@alpacawork/contract/connection';
import { DEFAULT_SERVER_PORT } from '@alpacawork/contract/default-server';

test('a spawned agent CLI uses the origin actually listening on a nondefault port', async t => {
  const h = await setup(t);
  const app = await h.server();
  assert.notEqual(new URL(app.url).port, String(DEFAULT_SERVER_PORT));
  assert.equal(readConnection(connectionPath(h.root)).url.origin, new URL(app.url).origin);
  const run = h.seed({}, 'queued', { cliTaskGet: h.task!.id, cliPath: cliEntry });
  const prior = process.env.ALPACAWORK_SERVER;
  process.env.ALPACAWORK_SERVER = 'http://127.0.0.1:1';
  try { await h.tick(); }
  finally { if (prior === undefined) delete process.env.ALPACAWORK_SERVER;
    else process.env.ALPACAWORK_SERVER = prior; }
  await h.waitState(run.id, 'succeeded');
  const output = JSON.parse(h.getStore().getText(run.id)!.result!);
  assert.equal(output.code, 0, JSON.stringify(output));
  assert.equal(output.server, new URL(app.url).origin);
  assert.equal(JSON.parse(output.body).task.id, h.task!.id);
});

test('CLI stop receipt failure leaves a lost agent alive and same op-id can be reconciled', async t => {
  const h = await setup(t);
  const app = await h.server();
  const run = h.seed({}, 'queued', { group: true, stubborn: true });
  await h.tick();
  const running = await h.ready(run.id);
  assert.ok(running.pids.manager && running.pids.agent);
  process.kill(running.pids.manager, 'SIGKILL');
  await until(() => !alive(running.pids.manager!), 'manager exits');
  await h.tick();
  assert.equal(h.getStore().get(run.id)?.state, 'needs_review');
  const opId = randomUUID();
  h.sql(db => db.exec("CREATE TRIGGER fail_stop_receipt BEFORE INSERT ON cli_operations BEGIN SELECT RAISE(ABORT, 'receipt failure'); END"));
  try {
    const failed = await cli(h.root, 'run stop', { run: run.id, 'op-id': opId });
    assert.notEqual(failed.code, 0);
    assert.equal(h.getStore().get(run.id)?.stop_requested, false);
    assert.equal(alive(running.pids.agent!, true), true);
    assert.equal((await http(app.url, `commands/operation/get?opId=${opId}`)).body.state, 'not_found');
  } finally { h.sql(db => db.exec('DROP TRIGGER fail_stop_receipt')); }
  const stopped = await cli(h.root, 'run stop', { run: run.id, 'op-id': opId });
  assert.equal(stopped.code, 0, stopped.stderr);
  const receipt = await http(app.url, `commands/operation/get?opId=${opId}`);
  assert.equal(receipt.body.state, 'committed');
  assert.deepEqual(receipt.body.body, stopped.body);
  await h.waitState(run.id, 'cancelled');
  assert.equal(alive(running.pids.agent!, true), false);
  const replayed = await cli(h.root, 'run stop', { run: run.id, 'op-id': opId });
  assert.deepEqual(replayed.body, stopped.body);
});
