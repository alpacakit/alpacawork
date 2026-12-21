import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { checkListResultSchema, checkWriteResultSchema, historyRestorePlanSchema, historyRestoreResultSchema } from '@alpacawork/contract';
import { PROBLEM_CODE } from '@alpacawork/core';
import { ControlStore, controlDatabasePath, packagedMigrationFiles, standardMigrationHistorySQL } from '@alpacawork/db';
import { bundleCommands } from '@alpacawork/backend/test-dist/automations/bundle-commands.js';
import { listChangeHistory, readChangeHistory, recordGitHistory } from '@alpacawork/backend/test-dist/control/change-history.js';
import { validateChangeReason } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { FileJournal } from '@alpacawork/backend/test-dist/control/file-journal.js';
import { maintenance } from '@alpacawork/backend/test-dist/maintenance.js';
import { callerWorkspace } from './coordinator-caller.fixture.ts';
import { currentTaskHash, seedFixtureTask } from './helpers/control-fixture.ts';

test('only a human caller can omit a configuration change reason', () => {
  assert.equal(validateChangeReason({ kind: 'human' }, undefined), null);
  assert.equal(validateChangeReason({ kind: 'human' }, ' \t '), null);
  for (const kind of ['run', 'coordinator', 'automation_agent_run', 'automation_coordinator_run', 'program'] as const) {
    assert.throws(() => validateChangeReason({ kind }, ' \n '), { code: 'invalid_input', issues: [{ path: 'reason', code: 'required', message: 'Provide a change reason' }] });
    assert.equal(validateChangeReason({ kind }, '  Revise the release procedure  '), 'Revise the release procedure');
  }
});

test('migrating a workspace preserves earlier model reasons and searchable history', async t => {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-reason-migration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = controlDatabasePath(root);
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  const at = '2026-12-20T01:00:00.000Z';
  let existed;
  try {
    db.exec(standardMigrationHistorySQL('control'));
    const record = db.prepare('INSERT INTO __drizzle_migrations(hash,created_at,name,applied_at) VALUES (?,?,?,?)');
    for (const migration of packagedMigrationFiles('control')) {
      if (migration.name === '20261221030900_configuration_change_reasons') break;
      for (const sql of migration.sql) db.exec(sql);
      record.run(migration.hash, migration.folderMillis, migration.name, at);
    }
    db.prepare(`INSERT INTO model_rule_versions
      (kind,role,work,version,content,state,origin,reason,change_id,created_at)
      VALUES ('order','*','*',1,'{"prefix":[]}','normal','user','Workspace default','original',?)`).run(at);
    existed = db.prepare("SELECT id,version,reason FROM model_rule_versions WHERE kind='order'").all();
    db.prepare(`INSERT INTO change_history(seq,at,kind,target_id,title,action,git_json)
      VALUES (47,?,'git','PR#17','Historic release annotation','referenced',?)`)
      .run(Date.parse(at), JSON.stringify({ type: 'pr', ref: 'PR#17', url: 'https://github.com/example/release/pull/17', status: 'open' }));
  } finally { db.close(); }

  await maintenance(root, 'migrate');
  const store = new ControlStore(root);
  try {
    const versions = store.read(connection =>
      connection.prepare("SELECT id,version,reason FROM model_rule_versions WHERE kind='order'").all());
    assert.deepEqual(versions, existed);
    assert.deepEqual(store.read(connection => connection.prepare('PRAGMA foreign_key_check').all()), []);
    const search = () => store.read(connection => listChangeHistory(connection, { q: 'release annotation', limit: 20 })).entries;
    assert.deepEqual(search().map(entry => entry.seq), [47]);
    store.write(connection => recordGitHistory(connection, {
      at: Date.parse(at) + 1, project: null, actor: null, task: null, title: 'New release annotation',
      git: { type: 'pr', ref: 'PR#18', url: 'https://github.com/example/release/pull/18', status: 'open' },
    }));
    assert.deepEqual(search().map(entry => entry.seq), [48, 47]);
  } finally { store.close(); }
});

