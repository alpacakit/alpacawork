import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ControlStore } from '@alpacawork/db';
import { PROBLEM_CODE } from '@alpacawork/core';
import {
  applyChangeRestore, listChangeHistory, planChangeRestore, readChangeHistory,
} from '@alpacawork/backend/test-dist/control/change-history.js';
import { writeCatalog, getCheck } from '@alpacawork/backend/test-dist/control/check-catalog.js';
import {
  bundleLifecycle, createBundleAutomation, prepareAutomationVersion, readBundleAutomation,
  saveBundleAutomation, updateBundleReview,
} from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { writeTaskValues, writeProjectPolicyValue } from '@alpacawork/backend/test-dist/control/task-values-store.js';
import { initializeControlFixture, seedFixtureTask } from './helpers/control-fixture.ts';

const human = { kind: 'human' } as const;
const caller = { kind: 'human' } as const;

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-change-history-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = initializeControlFixture(root);
  const task = seedFixtureTask(root, project, 'History source task');
  return { root, project, task };
}

function policyFixture(t: TestContext) {
  const ws = workspace(t);
  const store = new ControlStore(ws.root);
  t.after(() => store.close());
  return { ...ws, store };
}

test('project policy writes are indexed in the shared timeline and undo restores only the selected change', async t => {
  const { store, project } = policyFixture(t);
  const save = (value: string) => store.write(db => writeTaskValues(db, project, { project_policy: value }, new Date().toISOString()));
  save('Policy one');
  save('Policy two');
  const page = store.read(db => listChangeHistory(db, { project, kind: 'project-policy', limit: 1 }));
  assert.equal(page.entries.length, 1);
  assert.equal(page.nextBefore, page.entries[0]!.seq);
  const latest = page.entries[0]!;
  assert.equal(latest.target.id, project);
  assert.equal(latest.action, 'updated');
  const older = store.read(db => listChangeHistory(db, { project, kind: 'project-policy', limit: 1, before: page.nextBefore! }));
  assert.equal(older.entries[0]!.action, 'created');
  const detail = store.read(db => readChangeHistory(db, latest.seq));
  assert.deepEqual(detail.changes, [{ label: 'policy', before: 'Policy one', after: 'Policy two' }]);
  assert.deepEqual(detail.affectedProjects, [project]);
  assert.equal(Number(store.read(db => db.prepare(`SELECT count(*) AS n FROM change_history_versions WHERE kind='project-policy'`).get())!.n), 0);
  const policyVersions = store.read(db => db.prepare(`SELECT count(*) AS n FROM task_value_versions v
    JOIN tasks t ON t.id=v.task_id WHERE t.external_id=? AND v.field_id='project_policy'`).get(project));
  assert.equal(Number(policyVersions!.n), 2);
  const indexed = store.read(db => db.prepare(`SELECT task_version_id FROM change_history WHERE kind='project-policy'`).all());
  assert.ok(indexed.length === 2 && indexed.every(row => typeof row.task_version_id === 'number' && row.task_version_id > 0));

  const plan = store.read(db => planChangeRestore(db, { seq: latest.seq, mode: 'undo' }));
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0]!.status, 'ready');
  assert.deepEqual(plan.items[0]!.changes, [{ label: 'policy', before: 'Policy two', after: 'Policy one' }]);
  assert.ok(plan.token.length <= 200);
  const applied = store.write(db => applyChangeRestore(db, {
    seq: plan.request.seq, mode: plan.request.mode, token: plan.token,
    items: [{ seq: plan.items[0]!.entry.seq, expected: plan.items[0]!.expected }],
  }, 'person'));
  assert.equal(applied.restored.length, 1);
  const stored = store.read(db => db.prepare('SELECT value FROM task_values WHERE task_id=(SELECT id FROM tasks WHERE external_id=?) AND field_id=?').get(project, 'project_policy'));
  assert.equal(JSON.parse(String(stored!.value)), 'Policy one');
  const after = store.read(db => listChangeHistory(db, { project, kind: 'project-policy', limit: 2 }));
  assert.deepEqual(after.entries.map(entry => entry.action), ['restored', 'updated']);
  assert.deepEqual(store.read(db => readChangeHistory(db, after.entries[0]!.seq)).changes,
    [{ label: 'policy', before: 'Policy two', after: 'Policy one' }]);

  // A stale plan conflicts and leaves the current policy untouched.
  save('Policy three');
  const stale = store.read(db => listChangeHistory(db, { project, kind: 'project-policy', limit: 1 })).entries[0]!;
  const oldPlan = store.read(db => planChangeRestore(db, { seq: stale.seq, mode: 'undo' }));
  save('Policy four');
  assert.throws(() => store.write(db => applyChangeRestore(db, {
    seq: oldPlan.request.seq, mode: oldPlan.request.mode, token: oldPlan.token,
    items: [{ seq: oldPlan.items[0]!.entry.seq, expected: oldPlan.items[0]!.expected }],
  }, 'human')), (error: unknown) => (error as { code?: string; status?: number }).code === PROBLEM_CODE.conflict);
  const currentValue = store.read(db => db.prepare('SELECT value FROM task_values WHERE task_id=(SELECT id FROM tasks WHERE external_id=?) AND field_id=?').get(project, 'project_policy'));
  assert.equal(JSON.parse(String(currentValue!.value)), 'Policy four');

  // Only a person applies restores.
  assert.throws(() => store.write(db => applyChangeRestore(db, {
    seq: 1, mode: 'undo', token: 'ch1.invalid', items: [{ seq: 1, expected: 1 }],
  }, 'automation')), (error: unknown) => (error as { code?: string }).code === PROBLEM_CODE.forbidden);
});

