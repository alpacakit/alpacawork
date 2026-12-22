import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { ControlStore, controlDatabasePath, packagedMigrationFiles, standardMigrationHistorySQL } from '@alpacawork/db';
import { PROBLEM_CODE } from '@alpacawork/core';
import { historyRestoreApplySchema } from '@alpacawork/contract';
import {
  applyChangeRestore, listChangeHistory, planChangeRestore, readChangeHistory,
} from '@alpacawork/backend/test-dist/control/change-history.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { writeCatalog, getCheck } from '@alpacawork/backend/test-dist/control/check-catalog.js';
import {
  bundleLifecycle, bundleVersionSummaries, createBundleAutomation, prepareAutomationVersion, readBundleAutomation,
  saveBundleAutomation,
} from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { enqueueBundleRun } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { maintenance } from '@alpacawork/backend/test-dist/maintenance.js';
import { writeTaskValues } from '@alpacawork/backend/test-dist/control/task-values-store.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { saveChangeReason, systemChangeReason } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { initializeControlFixture, seedFixtureTask } from './helpers/control-fixture.ts';

const human = { kind: 'human' } as const;
const caller = { kind: 'human' } as const;

test('a restore can submit selections across more than one history page', () => {
  const items = Array.from({ length: 120 }, (_, index) => ({ seq: index + 2, expected: index + 2 }));
  const request = { seq: 1, mode: 'point' as const, token: 'confirmation-token', items, reason: 'Restore selected settings' };
  assert.deepEqual(historyRestoreApplySchema.parse(request).items, items);
});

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
  const { store, project, root } = policyFixture(t);
  const save = (value: string) => store.write(db => {
    const at = new Date().toISOString();
    const reasonId = saveChangeReason(db, { at: Date.parse(at), actor: 'human', kind: 'project-policy', reason: `Set policy: ${value}` });
    return writeTaskValues(db, project, { project_policy: value }, at, null, { changeReason: () => reasonId });
  });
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
  const detail = store.read(db => readChangeHistory(db, latest.seq, () => true));
  assert.deepEqual(detail.changes, [{ label: 'policy', before: 'Policy one', after: 'Policy two' }]);
  assert.deepEqual(detail.affectedProjects, [project]);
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
  const applied = withControlWrite(root, tx => applyChangeRestore(tx, {
    seq: plan.request.seq, mode: plan.request.mode, token: plan.token, reason: 'Restore policy in test',
    items: [{ seq: plan.items[0]!.entry.seq, expected: plan.items[0]!.expected }],
  }, { kind: 'human' }));
  assert.equal(applied.restored.length, 1);
  const stored = store.read(db => db.prepare('SELECT value FROM task_values WHERE task_id=(SELECT id FROM tasks WHERE external_id=?) AND field_id=?').get(project, 'project_policy'));
  assert.equal(JSON.parse(String(stored!.value)), 'Policy one');
  const after = store.read(db => listChangeHistory(db, { project, kind: 'project-policy', limit: 2 }));
  assert.deepEqual(after.entries.map(entry => entry.action), ['restored', 'updated']);
  assert.deepEqual(store.read(db => readChangeHistory(db, after.entries[0]!.seq, () => true)).changes,
    [{ label: 'policy', before: 'Policy two', after: 'Policy one' }]);

  // A stale plan conflicts and leaves the current policy untouched.
  save('Policy three');
  const stale = store.read(db => listChangeHistory(db, { project, kind: 'project-policy', limit: 1 })).entries[0]!;
  const oldPlan = store.read(db => planChangeRestore(db, { seq: stale.seq, mode: 'undo' }));
  save('Policy four');
  assert.throws(() => withControlWrite(root, tx => applyChangeRestore(tx, {
    seq: oldPlan.request.seq, mode: oldPlan.request.mode, token: oldPlan.token, reason: 'Restore policy in test',
    items: [{ seq: oldPlan.items[0]!.entry.seq, expected: oldPlan.items[0]!.expected }],
  }, { kind: 'human' })), (error: unknown) => (error as { code?: string; status?: number }).code === PROBLEM_CODE.conflict);
  const currentValue = store.read(db => db.prepare('SELECT value FROM task_values WHERE task_id=(SELECT id FROM tasks WHERE external_id=?) AND field_id=?').get(project, 'project_policy'));
  assert.equal(JSON.parse(String(currentValue!.value)), 'Policy four');

  // Only a person applies restores.
  assert.throws(() => withControlWrite(root, tx => applyChangeRestore(tx, {
    seq: 1, mode: 'undo', token: 'ch1.invalid', reason: 'Restore policy in test', items: [{ seq: 1, expected: 1 }],
  }, { kind: 'coordinator', source: 'mcp', conversation: 'restore-test' })), (error: unknown) => (error as { code?: string }).code === PROBLEM_CODE.forbidden);
});

