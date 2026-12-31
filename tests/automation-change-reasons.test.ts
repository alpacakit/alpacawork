import { readControlDatabase } from '@alpacawork/db';
import assert from 'node:assert/strict';
import { historyListSchema, type HistoryUndoState } from '@alpacawork/contract';
import { postScopedSettings } from './helpers/scoped-settings.ts';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  automationDeleteResultSchema, automationProgramSaveResultSchema, automationProgramViewResultSchema, type AutomationConfig,
} from '@alpacawork/contract/automation-program';
import { automationMessageChangeSchema } from '@alpacawork/contract/automation';
import { createPersonSettings } from '@alpacawork/backend/test-dist/receiver/person-state.js';
import { CoordinatorConversation } from '@alpacawork/backend/test-dist/coordinator/conversation.js';
import { callerWorkspace, conversationHeaders, post } from './coordinator-caller.fixture.ts';
import { listChangeHistory, planChangeRestore, readChangeHistory } from '@alpacawork/backend/test-dist/control/change-history.js';
import { automationServerFixture } from './helpers/automation-fixture.ts';

const config: AutomationConfig = { on: { event: 'signal' }, timezone: 'UTC', limits: { perDay: 5 } };
const files = (summary: string, settings: AutomationConfig = config) => [{ path: 'main.ts', source: `
export const config = ${JSON.stringify(settings)};
/** ${summary} */
export function run() { return { summary: ${JSON.stringify(summary)} }; }
` }];

function reasonRows(f: Awaited<ReturnType<typeof automationServerFixture>>, id: string) {
  return f.store(({ connection: db }) => db.prepare(`SELECT h.action,r.source,r.body,o.kind AS operation_kind
    FROM change_history h JOIN change_reasons r ON r.id=h.reason_id JOIN change_operations o ON o.id=r.operation_id
    WHERE h.kind='automation' AND h.target_id=? ORDER BY h.seq`).all(id).map(row => ({ ...row })));
}

