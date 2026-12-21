import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrate } from 'drizzle-orm/node-sqlite/migrator';
import { bundleLifecycle, bundleHookChange, createBundleAutomation, prepareAutomationVersion, updateBundleReview } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { maintenance } from '@alpacawork/backend/test-dist/maintenance.js';
import { acceptSignal } from '@alpacawork/backend/test-dist/automations/signals.js';
import { publishRestoreIdentity } from '@alpacawork/backend/test-dist/release/journal.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { automationHookResultSchema, automationSignalResultSchema } from '@alpacawork/contract/automation';
import { automationProgramListResultSchema, automationProgramViewResultSchema } from '@alpacawork/contract/automation-program';
import { ControlStore, controlDatabasePath, openControlMaintenanceDatabase, packagedMigrations } from '@alpacawork/db';
import { copyRehearsalControl } from '../scripts/dev-fixtures/rehearsal-control-copy.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { cliRun } from './helpers/http-cli.ts';
import { taskFlow } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;
const files = [{ path: 'main.ts', source: `
export const config = { on: { event: 'signal' }, limits: { perDay: 10 } };
/** Review a delivery. */
export function run() { return { summary: 'Delivery reviewed' }; }
` }];
const version = ({ id, hash }: { id: string; hash: string }) => ({ automation: id, expectedHash: hash });
function draftAt(root: string, project: string, name: string) {
  const store = new ControlStore(root);
  try { return store.write(db => {
    const at = new Date().toISOString();
    const { automation } = createBundleAutomation(db, project, name, prepareAutomationVersion(root, files), human, at, 'Synthetic setup');
    updateBundleReview(db, automation, automation.latest, { state: 'ok', findings: [], summary: '', reasonKind: null, model: null, at, acknowledged: null });
    return automation;
  }); }
  finally { store.close(); }
}

