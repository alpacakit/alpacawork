import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { AutomationVersion } from '@alpacawork/contract/automation-program';
import { bundleCommands } from '@alpacawork/backend/test-dist/automations/bundle-commands.js';
import { bundleNowWrite } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import {
  bundleApplyApprovedEdit, bundleEditApplication, bundleLifecycle, bundleReviewApproves, bundleVersion,
  createBundleAutomation, prepareAutomationVersion, readBundleAutomation, saveBundleAutomation, setBundleEditApproval,
  updateBundleReview,
} from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { taskFlow } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;
const system = { kind: 'system' } as const;
const at = (value: string) => new Date(value);

test('automatic application accepts only an explicit AI approval, never the synthetic ok saved for system versions', async t => {
  const { root, project } = await taskFlow(t);
  const write = <T>(work: (db: DatabaseSync) => T) => bundleNowWrite(root, work);
  const files = (summary: string) => prepareAutomationVersion(root, [{ path: 'main.ts', source: `
    export const config = { on: { event: 'signal' }, timezone: 'UTC', limits: { perDay: 5 } };
    /** Report the saved result. */
    export function run() { return { summary: ${JSON.stringify(summary)} }; }
  ` }]);
  const first = files('v1'), second = files('v2');
  const created = await write(db => {
    const saved = createBundleAutomation(db, project, 'System-saved edit', first, system, '2026-01-01T00:00:00.000Z').automation;
    const enabled = bundleLifecycle(db, root, saved, { kind: 'enabled', acknowledge: false }, system, at('2026-01-01T00:00:01.000Z'));
    return setBundleEditApproval(db, enabled, 'auto', human, '2026-01-01T00:00:02.000Z');
  });
  const stored = await write(db => {
    const version = bundleVersion(db, created.uuid, created.latest);
    assert.deepEqual(version.review, { state: 'ok', findings: [], summary: 'Report the saved result.', reasonKind: null,
      model: null, at: '2026-01-01T00:00:00.000Z', acknowledged: null });
    assert.equal(bundleReviewApproves(version.review), false);
    const saved = saveBundleAutomation(db, created, second, system, '2026-01-01T00:00:03.000Z').automation;
    assert.equal(bundleApplyApprovedEdit(db, root, saved.id, second.digest, saved.revision, at('2026-01-01T00:00:04.000Z')), false);
    return readBundleAutomation(db, created.id);
  });
  assert.equal(stored.enabled, true);
  assert.equal(stored.live, first.digest);
  assert.equal(stored.latest, second.digest);
  assert.equal(await write(db => bundleApplyApprovedEdit(db, root, stored.id, second.digest, stored.revision,
    at('2026-01-01T00:00:05.000Z'))), false);

  const latest = await write(db => bundleVersion(db, stored.uuid, stored.latest));
  const status = await write(db => bundleEditApplication(db, stored, {
    review: latest.review, facts: { coordinator: false } as AutomationVersion['facts'],
  }, { facts: { coordinator: false } as AutomationVersion['facts'] }, first.digest));
  assert.deepEqual(status, { state: 'awaiting', reason: 'review_unavailable' });

  const review = (overrides: Partial<AutomationVersion['review']>): AutomationVersion['review'] => ({
    state: 'ok', findings: [], summary: 'Reviewed', reasonKind: null, model: 'sonnet',
    at: '2026-01-01T00:00:00.000Z', acknowledged: null, ...overrides,
  });
  assert.equal(bundleReviewApproves(review({})), true);
  assert.equal(bundleReviewApproves(review({ findings: [{ level: 'note', file: 'main.ts', line: 1, title: 'Note', text: 'A note' }] })), true);
  assert.equal(bundleReviewApproves(review({ state: 'fix' })), false);
  assert.equal(bundleReviewApproves(review({ state: 'unavailable', model: null })), false);
  assert.equal(bundleReviewApproves(review({ state: 'running', model: null })), false);
  assert.equal(bundleReviewApproves(review({ reasonKind: 'review_unavailable' })), false);
  assert.equal(bundleReviewApproves(review({ findings: [{ level: 'must', file: 'main.ts', line: 1, title: 'Fix', text: 'Fix this' }] })), false);
  assert.equal(bundleReviewApproves(review({ acknowledged: { by: human, at: '2026-01-01T00:00:00.000Z' } })), false);
  assert.equal(bundleReviewApproves(review({ model: null })), false);
});

test('approval mode changes only through the human command and stale hashes are refused', async t => {
  const { root, project } = await taskFlow(t);
  const write = <T>(work: (db: DatabaseSync) => T) => bundleNowWrite(root, work);
  const prepared = prepareAutomationVersion(root, [{ path: 'main.ts', source: `
    export const config = { on: { event: 'signal' }, timezone: 'UTC', limits: { perDay: 5 } };
    /** Report. */
    export function run() { return { summary: 'Done' }; }
  ` }]);
  const draft = await write(db => {
    const created = createBundleAutomation(db, project, 'Approval command', prepared, human, '2026-01-01T00:00:00.000Z').automation;
    updateBundleReview(db, created, created.latest, { state: 'ok', findings: [], summary: 'Reviewed', reasonKind: null, model: 'sonnet',
      at: '2026-01-01T00:00:01.000Z', acknowledged: null });
    return created;
  });
  const context = { actor: human, caller: () => human };
  const view = bundleCommands['automation/approval/set'].run(root, {
    automation: draft.id, expectedHash: draft.hash, approval: 'auto',
  }, context) as { automation: { hash: string; editApproval: string; editStatus: unknown } };
  assert.equal(view.automation.editApproval, 'auto');
  assert.notEqual(view.automation.hash, draft.hash);
  assert.deepEqual(view.automation.editStatus, { state: 'awaiting', reason: 'not_running' });
  assert.throws(() => bundleCommands['automation/approval/set'].run(root, {
    automation: draft.id, expectedHash: draft.hash, approval: 'manual',
  }, context), /Automation changed/);
});
