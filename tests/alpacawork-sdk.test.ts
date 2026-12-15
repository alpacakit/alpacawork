import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { automationProgramViewResultSchema } from '@alpacawork/contract/automation-program';
import { automationHookResultSchema, automationSignalResultSchema } from '@alpacawork/contract/automation';
import { AUTOMATION_HOOK_STATUS } from '@alpacawork/contract/automation-hook';
import { createBundleAutomation, prepareAutomationVersion, updateBundleReview }
  from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { ControlStore } from '@alpacawork/db';
import { AlpacaworkApiError, AlpacaworkClient, AlpacaworkConnectionError, AlpacaworkUnconfirmedWriteError, sendHook }
  from '../packages/alpacawork-sdk/src/index.ts';
import { transportTiming } from '../packages/alpacawork-sdk/src/transport.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { taskFlow } from './task-flow.fixture.ts';

// Retry waits only slow the suite down; the retry count and request bytes stay the same.
transportTiming.retryDelaysMs = [0, 0];

const human = { kind: 'human' } as const;
const root = process.cwd();

function draftAt(rootPath: string, project: string, name: string, source: string) {
  const files = [{ path: 'main.ts', source }];
  const store = new ControlStore(rootPath);
  try {
    return store.write(db => {
      const at = new Date().toISOString();
      const { automation } = createBundleAutomation(db, project, name, prepareAutomationVersion(rootPath, files), human, at);
      updateBundleReview(db, automation, automation.latest,
        { state: 'ok', findings: [], summary: '', reasonKind: null, model: null, at, acknowledged: null });
      return automation;
    });
  } finally { store.close(); }
}

async function realServer(t: TestContext) {
  const cleanups: (() => void)[] = [];
  const f = await taskFlow({ after: clean => { cleanups.push(clean); } });
  // Materialized automation bundles are read-only while they run; restore the directory mode before cleanup.
  t.after(() => {
    for (const entry of readdirSync(f.root, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) { try { chmodSync(join(entry.parentPath, entry.name), 0o700); } catch { /* removed already */ } }
    }
    for (const clean of cleanups.reverse()) clean();
  });
  const server = await startServer(f.root, 0, { hostSource: { supported: false, platform: 'test' } });
  const edit = async (command: string, input: Record<string, unknown>) => {
    const response = await commandFetch(new URL('/api/commands/automation/' + command, server.url), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return { automation: automationProgramViewResultSchema.parse(JSON.parse(text)).automation };
  };
  const view = async (id: string) => automationProgramViewResultSchema.parse(
    await (await fetch(new URL(`/api/commands/automation/get?automation=${id}`, server.url))).json()).automation;
  return { f, server, edit, view };
}

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (Date.now() > deadline) assert.fail('Timed out waiting for ' + what + ': ' + JSON.stringify(value));
    await delay(50);
  }
}