test('project policy point restore applies only the selected setting and protects later edits', async t => {
  const { store, project, root } = policyFixture(t);
  const save = (value: string) => store.write(db => {
    const at = new Date().toISOString();
    const reasonId = saveChangeReason(db, { at: Date.parse(at), actor: 'human', kind: 'project-policy', reason: `Set policy: ${value}` });
    return writeTaskValues(db, project, { project_policy: value }, at, null, { changeReason: () => reasonId });
  });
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
  assert.throws(() => withControlWrite(root, tx => applyChangeRestore(tx, {
    seq: point.request.seq, mode: 'point', token: point.token, reason: 'Restore policy in test', items: [],
  }, { kind: 'human' })));
  const applied = withControlWrite(root, tx => applyChangeRestore(tx, {
    seq: point.request.seq, mode: point.request.mode, token: point.token, reason: 'Restore policy in test',
    items: [{ seq: point.items[0]!.entry.seq, expected: point.items[0]!.expected }],
  }, { kind: 'human' }));
  assert.equal(applied.restored.length, 1);
  const currentValue = store.read(db => db.prepare('SELECT value FROM task_values WHERE task_id=(SELECT id FROM tasks WHERE external_id=?) AND field_id=?').get(project, 'project_policy'));
  assert.equal(JSON.parse(String(currentValue!.value)), 'Point B');
});

test('check definitions keep their version chain across edits, undo, and restore without touching verdicts', async t => {
  const { root, project, task } = workspace(t);
  const folder = await writeCatalog(root, project, 0, { kind: 'folder', path: 'Quality', when: 'Before release', reason: 'Add Quality folder' }, human, caller, 'op-folder');
  const added = await writeCatalog(root, project, folder.revision, { kind: 'added', definition: {
    path: 'Quality', text: 'Mobile layout stays usable', when: 'Before release', pass: 'No horizontal scroll',
    how: 'self', from: [],
  }, reason: 'Add mobile layout check' }, human, caller, 'op-add');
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
    definition: { pass: 'No horizontal scroll at 375px and 390px', how: 'review' }, reason: 'Clarify check wording' }, human, caller, 'op-change');
  assert.equal(changed.entry, checkId);
  const list = store.read(db => listChangeHistory(db, { project, kind: 'check' }));
  assert.equal(list.entries.length, 3);
  const updated = list.entries[0]!;
  assert.equal(updated.action, 'updated');
  const detail = store.read(db => readChangeHistory(db, updated.seq, () => true));
  assert.equal(detail.entry.title, 'Mobile layout stays usable');
  const pass = detail.changes.find(change => change.label === 'pass');
  assert.deepEqual(pass, { label: 'pass', before: 'No horizontal scroll', after: 'No horizontal scroll at 375px and 390px' });
  const how = detail.changes.find(change => change.label === 'how');
  assert.deepEqual(how, { label: 'how', before: 'self', after: 'review' });

  const plan = store.read(db => planChangeRestore(db, { seq: updated.seq, mode: 'undo' }));
  assert.equal(plan.items[0]!.status, 'ready');
  withControlWrite(root, tx => applyChangeRestore(tx, {
    seq: plan.request.seq, mode: plan.request.mode, token: plan.token, reason: 'Restore policy in test',
    items: [{ seq: plan.items[0]!.entry.seq, expected: plan.items[0]!.expected }],
  }, { kind: 'human' }));
  const restored = store.read(db => getCheck(db, project, checkId));
  assert.equal(restored.check.pass, 'No horizontal scroll');
  assert.equal(restored.check.how, 'self');
  assert.equal(store.read(db => db.prepare('SELECT count(*) AS n FROM checklist_events').get()!.n), 1);
  const actions = store.read(db => listChangeHistory(db, { project, kind: 'check', limit: 3 })).entries.map(entry => entry.action);
  assert.deepEqual(actions, ['restored', 'updated', 'created']);
  const revised = await writeCatalog(root, project, restored.check.catalogRevision, { kind: 'changed', check: checkId,
    definition: { pass: 'Fits on one screen' }, reason: 'Tighten pass condition' }, human, caller, 'op-post-restore-change');
  const read = store.read(db => getCheck(db, project, revised.entry));
  const last = read.history?.at(-1);
  assert.equal(last?.kind === 'changed' ? last.previous.pass : null, 'No horizontal scroll');
});