test('project policy point restore applies only the selected setting and protects later edits', async t => {
  const { store, project } = policyFixture(t);
  const save = (value: string) => store.write(db => writeTaskValues(db, project, { project_policy: value }, new Date().toISOString()));
  save('Point A');
  save('Point B');
  const before = store.read(db => listChangeHistory(db, { project, kind: 'project-policy', limit: 1 })).entries[0]!;
  save('Point C');
  const latest = store.read(db => listChangeHistory(db, { project, kind: 'project-policy', limit: 1 })).entries[0]!;

  const undoOlder = store.read(db => planChangeRestore(db, { seq: before.seq, mode: 'undo' }));
  assert.equal(undoOlder.items[0]!.status, 'changed-later');
  assert.equal(undoOlder.items[0]!.selected, false);

  const point = store.read(db => planChangeRestore(db, { seq: before.seq, mode: 'point' }));
  assert.equal(point.items.length, 1);
  assert.equal(point.items[0]!.entry.seq, latest.seq);
  assert.equal(point.items[0]!.status, 'ready');
  assert.equal(point.items[0]!.selected, false, 'manual policy edits are left unchecked by default');
  assert.deepEqual(point.items[0]!.changes, [{ label: 'policy', before: 'Point C', after: 'Point B' }]);
  // Omitting the item leaves the policy as it is.
  assert.throws(() => store.write(db => applyChangeRestore(db, {
    seq: point.request.seq, mode: 'point', token: point.token, items: [],
  }, 'human')));
  const applied = store.write(db => applyChangeRestore(db, {
    seq: point.request.seq, mode: point.request.mode, token: point.token,
    items: [{ seq: point.items[0]!.entry.seq, expected: point.items[0]!.expected }],
  }, 'human'));
  assert.equal(applied.restored.length, 1);
  const currentValue = store.read(db => db.prepare('SELECT value FROM task_values WHERE task_id=(SELECT id FROM tasks WHERE external_id=?) AND field_id=?').get(project, 'project_policy'));
  assert.equal(JSON.parse(String(currentValue!.value)), 'Point B');
});

