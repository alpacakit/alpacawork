import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { platform, PROBLEM_CODE, Problem, type ServiceDefinition } from '@alpacawork/core';
import { initializeWorkspace } from '@alpacawork/backend/test-dist/control/initialize.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { applyDeployArtifact } from '@alpacawork/backend/test-dist/installation/deploy.js';
import { InstallationStore, installationPath, installationVersion, workspaceIdentity as readWorkspaceIdentity, type Installation } from '@alpacawork/backend/test-dist/installation/store.js';
import { formatMigratePlan, runMigratePlan } from '@alpacawork/backend/test-dist/migration/plan.js';
import { runMigrateCopy } from '@alpacawork/backend/test-dist/migration/copy.js';
import { runMigrateVerify } from '@alpacawork/backend/test-dist/migration/verify.js';
import { runMigrateSwitch, type SwitchRuntime } from '@alpacawork/backend/test-dist/migration/switch.js';
import { runMigrateOpen } from '@alpacawork/backend/test-dist/migration/open.js';
import { runMigrateBack } from '@alpacawork/backend/test-dist/migration/back.js';
import { runMigrateRemoveOld } from '@alpacawork/backend/test-dist/migration/remove-old.js';
import {
  isMigrationVerifying,
  migrationJournalPath,
  nextWorkspacePath,
  oldWorkspacePath,
  readMigrationJournal,
} from '@alpacawork/backend/test-dist/migration/state.js';
import {
  emptyTransformSummary,
  RUN_ID_INTEGER_COLUMNS,
  type MigrateDataTransform,
} from '@alpacawork/backend/test-dist/migration/types.js';

function createTempEnv(root: string): NodeJS.ProcessEnv {
  const home = join(root, 'home');
  const xdg = join(root, 'xdg');
  mkdirSync(home, { recursive: true });
  mkdirSync(xdg, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, XDG_CONFIG_HOME: xdg };
  delete env.ALPACAWORK_RUN;
  delete env.ALPACAWORK_RUN_TOKEN;
  delete env.ALPACAWORK_RUN_CLI;
  return env;
}

async function createSyntheticWorkspace(root: string, name = 'ws'): Promise<string> {
  const workspace = join(root, name);
  mkdirSync(workspace, { recursive: true });
  await initializeWorkspace(workspace);
  // Seed sample files that must survive move-by-rename intact.
  mkdirSync(join(workspace, 'tasks', 'T1'), { recursive: true });
  writeFileSync(join(workspace, 'tasks', 'T1', 'note.txt'), 'task-note-v1\n');
  mkdirSync(join(workspace, '.alpacawork', 'runs', 'R1'), { recursive: true });
  writeFileSync(join(workspace, '.alpacawork', 'runs', 'R1', 'output.txt'), 'run-output-v1\n');
  return workspace;
}

function offlineRuntime(overrides: Partial<SwitchRuntime> = {}): SwitchRuntime {
  return {
    probeServer: async () => null,
    quiesceServer: async () => {},
    stopOldServer: async () => {},
    startOldServer: async () => {},
    startNewServer: async () => {},
    stopNewServer: async () => {},
    updateServiceDefinition: async () => {},
    restoreServiceDefinition: async () => {},
    verifyNewServerReadiness: async () => {},
    ...overrides,
  };
}