test('catalog changes share a supplied reason across rows and keep folder event references', async t => {
  const { store, project, root } = policyFixture(t);
  const counts = () => store.read(db => ({
    events: Number(db.prepare('SELECT count(*) AS n FROM check_catalog_events').get()!.n),
    history: Number(db.prepare('SELECT count(*) AS n FROM change_history').get()!.n),
    reasons: Number(db.prepare('SELECT count(*) AS n FROM change_reasons').get()!.n),
  }));
  const folder = await writeCatalog(root, project, 0,
    { kind: 'folder', path: 'Quality', when: 'Before release', reason: 'Add the quality folder' }, human, caller, 'op-folder-reason');
  const updatedFolder = await writeCatalog(root, project, folder.revision,
    { kind: 'folder', path: 'Quality', when: 'After merge', reason: 'Clarify when the folder applies' }, human, caller, 'op-folder-update');
  const folderRows = store.read(db => db.prepare(`SELECT seq,action,before_check_seq,after_check_seq,reason_id
    FROM change_history WHERE kind='check' AND target_id='/Quality' ORDER BY seq`).all());
  assert.equal(folderRows.length, 2);
  assert.deepEqual(folderRows.map(row => [row.action, row.before_check_seq === null, row.after_check_seq !== null]),
    [['created', true, true], ['updated', false, true]]);
  assert.equal(folderRows[1]!.before_check_seq, folderRows[0]!.after_check_seq);
  const updatedRow = store.read(db => db.prepare(`SELECT seq FROM change_history WHERE kind='check' AND target_id='/Quality'
    ORDER BY seq DESC LIMIT 1`).get()!) as { seq: number };
  const detail = store.read(db => readChangeHistory(db, updatedRow.seq, () => true));
  assert.deepEqual(detail.changes, [{ label: 'when', before: 'Before release', after: 'After merge' }]);
  assert.deepEqual(detail.reason, { status: 'recorded', source: 'user', text: 'Clarify when the folder applies' });
  assert.equal(store.read(db => planChangeRestore(db, { seq: updatedRow.seq, mode: 'undo' })).items.length, 0,
    'folders are not offered for restore');

  // A folder saved with the same condition changes nothing and leaves no extra history or reason.
  const beforeNoOp = counts();
  const noOp = await writeCatalog(root, project, updatedFolder.revision,
    { kind: 'folder', path: 'Quality', when: 'After merge', reason: 'Nothing changes' }, human, caller, 'op-folder-noop');
  assert.equal(noOp.revision, updatedFolder.revision);
  assert.deepEqual(counts(), beforeNoOp);

  const add = (reason: unknown) => writeCatalog(root, project, updatedFolder.revision, { kind: 'added', reason,
    definition: { path: 'Quality', text: 'The release is ready', when: 'After merge', pass: 'Checks pass', how: 'self', from: [] } },
    human, caller, 'op-missing-check-reason');
  await add('Add the release readiness check');
});