test('automation configuration requires reasons from AI callers and records supplied reasons with real changes', async t => {
  const f = await automationServerFixture(t);
  const counts = () => f.store(({ connection: db }) => ({
    ...db.prepare(`SELECT
      (SELECT count(*) FROM automations) AS automations,
      (SELECT count(*) FROM change_history WHERE kind='automation') AS history,
      (SELECT count(*) FROM change_reasons) AS reasons,
      (SELECT count(*) FROM change_operations) AS operations`).get()!,
  }));
  const automationRow = (id: string) => f.store(({ connection: db }) => ({
    ...db.prepare('SELECT name,latest_digest,live_digest,deleted,revision FROM automations WHERE external_id=?').get(id)!,
  }));
  const coordinator = conversationHeaders(randomUUID());
  const refused = async (command: string, input: Record<string, unknown>) => {
    const response = await f.postAutoRaw(command, input, coordinator);
    const body = await response.json() as { error?: { code?: string; issues?: { path: string }[] } };
    assert.equal(response.status, 400, `${command} without a reason should be refused`);
    assert.equal(body.error?.code, 'invalid_input');
    assert.equal(body.error?.issues?.[0]?.path, 'reason');
  };

  const beforeCreate = counts();
  await refused('new', { under: f.project, name: 'Reasoned signal', files: files('v1') });
  await refused('new', { under: f.project, name: 'Reasoned signal', files: files('v1'), reason: ' \n\t ' });
  assert.deepEqual(counts(), beforeCreate);

  const optional = async (command: string, input: Record<string, unknown>, action: string) => {
    const result = await f.postAuto(command, input);
    f.store(({ connection: db }) => {
      const entry = listChangeHistory(db, { kind: 'automation', limit: 1 }).entries[0]!;
      assert.equal(entry.action, action);
      assert.deepEqual(readChangeHistory(db, f.root, entry.seq, () => true).reason, { status: 'missing' });
    });
    return result;
  };
  await optional('new', { under: f.project, name: 'Unreasoned signal', files: files('v1'), reason: '  ' }, 'created');

  const createOpId = randomUUID();
  const createInput = { under: f.project, name: 'Reasoned signal', files: files('v1'), reason: '  First reason  ', opId: createOpId };
  const created = automationProgramSaveResultSchema.parse(await f.postAuto('new', createInput));
  assert.equal(JSON.stringify(created).includes('First reason'), false, 'write responses do not repeat the reason body');
  const id = created.automation.id;
  assert.deepEqual(reasonRows(f, id), [
    { action: 'created', source: 'user', body: 'First reason', operation_kind: 'automation/new' },
  ]);

  const afterCreate = counts();
  const replay = automationProgramSaveResultSchema.parse(await f.postAuto('new', createInput));
  assert.deepEqual(replay, created);
  assert.deepEqual(counts(), afterCreate, 'a same-input resend does not write settings, history or reasons again');
  const conflict = await f.postAutoRaw('new', { ...createInput, reason: 'Different reason' });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json() as { error?: { code?: string } }).error?.code, 'idempotency_conflict');
  assert.deepEqual(counts(), afterCreate, 'a different reason under the same operation ID is refused before writing');

  let view = (await f.getAutomation(id)).automation;
  const beforeSave = { counts: counts(), automation: automationRow(id) };
  await refused('save', { automation: id, expectedHash: view.hash, files: files('v2') });
  await refused('save', { automation: id, expectedHash: view.hash, files: files('v2'), reason: '   ' });
  assert.deepEqual({ counts: counts(), automation: automationRow(id) }, beforeSave);

  const saved = automationProgramSaveResultSchema.parse(await optional('save', {
    automation: id, expectedHash: view.hash, files: files('v2'),
  }, 'updated'));
  view = saved.automation;

  const beforeRestore = { counts: counts(), automation: automationRow(id) };
  await refused('restore', { automation: id, expectedHash: view.hash, version: created.automation.latest.digest });
  assert.deepEqual({ counts: counts(), automation: automationRow(id) }, beforeRestore);
  const beforeRename = { counts: counts(), automation: automationRow(id) };
  await refused('rename', { automation: id, expectedHash: view.hash, name: 'Renamed signal' });
  assert.deepEqual({ counts: counts(), automation: automationRow(id) }, beforeRename);
  await optional('rename', { automation: id, expectedHash: view.hash, name: 'Renamed signal' }, 'updated');
  view = (await f.getAutomation(id)).automation;
  const beforeEnable = { counts: counts(), automation: automationRow(id) };
  await refused('enable', { automation: id, expectedHash: view.hash });
  assert.deepEqual({ counts: counts(), automation: automationRow(id) }, beforeEnable);

  const enabled = automationProgramViewResultSchema.parse(await optional('enable', {
    automation: id, expectedHash: view.hash,
  }, 'activated')).automation;
  view = (await f.getAutomation(id)).automation;
  assert.equal(view.enabled, true);
  const beforeDisable = { counts: counts(), automation: automationRow(id) };
  await refused('disable', { automation: id });
  assert.deepEqual({ counts: counts(), automation: automationRow(id) }, beforeDisable);

  await optional('disable', { automation: id }, 'deactivated');
  view = (await f.getAutomation(id)).automation;
  assert.equal(view.enabled, false);
  const besideNoop = counts();
  await f.postAuto('disable', { automation: id, reason: 'Noop disable' });
  assert.equal(automationRow(id).live_digest, null);
  view = (await f.getAutomation(id)).automation;
  await f.postAuto('rename', { automation: id, expectedHash: view.hash, name: view.name, reason: 'Noop rename' });
  view = (await f.getAutomation(id)).automation;
  await f.postAuto('save', { automation: id, expectedHash: view.hash, files: files('v2'), reason: 'Noop save' });
  view = (await f.getAutomation(id)).automation;
  await f.postAuto('restore', { automation: id, expectedHash: view.hash, version: view.latest.digest, reason: 'Noop restore' });
  view = (await f.getAutomation(id)).automation;
  assert.deepEqual(counts(), besideNoop, 'operations without a settings change do not save a reason or history');

  const restored = automationProgramViewResultSchema.parse(await optional('restore', {
    automation: id, expectedHash: view.hash, version: created.automation.latest.digest,
  }, 'restored')).automation;
  assert.equal(restored.latest.digest, created.automation.latest.digest);
  view = (await f.getAutomation(id)).automation;

  // Edit approval writes are human-only (AI callers get 403) and record change history with optional human reasons.
  const approvalHistory = () => f.store(({ connection: db }) => db.prepare(`SELECT h.kind,h.target_id,h.action,r.body,o.kind AS operation_kind
    FROM change_history h JOIN change_reasons r ON r.id=h.reason_id JOIN change_operations o ON o.id=r.operation_id
    WHERE h.kind='automation-approval' OR (h.kind='automation' AND h.target_id=? AND o.kind='automation/approval/set')
    ORDER BY h.seq`).all(id).map(row => ({ ...row })));
  const scoped = (approval: 'manual' | 'auto', options: Parameters<typeof postScopedSettings>[2] = {}) =>
    postScopedSettings(f.server.url, { 'automations.edit_approval': approval }, options);
  const savedScoped = async (response: Promise<Response>) => assert.equal((await response).status, 200);
  const beforeApproval = counts();
  for (const response of [
    scoped('auto', { headers: coordinator }),
    scoped('auto', { reason: '   ', headers: coordinator }),
    scoped('manual', { project: f.project, headers: coordinator }),
    f.postAutoRaw('approval/set', { automation: id, expectedHash: view.hash, approval: 'auto' }, coordinator),
  ]) assert.equal((await response).status, 403);
  assert.deepEqual(counts(), beforeApproval);

  await savedScoped(scoped('manual', { reason: 'Global manual reason' }));
  await savedScoped(scoped('auto', { project: f.project, reason: 'Project auto reason' }));
  await f.postAuto('approval/set', { automation: id, expectedHash: view.hash, approval: 'auto', reason: 'Automation auto reason' });
  assert.deepEqual(approvalHistory(), [
    { kind: 'automation-approval', target_id: 'global', action: 'updated', body: 'Global manual reason', operation_kind: 'scoped-settings/set' },
    { kind: 'automation-approval', target_id: f.project, action: 'updated', body: 'Project auto reason', operation_kind: 'scoped-settings/set' },
    { kind: 'automation', target_id: id, action: 'updated', body: 'Automation auto reason', operation_kind: 'automation/approval/set' },
  ]);
  f.store(({ connection: db }) => {
    for (const seq of db.prepare(`SELECT h.seq FROM change_history h JOIN change_reasons r ON r.id=h.reason_id
      JOIN change_operations o ON o.id=r.operation_id WHERE o.kind IN ('automation/approval/set','scoped-settings/set') ORDER BY h.seq`).all()) {
      const detail = readChangeHistory(db, f.root, Number(seq.seq), () => true);
      assert.equal(detail.undo, 'settings', `approval history entry ${seq.seq} is not undone here`);
    }
  });
  // Human callers may omit a reason on approval settings as well.
  await savedScoped(scoped('auto'));
  f.store(({ connection: db }) => {
    const latestGlobal = listChangeHistory(db, { kind: 'automation-approval', target: 'global', limit: 1 }).entries[0]!;
    const detail = readChangeHistory(db, f.root, latestGlobal.seq, () => true);
    assert.deepEqual(detail.reason, { status: 'missing' });
    assert.equal(detail.undo, 'settings');
    assert.equal(detail.laterRestorable, undefined);
  });
  view = (await f.getAutomation(id)).automation;

  const beforeDelete = { counts: counts(), automation: automationRow(id) };
  await refused('delete', { automation: id, expectedHash: view.hash });
  assert.deepEqual({ counts: counts(), automation: automationRow(id) }, beforeDelete);

  const removed = automationDeleteResultSchema.parse(await optional('delete', {
    automation: id, expectedHash: view.hash,
  }, 'removed')).automation;
  assert.deepEqual(removed, { id });
  assert.deepEqual([automationRow(id).deleted, automationRow(id).live_digest], [1, null]);
  assert.equal(enabled.id, id);

  assert.deepEqual(reasonRows(f, id), [
    { action: 'created', source: 'user', body: 'First reason', operation_kind: 'automation/new' },
    { action: 'updated', source: 'user', body: 'Automation auto reason', operation_kind: 'automation/approval/set' },
  ]);
});

