/** Only the current control database version opens, and rejected databases remain unchanged. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { ProjectionVersion } from '@alpacawork/contract/control';
import { maintenance } from '@alpacawork/backend/test-dist/maintenance.js';
import { emptyWorkspaceRecords } from '@alpacawork/backend/test-dist/receiver/workspace-records.js';
import { recordChangeTriggerSpecs } from '@alpacawork/backend/test-dist/receiver/workspace-records-sql.js';
import { CONTROL_VERSION, packagedMigrations, ControlStore, controlDatabasePath, openControlDatabase } from '@alpacawork/db';

function fresh(t: import('node:test').TestContext, name: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `alpacawork-control-${name}-`)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('a fresh control database has the current baseline: no projects table, both sequences, standard migration history', t => {
  const root = fresh(t, 'baseline');
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 }, false, true);
  try {
    assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, CONTROL_VERSION);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'projects'").get()!.n, 0);
    // Numbers start at 1; the root project P1 is the workspace's (initializeWorkspace), not the baseline's.
    for (const sequence of ['task_sequence', 'run_sequence'])
      assert.deepEqual(db.prepare(`SELECT singleton, next_number FROM ${sequence}`).all().map(row => ({ ...row })),
        [{ singleton: 1, next_number: 1 }], sequence);
    assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get()!.n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='control_schema_migrations'").get()!.n, 0);
    assert.deepEqual(db.prepare('SELECT name,hash FROM __drizzle_migrations ORDER BY id').all().map(row => ({ ...row })), packagedMigrations('control'));
    assert.equal(db.prepare('PRAGMA foreign_keys').get()!.foreign_keys, 1);
    assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.throws(() => db.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry) VALUES ('bad','missing',1,'{"id":"bad","kind":"reported"}')`).run(),
      /FOREIGN KEY constraint failed/);
  } finally { db.close(); }
  const reopened = new ControlStore(root);
  try { assert.equal(reopened.connection.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='control_schema_migrations'").get()!.n, 0); }
  finally { reopened.close(); }
});

test('an older or an unknown version is refused by every opener, and its bytes stay as they were', async t => {
  for (const version of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 99]) await t.test(`version ${version}`, async t => {
    const root = fresh(t, `version-${version}`);
    const refusal = new RegExp(`Unsupported control database version ${version}; supported version is ${CONTROL_VERSION}`);
    const created = openControlDatabase(root, { busyTimeoutMs: 1000 }, false, true);
    // Without a WAL beside it, the file alone is the database whose bytes are compared.
    created.exec(`PRAGMA journal_mode=DELETE; PRAGMA user_version=${version}`);
    created.close();
    const file = controlDatabasePath(root), before = readFileSync(file);
    assert.throws(() => openControlDatabase(root, { busyTimeoutMs: 0 }, true), refusal, 'a read');
    assert.throws(() => openControlDatabase(root, { busyTimeoutMs: 0 }), refusal, 'a write');
    assert.throws(() => new ControlStore(root), refusal, 'the store');
    await assert.rejects(maintenance(root, 'inspect'), /Unknown|Unsupported/, 'maintenance inspection');
    await assert.rejects(maintenance(root, 'migrate'), refusal, 'maintenance migration refuses retired or unknown history');
    assert.deepEqual(readFileSync(file), before);
    const unchanged = new DatabaseSync(file, { readOnly: true });
    try { assert.equal(unchanged.prepare('PRAGMA user_version').get()!.user_version, version); }
    finally { unchanged.close(); }
  });
});

test('migrating a pre-record_changes baseline database preserves all existing rows and installs record_changes triggers', async t => {
  const area = fresh(t, 'migrate-record-changes');
  const pkg = join(area, 'prior-db'), root = join(area, 'workspace');
  mkdirSync(join(pkg, 'drizzle/control'), { recursive: true });
  mkdirSync(join(root, '.alpacawork'), { recursive: true });
  cpSync(new URL('../packages/db/dist', import.meta.url), join(pkg, 'dist'), { recursive: true });
  cpSync(new URL('../packages/db/drizzle/host', import.meta.url), join(pkg, 'drizzle/host'), { recursive: true });
  cpSync(new URL('../packages/db/drizzle/control/20261212000000_control_baseline', import.meta.url),
    join(pkg, 'drizzle/control/20261212000000_control_baseline'), { recursive: true });
  symlinkSync(new URL('../node_modules', import.meta.url).pathname, join(area, 'node_modules'));

  const priorDb = await import(pathToFileURL(join(pkg, 'dist/index.js')).href) as typeof import('@alpacawork/db');
  const at = '2026-12-15T00:00:00.000Z';
  const p1Id = '00000000-0000-4000-8000-000000000001', t1Id = '00000000-0000-4000-8000-000000000002';
  const convId = '00000000-0000-4000-8000-000000000003';
  const seeded = priorDb.openControlDatabase(root, { busyTimeoutMs: 1000 }, false, true);
  try {
    assert.equal(seeded.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='record_changes'").get()!.n, 0);
    seeded.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,revision,created_at,updated_at)
      VALUES (?,'project',1,NULL,NULL,'Existing project','active','todo',0,0,'{"color":"#226688"}',1,?,?)`).run(p1Id, at, at);
    seeded.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,revision,created_at,updated_at)
      VALUES (?,'task',2,?,?,'Existing task','active','doing',0,1,NULL,2,?,?)`).run(t1Id, p1Id, p1Id, at, at);
    seeded.prepare(`INSERT INTO task_values(task_id,field_id,value) VALUES (?,'notes','"Preserved note"')`).run(t1Id);
    seeded.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry) VALUES ('pre-log-1',?,0,?)`).run(t1Id,
      JSON.stringify({ id: 'pre-log-1', kind: 'reported', at, actor: { kind: 'human' }, title: 'Pre-migration note', description: 'Body', fromState: null, toState: null }));
    seeded.prepare("INSERT INTO agents(id,created_at) VALUES ('agent-1',?)").run(at);
    seeded.prepare("INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at) VALUES ('pl-1','T2','agent-1','default',1,1,?)").run(at);
    seeded.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
      VALUES ('req-1','T2','pl-1',1,'hash-1','new','Preserved request','instruction','{"kind":"human"}',?,'queued')`).run(at);
    seeded.prepare("INSERT INTO deliverables(task_id,name,note,created_at) VALUES (?,'Pre deliverable','',?)").run(t1Id, at);
    seeded.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES (?,?)').run(convId, at);
  } finally { seeded.close(); }

  // Current normal opener refuses the unmigrated baseline until maintenance runs.
  assert.throws(() => openControlDatabase(root, { busyTimeoutMs: 0 }, true), /maintenance/);
  assert.throws(() => openControlDatabase(root, { busyTimeoutMs: 0 }), /maintenance/);

  await maintenance(root, 'migrate');

  const migrated = openControlDatabase(root, { busyTimeoutMs: 1000 });
  try {
    assert.equal(migrated.prepare('PRAGMA user_version').get()!.user_version, CONTROL_VERSION);
    assert.deepEqual(migrated.prepare('SELECT name,hash FROM __drizzle_migrations ORDER BY id').all().map(row => ({ ...row })),
      packagedMigrations('control'));
    assert.equal(migrated.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
    assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(), []);

    const expectedTriggers = recordChangeTriggerSpecs().map(spec => ({
      name: spec.name,
      table: spec.table,
      sql: spec.sql.replace(/\s+/g, ' ').trim(),
    })).sort((a, b) => a.name.localeCompare(b.name));
    const actualTriggers = migrated.prepare(
      "SELECT name, tbl_name AS tbl, sql FROM sqlite_schema WHERE type='trigger' AND name LIKE 'record_changes_%' ORDER BY name",
    ).all().map(row => ({
      name: String(row.name),
      table: String(row.tbl),
      sql: String(row.sql).replace(/\s+/g, ' ').trim(),
    }));
    assert.deepEqual(actualTriggers, expectedTriggers);

    const loaded = emptyWorkspaceRecords(root).load(migrated, 1 as ProjectionVersion);
    assert.equal(loaded.bundle('P1')!.task.meta.title, 'Existing project');
    const t2 = loaded.bundle('T2')!;
    assert.equal(t2.task.meta.title, 'Existing task');
    assert.equal(t2.task.values.notes, 'Preserved note');
    assert.equal(t2.task.meta.log[0]!.id, 'pre-log-1');
    assert.equal(t2.placements[0]!.id, 'pl-1');
    assert.equal(t2.requests[0]!.id, 'req-1');
    assert.equal(t2.deliverableCount, 1);
    assert.equal(loaded.conversation(convId)!.started_at, at);

    // Subsequent writes fire the newly installed triggers.
    migrated.prepare("UPDATE tasks SET title='Post-migration title', revision=revision+1 WHERE external_id='T2'").run();
    const recorded = migrated.prepare("SELECT tbl, old_pk, new_pk, op FROM record_changes WHERE tbl='tasks' AND new_pk='T2'").all();
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]!.op, 'U');
    assert.equal(recorded[0]!.old_pk, 'T2');
  } finally { migrated.close(); }
});