test('the seven functions work against a real server', { timeout: 60_000 }, async t => {
  const { f, server, edit, view } = await realServer(t);
  const files = `export const config = { on: { event: 'signal' }, limits: { perDay: 10 } };
/** Review a delivery. */
export function run() { return { summary: 'Delivery reviewed' }; }`;
  const draft = draftAt(f.root, f.project, 'SDK deliveries', files);
  const client = new AlpacaworkClient({ server: server.url });
  const current = await view(draft.id);
  const enabled = await edit('enable', { automation: draft.id, expectedHash: current.hash, acknowledgeReview: true });
  const hook = await edit('hook/new', { automation: draft.id, expectedHash: enabled.automation.hash });
  const hookUrl = automationHookResultSchema.parse(await (await fetch(
    new URL(`/api/automations/${hook.automation.id}/hook`, server.url))).json()).url;
  try {
    const list = await client.automations.list();
    assert.equal(list.automations.find(item => item.id === draft.id)?.enabled, true);
    const got = await client.automations.get({ automation: draft.id });
    assert.equal(got.automation.id, draft.id);
    assert.equal(got.automation.latest.facts.limits.perDay, 10);

    const first = await client.automations.signal({ automation: draft.id, key: 'sdk-1', data: { status: 'failed' } });
    assert.equal(first.automation.id, draft.id);
    assert.equal(first.duplicate, false);
    const replay = await client.automations.signal({ automation: draft.id, key: 'sdk-1', data: { status: 'failed' } });
    assert.equal(replay.duplicate, true);

    const rows = await until(() => client.automations.runs.list({ automation: draft.id }), page =>
      page.runs.some(row => row.event.ref === first.receipt.id), 'the accepted run');
    const row = rows.runs.find(item => item.event.ref === first.receipt.id)!;
    const detail = await until(() => client.automations.runs.get({ automation: draft.id, number: row.number }),
      value => value.run.finishedAt !== null, 'the run result');
    assert.equal(detail.run.state, 'done');
    assert.equal(detail.event?.kind, 'signal');

    const delivered = await sendHook({ url: hookUrl, key: 'hook-1', data: { status: 'failed' } });
    assert.equal(delivered.automationEnabled, true);
    if (delivered.automationEnabled) assert.equal(delivered.result.duplicate, false);
    const resent = await sendHook({ url: hookUrl, key: 'hook-1', data: { status: 'failed' } });
    assert.equal(resent.automationEnabled, true);
    if (resent.automationEnabled) assert.equal(resent.result.duplicate, true);
    await edit('disable', { automation: draft.id });
    assert.deepEqual(await sendHook({ url: hookUrl, key: 'hook-2', data: {} }), { automationEnabled: false, result: null });

    assert.deepEqual(await client.coordinator.getContext(), { memo: null, messages: [], truncated: false });
    const store = new ControlStore(f.root);
    const memoAt = '2026-12-15T02:00:00.000Z';
    const messageAt = '2026-12-15T02:05:00.000Z';
    try {
      store.write(db => {
        const existing = db.prepare('SELECT id FROM coordinator_conversations WHERE cleared_at IS NULL').get();
        const conversationId = existing ? String(existing.id) : randomUUID();
        if (existing) {
          db.prepare('UPDATE coordinator_conversations SET memo_text=?,memo_updated_at=?,memo_through_turn_no=? WHERE id=?')
            .run('Current focus', memoAt, 0, conversationId);
        } else {
          db.prepare('INSERT INTO coordinator_conversations(id,started_at,memo_text,memo_updated_at,memo_through_turn_no) VALUES (?,?,?,?,?)')
            .run(conversationId, memoAt, 'Current focus', memoAt, 0);
        }
        db.prepare(`INSERT INTO requests(id,task_id,placement_id,conversation_id,head_run_id,mode,purpose,author,body,delivery_state,submitted_at,coordinator_turn_no)
          VALUES (?,NULL,NULL,?,NULL,'new','instruction',?,'Check the queue','queued',?,1)`)
          .run(randomUUID(), conversationId, JSON.stringify({ kind: 'human' }), messageAt);
      });
    } finally { store.close(); }
    assert.deepEqual(await client.coordinator.getContext(), {
      memo: { text: 'Current focus', updatedAt: memoAt },
      messages: [{ at: messageAt, text: 'Check the queue' }],
      truncated: false,
    });
    // Outside an automation, only a person may read coordinator context (outside coordinator and task Runs are refused).
    const asCoordinator = await fetch(new URL('/api/commands/coordinator/context/get', server.url), {
      headers: { 'x-alpacawork-provider': 'codex', 'x-alpacawork-conversation': 'outside-conv' },
    });
    assert.equal(asCoordinator.status, 403);
    const asProgram = await fetch(new URL('/api/commands/coordinator/context/get', server.url), {
      headers: { authorization: `Alpacawork-Program ${'a'.repeat(64)}` },
    });
    assert.equal(asProgram.status, 403);
  } finally {
    await server.close();
  }
});

test('a run that is still working can be stopped', { timeout: 60_000 }, async t => {
  const { f, server, edit, view } = await realServer(t);
  const files = `export const config = { on: { event: 'signal' }, limits: { perDay: 10 } };
/** Wait until the test stops this run. */
export async function run() {
  await new Promise(resolve => setTimeout(resolve, 60_000));
  return { summary: 'Too late' };
}`;
  const draft = draftAt(f.root, f.project, 'SDK long run', files);
  const client = new AlpacaworkClient({ server: server.url });
  const current = await view(draft.id);
  await edit('enable', { automation: draft.id, expectedHash: current.hash, acknowledgeReview: true });
  try {
    const sent = await client.automations.signal({ automation: draft.id, key: 'stop-1', data: {} });
    const running = await until(() => client.automations.runs.list({ automation: draft.id }), page =>
      page.runs.some(row => row.state === 'running' && row.phase === 'run'), 'the running run');
    const row = running.runs.find(item => item.state === 'running')!;
    const stopped = await client.automations.runs.stop({
      automation: draft.id, number: row.number, expectedRunVersion: row.version,
    });
    assert.equal(stopped.automation.id, draft.id);
    const finished = await until(() => client.automations.runs.get({ automation: draft.id, number: row.number }),
      value => value.run.finishedAt !== null, 'the stopped run');
    assert.equal(finished.run.state, 'stopped');
    assert.equal(sent.receipt.status, 'accepted');
  } finally {
    await server.close();
  }
});