test('what a change says can be restored matches the restore plan across approval and version sequences', async t => {
  const f = await automationServerFixture(t);
  const assertMatchesPlan = (seq: number, label: string, expected: { undo: HistoryUndoState; later: number | undefined }) => {
    f.store(({ connection: db }) => {
      const detail = readChangeHistory(db, f.root, seq, () => true);
      const undoItems = planChangeRestore(db, f.root, { seq, mode: 'undo' }).items;
      const pointItems = planChangeRestore(db, f.root, { seq, mode: 'point' }).items;
      assert.equal(detail.undo === 'ready', undoItems.some(item => item.status === 'ready'), `${label}: undo must match the plan`);
      assert.equal(detail.laterRestorable ?? 0, pointItems.filter(item => item.status === 'ready').length, `${label}: the count must match the plan`);
      assert.deepEqual({ undo: detail.undo, later: detail.laterRestorable }, expected, label);
    });
  };
  const latestSeq = (filter: { kind: 'automation-approval' | 'automation'; target: string }) =>
    f.store(({ connection: db }) => listChangeHistory(db, { ...filter, limit: 1 }).entries[0]!.seq);

  // 1. Global and project approval-only changes (alone, then changed again).
  const scoped = async (approval: 'manual' | 'auto' | null, project?: string) =>
    assert.equal((await postScopedSettings(f.server.url, { 'automations.edit_approval': approval }, project ? { project } : {})).status, 200);
  await scoped('manual');
  const globalFirst = latestSeq({ kind: 'automation-approval', target: 'global' });
  assertMatchesPlan(globalFirst, 'global approval alone', { undo: 'settings', later: undefined });
  await scoped('auto');
  const globalSecond = latestSeq({ kind: 'automation-approval', target: 'global' });
  assertMatchesPlan(globalFirst, 'global approval after another approval change', { undo: 'settings', later: 0 });
  assertMatchesPlan(globalSecond, 'global approval latest', { undo: 'settings', later: undefined });

  await scoped('manual');
  await scoped('manual', f.project);
  const projectFirst = latestSeq({ kind: 'automation-approval', target: f.project });
  assertMatchesPlan(projectFirst, 'project approval alone', { undo: 'settings', later: undefined });
  await scoped(null, f.project);
  const projectSecond = latestSeq({ kind: 'automation-approval', target: f.project });
  assertMatchesPlan(projectFirst, 'project approval after another approval change', { undo: 'settings', later: 0 });
  assertMatchesPlan(projectSecond, 'project approval latest', { undo: 'settings', later: undefined });

  // 2. Individual approval-only changes (alone, then changed again).
  const created = automationProgramSaveResultSchema.parse(await f.postAuto('new', {
    under: f.project, name: 'Restore rule check', files: files('v1'),
  })).automation;
  const id = created.id;
  let view = automationProgramViewResultSchema.parse(await f.postAuto('enable', {
    automation: id, expectedHash: created.hash,
  })).automation;

  await f.postAuto('approval/set', { automation: id, expectedHash: view.hash, approval: 'auto' });
  const individualFirst = latestSeq({ kind: 'automation', target: id });
  assertMatchesPlan(individualFirst, 'individual approval alone', { undo: 'settings', later: undefined });
  view = (await f.getAutomation(id)).automation;
  await f.postAuto('approval/set', { automation: id, expectedHash: view.hash, approval: 'manual' });
  const individualSecond = latestSeq({ kind: 'automation', target: id });
  assertMatchesPlan(individualFirst, 'individual approval after another approval change', { undo: 'settings', later: 0 });
  assertMatchesPlan(individualSecond, 'individual approval latest', { undo: 'settings', later: undefined });

  // 3. Check-and-switch flow (save v2 -> set auto -> enable v2).
  view = (await f.getAutomation(id)).automation;
  view = automationProgramSaveResultSchema.parse(await f.postAuto('save', {
    automation: id, expectedHash: view.hash, files: files('v2'),
  })).automation;
  const afterApproval = await f.postAuto('approval/set', { automation: id, expectedHash: view.hash, approval: 'auto' }) as { automation: { hash: string } };
  const switchApprovalSeq = latestSeq({ kind: 'automation', target: id });
  view = automationProgramViewResultSchema.parse(await f.postAuto('enable', {
    automation: id, expectedHash: afterApproval.automation.hash,
  })).automation;
  const switchEnableSeq = latestSeq({ kind: 'automation', target: id });
  assertMatchesPlan(switchApprovalSeq, 'check-and-switch approval entry', { undo: 'settings', later: 0 });
  assertMatchesPlan(switchEnableSeq, 'check-and-switch enable entry', { undo: 'live-version', later: undefined });

  // 4. Revert individual setting to inherit, then save v3 (reproduction of dead undo button).
  await f.postAuto('approval/set', { automation: id, expectedHash: view.hash, approval: 'inherit' });
  const revertInheritSeq = latestSeq({ kind: 'automation', target: id });
  view = (await f.getAutomation(id)).automation;
  await f.postAuto('save', { automation: id, expectedHash: view.hash, files: files('v3') });
  const saveV3Seq = latestSeq({ kind: 'automation', target: id });

  assertMatchesPlan(revertInheritSeq, 'revert to inherit after later v3 save', { undo: 'settings', later: 1 });
  assertMatchesPlan(switchApprovalSeq, 'check-and-switch approval after later v3 save', { undo: 'settings', later: 1 });
  assertMatchesPlan(switchEnableSeq, 'check-and-switch enable after later v3 save', { undo: 'live-version', later: 1 });
  assertMatchesPlan(saveV3Seq, 'non-approval latest v3 save', { undo: 'ready', later: undefined });

  // 5. Its own list says what each change did, but for the code; a list of many things does not.
  await f.postAuto('rename', { automation: id, expectedHash: (await f.getAutomation(id)).automation.hash, name: 'Renamed rule check' });
  const listed = async (query: string) => historyListSchema.parse(await (await fetch(new URL(`/api/change-history?${query}`, f.server.url))).json()).entries;
  const [renamed, savedV3] = await listed(`kind=automation&target=${id}`);
  assert.deepEqual(renamed!.changes, [{ label: 'name', before: 'Restore rule check', after: 'Renamed rule check' }]);
  assert.deepEqual(savedV3!.changes!.map(({ label }) => label), ['run', 'savedVersion']);
  assert.ok((await listed('kind=automation')).every(({ changes }) => changes === null));
});

