/** Only the current control database version opens, and rejected databases remain unchanged. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { ProjectionVersion } from '@alpacawork/contract/control';
import { maintenance } from '@alpacawork/backend/test-dist/maintenance.js';
import { emptyWorkspaceRecords } from '@alpacawork/backend/test-dist/receiver/workspace-records.js';
import { recordChangeTriggerSpecs, resetRecordWatch } from '@alpacawork/backend/test-dist/receiver/workspace-records-sql.js';
import {
  CONTROL_VERSION, packagedMigrations, ControlStore, controlDatabasePath, openControlDatabase, openReadPointObserver,
  controlSchemaDifference, controlSchemaFingerprint, shippedControlSchemaFingerprint,
} from '@alpacawork/db';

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
    assert.equal(controlSchemaFingerprint(migrated), shippedControlSchemaFingerprint(),
      'migrated pre-record_changes DB must match shippedControlSchemaFingerprint()');
    assert.deepEqual(controlSchemaDifference(migrated), []);

    const observer = openReadPointObserver(root);
    const loaded = (() => { try { return emptyWorkspaceRecords(root).load(migrated, 1 as ProjectionVersion, observer.marks()); } finally { observer.close(); } })();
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

test('resetRecordWatch recreates record_changes and ledger triggers only, preserving user triggers on ledger tables while dropping triggers on record_changes', t => {
  const root = fresh(t, 'reset-watch-scope');
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 }, false, true);
  try {
    assert.equal(controlSchemaFingerprint(db), shippedControlSchemaFingerprint());
    assert.deepEqual(controlSchemaDifference(db), []);

    // Add user triggers on a ledger table (including one starting with `record_changes_`) and a trigger attached to `record_changes` itself.
    db.exec('CREATE TRIGGER user_tasks_audit AFTER INSERT ON tasks BEGIN SELECT 1; END');
    db.exec('CREATE TRIGGER record_changes_custom AFTER INSERT ON tasks BEGIN SELECT 1; END');
    db.exec('CREATE TRIGGER on_record_changes_note AFTER INSERT ON record_changes BEGIN SELECT 1; END');
    // Break a ledger trigger and replace record_changes with a malformed schema.
    db.exec('DROP TRIGGER record_changes_tasks_u');
    db.exec('DROP TRIGGER record_changes_tasks_i');
    db.exec('CREATE TRIGGER record_changes_tasks_i AFTER INSERT ON tasks BEGIN SELECT 1; END');
    db.exec('DROP TABLE record_changes');
    db.exec('CREATE TABLE record_changes (seq INTEGER PRIMARY KEY, tbl TEXT NOT NULL) STRICT');
    db.exec('CREATE TRIGGER attached_to_record_changes AFTER INSERT ON record_changes BEGIN SELECT 1; END');

    assert.notEqual(controlSchemaFingerprint(db), shippedControlSchemaFingerprint());
    resetRecordWatch(db);

    const triggerNames = (db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger'").all() as Array<{ name: string }>).map(r => r.name);
    assert.ok(triggerNames.includes('user_tasks_audit'), 'user trigger on ledger table must be preserved');
    assert.ok(triggerNames.includes('record_changes_custom'), 'user trigger named record_changes_* on ledger table must be preserved');
    assert.ok(!triggerNames.includes('on_record_changes_note'), 'trigger attached to record_changes must be dropped');
    assert.ok(!triggerNames.includes('attached_to_record_changes'), 'trigger attached to replaced record_changes must be dropped');
    assert.deepEqual(controlSchemaDifference(db), ['record_changes_custom', 'user_tasks_audit']);

    // Once user triggers are dropped, the schema matches the shipped schema exactly.
    db.exec('DROP TRIGGER user_tasks_audit');
    db.exec('DROP TRIGGER record_changes_custom');
    assert.equal(controlSchemaFingerprint(db), shippedControlSchemaFingerprint());
    assert.deepEqual(controlSchemaDifference(db), []);

    // A user trigger named `sqliteX...` (matching LIKE 'sqlite_%' if `_` is unescaped) must still be detected.
    db.exec('CREATE TRIGGER sqliteXcleanup AFTER UPDATE ON tasks BEGIN SELECT 1; END');
    assert.notEqual(controlSchemaFingerprint(db), shippedControlSchemaFingerprint(),
      'user trigger sqliteXcleanup must change schema fingerprint');
    assert.deepEqual(controlSchemaDifference(db), ['sqliteXcleanup']);
    db.exec('DROP TRIGGER sqliteXcleanup');
    assert.equal(controlSchemaFingerprint(db), shippedControlSchemaFingerprint());

    // Whitespace or punctuation changes inside SQL string literals must change the fingerprint.
    const originalTrigger = String(db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='record_changes_tasks_d'").get()!.sql);
    const alteredTrigger = originalTrigger.replace("'tasks'", "'tasks  '");
    assert.notEqual(alteredTrigger, originalTrigger);
    db.exec('DROP TRIGGER record_changes_tasks_d');
    db.exec(alteredTrigger);
    assert.notEqual(controlSchemaFingerprint(db), shippedControlSchemaFingerprint(),
      'whitespace inside SQL string literal must not be normalized away');
    assert.deepEqual(controlSchemaDifference(db), ['record_changes_tasks_d']);
    resetRecordWatch(db);
    assert.equal(controlSchemaFingerprint(db), shippedControlSchemaFingerprint());
  } finally { db.close(); }
});

test('product code, migrations, and migrated control schema never use SQLite REPLACE syntax', t => {
  const replacePattern = /\b(?:(?:INSERT|UPDATE)\s+OR\s+REPLACE|REPLACE\s+INTO|ON\s+CONFLICT\s+REPLACE)\b/i;
  const repoRoot = new URL('..', import.meta.url).pathname;
  const collectFiles = (dir: string, suffix: string, out: string[]) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) collectFiles(full, suffix, out);
      else if (full.endsWith(suffix)) out.push(full);
    }
  };
  const files: string[] = [];
  for (const area of ['apps', 'packages']) {
    for (const pkg of readdirSync(join(repoRoot, area))) {
      const src = join(repoRoot, area, pkg, 'src');
      try { if (statSync(src).isDirectory()) collectFiles(src, '.ts', files); } catch { /* no src */ }
    }
  }
  collectFiles(join(repoRoot, 'packages/db/drizzle'), 'migration.sql', files);
  assert.ok(files.length > 0, 'must scan product source and migration files');
  const violations: string[] = [];
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    if (replacePattern.test(content)) violations.push(file.slice(repoRoot.length));
  }
  assert.deepEqual(violations, [],
    `SQLite REPLACE syntax is forbidden in product code and migrations (reusing identifiers via REPLACE causes delta catch-up to miss child rows): ${violations.join(', ')}`);

  const root = fresh(t, 'no-replace-schema');
  const db = openControlDatabase(root, { busyTimeoutMs: 1000 }, false, true);
  try {
    const tables = db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND sql IS NOT NULL").all() as Array<{ name: string; sql: string }>;
    const badTables = tables.filter(row => /\bON\s+CONFLICT\s+REPLACE\b/i.test(row.sql)).map(row => row.name);
    assert.deepEqual(badTables, [],
      `Migrated control schema tables must not declare ON CONFLICT REPLACE (reusing identifiers via REPLACE causes delta catch-up to miss child rows): ${badTables.join(', ')}`);
  } finally { db.close(); }
});
