/** The oracle reads committed table rows independently of the writer, its scopes and its touch calls. */
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import { controlDatabasePath, type ChangeKey, type ChangeLog } from '@alpacawork/db';
import { recordKeyTables, recordTableKeyOfRow } from '@alpacawork/backend/test-dist/receiver/workspace-records-sql.js';
import { unobservedColumns, unobservedTables } from './control-write-inventory.ts';

type Row = Record<string, SQLOutputValue>;
const automationId = (db: DatabaseSync, uuid: SQLOutputValue) =>
  String(db.prepare('SELECT external_id FROM automations WHERE id=?').get(uuid)!.external_id);
const automationKey = (db: DatabaseSync, uuid: SQLOutputValue): ChangeKey =>
  ({ kind: 'automation', id: automationId(db, uuid) });
const automationRunKey = (db: DatabaseSync, uuid: SQLOutputValue, number: SQLOutputValue): ChangeKey =>
  ({ kind: 'automation_run', id: JSON.stringify([automationId(db, uuid), number]) });
const operationKeys = (r: Row, db: DatabaseSync): ChangeKey[] => {
  if (r.automation_id == null || r.run_number == null) return [];
  const run = db.prepare('SELECT number FROM automation_runs WHERE automation_id=? AND number=?').get(r.automation_id, r.run_number);
  return run ? [automationRunKey(db, r.automation_id, r.run_number)] : [];
};
const destinationKeys = (r: Row, db: DatabaseSync): ChangeKey[] => db.prepare(
  'SELECT external_id FROM automations WHERE project_task_id=? AND deleted=0',
).all(r.project_task_id!).map(row => ({ kind: 'automation', id: String(row.external_id) }));
const deliverableKey = (id: SQLOutputValue): ChangeKey => ({ kind: 'deliverable', id: String(id) });
const versionKey = (r: Row, db: DatabaseSync) => deliverableKey(db.prepare(
  'SELECT deliverable_id FROM deliverable_versions WHERE id=?',
).get(r.version_id!)!.deliverable_id!);
const ledgerKeyOf: Record<string, (row: Row) => ChangeKey> = Object.fromEntries(
  recordKeyTables.map(table => [table, (row: Row) => recordTableKeyOfRow(table, row)!]),
);
const keyOf: Record<string, (row: Row, db: DatabaseSync) => ChangeKey | ChangeKey[]> = {
  ...ledgerKeyOf,
  deliverable_checks: r => deliverableKey(r.deliverable_id!),
  version_parts: versionKey,
  verdict_versions: versionKey,
  version_addresses: versionKey,
  automations: r => ({ kind: 'automation', id: String(r.external_id) }),
  scoped_settings: r => ({ kind: 'scoped_settings', id: String(r.scope) }),
  policy_versions: r => ({ kind: 'policy', id: String(r.project ?? 'global') }),
  automation_versions: (r, db) => automationKey(db, r.automation_id!),
  automation_destinations: destinationKeys,
  automation_destination_secrets: destinationKeys,
  automation_secrets: (r, db) => automationKey(db, r.automation_id!),
  automation_changes: (r, db) => automationKey(db, r.automation_id!),
  automation_runs: (r, db) => automationRunKey(db, r.automation_id!, r.number!),
  automation_passes: r => ({ kind: 'automation_pass', id: String(r.id) }),
  automation_pass_steps: r => ({ kind: 'automation_pass', id: String(r.pass_id) }),
  automation_results: (r, db) => automationKey(db, r.automation_id!),
  automation_run_data: (r, db) => automationRunKey(db, r.automation_id!, r.run_number!),
  automation_signal_items: (r, db) => automationRunKey(db, r.automation_id!, r.run_number!),
  automation_previews: (r, db) => r.automation_id == null || r.result == null ? [] : [automationKey(db, r.automation_id)],
  automation_operations: operationKeys,
  automation_operation_data: (r, db) => operationKeys(db.prepare('SELECT * FROM automation_operations WHERE id=?').get(r.operation_id!)!, db),
  automation_task_inputs: r => ({ kind: 'task', id: String(r.task_id) }),
  task_log_question: r => ({ kind: 'log', id: String(r.log_id) }),
  // A compaction is its Run's fact.
  compactions: r => ({ kind: 'run', id: `R${r.run_no}` }),
  // Inserted with the Request that accepts the resumption.
  resume_acceptances: r => ({ kind: 'request', id: String(r.request_id) }),
  task_start_grants: r => ({ kind: 'start_grant', id: String(r.request_id) }),
  task_stop_epochs: r => ({ kind: 'stop_epoch', id: String(r.task_id) }),
  run_events: r => ({ kind: 'run', id: `R${r.run_id}` }),
  coordinator_changes: r => ({ kind: 'request', id: String(r.request_id) }),
  coordinator_resets: r => ({ kind: 'conversation', id: String(r.conversation_id) }),
  // What says that a check is under way.
  checklist_starts: (r, db) => ({ kind: 'checklist', id: String(db.prepare('SELECT external_id FROM tasks WHERE id=?').get(r.task_id!)!.external_id) }),
  checklist_reviews: (r, db) => ({ kind: 'checklist', id: String(db.prepare('SELECT task_id FROM requests WHERE id=?').get(r.request_id!)!.task_id) }),
  field_defs: r => ({ kind: 'field_def', id: String(r.id) }),
};
const identify = (key: ChangeKey) => JSON.stringify([key.kind, key.id]);
type Snapshot = Map<string, Map<string, { text: string; keys: ChangeKey[] }>>;
function snapshot(root: string): Snapshot {
  const db = new DatabaseSync(controlDatabasePath(root), { readOnly: true });
  try {
    db.exec('BEGIN');
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => String(r.name));
    for (const table of tables) assert.notEqual(Boolean(keyOf[table]), unobservedTables.has(table),
      `Table must be classified exactly once: ${table}`);
    assert.deepEqual(tables.filter(t => keyOf[t]).sort(), Object.keys(keyOf).sort(), 'tracked tables must exist');
    const all: Snapshot = new Map();
    for (const table of tables.filter(t => keyOf[t])) {
      const rows = new Map<string, { text: string; keys: ChangeKey[] }>();
      for (const row of db.prepare(`SELECT rowid AS __rowid, * FROM "${table}"`).all()) {
        const ignored = new Set(unobservedColumns[table] ?? []);
        const data = Object.fromEntries(Object.entries(row).filter(([column]) => column !== '__rowid' && !ignored.has(column)));
        const keys = keyOf[table]!(row, db);
        rows.set(String(row.__rowid), { text: JSON.stringify(data), keys: Array.isArray(keys) ? keys : [keys] });
      }
      all.set(table, rows);
    }
    return all;
  } finally { db.close(); }
}
export function changeAudit(root: string, log: ChangeLog) {
  let before = snapshot(root), serial = 0;
  const stop = log.register('audit');
  return {
    close: stop,
    async step<T>(name: string, operation: () => T | Promise<T>, pendingKinds: readonly string[] = []): Promise<{ result: T; pending: string[] }> {
      let result!: T, failure: unknown;
      try { result = await operation(); } catch (error) { failure = error; }
      const after = snapshot(root), read = log.read('audit');
      assert.equal(read.kind, 'changes', `${name}: audit journal overflow`);
      if (read.kind !== 'changes') throw new Error('Audit overflow');
      const touched = new Set(read.batches.flatMap(batch => batch.keys.map(identify))), pending: string[] = [];
      for (const [table, oldRows] of before) {
        const rows = after.get(table)!;
        for (const id of new Set([...oldRows.keys(), ...rows.keys()])) {
          const old = oldRows.get(id), next = rows.get(id);
          if (old?.text === next?.text) continue;
          const changedKeys = new Map([...(old?.keys ?? []), ...(next?.keys ?? [])].map(key => [identify(key), key]));
          for (const [identity, key] of changedKeys) {
            if (touched.has(identity)) continue;
            const message = `${++serial}: ${name}: missing ${table} ${identity}`;
            if (pendingKinds.includes(key.kind)) pending.push(message);
            else assert.fail(message);
          }
        }
      }
      before = after;
      log.acknowledge('audit', read.through);
      if (failure !== undefined) throw failure;
      return { result, pending };
    },
  };
}
