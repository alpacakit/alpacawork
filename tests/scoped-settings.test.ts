import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { packagedMigrations, prepareControlConnection } from '@alpacawork/db';
import { automaticLimitFor, type ScopedSettingChanges } from '@alpacawork/contract';
import {
  automaticLimits, readScopedSettings, resolveScopedSettings, scopedSettingsOfTasks, scopedSettingsWriteAction, writeScopedSettings,
} from '@alpacawork/backend/test-dist/control/scoped-settings.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { readControl } from '@alpacawork/backend/test-dist/control/task-store.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { stopAutomaticRequests } from '../scripts/dev-fixtures/fixture.ts';
import { copyRehearsalControl } from '../scripts/dev-fixtures/rehearsal-control-copy.ts';
import { taskFlow } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;
const LIMIT = 'limits.automatic_per_placement';

async function scopes(t: Parameters<typeof taskFlow>[0]) {
  const flow = await taskFlow(t);
  const { root, project: parent } = flow;
  const projects = new ControlTaskCommands(root, human);
  const child = (await projects.create({ parentId: parent, kind: 'project', userRequested: false, tasks: [{ title: 'Child project' }] })).tasks[0]!.id as string;
  const other = (await projects.create({ parentId: null, kind: 'project', userRequested: false, tasks: [{ title: 'Other project' }] })).tasks[0]!.id as string;
  const read = (project?: string) => readControl(root, db => readScopedSettings(db, human, project));
  /** A person's save to the revision last read, as the screen sends it. */
  const save = (changes: ScopedSettingChanges, project: string | null = null, expectedRevision = read(project ?? undefined).revision) =>
    withControlWrite(root, (_tx, db) => writeScopedSettings(db, { project, expectedRevision, changes,
      reason: changes['automations.edit_approval'] === undefined ? null : 'Synthetic reason', actor: human, at: new Date().toISOString() }));
  return { flow, root, parent, child, other, read, save };
}

test('a setting comes from the nearest scope that decides it: the project, the projects above it, the workspace, the default', async t => {
  const { flow, root, parent, child, other, read, save } = await scopes(t);
  const workspace = { kind: 'global' }, above = { kind: 'project', project: parent };
  assert.deepEqual([read().revision, read().settings[LIMIT]], [0, { setting: null, effective: 20, source: workspace, inherited: null }]);

  save({ [LIMIT]: 5, 'push.done': true });
  assert.deepEqual(read(child).settings[LIMIT], { setting: null, effective: 5, source: workspace, inherited: { value: 5, source: workspace } });
  assert.equal(read(child).settings['push.done']!.effective, true);

  save({ [LIMIT]: 7 }, parent);
  assert.deepEqual(read(parent).settings[LIMIT], { setting: 7, effective: 7, source: above, inherited: { value: 5, source: workspace } });
  assert.deepEqual(read(child).settings[LIMIT], { setting: null, effective: 7, source: above, inherited: { value: 7, source: above } });
  assert.equal(read(child).settings['push.done']!.effective, true, 'a scope decides each setting on its own');

  save({ [LIMIT]: 0 }, child);
  assert.deepEqual(read(child).settings[LIMIT], { setting: 0, effective: 0, source: { kind: 'project', project: child },
    inherited: { value: 7, source: above } });
  // What starts and limits the work reads the same decisions.
  const task = await flow.task('Work in the child project', { parentId: child });
  readControl(root, db => {
    const limits = automaticLimits(db);
    assert.deepEqual(limits, { global: 5, projects: { [parent]: 7, [child]: 0 } });
    assert.equal(automaticLimitFor(limits, [child, parent]), 0);
    // Tasks of several projects are resolved together, each by its own project.
    assert.deepEqual([...scopedSettingsOfTasks(db, [task.id, parent, other], [LIMIT]).values()], [{ [LIMIT]: 0 }, { [LIMIT]: 7 }, { [LIMIT]: 5 }]);
  });

  save({ [LIMIT]: null }, child);
  assert.deepEqual(read(child).settings[LIMIT], { setting: null, effective: 7, source: above, inherited: { value: 7, source: above } },
    'a cleared decision follows the scope above again');
});

test('a save applies only to the revision it read, and an unchanged one changes nothing', async t => {
  const { parent, read, save } = await scopes(t);
  save({ [LIMIT]: 5 });
  assert.equal(read().revision, 1);
  assert.throws(() => save({ [LIMIT]: 9 }, null, 0), { code: 'conflict' });
  assert.throws(() => save({ [LIMIT]: 9 }, parent, 3), { code: 'conflict' }, 'a scope nobody saved is revision 0');
  assert.equal(read().settings[LIMIT]!.effective, 5);

  save({ [LIMIT]: 5 });
  assert.equal(read().revision, 1, 'the same values keep the revision');
  // The workspace always decides a value: saving the default keeps none of its own.
  save({ [LIMIT]: 20 });
  assert.deepEqual([read().revision, read().settings[LIMIT]!.setting, read().settings[LIMIT]!.effective], [2, null, 20]);
});