test('a check restore point reads existing and newly registered checks at their own boundaries', async t => {
  const { store, project, root } = policyFixture(t);
  const folder = await writeCatalog(root, project, 0, { kind: 'folder', path: 'Quality', when: 'Before release', reason: 'Add Quality folder' }, human, caller, 'op-point-folder');
  const definition = { path: 'Quality', text: 'The release is visible', when: 'Before release', pass: 'Published',
    how: 'self' } as const;
  const first = await writeCatalog(root, project, folder.revision, { kind: 'added', definition: { ...definition, from: [] }, reason: 'Add visible release check' }, human, caller, 'op-point-add');
  const point = store.read(db => listChangeHistory(db, { project, kind: 'check', limit: 1 })).entries[0]!;
  const changed = await writeCatalog(root, project, first.revision, { kind: 'changed', check: first.entry,
    definition: { pass: 'Available on supported devices' }, reason: 'Clarify release check' }, human, caller, 'op-point-edit');
  const extra = await writeCatalog(root, project, changed.revision, { kind: 'added', definition: {
    ...definition, text: 'The release notes are linked', from: [],
  }, reason: 'Add release notes check' }, human, caller, 'op-point-extra');

  const plan = store.read(db => planChangeRestore(db, { seq: point.seq, mode: 'point' }));
  const earlier = plan.items.find(item => item.entry.target.id === first.entry)!;
  const newer = plan.items.find(item => item.entry.target.id === extra.entry)!;
  assert.deepEqual(earlier.changes, [{ label: 'pass', before: 'Available on supported devices', after: 'Published' }]);
  assert.ok(newer.changes.length && newer.changes.every(change => change.after === null));
  withControlWrite(root, tx => applyChangeRestore(tx, { ...plan.request, token: plan.token, reason: 'Restore policy in test',
    items: [{ seq: earlier.entry.seq, expected: earlier.expected }] }, { kind: 'human' }));
  assert.equal(store.read(db => getCheck(db, project, first.entry)).check.pass, 'Published');
  assert.equal(store.read(db => getCheck(db, project, extra.entry)).check.text, 'The release notes are linked');
});

test('a followed check uses the effective global wording and protects its project verification', async t => {
  const { root, project } = workspace(t);
  const folder = await writeCatalog(root, project, 0, { kind: 'folder', path: 'Signup', when: 'Before release', reason: 'Add Signup folder' }, human, caller, 'op-signup-folder');
  const local = await writeCatalog(root, project, folder.revision, { kind: 'added', definition: {
    path: 'Signup', text: 'Inspect signup email', when: 'Before release', pass: 'Email arrives', how: 'self', from: [],
  }, reason: 'Add signup email check' }, human, caller, 'op-local');
  const store = new ControlStore(root);
  t.after(() => store.close());
  const other = (await new ControlTaskCommands(root, human).create({
    kind: 'project', parentId: 'P1', userRequested: false, tasks: [{ title: 'Second test project' }],
  })).tasks[0]!.id;
  const otherFolder = await writeCatalog(root, other, 0, { kind: 'folder', path: 'Signup', when: 'Before release', reason: 'Add Signup folder' }, human, caller, 'op-other-folder');
  const second = await writeCatalog(root, other, otherFolder.revision, { kind: 'added', definition: {
    path: 'Signup', text: 'Inspect signup link', when: 'Before release', pass: 'Link works', how: 'self', from: [],
  }, reason: 'Add signup link check' }, human, caller, 'op-second');
  const promoteFrom = store.read(db => Number(db.prepare('SELECT coalesce(max(seq),0) AS seq FROM change_history').get()!.seq));
  const global = await writeCatalog(root, project, 0, { kind: 'promoted', input: {
    checks: [local.entry, second.entry], text: 'Inspect the signup flow', when: 'Before release', pass: 'Signup completes',
    fit: [`${local.entry}@${local.revision}=Use the registration mailbox`, `${second.entry}@${second.revision}=Follow the confirmation link`],
  }, reason: 'Promote shared signup check' }, human, caller, 'op-promote');
  const promotedRows = store.read(db => db.prepare(`SELECT target_id,reason_id FROM change_history WHERE seq>? ORDER BY seq`)
    .all(promoteFrom)) as { target_id: string; reason_id: number }[];
  assert.equal(promotedRows.length, 4);
  assert.equal(new Set(promotedRows.map(row => row.reason_id)).size, 1);
  assert.deepEqual(promotedRows.map(row => row.target_id).sort(), [global.entry, local.entry, second.entry, '/Signup'].sort());
  const promoted = store.read(db => listChangeHistory(db, { project, kind: 'check', limit: 1 })).entries[0]!;
  const changes = store.read(db => readChangeHistory(db, promoted.seq, () => true)).changes;
  assert.deepEqual(changes.find(change => change.label === 'pass'), {
    label: 'pass', before: 'Email arrives', after: 'Signup completes',
  });
  assert.deepEqual(changes.find(change => change.label === 'howText'), {
    label: 'howText', before: null, after: 'Use the registration mailbox',
  });
  const globalCreation = store.read(db => listChangeHistory(db, { kind: 'check', target: global.entry })).entries[0]!;
  const removal = store.read(db => planChangeRestore(db, { seq: globalCreation.seq, mode: 'undo' }));
  assert.equal(removal.items[0]?.status, 'unsupported');

  const plan = store.read(db => planChangeRestore(db, { seq: promoted.seq, mode: 'undo' }));
  assert.equal(plan.items[0]?.status, 'ready');
  assert.deepEqual(plan.items[0]?.changes.find(change => change.label === 'pass'), {
    label: 'pass', before: 'Signup completes', after: 'Email arrives',
  });
  withControlWrite(root, tx => applyChangeRestore(tx, { ...plan.request, token: plan.token, reason: 'Restore policy in test',
    items: plan.items.map(({ entry, expected }) => ({ seq: entry.seq, expected })) }, { kind: 'human' }));
  assert.equal(store.read(db => getCheck(db, project, local.entry)).check.pass, 'Email arrives');
  assert.equal(store.read(db => getCheck(db, other, second.entry)).check.pass, 'Signup completes');
});

