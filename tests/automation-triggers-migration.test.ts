import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { automationEventSchema, automationOnSchema } from '@alpacawork/contract/automation-program';
import { controlDatabasePath, ControlStore, packagedMigrationFiles, standardMigrationHistorySQL } from '@alpacawork/db';
import { maintenance } from '@alpacawork/backend/test-dist/maintenance.js';

const at = '2026-12-20T09:00:00.000Z';

/** The schema just before the triggers changed, with one automation started by requests to a member who became the owner. */
function precedingWorkspace(root: string) {
  const path = controlDatabasePath(root);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
    db.exec(standardMigrationHistorySQL('control'));
    for (const migration of packagedMigrationFiles('control')) {
      if (migration.name === '20261226100000_automation_triggers') break;
      for (const sql of migration.sql) db.exec(sql);
      db.prepare('INSERT INTO __drizzle_migrations(hash,created_at,name,applied_at) VALUES (?,?,?,?)')
        .run(migration.hash, migration.folderMillis, migration.name, at);
    }
    const task = db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,settings,lifecycle,base_state,hold,revision,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,'active','todo',0,1,?,?)`);
    task.run('workspace', 'project', 1, null, null, 'Workspace', '{"color":"#596f8a"}', at, at);
    task.run('project', 'project', 2, 'workspace', null, 'Synthetic project', '{"color":"#55785d"}', at, at);
    task.run('parent', 'task', 3, 'project', 'project', 'Parent', null, at, at);
    task.run('child', 'task', 4, 'parent', 'project', 'Child', null, at, at);
    db.prepare('UPDATE task_sequence SET next_number=5').run();
    db.prepare("INSERT INTO agents(id,created_at) VALUES ('inert',?)").run(at);
    db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at) VALUES ('seat','T4','inert','claude',1,2,?)`).run(at);
    let ordinal = 0;
    const placed = (effect: 'member' | 'responsible') => db.prepare("INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,'child',?,?)")
      .run(`L-${effect}`, ordinal++, JSON.stringify({ id: `L-${effect}`, kind: 'placement_changed', at, title: null, description: null,
        actor: { kind: 'human' }, fromState: null, toState: null, placementId: 'seat', placementRevision: ordinal, placementEffect: effect }));
    const asked = (id: string) => {
      db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
        VALUES (?,'T4','seat',1,?,'new','Do it','instruction','{"kind":"human"}',?,'aborted')`).run(id, 'a'.repeat(64), at);
      db.prepare("INSERT INTO task_log(id,task_id,ordinal,request_id) VALUES (?,'child',?,?)").run(id, ordinal++, id);
    };
    placed('member'); asked('to-member'); placed('responsible'); asked('to-owner');

    const digest = 'd'.repeat(64);
    db.prepare("INSERT INTO automation_bundles(digest,contract_version,files) VALUES (?,4,'[]')").run(digest);
    db.prepare(`INSERT INTO automations(id,number,name,latest_digest,revision,next_run_number) VALUES ('auto',1,'Lessons',?,1,4)`).run(digest);
    db.prepare(`INSERT INTO automation_versions(automation_id,digest,saved_at,saved_by,config,docs,parts) VALUES ('auto',?,?,'{"kind":"system"}',?,'{}','[]')`)
      .run(digest, at, JSON.stringify({ on: { event: 'task.message', where: { by: 'human', type: 'instruction' } }, limits: { perDay: 5 } }));
    const run = (number: number, ref: string, event: object | null) => {
      db.prepare(`INSERT INTO automation_runs(automation_id,number,digest,mode,trigger_kind,trigger_ref,state,at,last_at,finished_at)
        VALUES ('auto',?,?,'live','task.message',?,'done',?,?,?)`).run(number, digest, ref, at, at, at);
      db.prepare("INSERT INTO automation_run_data(automation_id,run_number,event,saved_at) VALUES ('auto',?,?,?)")
        .run(number, event && JSON.stringify(event), at);
    };
    const words = (ref: string, role: 'user' | 'coordinator') => ({ kind: 'task.message', ref, at, manual: false,
      task: { id: 'T4', title: 'Child', state: 'doing', userRequested: true, origin: null },
      title: 'Request', description: 'Do it', descriptionTruncated: true, by: 'human', type: 'instruction', role });
    run(1, 'to-member', words('to-member', 'user'));
    run(2, 'to-owner', words('to-owner', 'coordinator'));
    run(3, 'forgotten', null);
    db.prepare('UPDATE automation_runs SET manual=1,skip_day=? WHERE number=2').run('2026-12-01');
    db.prepare("UPDATE automation_runs SET mode='trial' WHERE number=3").run();
    db.prepare("INSERT INTO automation_previews(id,automation_id,digest,event,at) VALUES ('trial','auto',?,?,?)")
      .run(digest, JSON.stringify(words('to-owner', 'user')), at);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    db.exec('COMMIT');
  } finally { db.close(); }
}

test('saved automations, runs and events move to the event and action they start on', async t => {
  const home = mkdtempSync(join(tmpdir(), 'alpacawork-trigger-migration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'workspace');
  precedingWorkspace(root);
  await maintenance(root, 'migrate');
  const store = new ControlStore(root);
  t.after(() => store.close());
  const db = store.connection;
  assert.deepEqual(db.prepare('SELECT trigger_kind,trigger_action FROM automation_runs ORDER BY number').all().map(row => ({ ...row })),
    Array.from({ length: 3 }, () => ({ trigger_kind: 'request', trigger_action: 'sent' })));
  // Only a person could start a run by hand before the starter was saved, and later skips must not fold into one.
  assert.deepEqual(db.prepare('SELECT started_by,started_by_run_id,skip_day FROM automation_runs ORDER BY number').all().map(row => ({ ...row })),
    [null, 'user', 'user'].map(started_by => ({ started_by, started_by_run_id: null, skip_day: null })));
  const events = db.prepare('SELECT event FROM automation_run_data ORDER BY run_number').all().map(row => row.event && JSON.parse(String(row.event)));
  const moved = (ref: string, by: string, to: string) => ({ kind: 'request', action: 'sent', ref, at, manual: false, by: { kind: by },
    task: { id: 'T4', title: 'Child', state: 'doing', userRequested: true, origin: null, projectId: 'P2', parentId: 'T3' },
    title: 'Request', description: 'Do it', descriptionTruncated: true, request: { to } });
  assert.deepEqual(events, [moved('to-member', 'user', 'member'), moved('to-owner', 'coordinator', 'owner'), null]);
  for (const event of events.slice(0, 2)) assert.deepEqual(automationEventSchema.parse(event), event);
  const { on, limits } = JSON.parse(String(db.prepare('SELECT config FROM automation_versions').get()!.config));
  assert.deepEqual(automationOnSchema.parse(on), { event: 'request', where: { by: ['user', 'coordinator'] } });
  assert.deepEqual(limits, { perDay: 5 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM automation_previews').get()!.n, 0);
});
