import { join } from 'node:path';
import { controlDatabasePath, checkDatabaseFiles, openControlMaintenanceDatabase, holdControlWriter, assertControlQuiescent,
  migrateExistingDatabase, packagedMigrations } from '@alpacawork/db';
import { FileWriter } from './raw/storage.js';
import { snapshotGroup, inspectRecoveryFiles } from './release/recovery-data.js';
import { inspectExecution } from './runs/execution-control.js';
/** One capacity-reclamation path for a just-committed migration and explicit stopped upkeep. */
function compactControl(root: string): void {
  assertControlQuiescent(root);
  const db = openControlMaintenanceDatabase(root, { busyTimeoutMs: 1000 }, false);
  try {
    const checkpoint = () => {
      if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy !== 0)
        throw new Error('Control compaction checkpoint is busy');
    };
    checkpoint(); db.exec('VACUUM'); checkpoint();
  } finally { db.close(); }
}

/** Serve's stopped modes acquire the same writer lifetime before opening SQLite. */
export async function maintenance(root: string, mode: 'inspect' | 'migrate' | 'compact' | 'recovery-snapshot' | 'recovery-files', destination?: string, snapshotFiles: readonly string[] = []) {
  if (mode === 'recovery-snapshot') {
    if (!destination) throw new Error('Snapshot destination required');
    return snapshotGroup(root, destination, snapshotFiles);
  }
  const release = holdControlWriter(root);
  try {
    if (mode === 'recovery-files') {
      const writer = new FileWriter(root);
      try { return await writer.exclusive(async () => inspectRecoveryFiles(root)); } finally { writer.close(); }
    }
    const inspect = () => {
      checkDatabaseFiles(join(root, '.alpacawork', 'host.sqlite'), false);
      const db = openControlMaintenanceDatabase(root, { busyTimeoutMs: 1000 }, true);
      try { return inspectExecution({ root, connection: db }); }
      finally { db.close(); }
    };
    // Authenticate both histories before any writable opening. A same-schema switch is
    // a true no-op even with live Runs; either pending history requires natural completion.
    const before = inspect();
    const controlPending = before.control.history.length !== packagedMigrations('control').length;
    const hostPending = before.host !== null && before.host.length !== packagedMigrations('host').length;
    if ((mode === 'compact' || mode === 'migrate' && (controlPending || hostPending)) && before.unfinishedRuns.length)
      throw new Error('Database maintenance deferred until all Runs naturally end: ' + before.unfinishedRuns.join(', '));
    if (mode === 'compact') {
      if (controlPending || hostPending) throw new Error('Complete database migration before explicit compaction');
      compactControl(root);
      return inspect();
    }
    if (mode === 'migrate') {
      if (controlPending) {
        if (before.contractUsers.length || before.runtimeUsers.length || before.unpublishedStops)
          throw new Error('Database migration deferred until execution receipts/import/leases are settled');
        migrateExistingDatabase(controlDatabasePath(root), 'control', { busyTimeoutMs: 1000 });
        try { compactControl(root); }
        catch (cause) {
          throw new Error('Control migration committed but compaction failed; resume the same release switch to restore service, then use stopped maintenance compact to reclaim space', { cause });
        }
      }
      if (hostPending) migrateExistingDatabase(join(root, '.alpacawork', 'host.sqlite'), 'host', { busyTimeoutMs: 1000 });
      if (controlPending || hostPending) return inspect();
    }
    return before;
  } finally { release(); }
}