test('a Run reads the settings that decide its own work, for its own project; the edit approval is a person\'s to change', async t => {
  const { flow, root, parent, other, read, save } = await scopes(t);
  save({ 'automations.edit_approval': 'manual' }, parent);
  const seat = await flow.work(await flow.task('Read as a Run'));
  const run = { kind: 'run', runId: seat.runId, placementId: seat.placementId, taskId: seat.id, role: 'owner', responsible: true } as const;
  const asRun = (project?: string) => readControl(root, db => readScopedSettings(db, run, project));
  assert.deepEqual(Object.keys(asRun(parent).settings).sort(), ['automations.edit_approval', 'limits.automatic_per_placement', 'limits.run_minutes']);
  assert.equal(asRun(parent).settings['automations.edit_approval']!.effective, 'manual');
  assert.equal(asRun().settings['automations.edit_approval']!.effective, 'auto');
  assert.throws(() => asRun(other), /Project does not exist/);
  assert.equal(Object.keys(read(other).settings).length, 8, 'whoever speaks for the user reads every setting');

  assert.deepEqual(scopedSettingsWriteAction({ 'push.done': true, [LIMIT]: 3 }), { name: 'scoped-settings.set' });
  assert.deepEqual(scopedSettingsWriteAction({ 'push.done': true, 'automations.edit_approval': 'auto' }), { name: 'scoped-settings.set.person' });
});

test('the approval decisions saved before the settings table keep deciding wherever they differ from the default of that time', () => {
  const approvalOf = (workspace: 'manual' | 'auto') => {
    const db = prepareControlConnection(new DatabaseSync(':memory:'));
    const at = '2026-01-01T00:00:00Z';
    for (const item of packagedMigrations('control')) {
      if (item.name.endsWith('_scoped_settings')) {
        db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,revision,created_at,updated_at)
          VALUES('p','project',1,NULL,NULL,'Parent','active','todo',0,1,?,?),('c','project',2,'p',NULL,'Child','active','todo',0,1,?,?),
            ('o','project',3,NULL,NULL,'Other','active','todo',0,1,?,?)`).run(at, at, at, at, at, at);
        db.prepare(`INSERT INTO automation_approval_settings(scope,project_task_id,edit_approval,updated_at)
          VALUES('global',NULL,?,?),('p','p','auto',?),('c','c','manual',?)`).run(workspace, at, at, at);
      }
      db.exec(readFileSync(`packages/db/drizzle/control/${item.name}/migration.sql`, 'utf8'));
    }
    try {
      return ['c', 'p', 'o', null].map(project => {
        const { setting, effective } = resolveScopedSettings(db, project, ['automations.edit_approval']).settings['automations.edit_approval'];
        return [setting, effective];
      });
    } finally { db.close(); }
  };
  assert.deepEqual(approvalOf('auto'), [['manual', 'manual'], ['auto', 'auto'], [null, 'auto'], ['auto', 'auto']]);
  // The old table could not tell a workspace's own 'manual' from its default of the time, so it follows the product
  // default; the projects' own decisions stay explicit.
  assert.deepEqual(approvalOf('manual'), [['manual', 'manual'], ['auto', 'auto'], [null, 'auto'], [null, 'auto']]);
});

test('the fixtures\' switch for automatic requests writes only a workspace marked as a copy when it was made', async t => {
  const { root, parent, save } = await scopes(t);
  save({ [LIMIT]: 9 }, parent);
  // A stopped workspace whose agents are all disabled is still a real one, and a marker names one copy only.
  writeFileSync(join(root, 'config.yaml'), 'agents: {}\n');
  const refused = /only turned off in a fixture copy or a copy made by rehearsal-control-copy/;
  assert.throws(() => stopAutomaticRequests(root), refused);
  assert.deepEqual(readControl(root, automaticLimits), { global: 20, projects: { [parent]: 9 } });
  const rehearsal = mkdtempSync(join(tmpdir(), 'scoped-settings-rehearsal-'));
  t.after(() => rmSync(rehearsal, { force: true, recursive: true }));
  copyRehearsalControl(root, rehearsal);
  copyFileSync(join(rehearsal, '.rehearsal-copy.json'), join(root, '.rehearsal-copy.json'));
  assert.throws(() => stopAutomaticRequests(root), refused);
  stopAutomaticRequests(rehearsal);
  assert.deepEqual(readControl(rehearsal, automaticLimits), { global: 0, projects: {} });
  assert.deepEqual(readControl(root, automaticLimits), { global: 20, projects: { [parent]: 9 } });
});
