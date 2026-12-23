import assert from 'node:assert/strict';
import { test } from 'node:test';
import { automationProgramInputs } from '@alpacawork/contract/automation-program';
import { bundleCommands } from '@alpacawork/backend/test-dist/automations/bundle-commands.js';
import { bundleNowRead, bundleNowWrite } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { authorize } from '@alpacawork/backend/test-dist/control/authorize.js';
import {
  bundleLifecycle, createBundleAutomation, prepareAutomationVersion,
  readBundleAutomation, resolveAutomationEditApproval, resolveGlobalEditApproval, resolveProjectEditApproval,
  saveBundleAutomation, setBundleEditApproval, setBundleScopeEditApproval,
} from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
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

test('global, nested project, and individual edit approval settings resolve by nearest override', async t => {
  const flow = await taskFlow(t);
  const { root, project: parentProject } = flow;
  const childProject = (await new ControlTaskCommands(root, human).create({
    parentId: parentProject,
    kind: 'project',
    userRequested: false,
    tasks: [{ title: 'Child project' }],
  })).tasks[0]!.id;

  const ctx = { actor: human, caller: () => human };
  const globalDefault = bundleCommands['automation/approval/get'].run(root, {}, ctx);
  assert.deepEqual(globalDefault, {
    project: null,
    editApproval: { setting: 'manual', effective: 'manual', source: { kind: 'global' }, inherited: null },
  });

  // Global setting rejects inherit.
  assert.throws(
    () => automationProgramInputs.approvalSet.parse({ approval: 'inherit', reason: 'Test' }),
    /Choose manual or auto for the global setting/,
  );

  // Switch global to auto; nested projects and automations inherit it.
  const globalAuto = bundleCommands['automation/approval/set'].run(root, { approval: 'auto', reason: 'Enable global auto' }, ctx);
  assert.deepEqual(globalAuto, {
    project: null,
    editApproval: { setting: 'auto', effective: 'auto', source: { kind: 'global' }, inherited: null },
    automation: null,
  });

  const childFromGlobal = bundleCommands['automation/approval/get'].run(root, { under: childProject }, ctx);
  assert.deepEqual(childFromGlobal, {
    project: childProject,
    editApproval: {
      setting: null, effective: 'auto',
      source: { kind: 'global' },
      inherited: { value: 'auto', source: { kind: 'global' } },
    },
  });

  // Parent project overrides to manual; child project inherits manual from parent project.
  const parentManual = bundleCommands['automation/approval/set'].run(root, { under: parentProject, approval: 'manual', reason: 'Require parent review' }, ctx);
  assert.deepEqual(parentManual.editApproval, {
    setting: 'manual', effective: 'manual',
    source: { kind: 'project', project: parentProject },
    inherited: { value: 'auto', source: { kind: 'global' } },
  });

  const childFromParent = bundleCommands['automation/approval/get'].run(root, { under: childProject }, ctx);
  assert.deepEqual(childFromParent.editApproval, {
    setting: null, effective: 'manual',
    source: { kind: 'project', project: parentProject },
    inherited: { value: 'manual', source: { kind: 'project', project: parentProject } },
  });

  // Child project overrides to auto; automation under child project inherits auto from child project.
  bundleCommands['automation/approval/set'].run(root, { under: childProject, approval: 'auto', reason: 'Skip child review' }, ctx);
  const childAutomation = bundleNowWrite(root, db =>
    createBundleAutomation(db, childProject, 'Nested automation', bundleFor(root, 'v1'), human, '2026-01-01T00:00:00.000Z', 'Synthetic setup').automation);
  assert.deepEqual(bundleNowRead(root, db => resolveAutomationEditApproval(db, childAutomation)), {
    setting: null, effective: 'auto',
    source: { kind: 'project', project: childProject },
    inherited: { value: 'auto', source: { kind: 'project', project: childProject } },
  });

  // Individual override to manual wins over child project auto, and clearing returns to inheriting child project.
  const manualAuto = bundleCommands['automation/approval/set'].run(root, {
    automation: childAutomation.id, expectedHash: childAutomation.hash, approval: 'manual', reason: 'Review this automation',
  }, ctx);
  assert.deepEqual(manualAuto.editApproval, {
    setting: 'manual', effective: 'manual',
    source: { kind: 'automation' },
    inherited: { value: 'auto', source: { kind: 'project', project: childProject } },
  });
  assert.notEqual(manualAuto.automation?.hash, childAutomation.hash);

  // Stale hash is refused on individual approval change.
  assert.throws(() => bundleCommands['automation/approval/set'].run(root, {
    automation: childAutomation.id, expectedHash: childAutomation.hash, approval: 'inherit', reason: 'Stale clear',
  }, ctx), /Automation changed/);

  const clearedIndividual = bundleCommands['automation/approval/set'].run(root, {
    automation: childAutomation.id, expectedHash: manualAuto.automation!.hash, approval: 'inherit', reason: 'Clear override',
  }, ctx);
  assert.deepEqual(clearedIndividual.editApproval, {
    setting: null, effective: 'auto',
    source: { kind: 'project', project: childProject },
    inherited: { value: 'auto', source: { kind: 'project', project: childProject } },
  });

  // Clearing child project returns it to inheriting parent project manual.
  const clearedChild = bundleCommands['automation/approval/set'].run(root, { under: childProject, approval: 'inherit', reason: 'Clear child override' }, ctx);
  assert.deepEqual(clearedChild.editApproval, {
    setting: null, effective: 'manual',
    source: { kind: 'project', project: parentProject },
    inherited: { value: 'manual', source: { kind: 'project', project: parentProject } },
  });

  // Global automation (project === null) inherits directly from global setting.
  const globalAutomation = bundleNowWrite(root, db =>
    createBundleAutomation(db, null, 'Global automation', bundleFor(root, 'v1'), human, '2026-01-01T00:00:00.000Z', 'Synthetic setup').automation);
  assert.deepEqual(bundleNowRead(root, db => resolveAutomationEditApproval(db, globalAutomation)), {
    setting: null, effective: 'auto',
    source: { kind: 'global' },
    inherited: { value: 'auto', source: { kind: 'global' } },
  });

  // Read-scope isolation: reading another project's approval setting as a Run is refused as not_found.
  const otherProject = (await new ControlTaskCommands(root, human).create({
    parentId: null, kind: 'project', userRequested: false, tasks: [{ title: 'Other project' }],
  })).tasks[0]!.id;
  const seat = await flow.work(await flow.task('Read scope check', { parentId: parentProject }));
  const runActor = { kind: 'placement', placementId: seat.placementId } as const;
  const runCaller = { kind: 'run', runId: seat.runId, placementId: seat.placementId, taskId: seat.id, role: 'owner', responsible: true } as const;
  const runCtx = { actor: runActor, caller: () => runCaller };
  assert.throws(
    () => bundleCommands['automation/approval/get'].run(root, { under: otherProject }, runCtx),
    /Project does not exist/,
  );
  // Global approval read and own-project read are allowed for a Run, while writes are human-only in authorize.
  assert.equal(bundleCommands['automation/approval/get'].run(root, {}, runCtx).editApproval.effective, 'auto');
  assert.equal(bundleCommands['automation/approval/get'].run(root, { under: parentProject }, runCtx).editApproval.effective, 'manual');
  assert.throws(
    () => bundleNowRead(root, db => authorize(db, runCaller, { name: 'automation.approval.set' }, { task: null, quote: null })),
  );

  // Direct store setters work atomically and keep resolve helpers consistent.
  bundleNowWrite(root, db => {
    setBundleScopeEditApproval(db, null, 'manual', 'Reset global manual', human, '2026-01-01T00:00:10.000Z');
    setBundleEditApproval(db, readBundleAutomation(db, globalAutomation.id), 'auto', 'Skip global automation', human, '2026-01-01T00:00:11.000Z');
    assert.equal(resolveGlobalEditApproval(db).effective, 'manual');
    assert.equal(resolveProjectEditApproval(db, parentProject).setting, 'manual');
    assert.equal(resolveAutomationEditApproval(db, readBundleAutomation(db, globalAutomation.id)).effective, 'auto');
  });
});

