import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { automationProgramInputs } from '@alpacawork/contract/automation-program';
import { ControlStore, packagedMigrationFiles, standardMigrationHistorySQL } from '@alpacawork/db';
import { maintenance } from '@alpacawork/backend/test-dist/maintenance.js';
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

test('migration removes AI review schema and review runs cleanly and approval lookups use primary keys', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'alpacawork-edit-approval-mig-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const metaDir = join(dir, '.alpacawork');
  mkdirSync(metaDir, { recursive: true });
  const dbPath = join(metaDir, 'alpacawork.sqlite');

  // Seed a pre-migration database just before 20261221070000_automation_edit_approval with review data and a historical review Run.
  const seed = new DatabaseSync(dbPath);
  try {
    seed.exec('PRAGMA foreign_keys = ON;');
    seed.exec(standardMigrationHistorySQL('control'));
    seed.exec('BEGIN');
    const now = '2026-12-19T00:00:00.000Z';
    const record = seed.prepare('INSERT INTO __drizzle_migrations(hash,created_at,name,applied_at) VALUES (?,?,?,?)');
    for (const migration of packagedMigrationFiles('control')) {
      if (migration.name === '20261221070000_automation_edit_approval') break;
      for (const sql of migration.sql) seed.exec(sql);
      record.run(migration.hash, migration.folderMillis, migration.name, now);
    }
    const projectUuid = randomUUID();
    seed.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,settings,revision,created_at,updated_at)
      VALUES (?,'project',1,NULL,NULL,'Main','active','todo',0,0,NULL,1,?,?)`).run(projectUuid, now, now);
    const autoUuid = randomUUID();
    const digest = 'a'.repeat(64);
    seed.prepare(`INSERT INTO automation_bundles(digest,contract_version,files) VALUES (?,2,'[]')`).run(digest);
    seed.prepare(`INSERT INTO automations(id,number,project_task_id,name,latest_digest,live_digest,revision,activation_revision,activation_epoch)
      VALUES (?,1,?,'Legacy auto',?,?,2,1,1)`).run(autoUuid, projectUuid, digest, digest);
    seed.prepare(`INSERT INTO automation_versions(automation_id,digest,saved_at,saved_by,config,docs,parts,ai_uses,direct_fetch,review)
      VALUES (?,?,?,?,?,?,?,?,0,?)`)
      .run(autoUuid, digest, now, JSON.stringify(human), '{}', '{}', '[]', '{}',
        JSON.stringify({ state: 'ok', findings: [], summary: 'Old review', reasonKind: null, model: 'sonnet', at: now, acknowledged: null }));
    seed.prepare(`INSERT INTO automation_save_requests(op_id,fingerprint,automation_id,digest) VALUES (?,?,?,?)`)
      .run(randomUUID(), 'fp-1', autoUuid, digest);
    seed.prepare(`INSERT INTO automation_changes(automation_id,revision,kind,actor,digest,acknowledgement,message_id,badge_match,at)
      VALUES (?,1,'created','human',?,NULL,NULL,NULL,?)`).run(autoUuid, digest, now);

    // Seed a historical kind='review' Run and a child run_attempts row, plus a normal agent Run that must survive.
    const launch = { adapter: 'claude', argv: ['claude'], env: [], path: '/bin', values: {} };
    const reviewRecord = {
      id: 'R1', task: null, placementId: null, requestId: null, agent: 'claude', role: 'automation',
      resumes: null, continues: false, session: null, caller: null, cwd: join(dir, '.alpacawork', 'runs', 'R1'), launch,
      state: 'succeeded', reason: null, into: null, stop_requested: false, exit: null, usage: null,
      created_at: now, started_at: now, ended_at: now, pids: { manager: null, agent: null },
      automation: { automationId: 'A1', runNumber: null, previewId: null, operationId: null, kind: 'review', projectId: null, deadlineAt: now },
    };
    const agentRecord = {
      ...reviewRecord,
      id: 'R2', cwd: join(dir, '.alpacawork', 'runs', 'R2'),
      automation: { automationId: 'A1', runNumber: 1, previewId: null, operationId: 'op-1', kind: 'agent', projectId: 'P1', deadlineAt: now },
    };
    seed.prepare('INSERT INTO runs(id, record, prompt) VALUES (1, ?, ?)').run(JSON.stringify(reviewRecord), 'old review prompt');
    seed.prepare('INSERT INTO runs(id, record, prompt) VALUES (2, ?, ?)').run(JSON.stringify(agentRecord), 'agent prompt');
    seed.prepare(`INSERT INTO run_attempts(run_no,attempt_id,launch_json,completed_digest) VALUES (1,?,?,?)`)
      .run(randomUUID(), JSON.stringify(launch), 'b'.repeat(64));
    seed.exec('COMMIT');
  } finally {
    seed.close();
  }

  // Run the control migration explicitly, then open ControlStore to verify post-migration state.
  await maintenance(dir, 'migrate');
  const store = new ControlStore(dir);
  try {
    store.read(db => {
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      assert.deepEqual((db.prepare('PRAGMA quick_check').all() as Array<{ quick_check: string }>).map(r => r.quick_check), ['ok']);

      // Old AI review structures and review Runs are gone.
      assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='automation_save_requests'").get(), undefined);
      const versionCols = (db.prepare('PRAGMA table_info(automation_versions)').all() as Array<{ name: string }>).map(c => c.name);
      assert.equal(versionCols.includes('review'), false);
      assert.deepEqual((db.prepare('SELECT id FROM runs ORDER BY id').all() as Array<{ id: number }>).map(r => r.id), [2]);
      assert.deepEqual(db.prepare('SELECT run_no FROM run_attempts').all(), []);
      assert.deepEqual((db.prepare('SELECT kind FROM automation_changes ORDER BY revision').all() as Array<{ kind: string }>).map(r => r.kind), ['created']);

      // Existing automation edit_approval starts as NULL (inherit) and global setting defaults to manual.
      assert.equal((db.prepare("SELECT edit_approval FROM automations WHERE external_id='A1'").get() as { edit_approval: string | null }).edit_approval, null);
      assert.deepEqual(resolveGlobalEditApproval(db), {
        setting: 'manual', effective: 'manual', source: { kind: 'global' }, inherited: null,
      });

      // Verify EXPLAIN QUERY PLAN uses primary-key indexes (no full table scan) for approval lookups.
      const globalPlan = db.prepare("EXPLAIN QUERY PLAN SELECT edit_approval FROM automation_approval_settings WHERE scope='global'")
        .all() as Array<{ detail: string }>;
      assert.ok(globalPlan.some(row => /SEARCH automation_approval_settings USING INDEX sqlite_autoindex_automation_approval_settings_1/.test(row.detail)),
        `unexpected global plan: ${JSON.stringify(globalPlan)}`);
      const projectPlan = db.prepare(`EXPLAIN QUERY PLAN
        WITH RECURSIVE chain(id, external_id, parent_id, depth) AS (
          SELECT id, external_id, parent_id, 0 FROM tasks WHERE id = ? AND kind = 'project'
          UNION ALL
          SELECT p.id, p.external_id, p.parent_id, c.depth + 1
          FROM tasks p JOIN chain c ON p.id = c.parent_id
          WHERE p.kind = 'project' AND c.depth < 32
        )
        SELECT c.id, c.external_id, c.depth, s.edit_approval
        FROM chain c
        LEFT JOIN automation_approval_settings s ON s.scope = c.id
        ORDER BY c.depth ASC`).all('dummy') as Array<{ detail: string }>;
      assert.ok(!projectPlan.some(row => /SCAN (tasks|automation_approval_settings)/.test(row.detail)),
        `unexpected project ancestor plan: ${JSON.stringify(projectPlan)}`);
    });
  } finally {
    store.close();
  }
});
