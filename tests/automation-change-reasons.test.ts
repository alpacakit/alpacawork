import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  automationProgramSaveResultSchema, automationProgramViewResultSchema, type AutomationConfig,
} from '@alpacawork/contract/automation-program';
import { conversationHeaders } from './coordinator-caller.fixture.ts';
import { listChangeHistory, readChangeHistory } from '@alpacawork/backend/test-dist/control/change-history.js';
import { automationServerFixture } from './helpers/automation-fixture.ts';

const config: AutomationConfig = { on: { event: 'signal' }, timezone: 'UTC', limits: { perDay: 5 } };
const files = (summary: string) => [{ path: 'main.ts', source: `
export const config = ${JSON.stringify(config)};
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
      assert.deepEqual(readChangeHistory(db, entry.seq, () => true).reason, { status: 'missing' });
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
  const enableByAi = await f.postAutoRaw('enable', { automation: id, expectedHash: view.hash }, coordinator);
  assert.equal(enableByAi.status, 403);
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
  const beforeApproval = counts();
  for (const input of [
    { approval: 'auto' },
    { approval: 'auto', reason: '   ' },
    { under: f.project, approval: 'manual' },
    { automation: id, expectedHash: view.hash, approval: 'auto' },
  ]) {
    const response = await f.postAutoRaw('approval/set', input, coordinator);
    assert.equal(response.status, 403);
  }
  assert.deepEqual(counts(), beforeApproval);

  await f.postAuto('approval/set', { approval: 'auto', reason: 'Global auto reason' });
  await f.postAuto('approval/set', { under: f.project, approval: 'manual', reason: 'Project manual reason' });
  await f.postAuto('approval/set', { automation: id, expectedHash: view.hash, approval: 'auto', reason: 'Automation auto reason' });
  assert.deepEqual(approvalHistory(), [
    { kind: 'automation-approval', target_id: 'global', action: 'updated', body: 'Global auto reason', operation_kind: 'automation/approval/set' },
    { kind: 'automation-approval', target_id: f.project, action: 'updated', body: 'Project manual reason', operation_kind: 'automation/approval/set' },
    { kind: 'automation', target_id: id, action: 'updated', body: 'Automation auto reason', operation_kind: 'automation/approval/set' },
  ]);
  f.store(({ connection: db }) => {
    for (const seq of db.prepare(`SELECT h.seq FROM change_history h JOIN change_reasons r ON r.id=h.reason_id
      JOIN change_operations o ON o.id=r.operation_id WHERE o.kind='automation/approval/set' ORDER BY h.seq`).all()) {
      const detail = readChangeHistory(db, Number(seq.seq), () => true);
      assert.equal(detail.canUndo, false, `approval history entry ${seq.seq} must not offer undo`);
    }
  });
  // Human callers may omit a reason on approval settings as well.
  await f.postAuto('approval/set', { approval: 'manual' });
  f.store(({ connection: db }) => {
    const latestGlobal = listChangeHistory(db, { kind: 'automation-approval', target: 'global', limit: 1 }).entries[0]!;
    const detail = readChangeHistory(db, latestGlobal.seq, () => true);
    assert.deepEqual(detail.reason, { status: 'missing' });
    assert.equal(detail.canUndo, false);
    assert.equal(detail.canRestorePoint, false);
  });
  view = (await f.getAutomation(id)).automation;

  const beforeDelete = { counts: counts(), automation: automationRow(id) };
  await refused('delete', { automation: id, expectedHash: view.hash });
  assert.deepEqual({ counts: counts(), automation: automationRow(id) }, beforeDelete);

  const removed = automationProgramViewResultSchema.parse(await optional('delete', {
    automation: id, expectedHash: view.hash,
  }, 'removed')).automation;
  assert.equal(removed.enabled, false);
  assert.deepEqual(automationRow(id).deleted, 1);
  assert.equal(enabled.id, id);

  assert.deepEqual(reasonRows(f, id), [
    { action: 'created', source: 'user', body: 'First reason', operation_kind: 'automation/new' },
    { action: 'updated', source: 'user', body: 'Automation auto reason', operation_kind: 'automation/approval/set' },
  ]);
});
