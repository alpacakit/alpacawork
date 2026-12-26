import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bundleCommands } from '@alpacawork/backend/test-dist/automations/bundle-commands.js';
import { bundleNowRead, bundleNowWrite } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import {
  bundleLifecycle, createBundleAutomation, prepareAutomationVersion,
  resolveAutomationEditApproval, saveBundleAutomation,
} from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { setScopedSettings } from './helpers/scoped-settings.ts';
import { taskFlow } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;
const at = (value: string) => new Date(value);

function bundleFor(root: string, summary: string, extraConfig = '') {
  return prepareAutomationVersion(root, [{ path: 'main.ts', source: `
    export const config = { on: { event: 'signal' }, timezone: 'UTC', limits: { perDay: 5 }${extraConfig} };
    /** Report the saved result. */
    export function run() { return { summary: ${JSON.stringify(summary)} }; }
  ` }]);
}

test('an automation follows its project\'s edit approval unless it decides its own', async t => {
  const flow = await taskFlow(t);
  const { root, project } = flow;
  const ctx = { actor: human, caller: () => human };
  const inProject = { kind: 'project', project } as const;
  setScopedSettings(root, { 'automations.edit_approval': 'auto' }, project);
  const automation = bundleNowWrite(root, db =>
    createBundleAutomation(db, project, 'Project automation', bundleFor(root, 'v1'), human, '2026-01-01T00:00:00.000Z', 'Synthetic setup').automation);
  assert.deepEqual(bundleNowRead(root, db => resolveAutomationEditApproval(db, automation)), {
    setting: null, effective: 'auto', source: inProject, inherited: { value: 'auto', source: inProject },
  });

  // Its own decision wins over the project's, and clearing it follows the project again.
  const own = bundleCommands['automation/approval/set'].run(root, {
    automation: automation.id, expectedHash: automation.hash, approval: 'manual', reason: 'Review this automation',
  }, ctx);
  assert.deepEqual(own.editApproval, {
    setting: 'manual', effective: 'manual', source: { kind: 'automation' }, inherited: { value: 'auto', source: inProject },
  });
  assert.notEqual(own.automation.hash, automation.hash);
  assert.throws(() => bundleCommands['automation/approval/set'].run(root, {
    automation: automation.id, expectedHash: automation.hash, approval: 'inherit', reason: 'Stale clear',
  }, ctx), /Automation changed/);
  const cleared = bundleCommands['automation/approval/set'].run(root, {
    automation: automation.id, expectedHash: own.automation.hash, approval: 'inherit', reason: 'Clear override',
  }, ctx);
  assert.deepEqual(cleared.editApproval, {
    setting: null, effective: 'auto', source: inProject, inherited: { value: 'auto', source: inProject },
  });

  // An automation outside every project follows the workspace.
  const workspaceWide = bundleNowWrite(root, db =>
    createBundleAutomation(db, null, 'Workspace automation', bundleFor(root, 'v1'), human, '2026-01-01T00:00:00.000Z', 'Synthetic setup').automation);
  assert.deepEqual(bundleNowRead(root, db => resolveAutomationEditApproval(db, workspaceWide)), {
    setting: null, effective: 'auto', source: { kind: 'global' }, inherited: { value: 'auto', source: { kind: 'global' } },
  });
});

test('synchronous auto-apply requires a running automation and auto effective policy, whatever the edit adds', async t => {
  const { root, project } = await taskFlow(t);
  const v1 = bundleFor(root, 'v1');
  const v2 = bundleFor(root, 'v2');
  const v3Coord = bundleFor(root, 'v3', ', uses: { coordinator: true }');
  setScopedSettings(root, { 'automations.edit_approval': 'auto' }, project);
  const saved = bundleNowWrite(root, db => {
    const created = createBundleAutomation(db, project, 'Sync auto apply', v1, human, '2026-01-01T00:00:00.000Z', 'Synthetic setup').automation;
    // Draft cannot auto-apply even when project is auto.
    const draftAfter = saveBundleAutomation(db, root, created, v2, human, at('2026-01-01T00:00:02.000Z'), 'Synthetic save').automation;
    assert.equal(draftAfter.live, null);

    // Enable draft manually, then save v1 → auto-applies immediately in same transaction.
    const enabled = bundleLifecycle(db, root, draftAfter, { kind: 'enabled' }, 'Synthetic enable', human, at('2026-01-01T00:00:03.000Z'));
    const applied = saveBundleAutomation(db, root, enabled, v1, human, at('2026-01-01T00:00:04.000Z'), 'Synthetic save').automation;
    assert.equal(applied.live, v1.digest);

    // An edit that adds coordinator access applies like any other.
    const added = saveBundleAutomation(db, root, applied, v3Coord, human, at('2026-01-01T00:00:05.000Z'), 'Synthetic save').automation;
    assert.equal(added.live, v3Coord.digest);
    return added;
  });
  assert.equal(saved.latest, v3Coord.digest);
  assert.equal(saved.live, v3Coord.digest);
});
