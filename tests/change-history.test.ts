import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { stringify } from 'yaml';
import { ControlStore } from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import { PROBLEM_CODE } from '@alpacawork/core';
import { historyRestoreApplySchema } from '@alpacawork/contract';
import {
  applyChangeRestore, hasUnreadBefore, listChangeHistory, planChangeRestore, readChangeHistory, readChanges, summarizeChangeHistory,
} from '@alpacawork/backend/test-dist/control/change-history.js';
import { createPersonSettings } from '@alpacawork/backend/test-dist/receiver/person-state.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { writeCatalog, getCheck } from '@alpacawork/backend/test-dist/control/check-catalog.js';
import {
  bundleLifecycle, bundleVersionSummaries, createBundleAutomation, prepareAutomationVersion, readBundleAutomation,
  saveBundleAutomation,
} from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { enqueueBundleRun } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { seedPolicy, writePolicyText } from './helpers/policies.ts';
import { setScopedSettings } from './helpers/scoped-settings.ts';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { insertHistoryEntry, systemChangeReason } from '@alpacawork/backend/test-dist/control/change-history-record.js';
import { assignResponsible, initializeControlFixture, seedFixtureTask } from './helpers/control-fixture.ts';
import { createFixtureRun } from './helpers/run-fixture.ts';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { readPolicy } from '@alpacawork/backend/test-dist/control/policies.js';
import { taskFlow } from './task-flow.fixture.ts';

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
  const save = (value: string) => seedPolicy(root, project, value);
  save('Policy one');
  save('Policy two');
  const page = store.read(db => listChangeHistory(db, { project, kind: 'policy', limit: 1 }));
  assert.equal(page.entries.length, 1);
  assert.equal(page.nextBefore, `${page.entries[0]!.at}:${page.entries[0]!.seq}`);
  const latest = page.entries[0]!;
  assert.equal(latest.target.id, project);
  assert.equal(latest.action, 'updated');
  const older = store.read(db => listChangeHistory(db, { project, kind: 'policy', limit: 1, before: page.nextBefore! }));
  assert.equal(older.entries[0]!.action, 'created');
  const detail = store.read(db => readChangeHistory(db, root, latest.seq, () => true));
  assert.deepEqual(detail.changes, [{ label: 'policy', before: 'Policy one', after: 'Policy two' }]);
  assert.deepEqual(detail.affectedProjects, [project]);

  const plan = store.read(db => planChangeRestore(db, root, { seq: latest.seq, mode: 'undo' }));
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0]!.status, 'ready');
  assert.deepEqual(plan.items[0]!.changes, [{ label: 'policy', before: 'Policy two', after: 'Policy one' }]);
  assert.ok(plan.token.length <= 200);
  const applied = withControlWrite(root, tx => applyChangeRestore(tx, root, {
    seq: plan.request.seq, mode: plan.request.mode, token: plan.token, reason: 'Restore policy in test',
    items: [{ seq: plan.items[0]!.entry.seq, expected: plan.items[0]!.expected }],
  }, { kind: 'human' }));
  assert.equal(applied.restored.length, 1);
  assert.equal(store.read(db => readPolicy(db, project)).text, 'Policy one');
  const after = store.read(db => listChangeHistory(db, { project, kind: 'policy', limit: 2 }));
  assert.deepEqual(after.entries.map(entry => entry.action), ['restored', 'updated']);
  assert.deepEqual(store.read(db => readChangeHistory(db, root, after.entries[0]!.seq, () => true)).changes,
    [{ label: 'policy', before: 'Policy two', after: 'Policy one' }]);

  // A stale plan conflicts and leaves the current policy untouched.
  save('Policy three');
  const stale = store.read(db => listChangeHistory(db, { project, kind: 'policy', limit: 1 })).entries[0]!;
  const oldPlan = store.read(db => planChangeRestore(db, root, { seq: stale.seq, mode: 'undo' }));
  save('Policy four');
  assert.throws(() => withControlWrite(root, tx => applyChangeRestore(tx, root, {
    seq: oldPlan.request.seq, mode: oldPlan.request.mode, token: oldPlan.token, reason: 'Restore policy in test',
    items: [{ seq: oldPlan.items[0]!.entry.seq, expected: oldPlan.items[0]!.expected }],
  }, { kind: 'human' })), (error: unknown) => (error as { code?: string; status?: number }).code === PROBLEM_CODE.conflict);
  assert.equal(store.read(db => readPolicy(db, project)).text, 'Policy four');

  // Only a person applies restores.
  assert.throws(() => withControlWrite(root, tx => applyChangeRestore(tx, root, {
    seq: 1, mode: 'undo', token: 'ch1.invalid', reason: 'Restore policy in test', items: [{ seq: 1, expected: 1 }],
  }, { kind: 'coordinator', source: 'mcp', conversation: 'restore-test' })), (error: unknown) => (error as { code?: string }).code === PROBLEM_CODE.forbidden);
});

