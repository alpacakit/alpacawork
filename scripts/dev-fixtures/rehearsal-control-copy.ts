/** Export the stopped production control database for an isolated rehearsal. */
import { randomUUID } from 'node:crypto';
import { chmodSync, constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { assertControlWriterAvailable, automationSecretsTables, controlDatabasePath, ControlStore, holdControlWriter, openControlMaintenanceDatabase } from '@alpacawork/db';
import { bundleLifecycle, listBundleAutomations } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { systemChangeReason } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { markRehearsal } from './fixture.ts';
import { closeRehearsalBundleRuns } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';

const sqlName = (value: string) => '"' + value.replaceAll('"', '""') + '"';

/** Copy a single committed snapshot without ever writing secret rows to a file. */
function copyControlWithoutSecrets(source: string, target: string): void {
  const output = new DatabaseSync(target);
  try {
    output.prepare('ATTACH DATABASE ? AS source').run(pathToFileURL(source).href + '?mode=ro');
    output.exec('PRAGMA foreign_keys=OFF; BEGIN');
    const schema = output.prepare(`SELECT type,name,sql FROM source.sqlite_schema
      WHERE sql IS NOT NULL AND substr(name,1,7)<>'sqlite_' ORDER BY rowid`).all() as
      { type: string; name: string; sql: string }[];
    // A virtual table creates its own storage tables, so those are neither created nor copied here.
    const shadows = new Set(output.prepare('PRAGMA source.table_list').all()
      .filter(row => row.type === 'shadow').map(row => String(row.name)));
    const tables = schema.filter(item => item.type === 'table' && !shadows.has(item.name));
    const virtual = tables.filter(item => item.sql.startsWith('CREATE VIRTUAL TABLE'));
    for (const item of tables) {
      output.exec(item.sql);
      if (virtual.includes(item) || automationSecretsTables.includes(item.name)) continue;
      const columns = output.prepare("SELECT name FROM pragma_table_xinfo(?,'source') WHERE hidden=0 ORDER BY cid")
        .all(item.name).map(row => sqlName(String(row.name))).join(',');
      const table = sqlName(item.name);
      output.exec(`INSERT INTO main.${table}(${columns}) SELECT ${columns} FROM source.${table}`);
    }
    // Triggers are installed after replaying already-validated rows.
    for (const item of schema.filter(item => item.type !== 'table')) output.exec(item.sql);
    // A search index is derived from the copied rows, through a view that exists only now.
    for (const { name } of virtual) output.exec(`INSERT INTO main.${sqlName(name)}(${sqlName(name)}) VALUES('rebuild')`);
    const version = Number(output.prepare('PRAGMA source.user_version').get()?.user_version);
    output.exec(`PRAGMA user_version=${version}; COMMIT`);
  } finally { output.close(); }
}

export function copyRehearsalControl(source: string, destination: string): void {
  source = realpathSync(source);
  destination = realpathSync(destination);
  if (source === destination || source.startsWith(destination + sep) || destination.startsWith(source + sep))
    throw new Error('Choose a separate rehearsal directory outside the original');

  const original = controlDatabasePath(source), target = controlDatabasePath(destination);
  const targetFolder = dirname(target);
  mkdirSync(targetFolder, { mode: 0o700, recursive: true });
  if (realpathSync(targetFolder) !== targetFolder) throw new Error('The rehearsal database folder must not be a symlink');

  assertControlWriterAvailable(source);
  const sourceDb = openControlMaintenanceDatabase(source, { busyTimeoutMs: 1000 }, true);
  const hasAutomations = (() => {
    try { return Boolean(sourceDb.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='automations'").get()); }
    finally { sourceDb.close(); }
  })();
  const workspace = randomUUID();
  const release = holdControlWriter(destination);
  let staging: string | undefined;
  try {
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      if (lstatSync(target + suffix, { throwIfNoEntry: false }))
        throw new Error('The rehearsal destination already has control database files');
    }
    staging = mkdtempSync(join(tmpdir(), 'alpacawork-private-rehearsal-'));
    const staged = controlDatabasePath(staging);
    mkdirSync(dirname(staged), { mode: 0o700 });
    copyControlWithoutSecrets(original, staged);

    if (hasAutomations) {
      const control = new ControlStore(staging);
      try {
        control.write(db => {
          const at = new Date();
          for (const automation of listBundleAutomations(db, null)) {
            if (automation.enabled || db.prepare("SELECT 1 FROM automation_runs WHERE automation_id=? AND state IN ('waiting','running')").get(automation.uuid))
              bundleLifecycle(db, staging!, automation, { kind: 'disabled' }, systemChangeReason('rehearsal_copy'), { kind: 'system' }, at);
          }
          closeRehearsalBundleRuns(db, at);
          db.prepare('UPDATE workspace_identity SET id=?').run(workspace);
        });
        control.connection.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE');
      } finally { control.close(); }
    } else {
      const db = openControlMaintenanceDatabase(staging, { busyTimeoutMs: 1000 }, false);
      try {
        db.exec('BEGIN IMMEDIATE');
        db.prepare('UPDATE workspace_identity SET id=?').run(workspace);
        db.exec('COMMIT');
        db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE');
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      } finally { db.close(); }
    }
    chmodSync(staged, 0o600);
    copyFileSync(staged, target, constants.COPYFILE_EXCL);
    markRehearsal(destination, workspace);
  } finally {
    try { if (staging) rmSync(staging, { recursive: true, force: true }); }
    finally { release(); }
  }
}

const usage = [
  'Usage: node scripts/dev-fixtures/rehearsal-control-copy.ts <stopped-source> <rehearsal-directory>',
  '',
  'Export a stopped control database to a separate rehearsal directory without modifying the source.',
  'The copy gets a new workspace identity; when automation tables exist, automations are disabled, pending signals are cleared, and secrets tables are emptied.',
].join('\n');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '-h' || args[0] === '--help')) {
    process.stdout.write(`${usage}\n`);
  } else if (args.length === 2 && !args[0]!.startsWith('-') && !args[1]!.startsWith('-')) {
    copyRehearsalControl(args[0]!, args[1]!);
  } else {
    process.stderr.write(`${usage}\n`);
    process.exitCode = 2;
  }
}