test('check definitions keep their version chain across edits, undo, and restore without touching verdicts', async t => {
  const { root, project, task } = workspace(t);
  const folder = await writeCatalog(root, project, 0, { kind: 'folder', path: 'Quality', when: 'Before release' }, human, caller, 'op-folder');
  const added = await writeCatalog(root, project, folder.revision, { kind: 'added', definition: {
    path: 'Quality', text: 'Mobile layout stays usable', when: 'Before release', pass: 'No horizontal scroll',
    how: 'self', from: [],
  } }, human, caller, 'op-add');
  const checkId = added.entry;
  // Verdict-like checklist events are separate from the catalog definition.
  const store = new ControlStore(root);
  t.after(() => store.close());
  store.write(db => {
    const uuid = String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(task.id)!.id);
    db.prepare(`INSERT INTO checklist_events(seq,task_id,item,kind,at,detail) VALUES (1,?,1,'ok','2026-12-19T00:00:00.000Z',?)`)
      .run(uuid, JSON.stringify({ text: 'Existing verdict' }));
  });
  const changed = await writeCatalog(root, project, added.revision, { kind: 'changed', check: checkId,
    definition: { pass: 'No horizontal scroll at 375px and 390px', how: 'review' } }, human, caller, 'op-change');
  assert.equal(changed.entry, checkId);
  const list = store.read(db => listChangeHistory(db, { project, kind: 'check' }));
  assert.equal(list.entries.length, 2);
  const updated = list.entries[0]!;
  assert.equal(updated.action, 'updated');
  const detail = store.read(db => readChangeHistory(db, updated.seq));
  assert.equal(detail.entry.title, 'Mobile layout stays usable');
  const pass = detail.changes.find(change => change.label === 'passCondition');
  assert.deepEqual(pass, { label: 'passCondition', before: 'No horizontal scroll', after: 'No horizontal scroll at 375px and 390px' });
  const method = detail.changes.find(change => change.label === 'method');
  assert.deepEqual(method, { label: 'method', before: 'self', after: 'review' });

  const plan = store.read(db => planChangeRestore(db, { seq: updated.seq, mode: 'undo' }));
  assert.equal(plan.items[0]!.status, 'ready');
  store.write(db => applyChangeRestore(db, {
    seq: plan.request.seq, mode: plan.request.mode, token: plan.token,
    items: [{ seq: plan.items[0]!.entry.seq, expected: plan.items[0]!.expected }],
  }, 'human'));
  const restored = store.read(db => getCheck(db, project, checkId));
  assert.equal(restored.check.pass, 'No horizontal scroll');
  assert.equal(restored.check.how, 'self');
  assert.equal(store.read(db => db.prepare('SELECT count(*) AS n FROM checklist_events').get()!.n), 1);
  const actions = store.read(db => listChangeHistory(db, { project, kind: 'check', limit: 3 })).entries.map(entry => entry.action);
  assert.deepEqual(actions, ['restored', 'updated', 'created']);
});