// ---- fake servers: carry-over, retries, redirects and unencrypted origins ----

interface FakeRequest { method: string; url: URL; headers: IncomingMessage['headers']; body: string }

async function fakeServer(t: TestContext, handler: (request: FakeRequest, response: ServerResponse) => void) {
  const requests: FakeRequest[] = [];
  const http = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const captured = { method: request.method ?? 'GET', url: new URL(request.url ?? '/', `http://127.0.0.1`),
        headers: request.headers, body: Buffer.concat(chunks).toString('utf8') };
      requests.push(captured);
      handler(captured, response);
    });
  });
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => http.close(() => resolve())));
  const port = (http.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, requests };
}

const identity = { protocol: 2, restoreId: 'initial' } as const;
const receipt = automationSignalResultSchema.parse({
  automation: { id: 'A1', project: null },
  receipt: { id: randomUUID(), at: '2026-12-13T00:00:00.000Z', status: 'accepted', reasonKind: null },
  duplicate: false,
});

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}
function problem(response: ServerResponse, status: number, code: string, retry: string) {
  json(response, status, { error: { code, message: code, retry } });
}

test('a lost write carries its unknown result through a later refusal', async t => {
  const counts = new Map<string, number>();
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    const count = (counts.get(request.url.pathname) ?? 0) + 1;
    counts.set(request.url.pathname, count);
    if (count === 1) { response.destroy(); return; }
    problem(response, 409, 'restore_changed', 'fix');
  });
  const client = new AlpacaworkClient({ server: g.url });
  await assert.rejects(client.automations.signal({ automation: 'A1' }), (error: unknown) => {
    assert.ok(error instanceof AlpacaworkUnconfirmedWriteError);
    assert.equal(error.retry, 'check');
    assert.equal(error.cause instanceof AlpacaworkApiError, true);
    assert.equal((error.cause as AlpacaworkApiError).code, 'restore_changed');
    return true;
  });
  assert.equal(g.requests.filter(row => row.url.pathname === '/api/commands/automation/signal').length, 2);
});

test('retries keep the same operation, restore and body bytes', async t => {
  const counts = new Map<string, number>();
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    const count = (counts.get(request.url.pathname) ?? 0) + 1;
    counts.set(request.url.pathname, count);
    if (count === 1) { response.destroy(); return; }
    json(response, 200, receipt);
  });
  const client = new AlpacaworkClient({ server: g.url });
  const sent = await client.automations.signal({ automation: 'A1', key: 'k', data: { a: 1 } });
  assert.equal(sent.duplicate, false);
  const writes = g.requests.filter(row => row.url.pathname === '/api/commands/automation/signal');
  assert.equal(writes.length, 2);
  assert.equal(writes[0]!.headers['x-alpacawork-op-id'], writes[1]!.headers['x-alpacawork-op-id']);
  assert.equal(writes[0]!.headers['x-alpacawork-restore-id'], writes[1]!.headers['x-alpacawork-restore-id']);
  assert.equal(writes[0]!.body, writes[1]!.body);
});

test('a first-answer refusal is returned as an API error, not as an unconfirmed write', async t => {
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    problem(response, 409, 'restore_changed', 'fix');
  });
  const client = new AlpacaworkClient({ server: g.url });
  await assert.rejects(client.automations.signal({ automation: 'A1' }), (error: unknown) => {
    assert.ok(error instanceof AlpacaworkApiError);
    assert.equal(error.code, 'restore_changed');
    assert.equal(error.retry, 'fix');
    return true;
  });
  assert.equal(g.requests.filter(row => row.url.pathname === '/api/commands/automation/signal').length, 1);
});

test('a retryable refusal is not retried and a check refusal exhausts three attempts', async t => {
  const busy = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    problem(response, 409, 'busy', 'later');
  });
  await assert.rejects(new AlpacaworkClient({ server: busy.url }).automations.signal({ automation: 'A1' }),
    (error: unknown) => error instanceof AlpacaworkApiError && error.retry === 'later');
  assert.equal(busy.requests.filter(row => row.url.pathname === '/api/commands/automation/signal').length, 1);

  const unavailable = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    problem(response, 503, 'unavailable', 'check');
  });
  await assert.rejects(new AlpacaworkClient({ server: unavailable.url }).automations.signal({ automation: 'A1' }),
    (error: unknown) => error instanceof AlpacaworkUnconfirmedWriteError);
  assert.equal(unavailable.requests.filter(row => row.url.pathname === '/api/commands/automation/signal').length, 3);
});

