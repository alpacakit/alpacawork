import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrate } from 'drizzle-orm/node-sqlite/migrator';
import { migrateDatabase, packagedMigrations } from '@alpacawork/db';
import { bundleAutomationView, readBundleRun } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { prepareAutomationVersion, readBundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';

test('the migration backfills log positions, starts at the old tail and preserves positions through compaction', t => {
  const folder = fileURLToPath(new URL('../packages/db/drizzle/control/', import.meta.url));
  const previous = mkdtempSync(join(tmpdir(), 'alpacawork-automation-migration-'));
  const history = packagedMigrations('control');
  const automation = history.findIndex(({ name }) => name.endsWith('_automations'));
  assert.ok(automation > history.findIndex(({ name }) => name.endsWith('_placement_adapters')));
  for (const { name } of history.slice(0, automation)) cpSync(join(folder, name), join(previous, name), { recursive: true });
  const db = new DatabaseSync(join(previous, 'fixture.sqlite'));
  t.after(() => { db.close(); rmSync(previous, { recursive: true, force: true }); });
  db.function('alpacawork_data_migration', (_name) => 0);
  const client = drizzle({ client: db });
  migrate(client, { migrationsFolder: previous });
  const at = '2026-10-14T00:01:00.000Z';
  db.prepare(`INSERT INTO tasks(id,kind,number,title,lifecycle,base_state,hold,revision,settings,created_at,updated_at)
    VALUES ('project','project',1,'Project','active','todo',0,1,'{"color":"#39659b"}',?,?)`).run(at, at);
  const add = (id: string, when: string, ordinal: number) => db.prepare(
    "INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,'project',?,?)",
  ).run(id, ordinal, JSON.stringify({ id, kind: 'comment', at: when }));
  add('Llate', '2026-10-14T00:03:00.000Z', 0);
  add('LsameB', '2026-10-14T00:02:00.000Z', 1);
  add('LsameA', '2026-10-14T09:02:00+09:00', 2);

  migrateDatabase(client, 'control');
  const positions = () => db.prepare('SELECT id,event_sequence FROM task_log ORDER BY event_sequence')
    .all().map(row => [row.id, row.event_sequence]);
  assert.deepEqual(positions(), [['LsameA', 1], ['LsameB', 2], ['Llate', 3]]);
  assert.equal(db.prepare('SELECT event_sequence FROM automation_cursor').get()!.event_sequence, 3);
  assert.ok(db.prepare("SELECT name FROM pragma_table_info('automation_bundles') WHERE name='contract_version'").get());
  add('Lnew', at, 3);
  db.exec('VACUUM');
  assert.deepEqual(positions(), [['LsameA', 1], ['LsameB', 2], ['Llate', 3], ['Lnew', 4]]);
  assert.equal(db.prepare('SELECT event_sequence FROM automation_cursor').get()!.event_sequence, 3);
  assert.throws(() => db.prepare("UPDATE task_log SET event_sequence=10 WHERE id='Lnew'").run(), /immutable/);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

for (const statsApplied of [true, false]) test(`global automation upgrade ${statsApplied ? 'after' : 'before'} the stats migration keeps histories and the surviving preview`, t => {
  const folder = fileURLToPath(new URL('../packages/db/drizzle/control/', import.meta.url));
  const previous = mkdtempSync(join(tmpdir(), 'alpacawork-global-auto-migration-'));
  const history = packagedMigrations('control');
  const globalIdx = history.findIndex(({ name }) => name.endsWith('_global_automations'));
  assert.equal(history[globalIdx - 1]?.name, '20261210000000_automation_stats');
  const beforeCount = statsApplied ? globalIdx : globalIdx - 1;
  for (const { name } of history.slice(0, beforeCount)) cpSync(join(folder, name), join(previous, name), { recursive: true });
  const db = new DatabaseSync(join(previous, 'fixture.sqlite'));
  t.after(() => { db.close(); rmSync(previous, { recursive: true, force: true }); });
  db.function('alpacawork_data_migration', (_name) => 0);
  const client = drizzle({ client: db });
  migrate(client, { migrationsFolder: previous });
  const migrationRows = () => db.prepare('SELECT id,name,hash,created_at FROM __drizzle_migrations ORDER BY id').all();
  const previousMigrations = migrationRows();
  const at = '2026-10-14T00:01:00.000Z';
  const numbers = Array.from({ length: 7 }, (_, index) => index + 1);
  for (const num of numbers) {
    db.prepare(`INSERT INTO tasks(id,kind,number,title,lifecycle,base_state,hold,revision,settings,created_at,updated_at)
      VALUES (?,'project',?,'Proj','active','todo',0,1,'{"color":"#39659b"}',?,?)`).run(`p${num}`, num, at, at);
  }
  const version = prepareAutomationVersion(previous, [{
    path: 'main.ts', source: `export const config={ on:{event:'signal'}, timezone:'UTC', limits:{perDay:1} };
      /** Record a synthetic result. */
      export function run() { return { summary: 'Recorded' }; }`,
  }], new Date(at));
  const { digest } = version;
  const review = { state: 'ok', findings: [], summary: '', at, reasonKind: null, model: null, acknowledged: null };
  const event = { kind: 'signal', ref: 'preview', manual: false };
  const input = { title: 'Synthetic task', instruction: null, ai: null };
  const result = { hash: 'a'.repeat(64), at, by: { kind: 'system' }, event, ran: true, trigger: null,
    operations: [{ name: 'tasks.create', target: null, input: { ...input, request: false }, replaced: true,
      result: { id: 'preview-1', preview: true }, code: null, usage: null, outcome: 'done' }],
    outcome: { state: 'done', summary: 'Recorded in P1', report: 'Synthetic report', notify: false, error: null } };
  db.exec('BEGIN');
  for (const num of numbers) {
    const id = `a${num}`, enabled = num !== 2;
    db.prepare(`INSERT INTO automations(id,number,project_task_id,name,builtin,latest_digest,live_digest,revision,activation_revision,activation_epoch)
      VALUES (?,?,?,'Lesson','instruction-lessons',?,?,1,?,?)`).run(id, num, `p${num}`, digest, enabled ? digest : null, enabled ? 1 : null, enabled ? 1 : null);
    db.prepare(`INSERT INTO automation_versions(automation_id,digest,contract_version,saved_at,saved_by,config,files,docs,parts,ai_uses,direct_fetch,review)
      VALUES (?,?,?,?,'{"kind":"system"}',?,?,?,'[]','{}',0,?)`).run(id, digest, version.contractVersion, at,
      JSON.stringify(version.config), JSON.stringify(version.files), JSON.stringify(version.docs), JSON.stringify(review));
    db.prepare(`INSERT INTO automation_changes(automation_id,revision,kind,actor,digest,at) VALUES (?,1,'created','system',?,?)`).run(id, digest, at);
    db.prepare(`INSERT INTO automation_runs(automation_id,number,version,digest,trigger_kind,trigger_ref,mode,state,at,last_at,finished_at)
      VALUES (?,1,1,?,'signal',?,'live','done',?,?,?)`).run(id, digest, `event-${num}`, at, at, at);
    db.prepare(`INSERT INTO automation_run_data(automation_id,run_number,report,saved_at) VALUES (?,1,?,?)`).run(id, `report-${num}`, at);
  }
  if (statsApplied) {
    db.prepare("UPDATE automations SET total_calls=12,total_duration_ms=60000,total_tokens=3000 WHERE id='a1'").run();
    db.prepare("UPDATE automations SET total_calls=2,total_duration_ms=600,total_tokens=30 WHERE id='a2'").run();
  }
  db.prepare(`INSERT INTO automation_previews(id,project_task_id,automation_id,digest,event,result,at)
    VALUES ('preview','p1','a1',?,?,?,?)`).run(digest, JSON.stringify(event), JSON.stringify(result), at);
  db.prepare('UPDATE automations SET revision=2 WHERE id=?').run('a1');
  db.prepare(`INSERT INTO automation_changes(automation_id,revision,previous_revision,kind,actor,digest,at)
    VALUES ('a1',2,1,'renamed','system',?,?)`).run(digest, at);
  db.exec('COMMIT');

  migrateDatabase(client, 'control');
  const migrated = migrationRows();
  assert.deepEqual(migrated.slice(0, beforeCount), previousMigrations);
  assert.equal(migrated[globalIdx - 1]?.name, '20261210000000_automation_stats');
  assert.equal(migrated[globalIdx]?.name, '20261210000001_global_automations');
  migrateDatabase(client, 'control');
  assert.deepEqual(migrationRows(), migrated);
  const rows = db.prepare('SELECT id,project_task_id,builtin,enabled,deleted FROM automations ORDER BY number').all().map(r => ({ ...r }));
  assert.deepEqual(rows, [
    { id: 'a1', project_task_id: null, builtin: 'instruction-lessons', enabled: 1, deleted: 0 },
    ...numbers.slice(1).map(num => ({ id: `a${num}`, project_task_id: `p${num}`, builtin: null, enabled: 0, deleted: 1 })),
  ]);
  for (const num of numbers) {
    const run = readBundleRun(db, readBundleAutomation(db, `A${num}`), 1, `P${num}`);
    assert.equal(run.event.ref, `event-${num}`);
    assert.equal(run.report, `report-${num}`);
  }
  const survivor = readBundleAutomation(db, 'A1');
  const detail = (scope?: string) => bundleAutomationView(db, previous, survivor, new Date(at), false, scope);
  const preview = { intents: [{ name: 'tasks.create', target: null, input, code: null, outcome: 'done', httpStatus: null }] };
  assert.deepEqual(detail().latest.preview, preview);
  assert.deepEqual(detail('P1').latest.preview, preview);
  assert.equal(detail('P2').latest.preview, null);
  assert.equal(detail('P2').lastRun, null);
  const zero = { calls: 0, durationMs: 0, tokens: 0 };
  assert.deepEqual(detail().stats, statsApplied ? { calls: 12, durationMs: 60000, tokens: 3000 } : zero);
  assert.deepEqual(bundleAutomationView(db, previous, readBundleAutomation(db, 'A2'), new Date(at)).stats,
    statsApplied ? { calls: 2, durationMs: 600, tokens: 30 } : zero);
  assert.equal(db.prepare('SELECT count(*) AS n FROM automation_bundles').get()!.n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM automation_changes').get()!.n, 8);
  assert.equal(db.prepare("SELECT kind FROM automation_changes WHERE automation_id='a1' AND revision=2").get()!.kind, 'renamed');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const budgetPlan = db.prepare(`EXPLAIN QUERY PLAN
    SELECT count(DISTINCT call_id) FROM automation_operations
    WHERE automation_id=? AND preview_id IS NULL AND local_day=? AND name='ai.ask' AND call_id IS NOT NULL AND trial=0`)
    .all('a1', at.slice(0, 10));
  assert.ok(budgetPlan.some(row => String(row.detail).includes('automation_ai_local_day')));
});

test('a fresh database applies the stats migration before the global migration', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateDatabase(drizzle({ client: db }), 'control');
  const names = db.prepare('SELECT name FROM __drizzle_migrations ORDER BY id').all().map(row => row.name);
  const stats = names.indexOf('20261210000000_automation_stats');
  assert.ok(stats >= 0);
  assert.equal(names[stats + 1], '20261210000001_global_automations');
  assert.deepEqual(db.prepare("SELECT name FROM pragma_table_xinfo('automations') WHERE name LIKE 'total_%' ORDER BY cid")
    .all().map(row => row.name), ['total_calls', 'total_duration_ms', 'total_tokens']);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