test('automation history restores the saved version only and never changes the live version or runs', async t => {
  const { root, project } = workspace(t);
  const bundle = (cron: string, summary: string, tasksPerRun: number) => prepareAutomationVersion(root, [{
    path: 'main.ts',
    source: `export const config = ${JSON.stringify({ on: { event: 'schedule', where: { cron } }, timezone: 'UTC', limits: { perDay: 5, tasksPerRun } })};\n/** ${summary} */\nexport async function run() { return { summary: 'ok' }; }\n`,
  }]);
  const v1 = bundle('0 21 * * *', 'Nightly one', 5);
  const v2 = bundle('0 21 * * *', 'Nightly two', 3);
  const t0 = '2026-12-19T01:00:00.000Z', t1 = '2026-12-19T02:00:00.000Z', t2 = '2026-12-19T05:00:00.000Z';
  const store = new ControlStore(root);
  t.after(() => store.close());
  const created = store.write(db => createBundleAutomation(db, project, 'Nightly triage', v1, human, t0));
  const id = created.automation.id;
  await store.write(db => {
    const automation = readBundleAutomation(db, id);
    updateBundleReview(db, automation, automation.latest, { state: 'ok', findings: [], summary: 'Reviewed', reasonKind: null, model: null, at: t1, acknowledged: null });
    bundleLifecycle(db, root, readBundleAutomation(db, id), { kind: 'enabled', acknowledge: true }, human, new Date('2026-12-19T04:00:00.000Z'));
  });
  // Enabling is visible and cannot be restored as a live switch.
  const enabledEntry = store.read(db => listChangeHistory(db, { project, kind: 'automation', limit: 1 })).entries[0]!;
  assert.equal(enabledEntry.action, 'activated');
  const activationPlan = store.read(db => planChangeRestore(db, { seq: enabledEntry.seq, mode: 'undo' }));
  assert.equal(activationPlan.items[0]?.status, 'unsupported');

  store.write(db => saveBundleAutomation(db, readBundleAutomation(db, id), v2, human, t2));
  const list = store.read(db => listChangeHistory(db, { project, kind: 'automation' }));
  assert.equal(list.entries.length, 3);
  const latest = list.entries[0]!;
  assert.equal(latest.action, 'updated');
  const detail = store.read(db => readChangeHistory(db, latest.seq));
  assert.equal(detail.entry.title, 'Nightly triage');
  assert.equal(detail.changes.find(change => change.label === 'savedVersion')?.before, '1');
  assert.equal(detail.changes.find(change => change.label === 'savedVersion')?.after, '2');
  assert.ok(detail.changes.find(change => change.label === 'code')?.after?.includes('Nightly two'));
  assert.equal(detail.changes.find(change => change.label === 'limits')?.after, JSON.stringify({ perDay: 5, tasksPerRun: 3 }));

  // Undo the saved v2 change: saved returns to v1, live stays at v1.
  const saveEntry = list.entries[0]!;
  const plan = store.read(db => planChangeRestore(db, { seq: saveEntry.seq, mode: 'undo' }));
  assert.equal(plan.items[0]!.status, 'ready');
  assert.equal(plan.items[0]!.liveVersion, '1');
  store.write(db => applyChangeRestore(db, {
    seq: plan.request.seq, mode: plan.request.mode, token: plan.token,
    items: [{ seq: plan.items[0]!.entry.seq, expected: plan.items[0]!.expected }],
  }, 'human'));
  const restored = store.read(db => readBundleAutomation(db, id));
  assert.equal(restored.latest, v1.digest);
  assert.equal(restored.live, v1.digest);
  const history = store.read(db => listChangeHistory(db, { project, kind: 'automation' }));
  assert.equal(history.entries[0]!.action, 'restored');

  // A live automation cannot be undone to its pre-creation removal.
  const createEntry = list.entries[2]!;
  const removePlan = store.read(db => planChangeRestore(db, { seq: createEntry.seq, mode: 'undo' }));
  assert.equal(removePlan.items[0]!.status, 'unsupported');
});

test('deleted automation restores stopped and the shared timeline filters and searches', async t => {
  const { root, project } = workspace(t);
  const v1 = prepareAutomationVersion(root, [{ path: 'main.ts',
    source: `export const config = { on: { event: 'signal' }, limits: { perDay: 1 } };\n/** Signal handler */\nexport async function run() { return { summary: 'ok' }; }\n` }]);
  const store = new ControlStore(root);
  t.after(() => store.close());
  const created = store.write(db => createBundleAutomation(db, project, 'Signal handler', v1, { kind: 'system' }, '2026-12-19T01:00:00.000Z'));
  const id = created.automation.id;
  store.write(db => bundleLifecycle(db, root, readBundleAutomation(db, id), { kind: 'deleted' }, { kind: 'system' }, new Date('2026-12-19T02:00:00.000Z')));
  const entries = store.read(db => listChangeHistory(db, { project, kind: 'automation' }));
  assert.deepEqual(entries.entries.map(entry => entry.action), ['removed', 'created']);
  const plan = store.read(db => planChangeRestore(db, { seq: entries.entries[0]!.seq, mode: 'undo' }));
  assert.equal(plan.items[0]!.status, 'ready');
  store.write(db => applyChangeRestore(db, {
    seq: plan.request.seq, mode: plan.request.mode, token: plan.token,
    items: [{ seq: plan.items[0]!.entry.seq, expected: plan.items[0]!.expected }],
  }, 'person'));
  const restored = store.read(db => readBundleAutomation(db, id));
  assert.equal(restored.deleted, false);
  assert.equal(restored.live, null);
  assert.equal(restored.latest, v1.digest);
  const searched = store.read(db => listChangeHistory(db, { project, kind: 'automation', q: 'Signal handler' }));
  assert.ok(searched.entries.length > 0);
  const cut = store.read(db => listChangeHistory(db, { project, kind: 'automation', from: Date.parse('2026-12-19T01:30:00.000Z'), to: Date.parse('2026-12-19T02:30:00.000Z') }));
  assert.deepEqual(cut.entries.map(entry => entry.action), ['removed']);
});