test('automation point restore reuses the saved version and preserves the live version', t => {
  const { root, project } = workspace(t);
  const bundle = (cron: string, summary: string, tasksPerRun: number) => prepareAutomationVersion(root, [{
    path: 'main.ts',
    source: `export const config = ${JSON.stringify({ on: { event: 'schedule', where: { cron } }, timezone: 'UTC', limits: { perDay: 5, tasksPerRun } })};\n/** ${summary} */\nexport async function run() { return { summary: 'ok' }; }\n`,
  }]);
  const v1 = bundle('0 21 * * *', 'Nightly one', 5);
  // Saving the smaller digest first at the same instant makes insertion order disagree with screen order.
  const versions = [bundle('0 21 * * *', 'Nightly two', 3), bundle('0 22 * * *', 'Nightly three', 2)]
    .sort((a, b) => a.digest.localeCompare(b.digest));
  const v2 = versions[0]!, v3 = versions[1]!;
  const t0 = '2026-12-19T01:00:00.000Z', t1 = '2026-12-19T02:00:00.000Z', t2 = '2026-12-19T05:00:00.000Z';
  const store = new ControlStore(root);
  t.after(() => store.close());
  const created = store.write(db => createBundleAutomation(db, project, 'Nightly triage', v1, human, t0, 'Synthetic setup'));
  const id = created.automation.id;
  store.write(db => {
    bundleLifecycle(db, root, readBundleAutomation(db, id), { kind: 'enabled' }, 'Synthetic enable', human, new Date('2026-12-19T04:00:00.000Z'));
  });
  // Enabling is visible and cannot be restored as a live switch.
  const enabledEntry = store.read(db => listChangeHistory(db, { project, kind: 'automation', limit: 1 })).entries[0]!;
  assert.equal(enabledEntry.action, 'activated');
  const activationPlan = store.read(db => planChangeRestore(db, { seq: enabledEntry.seq, mode: 'undo' }));
  assert.equal(activationPlan.items[0]?.status, 'unsupported');
  const activated = store.read(db => readBundleAutomation(db, id));
  store.write(db => enqueueBundleRun(db, activated, v1.digest, {
    kind: 'schedule', ref: t2, at: t2, manual: false, scheduledAt: t2,
  }, 'live', new Date(t2)));
  const runs = () => store.read(db => db.prepare('SELECT * FROM automation_runs WHERE automation_id=?').all(activated.uuid));
  const originalRuns = runs();

  store.write(db => saveBundleAutomation(db, root, readBundleAutomation(db, id), v2, human, new Date(t2), 'Synthetic save'));
  const boundary = store.read(db => listChangeHistory(db, { project, kind: 'automation', limit: 1 })).entries[0]!;
  store.write(db => saveBundleAutomation(db, root, readBundleAutomation(db, id), v3, human, new Date(t2), 'Synthetic save'));
  const original = store.read(db => bundleVersionSummaries(db, created.automation.uuid));
  assert.deepEqual(original.map(({ digest, number, savedAt }) => ({ digest, number, savedAt })), [
    { digest: v2.digest, number: 3, savedAt: t2 },
    { digest: v3.digest, number: 2, savedAt: t2 },
    { digest: v1.digest, number: 1, savedAt: t0 },
  ]);
  const detail = store.read(db => readChangeHistory(db, boundary.seq, () => true));
  assert.equal(detail.entry.action, 'updated');
  assert.equal(detail.entry.title, 'Nightly triage');
  assert.deepEqual(detail.changes.find(change => change.label === 'savedVersion'),
    { label: 'savedVersion', before: '1', after: '3', beforeSavedAt: t0, afterSavedAt: t2 });
  assert.deepEqual(JSON.parse(detail.changes.find(change => change.label === 'code')!.after!), v2.files);

  const plan = store.read(db => planChangeRestore(db, { seq: boundary.seq, mode: 'point' }));
  assert.equal(plan.items[0]!.status, 'ready');
  assert.equal(plan.items[0]!.liveVersion, '1');
  const applied = withControlWrite(root, tx => applyChangeRestore(tx, {
    seq: plan.request.seq, mode: plan.request.mode, token: plan.token, reason: 'Restore policy in test',
    items: [{ seq: plan.items[0]!.entry.seq, expected: plan.items[0]!.expected }],
  }, { kind: 'human' }));
  const restored = store.read(db => readBundleAutomation(db, id));
  assert.equal(restored.revision, activated.revision + 3);
  assert.equal(restored.latest, v2.digest);
  assert.equal(restored.live, v1.digest);
  assert.equal(restored.activationRevision, activated.activationRevision);
  assert.equal(restored.nextAt, activated.nextAt);
  assert.deepEqual(runs(), originalRuns);
  assert.equal(store.write(db => saveBundleAutomation(db, root, restored, v2, human, new Date(), 'Synthetic save')).automation.revision,
    restored.revision);
  assert.deepEqual(store.read(db => bundleVersionSummaries(db, created.automation.uuid)), original);
  const operation = store.read(db => db.prepare(`SELECT kind,digest FROM automation_changes
    WHERE automation_id=? AND revision=?`).get(restored.uuid, restored.revision));
  assert.deepEqual({ ...operation }, { kind: 'restored', digest: v2.digest });
  assert.deepEqual(store.read(db => readChangeHistory(db, applied.restored[0]!, () => true)).changes.find(change => change.label === 'savedVersion'),
    { label: 'savedVersion', before: '2', after: '3', beforeSavedAt: t2, afterSavedAt: t2 });

  const history = store.read(db => listChangeHistory(db, { project, kind: 'automation' }));
  assert.deepEqual(history.entries.map(entry => entry.action), ['restored', 'updated', 'updated', 'activated', 'created']);
  const chain = store.read(db => db.prepare(`SELECT before_version_id AS before,after_version_id AS after
    FROM change_history WHERE kind='automation' AND target_id=? ORDER BY seq`).all(id));
  assert.deepEqual(chain.map(row => row.before), [null, ...chain.slice(0, -1).map(row => row.after)]);
  assert.equal(store.read(db => db.prepare('SELECT count(*) AS n FROM automation_state_versions').get()!.n), 5);

  // A live automation cannot be undone to its pre-creation removal.
  const createEntry = history.entries.at(-1)!;
  const removePlan = store.read(db => planChangeRestore(db, { seq: createEntry.seq, mode: 'undo' }));
  assert.equal(removePlan.items[0]!.status, 'unsupported');
});