test('synchronous auto-apply requires running automation, auto effective policy, and no added permissions', async t => {
  const { root, project } = await taskFlow(t);
  const v1 = bundleFor(root, 'v1');
  const v2 = bundleFor(root, 'v2');
  const v3Coord = bundleFor(root, 'v3', ', uses: { coordinator: true }');
  const saved = bundleNowWrite(root, db => {
    const created = createBundleAutomation(db, project, 'Sync auto apply', v1, human, '2026-01-01T00:00:00.000Z', 'Synthetic setup').automation;
    // Draft cannot auto-apply even when project is auto.
    setBundleScopeEditApproval(db, project, 'auto', 'Enable project auto', human, '2026-01-01T00:00:01.000Z');
    const draftAfter = saveBundleAutomation(db, root, created, v2, human, at('2026-01-01T00:00:02.000Z'), 'Synthetic save').automation;
    assert.equal(draftAfter.live, null);

    // Enable draft manually, then save v1 → auto-applies immediately in same transaction.
    const enabled = bundleLifecycle(db, root, draftAfter, { kind: 'enabled' }, 'Synthetic enable', human, at('2026-01-01T00:00:03.000Z'));
    const applied = saveBundleAutomation(db, root, enabled, v1, human, at('2026-01-01T00:00:04.000Z'), 'Synthetic save').automation;
    assert.equal(applied.live, v1.digest);

    // Save v3 adding coordinator access → blocked from auto-apply.
    const blocked = saveBundleAutomation(db, root, applied, v3Coord, human, at('2026-01-01T00:00:05.000Z'), 'Synthetic save').automation;
    assert.equal(blocked.live, v1.digest);
    return blocked;
  });
  assert.equal(saved.latest, v3Coord.digest);
  assert.equal(saved.live, v1.digest);
});