test('an HTML 502 on a write is an unconfirmed write', async t => {
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    response.writeHead(502, { 'content-type': 'text/html' });
    response.end('<html><body>Bad gateway</body></html>');
  });
  const client = new AlpacaworkClient({ server: g.url });
  await assert.rejects(client.automations.signal({ automation: 'A1' }), (error: unknown) => {
    assert.ok(error instanceof AlpacaworkUnconfirmedWriteError);
    assert.ok(error.cause instanceof AlpacaworkConnectionError);
    assert.equal(error.cause.kind, 'invalid_answer');
    return true;
  });
  assert.equal(g.requests.filter(row => row.url.pathname === '/api/commands/automation/signal').length, 3);
});

test('success answers that lack the generated fields are invalid', async t => {
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    if (request.url.pathname === '/api/commands/automation/signal') return json(response, 200, {});
    if (request.url.pathname === '/api/commands/automation/run/stop') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.url.pathname === '/api/commands/automation/list') return json(response, 200, {});
    if (request.url.pathname === '/api/commands/automation/get') return json(response, 200, { automation: null });
    if (request.url.pathname === '/api/commands/automation/run/list') return json(response, 200, {});
    if (request.url.pathname === '/api/commands/automation/run/get') return json(response, 200, { run: {} });
    return json(response, AUTOMATION_HOOK_STATUS.received, {});
  });
  const client = new AlpacaworkClient({ server: g.url });
  const invalid = (error: unknown) => error instanceof AlpacaworkConnectionError && error.kind === 'invalid_answer';
  await assert.rejects(client.automations.list(), invalid);
  await assert.rejects(client.automations.get({ automation: 'A1' }), invalid);
  await assert.rejects(client.automations.runs.list(), invalid);
  await assert.rejects(client.automations.runs.get({ automation: 'A1', number: 1 }), invalid);
  const unconfirmed = (error: unknown) => error instanceof AlpacaworkUnconfirmedWriteError &&
    error.cause instanceof AlpacaworkConnectionError && error.cause.kind === 'invalid_answer';
  await assert.rejects(client.automations.signal({ automation: 'A1' }), unconfirmed);
  await assert.rejects(client.automations.runs.stop({ automation: 'A1', number: 1, expectedRunVersion: 1 }), unconfirmed);
  await assert.rejects(sendHook({ url: `${g.url}/hooks/${'d'.repeat(43)}`, key: 'k', data: {} }), unconfirmed);
});

test('invalid options are refused before sending', async () => {
  assert.throws(() => new AlpacaworkClient({ server: 'http://127.0.0.1:4317', timeoutMs: 500.5 }), TypeError);
  assert.throws(() => new AlpacaworkClient({ server: 'http://127.0.0.1:4317', timeoutMs: 0 }), TypeError);
  assert.throws(() => new AlpacaworkClient({ server: 'http://127.0.0.1:4317', timeoutMs: null as unknown as number }), TypeError);
  let called = false;
  const fetch = async () => { called = true; return new Response(null, { status: AUTOMATION_HOOK_STATUS.disabled }); };
  const url = `http://127.0.0.1:4317/hooks/${'e'.repeat(43)}`;
  await assert.rejects(sendHook({ url, key: 'line\nbreak', data: {} }, { fetch }), TypeError);
  await assert.rejects(sendHook({ url, key: '日本語', data: {} }, { fetch }), TypeError);
  await assert.rejects(sendHook({ url, key: 'k', data: {} }, { fetch, timeoutMs: null as unknown as number }), TypeError);
  const client = new AlpacaworkClient({ server: 'http://127.0.0.1:4317', fetch: fetch as typeof globalThis.fetch });
  await assert.rejects(client.automations.list({}, { timeoutMs: 1.5 }), TypeError);
  await assert.rejects(client.automations.list({}, { timeoutMs: null as unknown as number }), TypeError);
  assert.equal(called, false);
});

test('a hook status that disagrees with duplicate is unknown', async t => {
  for (const [status, duplicate] of [[AUTOMATION_HOOK_STATUS.received, true], [AUTOMATION_HOOK_STATUS.duplicate, false]] as const) {
    const g = await fakeServer(t, (_request, response) => json(response, status, { ...receipt, duplicate }));
    await assert.rejects(sendHook({ url: `${g.url}/hooks/${'f'.repeat(43)}`, key: 'k', data: {} }),
      (error: unknown) => error instanceof AlpacaworkUnconfirmedWriteError &&
        error.cause instanceof AlpacaworkConnectionError && error.cause.kind === 'invalid_answer');
  }
});