test('project policy point restore applies only the selected setting and protects later edits', async t => {
  const { store, project, root } = policyFixture(t);
  const save = (value: string) => seedPolicy(root, project, value);
  save('Point A');
  save('Point B');
  const before = store.read(db => listChangeHistory(db, { project, kind: 'policy', limit: 1 })).entries[0]!;
  save('Point C');
  const latest = store.read(db => listChangeHistory(db, { project, kind: 'policy', limit: 1 })).entries[0]!;

  const undoOlder = store.read(db => planChangeRestore(db, root, { seq: before.seq, mode: 'undo' }));
  assert.equal(undoOlder.items[0]!.status, 'changed-later');

  const point = store.read(db => planChangeRestore(db, root, { seq: before.seq, mode: 'point' }));
  assert.equal(point.items.length, 1);
  assert.equal(point.items[0]!.entry.seq, latest.seq);
  assert.equal(point.items[0]!.status, 'ready');
  assert.deepEqual(point.items[0]!.changes, [{ label: 'policy', before: 'Point C', after: 'Point B' }]);
  // Omitting the item leaves the policy as it is.
  assert.throws(() => withControlWrite(root, tx => applyChangeRestore(tx, root, {
    seq: point.request.seq, mode: 'point', token: point.token, reason: 'Restore policy in test', items: [],
  }, { kind: 'human' })));
  const applied = withControlWrite(root, tx => applyChangeRestore(tx, root, {
    seq: point.request.seq, mode: point.request.mode, token: point.token, reason: 'Restore policy in test',
    items: [{ seq: point.items[0]!.entry.seq, expected: point.items[0]!.expected }],
  }, { kind: 'human' }));
  assert.equal(applied.restored.length, 1);
  assert.equal(store.read(db => readPolicy(db, project)).text, 'Point B');
});

test('the changes of a task are those its agents and those of the tasks below it made', async t => {
  const flow = await taskFlow(t);
  const store = new ControlStore(flow.root);
  t.after(() => store.close());
  const parent = await flow.task('Parent task'), child = await flow.task('Child task', { parentId: parent.id });
  const other = await flow.task('Other task');
  const made: number[] = [];
  for (const { id, placementId } of [parent, child, other]) {
    made.push(store.write(db => writePolicyText(db, flow.project, `Policy of ${id}`, { actor: { kind: 'placement', placementId } })!));
  }
  const of = (taskTree: string) => store.read(db => listChangeHistory(db, { taskTree })).entries.map(entry => entry.seq);
  assert.deepEqual(of(parent.id), [made[1], made[0]]);
  assert.deepEqual(of(child.id), [made[1]]);
  // A row names the task that made it, so its number and its title find it, whatever it changed.
  const searched = (q: string) => store.read(db => listChangeHistory(db, { kind: 'policy', q })).entries.map(entry => entry.seq);
  assert.deepEqual([searched(child.id), searched('child task')], [[made[1]], [made[1]]]);
});