test('HTTP hooks authenticate one automation, share retry keys with CLI, and reserve the URL for the person', async t => {
  const f = await taskFlow(t);
  const draft = draftAt(f.root, f.project, 'Synthetic deliveries');
  const other = draftAt(f.root, f.project, 'Other deliveries');
  const server = await startServer(f.root, 0, { hostSource: { supported: false, platform: 'test' } });
  try {
    const get = (path: string, headers?: HeadersInit) => fetch(new URL(path, server.url), { headers });
    const edit = async (command: string, input: Record<string, unknown>) => {
      const response = await commandFetch(new URL('/api/commands/automation/' + command, server.url), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
      });
      const text = await response.text();
      assert.equal(response.status, 200, text);
      return { text, automation: automationProgramViewResultSchema.parse(JSON.parse(text)).automation };
    };
    const show = (id = draft.id) => get(`/api/automations/${id}/hook`);
    const reveal = async (id = draft.id) => {
      const res = await show(id);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      return new URL(automationHookResultSchema.parse(await res.json()).url);
    };
    const send = (url: URL, body: string, headers: Record<string, string> = {}) => fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
    });
    const sendReceipt = async (response: Response, status: number) => {
      assert.equal(response.status, status);
      return automationSignalResultSchema.parse(await response.json());
    };
    const off = await send(new URL(`/hooks/${randomBytes(32).toString('base64url')}`, server.url), '{}');
    assert.equal(off.status, 404);
    const missingBody = await off.text();
    assert.equal((await show()).status, 404);
    const create = await cliRun(server.url, ['automation', 'hook', 'new', '--automation', draft.id, '--expected-hash', draft.hash]);
    assert.equal(create.code, 0, create.stderr);
    const created = automationProgramViewResultSchema.parse(JSON.parse(create.stdout)).automation;
    assert.equal(created.hook.exists, true);
    const url = await reveal(), token = url.pathname.split('/').at(-1)!;
    assert.match(url.pathname, /^\/hooks\/[A-Za-z0-9_-]{43}$/);
    const read = await cliRun(server.url, ['automation', 'hook', 'get', '--automation', draft.id]);
    assert.equal(read.code, 0, read.stderr);
    assert.equal(automationHookResultSchema.parse(JSON.parse(read.stdout)).url, url.href);
    const readSeed = new ControlStore(f.root, { busyTimeoutMs: 1000 }, true);
    const initialSecret = readSeed.read(db => db.prepare('SELECT automation_id,hook_token FROM automation_secrets').get()!);
    readSeed.close();
    assert.ok(!create.stdout.includes(token));
    assert.ok(!create.stdout.includes(String(initialSecret.hook_token)));
    assert.equal((await get(`/api/automations/${draft.id}/hook`, {
      'x-alpacawork-provider': 'codex', 'x-alpacawork-conversation': 'synthetic-coordinator',
    })).status, 403);
    assert.equal((await send(url, '{}')).status, 204);
    const legacy = await send(new URL(`/hooks/${draft.id}/${token}`, server.url), '{}');
    assert.equal(legacy.status, 404);
    assert.equal(await legacy.text(), missingBody);
    const enabled = (await edit('enable', { ...version(created), acknowledgeReview: true, reason: 'Synthetic setup' })).automation;
    const otherHook = (await edit('hook/new', version(other))).automation;
    await edit('enable', { ...version(otherHook), acknowledgeReview: true, reason: 'Synthetic setup' });
    const otherUrl = await reveal(other.id);
    assert.notEqual(otherUrl.href, url.href);
    const wrongKey = await send(new URL(`/hooks/${randomBytes(32).toString('base64url')}`, server.url), '{}');
    assert.equal(wrongKey.status, 404);
    assert.equal(await wrongKey.text(), missingBody);
    assert.equal((await send(url, '{"s":"' + 'a'.repeat(64 * 1024) + '"}')).status, 413);

    const first = await sendReceipt(await send(url, '{"a":1,"b":2}', { 'idempotency-key': 'delivery-1', 'webhook-id': 'fallback' }), 202);
    assert.equal(first.automation.id, draft.id);
    const replay = await sendReceipt(await send(url, '{"b":2,"a":1}', { 'webhook-id': 'delivery-1' }), 200);
    assert.deepEqual(replay, { ...first, duplicate: true });
    assert.equal((await send(url, '{"a":2}', { 'idempotency-key': 'delivery-1' })).status, 409);
    const cli = await cliRun(server.url, ['automation', 'signal', '--automation', draft.id, '--key', 'delivery-1', '--data', '{"a":1,"b":2}']);
    assert.equal(cli.code, 0, cli.stderr);
    assert.deepEqual(automationSignalResultSchema.parse(JSON.parse(cli.stdout)), replay);
    const list = automationProgramListResultSchema.parse(await (await get('/api/commands/automation/list')).json());
    assert.equal(list.automations.find(item => item.id === draft.id)?.day.arrivals, 1);

    const store = new ControlStore(f.root, { busyTimeoutMs: 1000 }, true);
    try {
      const counts = store.read(db => db.prepare(`SELECT (SELECT count(*) FROM automation_signal_receipts) AS receipts,
        (SELECT count(*) FROM automation_runs) AS runs`).get());
      assert.deepEqual({ ...counts }, { receipts: 1, runs: 1 });
    } finally { store.close(); }
    const otherDelivery = await sendReceipt(await send(otherUrl, '{}', { 'idempotency-key': 'delivery-1' }), 202);
    assert.equal(otherDelivery.automation.id, other.id);

    const rotated = await edit('hook/rotate', version(enabled));
    assert.equal(rotated.automation.enabled, true);
    const replacement = await reveal();
    assert.notEqual(replacement.href, url.href);
    const expired = await send(url, '{}');
    assert.equal(expired.status, 404);
    assert.equal(await expired.text(), missingBody);
    const forReplacement = await sendReceipt(await send(replacement, '{"a":1,"b":2}', { 'idempotency-key': 'delivery-1' }), 200);
    assert.deepEqual(forReplacement, replay);

    const ordinaryRoutes = [`/api/commands/automation/get?automation=${draft.id}`, '/api/commands/automation/list',
      `/api/commands/automation/run/list?automation=${draft.id}`, '/api/runtime/diagnostics'];
    const ordinary = await Promise.all(ordinaryRoutes.map(async path => {
      const response = await get(path);
      assert.equal(response.status, 200);
      return response.text();
    }));
    const view = automationProgramViewResultSchema.parse(JSON.parse(ordinary[0]!)).automation;
    assert.equal(view.hook.exists, true);
    const replacementToken = replacement.pathname.split('/').at(-1)!;
    for (const output of [rotated.text, ...ordinary]) {
      assert.ok(!output.includes(token));
      assert.ok(!output.includes(replacementToken));
    }
    const removed = await edit('hook/delete', version(rotated.automation));
    assert.equal(removed.automation.hook.exists, false);
    assert.equal((await show()).status, 404);
    assert.equal((await send(replacement, '{}')).status, 404);

    // Model recovery to a database with the original hook and no receipt for the later delivery.
    const recovered = new ControlStore(f.root);
    try {
      recovered.write(db => {
        db.prepare('INSERT INTO automation_secrets(automation_id,hook_token) VALUES (?,?)')
          .run(initialSecret.automation_id!, initialSecret.hook_token!);
        db.exec('DELETE FROM automation_signal_receipts');
      });
      publishRestoreIdentity(f.root, { id: randomUUID(), failure: join(f.root, 'unused-test-failure'), reader: 'test' });
      for (const retired of [url, replacement])
        assert.equal((await send(retired, '{"a":1,"b":2}', { 'idempotency-key': 'delivery-1' })).status, 404);
      assert.notEqual((await reveal()).href, url.href);
      assert.equal(recovered.read(db => db.prepare('SELECT count(*) AS count FROM automation_signal_receipts').get()!.count), 0);
    } finally { recovered.close(); }
  } finally {
    await server.close();
    const cache = join(f.root, '.automations');
    if (existsSync(cache)) for (const entry of readdirSync(cache, { recursive: true, withFileTypes: true }))
      if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o700);
  }
});

