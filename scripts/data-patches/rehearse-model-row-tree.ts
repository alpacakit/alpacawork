import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { controlDatabasePath, ControlStore } from '@alpacawork/db';
import { maintenance } from '../../apps/backend/test-dist/maintenance.js';
import type { inspectExecution } from '../../apps/backend/test-dist/runs/execution-control.js';
import { applyModelRowLayout } from './model-row-tree.ts';

const options = { busyTimeoutMs: 5000 };

async function snapshot(source: string, destination: string) {
  const db = new DatabaseSync(source, { readOnly: true, timeout: options.busyTimeoutMs });
  try {
    db.exec('BEGIN');
    db.prepare('SELECT count(*) FROM sqlite_schema').get();
    await backup(db, destination, { rate: 4096 });
    chmodSync(destination, 0o600);
  } finally { db.close(); }
}

// This copy has no execution files and is never served. Neutralize its captured execution
// state so the regular migration and patch still enforce their real quiescence checks.
function isolateExecution(filename: string, before: Awaited<ReturnType<typeof inspect>>) {
  const db = new DatabaseSync(filename);
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare(`UPDATE runs SET record=json_set(record,'$.state','cancelled','$.reason','stopped','$.ended_at',?)
      WHERE id IN (SELECT CAST(substr(value,2) AS INTEGER) FROM json_each(?))`)
      .run(new Date().toISOString(), JSON.stringify(before.unfinishedRuns));
    db.prepare(`UPDATE run_attempts SET diagnostic=json_object('kind','launch_aborted')
      WHERE attempt_id IN (SELECT value FROM json_each(?))`)
      .run(JSON.stringify(before.contractUsers.map(row => row.attemptId)));
    db.exec("DELETE FROM run_commands WHERE type IN ('stop','cancel-input') AND published=0; COMMIT");
  } finally { db.close(); }
}

async function inspect(root: string): Promise<ReturnType<typeof inspectExecution>> {
  return await maintenance(root, 'inspect') as ReturnType<typeof inspectExecution>;
}

const liveRows = `SELECT work,content->>'$.name' AS name,content->>'$.parent' AS parent
  FROM model_rule_versions AS row WHERE kind='row' AND content->>'$.deleted'=0
  AND version=(SELECT max(version) FROM model_rule_versions WHERE kind='row' AND work=row.work)`;

function verifyModelRows(db: DatabaseSync, changes: ReturnType<typeof applyModelRowLayout>) {
  const live = new Map(db.prepare(liveRows).all().map(row => [row.work, row]));
  for (const change of changes) {
    const row = live.get(change.work);
    const parent = row && live.get(row.parent);
    assert.equal(parent && `${parent.name}/${row.name}`, change.after, change.work);
  }
  return (['placements', 'requests'] as const).map(table => {
    const refs = db.prepare(`SELECT count(DISTINCT record.id) AS records, count(*) AS references_count,
      sum(CASE WHEN live.work IS NULL THEN 1 ELSE 0 END) AS unresolved
      FROM ${table} AS record, json_tree(record.model_pick) AS field
      LEFT JOIN (${liveRows}) AS live ON live.work=field.value
      WHERE field.key='work' AND field.type='text'`).get()!;
    assert.equal(Number(refs.unresolved ?? 0), 0, `${table} contains missing or deleted model rows`);
    return { table, records: refs.records, references: refs.references_count, unresolved: Number(refs.unresolved ?? 0) };
  });
}

async function rehearse(source: string) {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-model-row-rehearsal-'));
  try {
    const file = controlDatabasePath(root);
    mkdirSync(dirname(file), { mode: 0o700 });
    await snapshot(controlDatabasePath(source), file);
    const before = await inspect(root);
    isolateExecution(file, before);
    await maintenance(root, 'migrate');
    const store = new ControlStore(root, options);
    try {
      const changes = store.write(db => applyModelRowLayout(db, root));
      const references = store.read(db => verifyModelRows(db, changes));
      const state = await inspect(root);
      assert.deepEqual(state.unfinishedRuns, []);
      assert.deepEqual(state.contractUsers, []);
      assert.deepEqual(state.runtimeUsers, []);
      assert.equal(state.unpublishedStops, 0);
      const repeated = store.write(db => applyModelRowLayout(db, root));
      assert.deepEqual(repeated, []);
      return { migrations: { before: before.control.history.length, after: state.control.history.length },
        isolated: { runs: before.unfinishedRuns.length, attempts: before.contractUsers.length, stops: before.unpublishedStops },
        rows: changes.map(({ work, before, after }) => ({ id: work, before, after })), references,
        inspect: 'passed', repeatChanges: repeated.length };
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const [source, ...extra] = process.argv.slice(2);
if (!source || !isAbsolute(source) || extra.length)
  throw new Error('Usage: node scripts/data-patches/rehearse-model-row-tree.ts /absolute/source-workspace');
console.log(JSON.stringify({ ...await rehearse(source), copyRemoved: true }));
