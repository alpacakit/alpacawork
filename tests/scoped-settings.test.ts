import assert from 'node:assert/strict';
import { test } from 'node:test';
import { automaticLimitFor, type ScopedSettingChanges } from '@alpacawork/contract';
import {
  automaticLimits, readScopedSettings, scopedSettingsOfTask, scopedSettingsWriteAction, writeScopedSettings,
} from '@alpacawork/backend/test-dist/control/scoped-settings.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { readControl } from '@alpacawork/backend/test-dist/control/task-store.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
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
  const { flow, root, parent, child, read, save } = await scopes(t);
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
    assert.equal(scopedSettingsOfTask(db, task.id)[LIMIT], 0);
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
  save({ 'automations.edit_approval': 'auto' }, parent);
  const seat = await flow.work(await flow.task('Read as a Run'));
  const run = { kind: 'run', runId: seat.runId, placementId: seat.placementId, taskId: seat.id, role: 'owner', responsible: true } as const;
  const asRun = (project?: string) => readControl(root, db => readScopedSettings(db, run, project));
  assert.deepEqual(Object.keys(asRun(parent).settings).sort(), ['automations.edit_approval', 'limits.automatic_per_placement', 'limits.run_minutes']);
  assert.equal(asRun(parent).settings['automations.edit_approval']!.effective, 'auto');
  assert.equal(asRun().settings['automations.edit_approval']!.effective, 'manual');
  assert.throws(() => asRun(other), /Project does not exist/);
  assert.equal(Object.keys(read(other).settings).length, 8, 'whoever speaks for the user reads every setting');

  assert.deepEqual(scopedSettingsWriteAction({ 'push.done': true, [LIMIT]: 3 }), { name: 'scoped-settings.set' });
  assert.deepEqual(scopedSettingsWriteAction({ 'push.done': true, 'automations.edit_approval': 'auto' }), { name: 'scoped-settings.set.person' });
});