test('screen automation changes follow the message, including badge mismatches but excluding unchanged settings', async t => {
  const w = callerWorkspace(t);
  const screen = w.screenRun({ words: 'Update the signal', session: 'screen', about: { automation: 'A99999' } });
  const url = await w.start();
  w.journal(screen);
  const send = async (command: string, input: Record<string, unknown>) => {
    const { status, body } = await post(url, '/api/commands/automation/' + command, input, screen.headers);
    assert.equal(status, 200, JSON.stringify(body));
    return body;
  };
  const write = async (command: string, input: Record<string, unknown>) =>
    automationProgramViewResultSchema.strip().parse(await send(command, input)).automation;
  const reason = 'Configure the signal';
  const created = await write('new', { under: w.project, name: 'Signal', files: files('v1'), reason });
  const automation = created.id;
  let current = created;
  const edit = async (command: string, input = {}) => {
    current = await write(command, { automation, expectedHash: current.hash, ...input });
  };
  const schedule = { cron: '0 9 * * 1-5', timezone: 'Asia/Tokyo' };
  const settings = createPersonSettings(w.root);
  await settings.save({ timezone: schedule.timezone }, null);
  const scheduled = files('Private implementation', {
    limits: config.limits, on: { event: 'schedule', where: { cron: schedule.cron } },
  });
  await edit('save', { files: scheduled, reason });
  await edit('save', { files: scheduled, reason });
  await settings.save({ timezone: 'UTC' }, null);
  await edit('restore', { version: created.latest.digest, reason });
  await edit('rename', { name: 'Updated signal', reason });
  await edit('hook/new');
  await edit('hook/new');
  await edit('enable', { reason });
  await write('disable', { automation, reason });
  current = await write('disable', { automation, reason });
  await send('delete', { automation, expectedHash: current.hash, reason });
  w.end(screen);
  const turn = new CoordinatorConversation(w.root).read().turns.find(row => row.id === screen.requestId)!;
  const changes = automationMessageChangeSchema.array().parse(turn.result!.automations);
  assert.deepEqual(changes.map(change => change.kind),
    ['created', 'edited', 'restored', 'renamed', 'hook_created', 'enabled', 'disabled', 'deleted']);
  const recorded = readControlDatabase(w.root, db => listChangeHistory(db, { kind: 'automation', target: automation, limit: 10 })
    .entries.map(entry => entry.seq).reverse());
  // Creating a hook shares the preceding state version but has no history entry of its own.
  assert.deepEqual(changes.map(change => change.seq), [...recorded.slice(0, 4), null, ...recorded.slice(4)]);
  assert.deepEqual(changes.map(change => change.name),
    ['Signal', 'Signal', 'Signal', ...Array(5).fill('Updated signal')]);
  assert.deepEqual(changes.filter(change => change.schedule).map(change => [change.kind, change.schedule]), [['edited', schedule]]);
  assert.doesNotMatch(JSON.stringify(turn.result!.automations), /Private implementation/);
  assert.ok(changes.every(change => change.automationId === automation && change.deleted && change.badgeMatch === 'mismatch'));
});
