/** Fresh control databases retain the migration evidence guards. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateResultDecisions } from '@alpacawork/backend/test-dist/control/result-decisions-migration.js';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { controlDatabasePath, databaseMigrationHistory, openControlMaintenanceDatabase, openDatabase } from '@alpacawork/db';
import { validateMigrationEvidence } from '../packages/db/src/control-migration-snapshot.ts';
const DROP_EVIDENCE_SQL = '20261108010000_drop_task_values_evidence';

test('a new database takes the step with no record to remove and keeps the delete guards', t => {
  const root = mkdtempSync(join(tmpdir(), 'task-values-fresh-'));
  mkdirSync(join(root, '.alpacawork')); t.after(() => rmSync(root, { recursive: true, force: true }));
  openDatabase(controlDatabasePath(root), 'control', { busyTimeoutMs: 1000 }).$client.close();
  const db = openControlMaintenanceDatabase(root, { busyTimeoutMs: 1000 }, true);
  try {
    assert.ok(databaseMigrationHistory(db, 'control').some(row => row.name === DROP_EVIDENCE_SQL));
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE 'control_migration_%_delete' ORDER BY name").all()
      .map(row => String(row.name)), ['control_migration_evidence_delete', 'control_migration_sources_delete']);
    validateMigrationEvidence(db);
  } finally { db.close(); }
});

test('the reason migration preserves legacy fix topics and restores immutable history', () => {
  const db = new DatabaseSync(':memory:');
  db.function('alpacawork_data_migration', _name => 0);
  try {
    const source = new URL('../packages/db/drizzle/control/', import.meta.url);
    const migration = '20261126020000_action_reasons';
    const sql = (name: string) => readFileSync(new URL(`${name}/migration.sql`, source), 'utf8');
    for (const name of readdirSync(source).sort()) if (name < migration) db.exec(sql(name));
    const at = '2026-11-26T00:00:00.000Z';
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,revision,created_at,updated_at)
      VALUES ('project','project',1,NULL,NULL,'Project','active','todo',0,1,?,?)`).run(at, at);
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,revision,created_at,updated_at,analysis_subject)
      VALUES ('task','task',2,'project','project','Task','active','todo',0,1,?,?,?)`)
      .run(at, at, JSON.stringify({ kind: 'cause', key: 'review_flow' }));
    db.prepare("INSERT INTO agents(id,created_at) VALUES ('agent',?)").run(at);
    db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at)
      VALUES ('placement','T2','agent','codex',1,1,?)`).run(at);
    db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
      VALUES ('request','T2','placement',1,'hash','new','Work','instruction','{"kind":"human"}',?,'queued')`).run(at);
    const old = { id: 'request:label', kind: 'request_labeled', at, actor: { kind: 'human' }, title: null, description: null,
      fromState: null, toState: null, label: { request: 'request', kind: 'fix', fixes: ['look_feel', 'review_flow'] } };
    db.prepare("INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,'task',0,?)").run(old.id, JSON.stringify(old));
    db.exec(sql(migration));
    const row = db.prepare("SELECT reason FROM requests WHERE id='request'").get()!;
    assert.equal(db.prepare('SELECT id FROM task_log WHERE id=?').get(old.id), undefined);
    assert.deepEqual(JSON.parse(String(row.reason)), { taken: { code: 'fix', cause: 'other',
      aspects: ['look_feel', 'presentation'], note: 'migrated', of: null } });
    assert.equal(db.prepare("SELECT json_extract(analysis_subject,'$.key') AS key FROM tasks WHERE id='task'").get()?.key, 'presentation');
    assert.throws(() => db.prepare("UPDATE requests SET reason=NULL WHERE id='request'").run(), /immutable/);
    db.prepare("INSERT INTO task_log(id,task_id,ordinal,entry) VALUES ('history','task',0,?)")
      .run(JSON.stringify({ ...old, id: 'history', kind: 'body_updated', label: undefined }));
    assert.throws(() => db.prepare("DELETE FROM task_log WHERE id='history'").run(), /immutable/);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

test('the decision migration keeps the result known at the decision time and preserves unrelated reasons', () => {
  const db = new DatabaseSync(':memory:');
  db.function('alpacawork_data_migration', name => {
    if (name === 'result-decisions-v1') migrateResultDecisions(db);
    return 0;
  });
  try {
    const source = new URL('../packages/db/drizzle/control/', import.meta.url);
    const migration = '20261202070000_result_decisions';
    const sql = (name: string) => readFileSync(new URL(`${name}/migration.sql`, source), 'utf8');
    for (const name of readdirSync(source).sort()) if (name < migration) db.exec(sql(name));
    const at = '2026-12-02T00:00:00.000Z';
    db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,revision,created_at,updated_at)
      VALUES ('project','project',1,NULL,NULL,'Project','active','todo',0,1,?,?),
             ('task','task',2,'project','project','Task','active','done',0,7,?,?)`).run(at, at, at, at);
    db.prepare("INSERT INTO agents(id,created_at) VALUES ('agent',?)").run(at);
    db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at)
      VALUES ('placement','T2','agent','codex',1,1,?)`).run(at);
    const request = db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state,reason)
      VALUES (?,'T2','placement',1,?,'new','Continue','instruction','{"kind":"human"}',?,'queued',?)`);
    request.run('Q1', 'b'.repeat(64), '2026-12-01T23:00:00.000Z', null);
    for (const [id, code, of] of [['Q2', 'new_request', 'Q1'], ['Q3', 'addition', null], ['Q4', 'adopted', 'Q1']] as const)
      request.run(id, 'b'.repeat(64), at, JSON.stringify({ taken: { code, cause: null, aspects: [], of }, placed: { code: 'policy' } }));
    const run = db.prepare('INSERT INTO runs(id,record) VALUES (?,?)');
    for (const [attempt, ended_at] of ['2026-12-01T23:30:00.000Z', '2026-12-02T00:30:00.000Z'].entries())
      run.run(attempt + 1, JSON.stringify({ id: `R${attempt + 1}`, attempt, state: 'succeeded', role: 'owner',
        task: 'T2', placementId: 'placement', requestId: 'Q1', ended_at }));
    const actor = { kind: 'human' };
    const rows = [
      { id: 'first-result', kind: 'reported', fromState: 'doing', toState: 'done', runId: 'R1', at: '2026-12-01T23:25:00.000Z' },
      { id: 'submission', kind: 'reported', fromState: 'done', toState: 'waiting' },
      { id: 'approval', kind: 'review_approved', fromState: 'waiting', toState: 'done' },
      { id: 'adjust', kind: 'reported', fromState: 'done', toState: 'done', reason: {
        taken: { code: 'dropped', cause: 'shortfall', aspects: ['scope'], of: null },
        trigger: { code: 'found', fields: ['goal'] },
      }, actor: { kind: 'placement', placementId: 'placement' } },
    ];
    for (const [i, row] of rows.entries()) db.prepare("INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,'task',?,?)")
      .run(row.id, i, JSON.stringify({ actor, at, title: null, description: null, ...row }));
    db.exec(sql(migration));
    assert.deepEqual(db.prepare(`SELECT source_id,code,subject_request_id,subject_run_id,subject_log_id,actor_task_id,actor_run_id
      FROM result_decisions ORDER BY rowid`)
      .all().map(Object.values), [
      ['Q2', 'continue', 'Q1', 'R1', 'first-result', null, null],
      ['Q3', 'continue', null, null, null, null, null],
      ['Q4', 'adopted', 'Q1', 'R1', 'first-result', null, null],
      ['approval', 'adopted', null, null, 'submission', null, null],
      ['adjust', 'dropped', null, null, null, 'T2', null],
    ]);
    assert.deepEqual(JSON.parse(String(db.prepare("SELECT reason FROM requests WHERE id='Q2'").get()?.reason)), { placed: { code: 'policy' } });
    assert.deepEqual(JSON.parse(String(db.prepare("SELECT entry FROM task_log WHERE id='adjust'").get()?.entry)).reason, {
      trigger: { code: 'found', fields: ['goal'] },
    });
    assert.equal(db.prepare("SELECT revision FROM tasks WHERE id='task'").get()?.revision, 7);
    assert.throws(() => db.exec("UPDATE result_decisions SET code='fix' WHERE source_id='approval'"), /immutable/);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});