test('a change is unread until it is read, unless the reader asked for it', async t => {
  const flow = await taskFlow(t);
  const store = new ControlStore(flow.root);
  t.after(() => store.close());
  const { placementId } = await flow.task('Working task');
  const write = (text: string, actor: Parameters<typeof writePolicyText>[3]['actor']) =>
    store.write(db => writePolicyText(db, flow.project, text, { actor })!);
  const byAgent = { kind: 'placement', placementId } as const;
  const first = write('One', byAgent);
  write('Two', human);
  const second = write('Three', byAgent), third = write('Four', byAgent);
  const list = () => store.read(db => listChangeHistory(db, { project: flow.project }));
  const unread = () => list().entries.filter(entry => entry.unread !== null);
  const before = (to: number) => store.read(db => hasUnreadBefore(db, { project: flow.project, to }, () => []));
  const readAll = (through: number) => store.write(db => readChanges(db, { list: { project: flow.project }, through }, () => []));
  assert.deepEqual(unread().map(entry => entry.seq), [third, second, first]);

  const opened = unread()[1]!.unread!;
  store.write(db => readChanges(db, { marks: [opened] }, () => []));
  assert.deepEqual(unread().map(entry => entry.seq), [third, first]);
  const through = list().through!, oldest = unread()[1]!.at;
  assert.deepEqual([before(oldest), before(oldest + 1)], [false, true]);
  // What is recorded after the list was read stays unread, however long ago it was made.
  const late = store.write(db => insertHistoryEntry(db, { at: oldest - 1, kind: 'file', targetId: '/notes.md', project: flow.project, title: 'notes.md',
    action: 'updated', actor: null, task: null }));
  readAll(through);
  assert.deepEqual(unread().map(entry => entry.seq), [late]);
  const { read } = readAll(list().through!);
  assert.deepEqual([unread(), list().through], [[], null]);
  // Read by mistake, it is put back, and nothing else with it.
  store.write(db => readChanges(db, { unread: read }, () => []));
  assert.deepEqual(unread().map(entry => entry.seq), [late]);
});

