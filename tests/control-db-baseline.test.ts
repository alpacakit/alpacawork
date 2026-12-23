/** Only the current control database version opens, and rejected databases remain unchanged. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { maintenance } from '@alpacawork/backend/test-dist/maintenance.js';
import { resetRecordWatch } from '@alpacawork/backend/test-dist/receiver/workspace-records-sql.js';
import {
  CONTROL_VERSION, packagedMigrations, ControlStore, controlDatabasePath, openControlDatabase,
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