function copyFixtureControl(t: Parameters<typeof taskFlow>[0], root: string): string {
  const sandbox = mkdtempSync(join(tmpdir(), 'automation-hook-rehearsal-'));
  t.after(() => rmSync(sandbox, { force: true, recursive: true }));
  const rehearsal = join(sandbox, 'rehearsal');
  mkdirSync(rehearsal, { mode: 0o700 });
  copyRehearsalControl(root, rehearsal);
  return rehearsal;
}

test('a rehearsal copy starts off, settles a pending signal, and contains no live hook secret', async t => {
  const f = await taskFlow(t);
  const draft = draftAt(f.root, f.project, 'Pending deliveries');
  const source = new ControlStore(f.root);
  const token = source.write(db => {
    const now = new Date(), hooked = bundleHookChange(db, draft, 'create', randomBytes(32).toString('base64url'), human, now.toISOString());
    const enabled = bundleLifecycle(db, f.root, hooked, { kind: 'enabled', acknowledge: true }, 'Synthetic setup', human, now);
    acceptSignal(db, enabled, null, human, randomUUID(), now, null);
    return String(db.prepare('SELECT hook_token FROM automation_secrets').get()?.hook_token);
  });
  source.close();

  const rehearsal = copyFixtureControl(t, f.root);
  const control = new ControlStore(rehearsal, { busyTimeoutMs: 1000 }, true);
  try {
    control.read(db => {
      assert.equal(db.prepare('SELECT count(*) AS count FROM automation_secrets').get()?.count, 0);
      assert.equal(db.prepare('SELECT enabled FROM automations').get()?.enabled, 0);
      assert.equal(db.prepare("SELECT reason_kind FROM automation_runs WHERE state='skipped'").get()?.reason_kind, 'off');
    });
    assert.ok(!readFileSync(controlDatabasePath(rehearsal)).includes(token));
  } finally { control.close(); }
  const unchanged = new ControlStore(f.root, { busyTimeoutMs: 1000 }, true);
  try {
    unchanged.read(db => {
      assert.equal(db.prepare('SELECT hook_token FROM automation_secrets').get()?.hook_token, token);
      assert.equal(db.prepare('SELECT enabled FROM automations').get()?.enabled, 1);
      assert.equal(db.prepare("SELECT count(*) AS count FROM automation_runs WHERE state='waiting'").get()?.count, 1);
    });
  } finally { unchanged.close(); }
});

test('a rehearsal copy settles the receipt of an in-flight signal run', async t => {
  const f = await taskFlow(t);
  const draft = draftAt(f.root, f.project, 'In-flight delivery');
  const source = new ControlStore(f.root);
  try {
    source.write(db => {
      const now = new Date(), at = now.toISOString();
      const enabled = bundleLifecycle(db, f.root, draft, { kind: 'enabled', acknowledge: true }, 'Synthetic setup', human, now);
      acceptSignal(db, enabled, null, human, randomUUID(), now, null);
      db.prepare(`UPDATE automation_runs SET state='running',phase='run',run_started_at=?,attempt='{}'
        WHERE automation_id=?`).run(at, draft.uuid);
    });
  } finally { source.close(); }

  const receipt = (root: string) => {
    const control = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
    try {
      return control.read(db => db.prepare(`SELECT r.state,r.finished_at,s.settled_at FROM automation_signal_receipts s
        JOIN automation_runs r ON r.automation_id=s.automation_id AND r.number=s.run_number WHERE s.automation_id=?`).get(draft.uuid));
    } finally { control.close(); }
  };
  const copied = receipt(copyFixtureControl(t, f.root));
  assert.equal(copied?.state, 'stopped');
  assert.ok(copied.finished_at);
  assert.equal(copied.settled_at, copied.finished_at);
  const original = receipt(f.root);
  assert.equal(original?.state, 'running');
  assert.equal(original.settled_at, null);
});