test('automation history names the AI, destinations, coordinator access and time zone its code starts to use', t => {
  const { root, project } = workspace(t);
  const bundle = (extra: object) => prepareAutomationVersion(root, [{ path: 'main.ts',
    source: `export const config = ${JSON.stringify({ on: { event: 'signal' }, limits: { perDay: 1 }, timezone: 'UTC', ...extra })};\n/** Handler */\nexport async function run() { return { summary: 'ok' }; }\n` }], undefined, false);
  const store = new ControlStore(root);
  t.after(() => store.close());
  const { automation } = store.write(db => createBundleAutomation(db, project, 'Handler', bundle({}), human,
    '2026-12-19T01:00:00.000Z', 'Synthetic setup'));
  const judge = { agent: 'claude', model: 'haiku', effort: 'low' };
  store.write(db => saveBundleAutomation(db, root, readBundleAutomation(db, automation.id), bundle({ timezone: 'Asia/Tokyo',
    uses: { ai: { judge }, destinations: ['chat', 'log'], coordinator: true } }), human, new Date('2026-12-19T02:00:00.000Z'), 'Synthetic save'));
  const { seq } = store.read(db => listChangeHistory(db, { project, kind: 'automation', limit: 1 })).entries[0]!;
  const { changes } = store.read(db => readChangeHistory(db, seq, () => true));
  const change = (label: string) => changes.find(row => row.label === label);
  assert.deepEqual(change('ai'), { label: 'ai', before: null, after: JSON.stringify([judge]) });
  assert.deepEqual(change('destinations'), { label: 'destinations', before: null, after: 'chat\nlog' });
  assert.deepEqual(change('coordinator'), { label: 'coordinator', before: null, after: 'true' });
  const zones = change('limits')!;
  assert.deepEqual([zones.before, zones.after].map(value => JSON.parse(value!).timezone), ['UTC', 'Asia/Tokyo']);
});