test('the changes behind an automation are those of the tasks it created, by run', async t => {
  const flow = await taskFlow(t);
  const store = new ControlStore(flow.root);
  t.after(() => store.close());
  const version = prepareAutomationVersion(flow.root, [{ path: 'main.ts', source:
    `export const config = ${JSON.stringify({ on: { event: 'schedule', where: { cron: '0 21 * * *' } }, timezone: 'UTC', limits: { perDay: 5, tasksPerRun: 5 } })};\n/** Nightly */\nexport async function run() { return { summary: 'ok' }; }\n` }]);
  const { automation } = store.write(db =>
    createBundleAutomation(db, flow.project, 'Nightly', version, human, '2026-01-01T00:00:00Z', 'Synthetic setup'));
  const madeIn = async (runNumber: number) => {
    const made = withControlWrite(flow.root, tx => ControlTaskCommands.createAutomationTask(tx, {
      project: flow.project, title: `Made in run ${runNumber}`, awaitReview: false,
      origin: { automationId: automation.id, revision: automation.revision, runNumber, digest: automation.latest, name: automation.name },
    }));
    return { id: made.id, placementId: (await assignResponsible(flow.root, made, 'fake')).id };
  };
  const first = await madeIn(1), below = await flow.task('Below it', { parentId: first.id });
  const second = await madeIn(2), unrelated = await flow.task('Unrelated');
  const [a, b, c, d] = [first, below, second, unrelated].map(({ id, placementId }) => store.write(db =>
    writePolicyText(db, flow.project, `Policy of ${id}`, { actor: { kind: 'placement', placementId } })!));

  const of = (madeByRun?: number) => store.read(db => listChangeHistory(db, { madeBy: automation.id, madeByRun, kind: 'policy' }))
    .entries.map(entry => entry.seq);
  assert.deepEqual(of(), [c, b, a]);
  assert.deepEqual(of(1), [b, a]);
  // Each names the automation behind its task, by way of the tasks above it too.
  const behind = new Map(store.read(db => listChangeHistory(db, { kind: 'policy' })).entries.map(entry => [entry.seq, entry.madeBy?.runNumber]));
  assert.deepEqual([a, b, c, d].map(seq => behind.get(seq!)), [1, 1, 2, undefined]);
  const summary = store.read(db => summarizeChangeHistory(db, { madeBy: automation.id, madeByRun: 1, timeZone: 'UTC' }));
  assert.deepEqual([summary.lines, summary.settings, summary.latest.map(entry => entry.seq)], [2, 2, [b, a]]);
  assert.equal(store.read(db => summarizeChangeHistory(db, { madeBy: automation.id, madeByRun: 3, timeZone: 'UTC' })).lines, 0);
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
  const runs = new RunStore(root, { busyTimeoutMs: 0 });
  t.after(() => runs.close());
  const run = runs.write(tx => createFixtureRun(runs, tx, { task: task.id, placementId: 'fixture-check-placement',
    requestId: randomUUID(), agent: 'codex', role: 'owner', resumes: null, continues: false, session: null, caller: null,
    cwd: root, launch: { adapter: 'codex', env: [], argv: ['unused'], path: '/bin', values: {} } }, 'Synthetic run'));
  const changed = await writeCatalog(root, project, added.revision, { kind: 'changed', check: checkId,
    definition: { pass: 'No horizontal scroll at 375px and 390px', how: 'review' }, reason: 'Clarify check wording' }, human,
    { kind: 'run', taskId: task.id, runId: run.id }, 'op-change');
  assert.equal(changed.entry, checkId);
  const list = store.read(db => listChangeHistory(db, { project, kind: 'check' }));
  assert.equal(list.entries.length, 3);
  const updated = list.entries[0]!;
  assert.equal(updated.action, 'updated');
  // A list says which parts of a check changed without their texts.
  assert.deepEqual(updated.check, { folder: 'Quality' });
  const detail = store.read(db => readChangeHistory(db, root, updated.seq, () => true));
  assert.equal(detail.entry.title, 'Mobile layout stays usable');
  const pass = detail.changes.find(change => change.label === 'pass');
  assert.deepEqual(pass, { label: 'pass', before: 'No horizontal scroll', after: 'No horizontal scroll at 375px and 390px' });
  const how = detail.changes.find(change => change.label === 'how');
  assert.deepEqual(how, { label: 'how', before: 'self', after: 'review' });

  const plan = store.read(db => planChangeRestore(db, root, { seq: updated.seq, mode: 'undo' }));
  assert.equal(plan.items[0]!.status, 'ready');
  // Renaming the change's task meanwhile changes no setting, so the plan still holds.
  store.write(db => db.prepare('UPDATE tasks SET title=? WHERE external_id=?').run('Renamed meanwhile', task.id));
  withControlWrite(root, tx => applyChangeRestore(tx, root, {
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
  const detail = store.read(db => readChangeHistory(db, root, updatedRow.seq, () => true));
  assert.deepEqual(detail.changes, [{ label: 'when', before: 'Before release', after: 'After merge' }]);
  assert.deepEqual(detail.reason, { status: 'recorded', source: 'user', text: 'Clarify when the folder applies' });
  assert.equal(store.read(db => planChangeRestore(db, root, { seq: updatedRow.seq, mode: 'undo' })).items.length, 0,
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

  const plan = store.read(db => planChangeRestore(db, root, { seq: point.seq, mode: 'point' }));
  const earlier = plan.items.find(item => item.entry.target.id === first.entry)!;
  const newer = plan.items.find(item => item.entry.target.id === extra.entry)!;
  assert.deepEqual(earlier.changes, [{ label: 'pass', before: 'Available on supported devices', after: 'Published' }]);
  assert.ok(newer.changes.length && newer.changes.every(change => change.after === null));
  withControlWrite(root, tx => applyChangeRestore(tx, root, { ...plan.request, token: plan.token, reason: 'Restore policy in test',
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
  const changes = store.read(db => readChangeHistory(db, root, promoted.seq, () => true)).changes;
  assert.deepEqual(changes.find(change => change.label === 'pass'), {
    label: 'pass', before: 'Email arrives', after: 'Signup completes',
  });
  assert.deepEqual(changes.find(change => change.label === 'howText'), {
    label: 'howText', before: null, after: 'Use the registration mailbox',
  });
  const globalCreation = store.read(db => listChangeHistory(db, { kind: 'check', target: global.entry })).entries[0]!;
  const removal = store.read(db => planChangeRestore(db, root, { seq: globalCreation.seq, mode: 'undo' }));
  assert.equal(removal.items[0]?.status, 'catalog-conflict');

  const plan = store.read(db => planChangeRestore(db, root, { seq: promoted.seq, mode: 'undo' }));
  assert.equal(plan.items[0]?.status, 'ready');
  assert.deepEqual(plan.items[0]?.changes.find(change => change.label === 'pass'), {
    label: 'pass', before: 'Signup completes', after: 'Email arrives',
  });
  withControlWrite(root, tx => applyChangeRestore(tx, root, { ...plan.request, token: plan.token, reason: 'Restore policy in test',
    items: plan.items.map(({ entry, expected }) => ({ seq: entry.seq, expected })) }, { kind: 'human' }));
  assert.equal(store.read(db => getCheck(db, project, local.entry)).check.pass, 'Email arrives');
  assert.equal(store.read(db => getCheck(db, other, second.entry)).check.pass, 'Signup completes');
});

test('a change says why it cannot be undone, how many settings changed after it can be put back, and what of it is gone', async t => {
  const { store, project, root } = policyFixture(t);
  const write = async (change: object) => {
    const saved = await writeCatalog(root, project, revision, change as Parameters<typeof writeCatalog>[3], human, caller, randomUUID());
    revision = saved.revision;
    return { entry: saved.entry, seq: store.read(db => listChangeHistory(db, { project, limit: 1 })).entries[0]!.seq };
  };
  let revision = 0;
  const says = (seq: number) => {
    const { undo, laterRestorable, gone } = store.read(db => readChangeHistory(db, root, seq, () => true));
    return { undo, laterRestorable, gone };
  };
  const definition = (text: string) => ({ path: 'Quality', text, when: 'Before release', pass: 'Published', how: 'self', from: [] });
  const folder = await write({ kind: 'folder', path: 'Quality', when: 'Before release' });
  assert.deepEqual(says(folder.seq), { undo: 'folder', laterRestorable: undefined, gone: undefined });
  const added = await write({ kind: 'added', definition: definition('The release is visible') });
  assert.deepEqual(says(added.seq), { undo: 'ready', laterRestorable: undefined, gone: undefined });
  const edited = await write({ kind: 'changed', check: added.entry, definition: { pass: 'Linked' } });
  assert.deepEqual(says(added.seq), { undo: 'changed-later', laterRestorable: 1, gone: undefined });
  const back = await write({ kind: 'changed', check: added.entry, definition: { pass: 'Published' } });
  assert.deepEqual(says(edited.seq), { undo: 'unchanged', laterRestorable: 1, gone: undefined });
  assert.deepEqual(says(added.seq).laterRestorable, 0, 'changes that came to nothing leave nothing to put back');
  const removed = await write({ kind: 'deleted', check: added.entry });
  assert.deepEqual(says(back.seq), { undo: 'changed-later', laterRestorable: 1, gone: 'target' });
  await write({ kind: 'added', definition: definition('The release is visible') });
  assert.equal(says(removed.seq).undo, 'catalog-conflict', 'the same check stands under another ID');
  store.write(db => db.prepare("UPDATE tasks SET lifecycle='archived' WHERE external_id=?").run(project));
  assert.equal(says(removed.seq).undo, 'project-gone');
  store.write(db => db.prepare("UPDATE tasks SET lifecycle='deleted' WHERE external_id=?").run(project));
  assert.equal(says(folder.seq).gone, 'project');
  assert.equal(says(removed.seq).gone, 'project', 'a deleted project says it for everything in it');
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
  const t0 = '2026-12-19T01:00:00.000Z', t2 = '2026-12-19T05:00:00.000Z';
  setScopedSettings(root, { 'automations.edit_approval': 'manual' });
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
  assert.equal(store.read(db => readChangeHistory(db, root, enabledEntry.seq, () => true)).undo, 'live-version');
  const activated = store.read(db => readBundleAutomation(db, id));
  store.write(db => enqueueBundleRun(db, root, activated, v1.digest, {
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
  const detail = store.read(db => readChangeHistory(db, root, boundary.seq, () => true));
  assert.equal(detail.entry.action, 'updated');
  assert.equal(detail.entry.title, 'Nightly triage');
  assert.deepEqual(detail.changes.find(change => change.label === 'savedVersion'),
    { label: 'savedVersion', before: '1', after: '3', beforeSavedAt: t0, afterSavedAt: t2 });
  assert.deepEqual(JSON.parse(detail.changes.find(change => change.label === 'code')!.after!), v2.files);

  const plan = store.read(db => planChangeRestore(db, root, { seq: boundary.seq, mode: 'point' }));
  assert.equal(plan.items[0]!.status, 'ready');
  assert.equal(plan.items[0]!.liveVersion, '1');
  const applied = withControlWrite(root, tx => applyChangeRestore(tx, root, {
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
  assert.deepEqual(store.read(db => readChangeHistory(db, root, applied.restored[0]!, () => true)).changes.find(change => change.label === 'savedVersion'),
    { label: 'savedVersion', before: '2', after: '3', beforeSavedAt: t2, afterSavedAt: t2 });

  const history = store.read(db => listChangeHistory(db, { project, kind: 'automation' }));
  assert.deepEqual(history.entries.map(entry => entry.action), ['restored', 'updated', 'updated', 'activated', 'created']);
  const chain = store.read(db => db.prepare(`SELECT before_version_id AS before,after_version_id AS after
    FROM change_history WHERE kind='automation' AND target_id=? ORDER BY seq`).all(id));
  assert.deepEqual(chain.map(row => row.before), [null, ...chain.slice(0, -1).map(row => row.after)]);
  assert.equal(store.read(db => db.prepare('SELECT count(*) AS n FROM automation_state_versions').get()!.n), 5);

  // A live automation cannot be undone to its pre-creation removal.
  const createEntry = history.entries.at(-1)!;
  const removePlan = store.read(db => planChangeRestore(db, root, { seq: createEntry.seq, mode: 'undo' }));
  assert.equal(removePlan.items[0]!.status, 'live-automation');
});

test('automation history names the AI, destinations and coordinator access its code starts to use, and the zone each version runs in', async t => {
  const { root, project } = workspace(t);
  await createPersonSettings(root).save({ timezone: 'America/New_York' }, null);
  writeFileSync(join(root, 'config.yaml'), stringify({ agents: { claude: fixtureAgentSetting('claude') } }));
  const bundle = (extra: object) => prepareAutomationVersion(root, [{ path: 'main.ts',
    source: `export const config = ${JSON.stringify({ on: { event: 'signal' }, limits: { perDay: 1 }, ...extra })};\n/** Handler */\nexport async function run() { return { summary: 'ok' }; }\n` }]);
  const store = new ControlStore(root);
  t.after(() => store.close());
  const { automation } = store.write(db => createBundleAutomation(db, project, 'Handler', bundle({}), human,
    '2026-12-19T01:00:00.000Z', 'Synthetic setup'));
  const judge = { agent: 'claude', model: 'haiku', effort: 'low' };
  store.write(db => saveBundleAutomation(db, root, readBundleAutomation(db, automation.id), bundle({ timezone: 'Asia/Tokyo',
    uses: { ai: { judge }, destinations: ['chat', 'log'], coordinator: true } }), human, new Date('2026-12-19T02:00:00.000Z'), 'Synthetic save'));
  const { seq } = store.read(db => listChangeHistory(db, { project, kind: 'automation', limit: 1 })).entries[0]!;
  const { changes } = store.read(db => readChangeHistory(db, root, seq, () => true));
  const change = (label: string) => changes.find(row => row.label === label);
  assert.deepEqual(change('ai'), { label: 'ai', before: null, after: JSON.stringify([judge]) });
  assert.deepEqual(change('destinations'), { label: 'destinations', before: null, after: 'chat\nlog' });
  assert.deepEqual(change('coordinator'), { label: 'coordinator', before: null, after: 'true' });
  const zones = change('limits')!;
  assert.deepEqual([zones.before, zones.after].map(value => JSON.parse(value!).timezone), ['America/New_York', 'Asia/Tokyo']);
});

test('automation history compares what an automation does and what it tells AI, wherever its code keeps the words', async t => {
  const { root, project } = workspace(t);
  writeFileSync(join(root, 'config.yaml'), stringify({ agents: { claude: fixtureAgentSetting('claude') } }));
  const bundle = ({ run, sort, close }: { run: string; sort: string; close: string }) => prepareAutomationVersion(root, [
    { path: 'main.ts', source: `import { closing, REPOSITORY, sorting } from './words.ts';
export const config = { on: { event: 'signal' }, limits: { perDay: 1 }, uses: { ai: { judge: { agent: 'claude', model: 'haiku', effort: 'low' } } } };
/**
 * ${run}
 *
 * Reads ${run.length} letters.
 */
export async function run(event, ctx) {
  const note = String(event);
  await ctx.agent.run({ ai: 'judge', purpose: 'Sort the alerts', instruction: sorting(note) });
  await ctx.agent.run({ ai: 'judge', purpose: 'Close the alerts', instruction: closing.prompt });
  return { summary: 'ok' };
}
` },
    { path: 'words.ts', source: `export const REPOSITORY = 'sample/shop';
export const sorting = (note: string) => \`${sort} in \${REPOSITORY}.\\nNote: \${note}\`;
export const closing = { prompt: \`${close}\` };
` },
  ]);
  const store = new ControlStore(root);
  t.after(() => store.close());
  const first = { run: 'Sort new alerts.', sort: 'Sort alerts', close: 'Close them' };
  const { automation } = store.write(db => createBundleAutomation(db, project, 'Alerts', bundle(first), human,
    '2026-12-19T01:00:00.000Z', 'Synthetic setup'));
  const latest = () => {
    const { seq } = store.read(db => listChangeHistory(db, { project, kind: 'automation', limit: 1 })).entries[0]!;
    return store.read(db => readChangeHistory(db, root, seq, () => true)).changes;
  };
  const told = (sort: string, close = first.close) =>
    `[Sort the alerts]\n${sort} in sample/shop.\nNote: \${note}\n\n[Close the alerts]\n${close}`;
  const change = (label: string) => latest().find(row => row.label === label);
  assert.deepEqual(change('instructions'), { label: 'instructions', before: null, after: told('Sort alerts') });
  assert.deepEqual(change('run'), { label: 'run', before: null, after: 'Sort new alerts.\n\nReads 16 letters.' });

  store.write(db => saveBundleAutomation(db, root, readBundleAutomation(db, automation.id), bundle({ ...first, sort: 'Rank alerts' }), human,
    new Date('2026-12-19T02:00:00.000Z'), 'Synthetic save'));
  // Only the words changed, so no other setting is listed as changed.
  assert.deepEqual(latest().map(row => row.label), ['instructions', 'code', 'savedVersion']);
  assert.deepEqual(change('instructions'), { label: 'instructions', before: told('Sort alerts'), after: told('Rank alerts') });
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
  const plan = store.read(db => planChangeRestore(db, root, { seq: entries.entries[0]!.seq, mode: 'undo' }));
  assert.equal(plan.items[0]!.status, 'ready');
  withControlWrite(root, tx => applyChangeRestore(tx, root, {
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