test('a rehearsal copy accepts a pre-automation control database for migration and refuses unknown migrations', async t => {
  const sandbox = mkdtempSync(join(tmpdir(), 'automation-rehearsal-older-'));
  t.after(() => rmSync(sandbox, { force: true, recursive: true }));
  const source = join(sandbox, 'source'), rehearsal = join(sandbox, 'rehearsal'), migrationsDir = join(sandbox, 'migrations');
  mkdirSync(join(source, '.alpacawork'), { recursive: true, mode: 0o700 });
  mkdirSync(rehearsal, { mode: 0o700 });
  mkdirSync(migrationsDir, { mode: 0o700 });

  const folder = fileURLToPath(new URL('../packages/db/drizzle/control/', import.meta.url));
  const history = packagedMigrations('control');
  const automation = history.findIndex(({ name }) => name.endsWith('_automations'));
  assert.ok(automation > 0);
  for (const { name } of history.slice(0, automation)) cpSync(join(folder, name), join(migrationsDir, name), { recursive: true });

  const sourceDbPath = controlDatabasePath(source);
  const older = new DatabaseSync(sourceDbPath);
  const originalIdentity = (() => {
    try {
      older.function('alpacawork_data_migration', (_name) => 0);
      migrate(drizzle({ client: older }), { migrationsFolder: migrationsDir });
      const at = '2026-10-14T00:01:00.000Z';
      older.prepare(`INSERT INTO tasks(id,kind,number,title,lifecycle,base_state,hold,revision,settings,created_at,updated_at)
        VALUES ('project','project',1,'Project','active','todo',0,1,'{"color":"#39659b"}',?,?)`).run(at, at);
      older.prepare("INSERT INTO task_log(id,task_id,ordinal,entry) VALUES ('L1','project',0,?)")
        .run(JSON.stringify({ id: 'L1', kind: 'comment', at }));
      return String(older.prepare('SELECT id FROM workspace_identity WHERE singleton=1').get()!.id);
    } finally { older.close(); }
  })();
  const sourceBefore = readFileSync(sourceDbPath);

  copyRehearsalControl(source, rehearsal);
  assert.deepEqual(readFileSync(sourceDbPath), sourceBefore);

  const copied = openControlMaintenanceDatabase(rehearsal, { busyTimeoutMs: 1000 }, true);
  try {
    assert.notEqual(String(copied.prepare('SELECT id FROM workspace_identity WHERE singleton=1').get()!.id), originalIdentity);
    assert.equal(copied.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='automations'").get(), undefined);
  } finally { copied.close(); }

  writeFileSync(join(rehearsal, 'config.yaml'), 'limits:\n  automatic_per_placement: 0\nagents: {}\n');
  const migrated = await maintenance(rehearsal, 'migrate');
  assert.deepEqual(migrated.unfinishedRuns, []);
  const current = new ControlStore(rehearsal, { busyTimeoutMs: 1000 }, true);
  try {
    assert.ok(current.connection.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='automations'").get());
    assert.equal(current.connection.prepare('SELECT event_sequence FROM task_log WHERE id=?').get('L1')?.event_sequence, 1);
  } finally { current.close(); }

  // A database with a migration unknown to this checkout must still be refused.
  const newer = join(sandbox, 'newer'), newerRehearsal = join(sandbox, 'newer-rehearsal');
  mkdirSync(join(newer, '.alpacawork'), { recursive: true, mode: 0o700 });
  mkdirSync(newerRehearsal, { mode: 0o700 });
  cpSync(controlDatabasePath(rehearsal), controlDatabasePath(newer));
  const future = new DatabaseSync(controlDatabasePath(newer));
  try {
    future.prepare('INSERT INTO __drizzle_migrations(hash,created_at,name) VALUES (?,?,?)')
      .run('f'.repeat(64), Date.now(), '20990101000000_future_schema');
  } finally { future.close(); }
  assert.throws(() => copyRehearsalControl(newer, newerRehearsal), /Unknown or modified migration history/);
});