test('deleted automation restores stopped and the shared timeline filters and searches', async t => {
  const { root, project } = workspace(t);
  const v1 = prepareAutomationVersion(root, [{ path: 'main.ts',
    source: `export const config = { on: { event: 'signal' }, limits: { perDay: 1 } };\n/** Signal handler */\nexport async function run() { return { summary: 'ok' }; }\n` }]);
  const store = new ControlStore(root);
  t.after(() => store.close());
  const created = store.write(db => createBundleAutomation(db, project, 'Signal handler', v1, { kind: 'system' },
    '2026-12-19T01:00:00.000Z', systemChangeReason('synthetic_setup')));
  const id = created.automation.id;
  store.write(db => bundleLifecycle(db, root, readBundleAutomation(db, id), { kind: 'deleted' }, systemChangeReason('synthetic_delete'),
    { kind: 'system' }, new Date('2026-12-19T02:00:00.000Z')));
  const entries = store.read(db => listChangeHistory(db, { project, kind: 'automation' }));
  assert.deepEqual(entries.entries.map(entry => entry.action), ['removed', 'created']);
  const plan = store.read(db => planChangeRestore(db, { seq: entries.entries[0]!.seq, mode: 'undo' }));
  assert.equal(plan.items[0]!.status, 'ready');
  withControlWrite(root, tx => applyChangeRestore(tx, {
    seq: plan.request.seq, mode: plan.request.mode, token: plan.token, reason: 'Restore policy in test',
    items: [{ seq: plan.items[0]!.entry.seq, expected: plan.items[0]!.expected }],
  }, { kind: 'human' }));
  const restored = store.read(db => readBundleAutomation(db, id));
  assert.equal(restored.deleted, false);
  assert.equal(restored.live, null);
  assert.equal(restored.latest, v1.digest);
  const searched = store.read(db => listChangeHistory(db, { project, kind: 'automation', q: 'Signal handler' }));
  assert.ok(searched.entries.length > 0);
  const cut = store.read(db => listChangeHistory(db, { project, kind: 'automation', from: Date.parse('2026-12-19T01:30:00.000Z'), to: Date.parse('2026-12-19T02:30:00.000Z') }));
  assert.deepEqual(cut.entries.map(entry => entry.action), ['removed']);
});