test('redirects are never followed and plain http is refused outside loopback', async t => {
  const target = await fakeServer(t, (_request, response) => { response.end('followed'); });
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    response.writeHead(302, { location: target.url + '/api/commands/automation/signal' });
    response.end();
  });
  await assert.rejects(new AlpacaworkClient({ server: g.url }).automations.signal({ automation: 'A1' }),
    (error: unknown) => error instanceof AlpacaworkConnectionError && error.kind === 'redirected' && error.retry === 'fix');
  assert.equal(target.requests.length, 0);
  assert.throws(() => new AlpacaworkClient({ server: 'http://example.com' }), TypeError);
  assert.throws(() => new AlpacaworkClient({ server: 'http://127.example.com' }), TypeError);
  assert.throws(() => new AlpacaworkClient({ server: 'http://127.0.0.1:4317/path' }), TypeError);
  await assert.rejects(sendHook({ url: `http://example.com/hooks/${'a'.repeat(43)}`, key: 'k', data: {} }, {
    fetch: async () => { throw new Error('a non-loopback http URL must not be sent'); },
  }), TypeError);
});

test('a hook resend after a lost answer keeps the key and becomes unconfirmed on 204', async t => {
  const counts = new Map<string, number>();
  const g = await fakeServer(t, (request, response) => {
    const count = (counts.get(request.url.pathname) ?? 0) + 1;
    counts.set(request.url.pathname, count);
    if (count === 1) { response.destroy(); return; }
    json(response, 202, receipt);
  });
  const url = `${g.url}/hooks/${'a'.repeat(43)}`;
  const delivered = await sendHook({ url, key: 'k', data: { a: 1 } });
  assert.equal(delivered.automationEnabled, true);
  const requests = g.requests.filter(row => row.url.pathname === url.slice(g.url.length));
  assert.equal(requests.length, 2);
  assert.equal(requests[0]!.headers['idempotency-key'], 'k');
  assert.equal(requests[1]!.headers['idempotency-key'], 'k');
  assert.equal(requests[0]!.body, requests[1]!.body);

  const disabledCounts = new Map<string, number>();
  const disabled = await fakeServer(t, (request, response) => {
    const count = (disabledCounts.get(request.url.pathname) ?? 0) + 1;
    disabledCounts.set(request.url.pathname, count);
    if (count === 1) { response.destroy(); return; }
    response.writeHead(204);
    response.end();
  });
  await assert.rejects(sendHook({ url: `${disabled.url}/hooks/${'b'.repeat(43)}`, key: 'k', data: {} }),
    (error: unknown) => error instanceof AlpacaworkUnconfirmedWriteError);
});

test('a hook maps 408 and 429 to API errors that can be retried later', async t => {
  for (const status of [408, 429]) {
    const g = await fakeServer(t, (_request, response) => {
      response.writeHead(status);
      response.end();
    });
    await assert.rejects(sendHook({ url: `${g.url}/hooks/${'c'.repeat(43)}`, key: 'k', data: {} }),
      (error: unknown) => error instanceof AlpacaworkApiError && error.status === status && error.retry === 'later');
  }
});

test('the package has no runtime dependency and no public surface beyond the seven functions', () => {
  const packageJson = JSON.parse(readFileSync(join(root, 'packages/alpacawork-sdk/package.json'), 'utf8')) as {
    dependencies?: unknown; files?: string[]; exports?: Record<string, unknown>; version?: string;
  };
  assert.equal(packageJson.dependencies, undefined);
  assert.deepEqual(packageJson.files, ['dist']);
  assert.deepEqual(Object.keys(packageJson.exports ?? {}), ['.']);
  assert.match(packageJson.version ?? '', /^\d+\.\d+\.\d+-beta\.\d+$/);
  const index = readFileSync(join(root, 'packages/alpacawork-sdk/dist/index.js'), 'utf8');
  assert.match(index, /AlpacaworkClient/);
  for (const file of readdirSync(join(root, 'packages/alpacawork-sdk/dist')).filter(name => name.endsWith('.js'))) {
    const source = readFileSync(join(root, 'packages/alpacawork-sdk/dist', file), 'utf8');
    for (const match of source.matchAll(/from\s+["']([^"']+)["']/g)) {
      assert.ok(match[1]!.startsWith('./') || match[1]!.startsWith('../'),
        `${file} imports ${match[1]} from outside the package`);
    }
  }
});