test('migrate plan inspects 0.1.15 schema, legacy artifact/pr usage, prior-doc collisions, and rejects older 0.1.x DB', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-plan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);

  // Add legacy artifact/pr usage (field override, composite member, project schema, direct & nested task values) and collision.
  const db = new DatabaseSync(join(workspace, '.alpacawork', 'alpacawork.sqlite'));
  try {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO tasks (id, number, kind, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('proj-1', 100, 'project', 'Sample Project', 'active', 'todo', 0, 1, now, now);
    db.prepare(`INSERT INTO tasks (id, number, kind, parent_id, project_task_id, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('task-1', 101, 'task', 'proj-1', 'proj-1', 'Sample Task', 'active', 'doing', 0, 1, now, now);
    db.prepare(`INSERT INTO field_defs (id, definition, updated_at) VALUES (?, ?, ?)`)
      .run('artifact', JSON.stringify({
        id: 'artifact', title: 'Deliverables', type: 'text', many: false, maxChars: 2000, maxItems: null,
        hint: 'old artifact', members: [], required: true, direction: false,
      }), now);
    db.prepare(`INSERT INTO field_defs (id, definition, updated_at) VALUES (?, ?, ?)`)
      .run('bundle', JSON.stringify({
        id: 'bundle', title: 'Bundle', type: 'schema', many: false, maxChars: null, maxItems: null,
        hint: '', members: ['artifact'], required: false, direction: false,
      }), now);
    db.prepare(`INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)`)
      .run('proj-1', 0, 'pr');
    db.prepare(`INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)`)
      .run('task-1', 'artifact', JSON.stringify('tasks/T1/note.txt'));
    db.prepare(`INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)`)
      .run('task-1', 'bundle', JSON.stringify({ artifact: 'nested.png' }));
  } finally {
    db.close();
  }
  mkdirSync(join(workspace, 'tasks', 'T1', 'migration'), { recursive: true });
  writeFileSync(join(workspace, 'tasks', 'T1', 'migration', '0.1-deliverables.md'), 'existing\n');

  const plan = runMigratePlan({ workspace, env });
  assert.equal(plan.db.kind, '0.1.15');
  assert.equal(plan.priorDocCollisions.length, 1);
  assert.ok(plan.priorDocCollisions[0]!.endsWith(join('tasks', 'T1', 'migration', '0.1-deliverables.md')));
  assert.ok(plan.legacyFieldUsage.some(f => f.kind === 'field_def_override' && f.fields.includes('artifact')));
  assert.ok(plan.legacyFieldUsage.some(f => f.kind === 'composite_member' && f.fields.includes('artifact')));
  assert.ok(plan.legacyFieldUsage.some(f => f.kind === 'project_schema' && f.fields.includes('pr')));
  assert.ok(plan.legacyFieldUsage.some(f => f.kind === 'task_value' && f.fields.includes('artifact')));
  assert.ok(plan.legacyFieldUsage.some(f => f.kind === 'nested_task_value' && f.fields.includes('artifact')));
  assert.ok(plan.entries.root.moved.includes('tasks'));
  assert.ok(plan.entries.data.moved.includes('runs'));
  assert.ok(plan.entries.data.recreated.includes('alpacawork.sqlite'));
  assert.match(plan.entries.hostSqliteDecision, /host\.sqlite is moved by rename/);

  // Simulate an older 0.1.x DB and confirm plan/copy refuse it.
  const olderWs = await createSyntheticWorkspace(root, 'older-ws');
  const olderDb = new DatabaseSync(join(olderWs, '.alpacawork', 'alpacawork.sqlite'));
  try {
    olderDb.exec("DELETE FROM __drizzle_migrations WHERE name = '20261210000001_global_automations'; PRAGMA user_version = 15;");
  } finally {
    olderDb.close();
  }
  const olderPlan = runMigratePlan({ workspace: olderWs, env });
  assert.equal(olderPlan.db.kind, '0.1.older');
  assert.equal(olderPlan.ok, false);
  await assert.rejects(
    runMigrateCopy({ workspace: olderWs, env }),
    (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict,
  );
});

test('migrate switch and back are refused inside an alpacawork Run (ALPACAWORK_RUN or ALPACAWORK_RUN_TOKEN)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-runguard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const baseEnv = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);

  for (const runEnv of [
    { ...baseEnv, ALPACAWORK_RUN: 'R999' },
    { ...baseEnv, ALPACAWORK_RUN_TOKEN: 'secret-token' },
    { ...baseEnv, ALPACAWORK_RUN: 'R999', ALPACAWORK_RUN_TOKEN: 'secret-token' },
  ]) {
    await assert.rejects(
      runMigrateSwitch({ workspace, env: runEnv, yes: true, runtime: offlineRuntime() }),
      (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.forbidden,
    );
    await assert.rejects(
      runMigrateBack({ workspace, env: runEnv, runtime: offlineRuntime() }),
      (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.forbidden,
    );
  }

  // Non-disruptive commands (plan, copy, verify) are allowed even with Run markers present.
  const insideRunEnv = { ...baseEnv, ALPACAWORK_RUN: 'R999', ALPACAWORK_RUN_TOKEN: 'secret-token' };
  const plan = runMigratePlan({ workspace, env: insideRunEnv });
  assert.equal(plan.db.kind, '0.1.15');
  const copied = await runMigrateCopy({ workspace, env: insideRunEnv });
  assert.equal(copied.ok, true);
  const verified = await runMigrateVerify({ workspace, env: insideRunEnv });
  assert.equal(verified.ok, true);
});

test('migrate switch interruption supports both --resume and --rollback cleanly', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-interrupt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);

  // Case A: Interrupted after `stopped` -> `--resume` completes into verification mode.
  const wsResume = await createSyntheticWorkspace(root, 'ws-resume');
  await runMigrateCopy({ workspace: wsResume, env });
  await assert.rejects(
    runMigrateSwitch({
      workspace: wsResume,
      env,
      yes: true,
      skipAutoRollback: true,
      runtime: offlineRuntime({
        afterPhase: phase => {
          if (phase === 'stopped') throw new Error('simulated crash after stopped');
        },
      }),
    }),
    /simulated crash after stopped/,
  );
  assert.equal(readMigrationJournal(wsResume)?.phase, 'stopped');

  // Re-running switch without --resume or --rollback is refused.
  await assert.rejects(
    runMigrateSwitch({ workspace: wsResume, env, yes: true, runtime: offlineRuntime() }),
    (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict,
  );

  // Resuming completes cleanly into verification mode.
  const resumed = await runMigrateSwitch({ workspace: wsResume, env, resume: true, runtime: offlineRuntime() });
  assert.equal(resumed.switched, true);
  assert.equal(isMigrationVerifying(wsResume), true);
  assert.equal(readMigrationJournal(wsResume)?.phase, 'verifying');
  assert.equal(readFileSync(join(wsResume, 'tasks', 'T1', 'note.txt'), 'utf8'), 'task-note-v1\n');
  assert.equal(readFileSync(join(wsResume, '.alpacawork', 'runs', 'R1', 'output.txt'), 'utf8'), 'run-output-v1\n');

  // Case B: Interrupted after `swapped` (files already moved) -> `--rollback` restores 0.1.x completely.
  const wsRollback = await createSyntheticWorkspace(root, 'ws-rollback');
  await runMigrateCopy({ workspace: wsRollback, env });
  await assert.rejects(
    runMigrateSwitch({
      workspace: wsRollback,
      env,
      yes: true,
      skipAutoRollback: true,
      runtime: offlineRuntime({
        afterPhase: phase => {
          if (phase === 'swapped') throw new Error('simulated crash after swapped');
        },
      }),
    }),
    /simulated crash after swapped/,
  );
  assert.equal(readMigrationJournal(wsRollback)?.phase, 'swapped');
  assert.equal(existsSync(oldWorkspacePath(wsRollback)), true);

  const rolled = await runMigrateSwitch({ workspace: wsRollback, env, rollback: true, runtime: offlineRuntime() });
  assert.equal('rolledBack' in rolled && rolled.rolledBack, true);
  assert.equal(isMigrationVerifying(wsRollback), false);
  assert.equal(existsSync(oldWorkspacePath(wsRollback)), false);
  assert.equal(existsSync(nextWorkspacePath(wsRollback)), true);
  assert.equal(readFileSync(join(wsRollback, 'tasks', 'T1', 'note.txt'), 'utf8'), 'task-note-v1\n');
  assert.equal(readFileSync(join(wsRollback, '.alpacawork', 'runs', 'R1', 'output.txt'), 'utf8'), 'run-output-v1\n');
});

test('migrate back is allowed only during verification mode, and remove-old is allowed only after open', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-lifecycle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);

  await runMigrateCopy({ workspace, env });
  const verify = await runMigrateVerify({ workspace, env });
  assert.equal(verify.ok, true);

  // Non-TTY switch without --confirm returns confirmation_required + digest.
  const preview = await runMigrateSwitch({
    workspace,
    env,
    runtime: offlineRuntime(),
    terminal: { input: { isTTY: false } as NodeJS.ReadStream, output: { isTTY: false } as NodeJS.WriteStream, discardPendingInput: () => {}, env },
  });
  assert.equal(preview.switched, false);
  assert.ok('reason' in preview && preview.reason === 'confirmation_required' && preview.confirm);

  // Confirm with digest switches into verification mode.
  const firstSwitch = await runMigrateSwitch({ workspace, env, confirm: preview.confirm, runtime: offlineRuntime() });
  assert.equal(firstSwitch.switched, true);
  assert.equal(isMigrationVerifying(workspace), true);

  // remove-old is refused before open.
  await assert.rejects(
    runMigrateRemoveOld({ workspace, env, yes: true }),
    (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict,
  );

  // back succeeds during verification mode and restores 0.1.x.
  const backResult = await runMigrateBack({ workspace, env, runtime: offlineRuntime() });
  assert.equal(backResult.reverted, true);
  assert.equal(isMigrationVerifying(workspace), false);
  assert.equal(existsSync(oldWorkspacePath(workspace)), false);

  // Switch again -> open -> back is now refused -> remove-old succeeds with --confirm.
  const secondSwitch = await runMigrateSwitch({ workspace, env, yes: true, runtime: offlineRuntime() });
  assert.equal(secondSwitch.switched, true);
  const opened = await runMigrateOpen({ workspace, env });
  assert.equal(opened.opened, true);
  assert.equal(isMigrationVerifying(workspace), false);

  await assert.rejects(
    runMigrateBack({ workspace, env, runtime: offlineRuntime() }),
    (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict,
  );

  const rmPreview = await runMigrateRemoveOld({
    workspace,
    env,
    terminal: { input: { isTTY: false } as NodeJS.ReadStream, output: { isTTY: false } as NodeJS.WriteStream, discardPendingInput: () => {}, env },
  });
  assert.equal(rmPreview.removed, false);
  assert.ok('reason' in rmPreview && rmPreview.reason === 'confirmation_required' && rmPreview.confirm);

  const removed = await runMigrateRemoveOld({ workspace, env, confirm: rmPreview.confirm });
  assert.equal(removed.removed, true);
  assert.equal(existsSync(oldWorkspacePath(workspace)), false);
  assert.equal(existsSync(migrationJournalPath(workspace)), false);
});

test('server in verification mode blocks writes and opens cleanly via POST /api/migration/open', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-server-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);

  await runMigrateCopy({ workspace, env });
  const switched = await runMigrateSwitch({ workspace, env, yes: true, runtime: offlineRuntime() });
  assert.equal(switched.switched, true);

  const server = await startServer(workspace, 0);
  try {
    // Readiness and index report verification mode & read-only.
    const readyRes = await fetch(new URL('/api/runtime/readiness', server.url));
    assert.equal(readyRes.status, 200);
    const ready = await readyRes.json() as { migrationVerify?: boolean; newRunLaunches?: string };
    assert.equal(ready.migrationVerify, true);
    assert.equal(ready.newRunLaunches, 'paused');

    const indexRes = await fetch(new URL('/api/workspace/live', server.url));
    assert.equal(indexRes.status, 200);
    const index = await indexRes.json() as { writable?: boolean; migrationVerify?: boolean };
    assert.equal(index.writable, false);
    assert.equal(index.migrationVerify, true);

    // Writes and hooks are refused with conflict reason migration_verifying.
    const writeBlocked = await fetch(new URL('/api/commands/task/new', server.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-alpacawork-op-id': randomUUID() },
      body: JSON.stringify({ kind: 'project', title: 'Should fail during verify' }),
    });
    assert.equal(writeBlocked.status, 409);
    const writeBody = await writeBlocked.json() as { error?: { reason?: { kind?: string } } };
    assert.equal(writeBody.error?.reason?.kind, 'migration_verifying');

    const hookBlocked = await fetch(new URL('/api/automations/A1/hook', server.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'ping' }),
    });
    assert.equal(hookBlocked.status, 409);

    // `migrate open` hits POST /api/migration/open on the live server and switches to writable mode.
    const opened = await runMigrateOpen({ workspace, env });
    assert.equal(opened.mode, 'live_server');
    assert.equal(isMigrationVerifying(workspace), false);

    const readyAfter = await (await fetch(new URL('/api/runtime/readiness', server.url))).json() as { migrationVerify?: boolean };
    assert.equal(readyAfter.migrationVerify, false);

    const indexAfter = await (await fetch(new URL('/api/workspace/live', server.url))).json() as { writable?: boolean; migrationVerify?: boolean };
    assert.equal(indexAfter.writable, true);
    assert.equal(indexAfter.migrationVerify, false);

    // Normal write now succeeds (passes verification-mode gate and creates a project).
    const writeAllowed = await fetch(new URL('/api/commands/task/new', server.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-alpacawork-op-id': randomUUID() },
      body: JSON.stringify({ kind: 'project', title: 'Created after open' }),
    });
    assert.equal(writeAllowed.status, 200, await writeAllowed.text());
  } finally {
    await server.close();
  }
});

test('backend deploy refuses 0.1.x -> 0.2.0 without modifying the workspace and directs to migrate', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-deploy-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);
  const releases = join(root, 'releases');
  mkdirSync(releases, { recursive: true });

  await assert.rejects(
    applyDeployArtifact(
      { cwd: root, env, explicit: workspace, releases },
      {
        facts: { name: 'alpacawork', version: '0.2.0', source: '0'.repeat(40), edition: 'production', targets: ['linux-x64-glibc'] },
        publish: async () => { throw new Error('publish must not be called'); },
      },
      () => {},
    ),
    (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict && /migrate/i.test(err.message),
  );
  // Workspace remained untouched.
  assert.equal(existsSync(nextWorkspacePath(workspace)), false);
  assert.equal(isMigrationVerifying(workspace), false);
});

test('plan/switch/back/open handle installation record, service definition, workspace_identity, blob reuse, and open-time prior docs', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-install-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);
  const releases = join(env.HOME!, '.local/share/alpacawork/releases');
  mkdirSync(releases, { recursive: true });
  const wsIdentity = readWorkspaceIdentity(workspace);

  // Seed an existing 0.1.x installation record with a distinct prior nodeExecutable and service settings.
  const store = new InstallationStore(installationPath(env));
  const priorInstallation: Installation = {
    version: installationVersion,
    home: env.HOME!,
    owner: platform.user.owner(),
    nodeExecutable: '/prior/bin/node',
    releases,
    workspace,
    workspaceIdentity: wsIdentity,
    service: {
      name: 'alpacawork.service',
      port: 14567,
      publicHost: null,
      environmentPath: '/usr/bin:/bin',
    },
  };
  await store.locked(async (_before, publish) => {
    publish(priorInstallation);
  });

  // 1. plan displays before/after installation record & service transition.
  const plan = runMigratePlan({ workspace, env });
  assert.equal(plan.installation.workspaceIdentity, wsIdentity);
  assert.equal(plan.installation.before?.nodeExecutable, '/prior/bin/node');
  assert.equal(plan.installation.after?.nodeExecutable, platform.paths.normalize(process.execPath));
  assert.equal(plan.installation.serviceBefore?.executable, '/prior/bin/node');
  assert.equal(plan.installation.serviceAfter?.executable, platform.paths.normalize(process.execPath));
  const formattedPlan = formatMigratePlan(plan);
  assert.match(formattedPlan, /Installation record and service transition:/);
  assert.match(formattedPlan, /\/prior\/bin\/node/);

  // 2. Transform hook stages a prior-value doc and writes a content-addressed blob on first copy only.
  const blobContent = Buffer.from('staged-deliverable-blob-v1\n');
  const blobDigest = createHash('sha256').update(blobContent).digest('hex');
  let copyTransformCalls = 0;
  const stagedTransform: MigrateDataTransform = {
    id: 'test-staged-transform',
    implemented: true,
    transform: ctx => {
      copyTransformCalls++;
      const blobsDir = join(ctx.targetWorkspace, '.alpacawork', 'blobs');
      mkdirSync(blobsDir, { recursive: true });
      const blobFile = join(blobsDir, blobDigest);
      if (copyTransformCalls === 1) {
        writeFileSync(blobFile, blobContent);
      } else {
        // On switch's rebuild (preserveBlobs: true), the existing blob must still be present by digest.
        assert.equal(existsSync(blobFile), true, 'switch rebuild must preserve existing blobs by digest');
      }
      writeFileSync(join(ctx.stagingPriorValuesDir, 'T1.md'), '# Prior 0.1 deliverables for T1\n');
      return {
        ...emptyTransformSummary(),
        priorValueFiles: ['T1'],
        runIdColumnsConverted: Object.fromEntries(RUN_ID_INTEGER_COLUMNS.map(c => [c, 0])),
      };
    },
  };

  await runMigrateCopy({ workspace, env, transform: stagedTransform });
  const verify = await runMigrateVerify({ workspace, env, transform: stagedTransform });
  assert.equal(verify.ok, true, verify.failures.join('; '));
  assert.ok(verify.checks.some(c => c.name === 'workspace_identity' && c.ok));

  // 3. switch updates installation record & service definition, preserves blobs & workspace_identity,
  //    and does NOT place tasks/T1/migration/0.1-deliverables.md yet.
  const serviceEvents: Array<{ kind: 'update' | 'restore'; next: ServiceDefinition; prev: ServiceDefinition | null }> = [];
  const runtime = offlineRuntime({
    updateServiceDefinition: async (next, prev) => { serviceEvents.push({ kind: 'update', next, prev }); },
    restoreServiceDefinition: async (prev, cur) => { serviceEvents.push({ kind: 'restore', next: prev, prev: cur }); },
  });

  const switched = await runMigrateSwitch({ workspace, env, yes: true, transform: stagedTransform, runtime });
  assert.equal(switched.switched, true);
  assert.equal(copyTransformCalls, 2, 'switch must re-run copy rebuild once from stopped DB');
  assert.equal(readWorkspaceIdentity(workspace), wsIdentity);
  assert.equal(store.read()?.nodeExecutable, platform.paths.normalize(process.execPath));
  assert.equal(serviceEvents.length, 1);
  assert.equal(serviceEvents[0]!.kind, 'update');
  assert.equal(serviceEvents[0]!.next.executable, platform.paths.normalize(process.execPath));
  assert.equal(existsSync(join(workspace, 'tasks', 'T1', 'migration', '0.1-deliverables.md')), false,
    'prior-value doc must NOT be placed during switch');

  // 4. back restores installation record & service definition to 0.1.x values and leaves tasks/ clean.
  const back = await runMigrateBack({ workspace, env, runtime });
  assert.equal(back.reverted, true);
  assert.equal(store.read()?.nodeExecutable, '/prior/bin/node');
  assert.equal(serviceEvents.length, 2);
  assert.equal(serviceEvents[1]!.kind, 'restore');
  assert.equal(serviceEvents[1]!.next.executable, '/prior/bin/node');
  assert.equal(existsSync(join(workspace, 'tasks', 'T1', 'migration', '0.1-deliverables.md')), false);

  // 5. Switch again -> open places tasks/T1/migration/0.1-deliverables.md and reports it.
  const switched2 = await runMigrateSwitch({ workspace, env, yes: true, transform: stagedTransform, runtime });
  assert.equal(switched2.switched, true);
  assert.equal(existsSync(join(workspace, 'tasks', 'T1', 'migration', '0.1-deliverables.md')), false);

  const opened = await runMigrateOpen({ workspace, env });
  assert.equal(opened.opened, true);
  assert.deepEqual(opened.placedPriorDocs, [join('tasks', 'T1', 'migration', '0.1-deliverables.md')]);
  assert.equal(readFileSync(join(workspace, 'tasks', 'T1', 'migration', '0.1-deliverables.md'), 'utf8'), '# Prior 0.1 deliverables for T1\n');
});