test('migrating existing automation settings preserves their saved and live versions and anchors the first edit', async t => {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-history-migration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = controlDatabasePath(root);
  mkdirSync(dirname(file), { recursive: true });
  const bundle = (perDay: number) => prepareAutomationVersion(root, [{ path: 'main.ts', source: `
export const config = { on: { event: 'signal' }, timezone: 'UTC', limits: { perDay: ${perDay} } };
/** Synthetic automation. */
export async function run() { return { summary: 'ok' }; }
` }]);
  const live = bundle(1), saved = bundle(2), other = bundle(3);
  const uuid = '00000000-0000-4000-8000-000000000001';
  const first = '2026-12-18T01:00:00.000Z', second = '2026-12-18T02:00:00.000Z';
  const snapshot = (db: DatabaseSync) => ({
    settings: db.prepare('SELECT * FROM automations').all(),
    bundles: db.prepare('SELECT * FROM automation_bundles ORDER BY digest').all(),
    versions: db.prepare('SELECT * FROM automation_versions ORDER BY digest').all(),
    changes: db.prepare('SELECT * FROM automation_changes ORDER BY revision').all(),
  });
  const seed = new DatabaseSync(file);
  let original: ReturnType<typeof snapshot>;
  try {
    seed.exec(standardMigrationHistorySQL('control'));
    seed.exec('BEGIN');
    const record = seed.prepare('INSERT INTO __drizzle_migrations(hash,created_at,name,applied_at) VALUES (?,?,?,?)');
    for (const migration of packagedMigrationFiles('control')) {
      if (migration.name === '20261219000000_change_history') break;
      for (const sql of migration.sql) seed.exec(sql);
      record.run(migration.hash, migration.folderMillis, migration.name, first);
    }
    seed.prepare(`INSERT INTO automations(id,number,name,latest_digest,live_digest,revision,activation_revision,activation_epoch)
      VALUES (?,1,'Existing automation',?,?,3,2,2)`).run(uuid, saved.digest, live.digest);
    for (const [version, at] of [[live, first], [saved, second]] as const) {
      seed.prepare('INSERT INTO automation_bundles VALUES (?,?,?)')
        .run(version.digest, version.contractVersion, JSON.stringify(version.files));
      seed.prepare(`INSERT INTO automation_versions(automation_id,digest,saved_at,saved_by,config,docs,parts,review)
        VALUES (?,?,?,?,?,?,?,?)`).run(uuid, version.digest, at, JSON.stringify(human), JSON.stringify(version.config),
        JSON.stringify(version.docs), JSON.stringify(version.parts),
        JSON.stringify({ state: 'ok', findings: [], summary: 'Reviewed', reasonKind: null, model: null, at, acknowledged: null }));
    }
    const change = seed.prepare('INSERT INTO automation_changes(automation_id,revision,kind,actor,digest,at) VALUES (?,?,?,?,?,?)');
    change.run(uuid, 1, 'created', 'human', live.digest, first);
    change.run(uuid, 2, 'enabled', 'human', live.digest, first);
    change.run(uuid, 3, 'saved', 'human', saved.digest, second);
    seed.exec('COMMIT');
    original = snapshot(seed);
  } finally { seed.close(); }

  await maintenance(root, 'migrate');
  const store = new ControlStore(root);
  t.after(() => store.close());
  const migrated = store.read(snapshot);
  assert.equal((migrated.settings[0] as Record<string, unknown>).edit_approval, null);
  for (const row of migrated.settings) delete (row as Record<string, unknown>).edit_approval;
  for (const row of original.versions) delete (row as Record<string, unknown>).review;
  assert.deepEqual(migrated, original);
  assert.deepEqual(store.read(db => db.prepare('PRAGMA foreign_key_check').all()), []);

  const third = '2026-12-19T03:00:00.000Z';
  store.write(db => bundleLifecycle(db, root, readBundleAutomation(db, 'A1'), { kind: 'renamed', name: 'Renamed' }, 'Synthetic rename', human, new Date(third)));
  const [entry] = store.read(db => listChangeHistory(db, { kind: 'automation' })).entries;
  const before = store.read(db => db.prepare(`SELECT v.automation_id,v.name,v.latest_digest,v.live_digest
    FROM change_history h JOIN automation_state_versions v ON v.id=h.before_version_id WHERE h.seq=?`).get(entry!.seq)!);
  assert.deepEqual({ ...before }, {
    automation_id: uuid, name: 'Existing automation', latest_digest: saved.digest, live_digest: live.digest,
  });

  const secondAutomation = store.write(db => createBundleAutomation(db, null, 'Other automation', other, human, third, 'Synthetic setup')).automation;
  assert.throws(() => store.write(db => db.prepare(`INSERT INTO automation_state_versions(target_id,automation_id,name,latest_digest,deleted)
    VALUES ('A1',?,'Wrong owner',?,0)`).run(secondAutomation.uuid, other.digest)), /FOREIGN KEY constraint failed/);
  for (const digests of [[other.digest, live.digest], [saved.digest, other.digest]] as const) {
    assert.throws(() => store.write(db => db.prepare(`INSERT INTO automation_state_versions(target_id,automation_id,name,latest_digest,live_digest,deleted)
      VALUES ('A1',?,'Wrong version',?,?,0)`).run(uuid, ...digests)), /FOREIGN KEY constraint failed/);
  }
  assert.throws(() => store.write(db => db.prepare(`INSERT INTO change_history(at,kind,target_id,title,action,after_version_id,reason_id)
    SELECT at,kind,?,'Wrong state',action,after_version_id,reason_id FROM change_history WHERE seq=?`).run(secondAutomation.id, entry!.seq)),
  /FOREIGN KEY constraint failed/);
});
