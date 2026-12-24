import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { packagedMigrations, prepareControlConnection } from '@alpacawork/db';
import { saveChangeReason } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { listPolicies, readPolicies, readPolicy, writePolicy } from '@alpacawork/backend/test-dist/control/policies.js';
import { readControl } from '@alpacawork/backend/test-dist/control/task-store.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { taskFlow } from './task-flow.fixture.ts';

test('the policies kept as project values move with every text and every change of their history', () => {
  const db = prepareControlConnection(new DatabaseSync(':memory:'));
  const at = (day: number) => `2026-01-0${day}T00:00:00Z`;
  for (const item of packagedMigrations('control')) {
    if (item.name.endsWith('_policy_versions')) {
      const task = db.prepare(`INSERT INTO tasks(id,kind,number,title,lifecycle,base_state,hold,revision,created_at,updated_at)
        VALUES(?,'project',?,?,'active','todo',0,1,?,?)`);
      for (const [id, number] of [['edited', 1], ['created', 2], ['untouched', 3], ['none', 4]] as const) task.run(id, number, id, at(1), at(1));
      const current = db.prepare("INSERT INTO task_values(task_id,field_id,value) VALUES(?,?,?)");
      current.run('edited', 'project_policy', '"three"');
      current.run('edited', 'project_summary', '"What it is for"');
      current.run('created', 'project_policy', '"first"');
      current.run('untouched', 'project_policy', '"as it was"');
      const change = (project: string, number: number, day: number, replaced: string | null, action: string) => {
        const version = db.prepare("INSERT INTO task_value_versions(task_id,field_id,replaced_at,value) VALUES(?,'project_policy',?,?)")
          .run(project, at(day), replaced).lastInsertRowid;
        db.prepare(`INSERT INTO change_history(at,kind,target_id,project,title,action,actor,task_version_id)
          VALUES(?,'project-policy',?,?,?,?,'human',?)`).run(Date.parse(at(day)), `P${number}`, `P${number}`, project, action, version);
      };
      // "one" was written before versions were kept; it was replaced, cleared and written again.
      change('edited', 1, 2, '"one"', 'updated');
      change('edited', 1, 3, '"two"', 'removed');
      change('created', 2, 3, null, 'created');
      change('edited', 1, 4, null, 'created');
    }
    db.exec(readFileSync(`packages/db/drizzle/control/${item.name}/migration.sql`, 'utf8'));
  }
  try {
    assert.deepEqual([...readPolicies(db, ['P1', 'P2', 'P3', 'P4']).values()].map(policy => [policy.project, policy.revision, policy.text, policy.savedAt]), [
      [null, 0, '', null], ['P1', 4, 'three', at(4)], ['P2', 1, 'first', at(3)], ['P3', 1, 'as it was', at(1)], ['P4', 0, '', null]]);
    assert.deepEqual([1, 2, 3].map(revision => readPolicy(db, 'P1', revision).text), ['one', 'two', '']);
    assert.deepEqual(db.prepare(`SELECT h.target_id,h.action,b.text AS before,a.text AS after FROM change_history h
      JOIN policy_versions a ON a.id=h.after_policy_version_id LEFT JOIN policy_versions b ON b.id=h.before_policy_version_id
      WHERE h.kind='policy' ORDER BY h.seq`).all().map(row => Object.values(row)), [
      ['P1', 'updated', 'one', 'two'], ['P1', 'removed', 'two', ''], ['P2', 'created', null, 'first'], ['P1', 'created', '', 'three']]);
    assert.deepEqual(db.prepare('SELECT field_id FROM task_values').all().map(row => row.field_id), ['project_summary']);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

test('a policy is saved over the revision last read, the global one and each project\'s own apart', async t => {
  const { root, project } = await taskFlow(t);
  const save = (scope: string | null, text: string, expectedRevision: number) => withControlWrite(root, (_tx, db) => {
    const at = new Date().toISOString();
    return writePolicy(db, { project: scope, text, expectedRevision, actor: { kind: 'human' }, at,
      reasonId: () => saveChangeReason(db, { at: Date.parse(at), actor: 'human', kind: 'policy/set', reason: 'Set in a test' }) });
  });
  const list = () => readControl(root, db => listPolicies(db, { texts: true }, () => true).policies
    .filter(policy => policy.revision > 0).map(({ project: scope, revision, text }) => [scope, revision, text]));
  await save(null, ' For everyone \n', 0);
  await save(project, 'For this one', 0);
  await assert.rejects(async () => save(null, 'Written over an unseen change', 0), { code: 'conflict' });
  assert.equal(await save(null, 'For everyone', 1), null, 'an unchanged save leaves no revision and no history');
  assert.deepEqual(list(), [[null, 1, 'For everyone'], [project, 1, 'For this one']]);
  await save(null, '', 1);
  assert.deepEqual(list(), [[null, 2, ''], [project, 1, 'For this one']]);
});