test('bulk restore commits one reason with both settings and rolls everything back if the second write fails', async t => {
  const { root, project, start } = callerWorkspace(t);
  const { id: sourceTask } = seedFixtureTask(root, project, 'Synthetic release procedure');
  const url = await start();
  const store = new ControlStore(root);
  t.after(() => store.close());
  const post = (path: string, body: unknown, opId = randomUUID()) =>
    fetch(new URL(`/api/${path}`, url), { method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Alpacawork-Op-Id': opId } });
  const ok = async (request: Promise<Response>) => {
    const response = await request;
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const savePolicy = (policy: string) => post('commands/task/update', {
    task: project, values: { project_policy: policy }, expectedTaskHash: currentTaskHash(root, project),
    reason: 'Revise the release calendar',
  });
  const catalog = checkListResultSchema.parse(await ok(fetch(new URL(`/api/commands/checklist/list?project=${project}`, url))));
  const folder = checkWriteResultSchema.parse(await ok(post('commands/checklist/folder/set', {
    project, path: 'Release', when: 'Before release', expectedRevision: catalog.projects.find(entry => entry.project === project)!.revision,
    reason: 'Group release checks',
  })));
  const check = checkWriteResultSchema.parse(await ok(post('commands/checklist/set', {
    project, path: 'Release', when: 'Before release', text: 'Review the release', pass: 'Review is recorded', how: 'self',
    expectedRevision: folder.revision, sourceTasks: [sourceTask], reason: 'Record the release review',
  })));
  await ok(savePolicy('Review before release.'));
  const baseline = store.read(db => Number(db.prepare('SELECT max(seq) AS seq FROM change_history').get()!.seq));
  await ok(post('commands/checklist/set', {
    project, check: check.entry, pass: 'Review and approval are recorded', expectedRevision: check.revision,
    reason: 'Require approval too',
  }));
  await ok(savePolicy('Review and approve before release.'));
  const plan = historyRestorePlanSchema.parse(await ok(post('change-history/restore-plan', { mode: 'point', seq: baseline })));
  const selections = plan.items.filter(item => item.status === 'ready');
  assert.equal(selections.length, 2);
  const reason = 'Release postponed. Restore the review-only procedure.';
  const input = { ...plan.request, token: plan.token, reason,
    items: selections.map(({ entry, expected }) => ({ seq: entry.seq, expected })) };
  const snapshot = () => store.read(db => db.prepare(`SELECT
    (SELECT count(*) FROM change_operations) AS operations,
    (SELECT count(*) FROM change_reasons) AS reasons,
    (SELECT count(*) FROM change_history) AS entries,
    (SELECT count(*) FROM check_catalog_events) AS checkVersions,
    (SELECT count(*) FROM task_value_versions) AS policyVersions
  `).get());

  const before = snapshot();
  store.write(db => db.exec(`CREATE TRIGGER fail_policy_restore BEFORE INSERT ON change_history
    WHEN NEW.kind='project-policy' AND NEW.action='restored'
    BEGIN SELECT RAISE(ABORT,'simulated policy write failure'); END`));
  assert.equal((await post('change-history/restore', input)).status, 503);
  assert.deepEqual(snapshot(), before);
  store.write(db => db.exec('DROP TRIGGER fail_policy_restore'));

  const opId = randomUUID();
  const result = historyRestoreResultSchema.parse(await ok(post('change-history/restore', input, opId)));
  assert.equal(result.restored.length, 2);
  assert.deepEqual(await ok(post('change-history/restore', input, opId)), result);
  assert.equal((await post('change-history/restore', { ...input, reason: 'Another reason' }, opId)).status, 409);
  assert.equal(snapshot()!.reasons, Number(before!.reasons) + 1);
  for (const seq of result.restored) {
    const detail = store.read(db => readChangeHistory(db, seq, () => true));
    assert.deepEqual(detail.reason, { status: 'recorded', source: 'user', text: reason });
    assert.equal(detail.relatedEntries?.length, 1);
    assert.ok(detail.changes.length);
    const onlyThisTarget = store.read(db => readChangeHistory(db, seq, scope => scope.kind === detail.entry.target.kind));
    assert.deepEqual(onlyThisTarget.reason, { status: 'restricted' });
    assert.equal(onlyThisTarget.relatedEntries, undefined);
  }
});

test('an interrupted automation review reserves its operation ID until the same save completes', async t => {
  const { root, project, start } = callerWorkspace(t);
  const { id: task } = seedFixtureTask(root, project, 'Synthetic release');
  const store = new ControlStore(root);
  t.after(() => store.close());
  const url = await start();
  const opId = randomUUID();
  const reason = 'Schedule the weekly release notice';
  const input = { name: 'Weekly notice', under: project, reason, files: [{ path: 'main.ts', source: `
export const config = { on: { event: 'signal' }, timezone: 'UTC', limits: { perDay: 1 } };
/** Produce the weekly release notice. */
export async function run() { return { summary: 'ok' }; }
` }] };
  let reviewAttempts = 0;
  const bundleReviews = { ensure: async () => {
    reviewAttempts++;
    if (reviewAttempts === 1) throw new Error('interrupted after settings were saved');
  } } as NonNullable<Parameters<typeof bundleCommands['automation/new']['run']>[2]['bundleReviews']>;
  const context = { actor: { kind: 'human' }, caller: () => ({ kind: 'human' }), opId, bundleReviews } as const;
  const save = (request = input) => bundleCommands['automation/new'].run(root, request, context);
  await assert.rejects(save(), /interrupted after settings were saved/);
  const history = () => store.read(db => db.prepare("SELECT seq FROM change_history WHERE kind='automation' AND project=?").all(project));
  const [entry] = history();
  assert(entry);
  assert.deepEqual(store.read(db => readChangeHistory(db, Number(entry.seq), () => true)).reason, {
    status: 'recorded', source: 'user', text: reason,
  });
  const operation = () => fetch(new URL(`/api/commands/operation/get?opId=${opId}`, url)).then(response => response.json());
  assert.equal((await operation()).state, 'committed_pending_delivery');
  const belongsToAnotherWrite = (error: unknown) => (error as { code?: string }).code === PROBLEM_CODE.idempotencyConflict;
  await assert.rejects(save({ ...input, reason: 'Schedule a different notice' }), belongsToAnotherWrite);
  assert.throws(() => store.writeOperation({ opId, operation: 'task/update', fingerprint: 'other' },
    () => ({ status: 200, body: {} })), belongsToAnotherWrite);
  assert.throws(() => new FileJournal(root).putTaskFile({
    task, name: 'notes.txt', opId, bytes: Buffer.from('Synthetic release notes'), result: {},
    grant: () => ({ actor: { kind: 'human' }, task }),
  }), belongsToAnotherWrite);
  const saved = await save();
  assert.deepEqual(await save(), saved);
  assert.equal(reviewAttempts, 2);
  assert.deepEqual(history(), [entry]);
  assert.equal((await operation()).state, 'committed');
});
