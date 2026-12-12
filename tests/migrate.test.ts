import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { platform, PROBLEM_CODE, Problem, type ServiceDefinition } from '@alpacawork/core';
import { initialAgentsTemplate } from '@alpacawork/backend/test-dist/agents-settings.js';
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
  RUN_ID_INTEGER_COLUMNS,
  type MigrateDataTransform,
} from '@alpacawork/backend/test-dist/migration/types.js';
import { readWorkspaceIdentityRows } from '@alpacawork/backend/test-dist/migration/resolve.js';
import { v020DataTransform } from '@alpacawork/backend/test-dist/migration/transform-v020.js';

const CONTROL_0_1_15_FIXTURE_SQL = readFileSync(new URL('./fixtures/control-0.1.15.sql', import.meta.url), 'utf8');

function readRawWorkspaceIdentity(workspace: string): string {
  const rows = readWorkspaceIdentityRows(join(workspace, '.alpacawork', 'alpacawork.sqlite'));
  assert.equal(rows.length, 1);
  return rows[0]!.id;
}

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
  const metaDir = join(workspace, '.alpacawork');
  mkdirSync(metaDir, { recursive: true });
  writeFileSync(join(workspace, 'config.yaml'), initialAgentsTemplate([]));
  const db = new DatabaseSync(join(metaDir, 'alpacawork.sqlite'));
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec(CONTROL_0_1_15_FIXTURE_SQL);
    db.prepare('INSERT INTO workspace_identity (singleton, id) VALUES (1, ?)').run(randomUUID());
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  } finally {
    db.close();
  }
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
  const switched = await runMigrateSwitch({
    workspace,
    env,
    yes: true,
    runtime: offlineRuntime(),
  });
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
      body: JSON.stringify({ kind: 'project', parent: 'none', color: '#39659b', title: 'Should fail during verify' }),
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
      body: JSON.stringify({ kind: 'project', parent: 'none', color: '#39659b', title: 'Created after open' }),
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
  const wsIdentity = readRawWorkspaceIdentity(workspace);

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
  // Seed an existing 0.1.x installation record directly on disk (as 0.1.x wrote it).
  const recordFile = installationPath(env);
  mkdirSync(dirname(recordFile), { recursive: true, mode: 0o700 });
  writeFileSync(recordFile, JSON.stringify(priorInstallation) + '\n', { mode: 0o600 });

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
      const summary = v020DataTransform.transform(ctx);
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
        ...summary,
        priorValueFiles: [...summary.priorValueFiles, 'T1'],
      };
    },
    verify: v020DataTransform.verify,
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

test('v020DataTransform converts 0.1.15 DB, deliverables, blobs, 7 integer Run IDs, dropped->excluded, and prior docs', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-v020-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);
  const wsIdentity = readRawWorkspaceIdentity(workspace);

  const dbPath = join(workspace, '.alpacawork', 'alpacawork.sqlite');
  const now = '2026-12-10T09:00:00.000Z';
  const priorAt = '2026-12-05T12:34:56.000Z';
  const taskExt = 'T101';

  // Seed files inside tasks/T101/.
  const taskDir = join(workspace, 'tasks', taskExt);
  mkdirSync(join(taskDir, 'work'), { recursive: true });
  const reportBytes = Buffer.from('# Spec Report\nHello v0.2.0\n');
  const reportDigest = createHash('sha256').update(reportBytes).digest('hex');
  writeFileSync(join(taskDir, 'work', 'report.md'), reportBytes);

  // Seed a rich 0.1.15 database exercising every transformation rule.
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare('INSERT INTO tasks (id, number, kind, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('proj-1', 100, 'project', 'Demo Project', 'active', 'todo', 0, 1, now, now);
    db.prepare('INSERT INTO tasks (id, number, kind, parent_id, project_task_id, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('task-1', 101, 'task', 'proj-1', 'proj-1', 'Deliverable Task', 'active', 'doing', 0, 1, now, now);
    db.prepare('INSERT INTO agents (id, created_at) VALUES (?, ?)').run('agent-1', now);
    db.prepare('INSERT INTO placements (id, task_id, agent_id, profile_key, responsible, revision, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('pl-1', taskExt, 'agent-1', 'claude/sonnet', 1, 1, now);
    db.prepare('INSERT INTO wait_cycles (id, task_id, opened_at) VALUES (?, ?, ?)').run('wc-1', taskExt, now);

    // Initial instruction request (req-0) -> Run R1 -> review_send_back request (req-1) referencing R1.
    const humanAuthor = JSON.stringify({ kind: 'human' });
    const placementAuthor = JSON.stringify({ kind: 'placement', placementId: 'pl-1' });
    db.prepare(`
      INSERT INTO requests (id, task_id, placement_id, placement_revision, task_hash, mode, body, purpose, author, submitted_at, delivery_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('req-0', taskExt, 'pl-1', 1, 'hash-0', 'new', 'initial work', 'instruction', humanAuthor, now, 'recorded_unconfirmed');

    // Run R1 (referenced by all 7 Run ID columns).
    const runRecord = JSON.stringify({
      id: 'R1',
      task: taskExt,
      placementId: 'pl-1',
      requestId: 'req-0',
      role: 'responsible',
      state: 'succeeded',
      started_at: now,
      ended_at: now,
      attempt: 0,
    });
    db.prepare('INSERT INTO runs (id, record, prompt, result, result_state) VALUES (?, ?, ?, ?, ?)')
      .run(1, runRecord, 'prompt', 'done', 'present');

    // Request req-1 with head_run_id = 'R1', about_run_id = 'R1', and wait_cycle_id = 'wc-1'.
    db.prepare(`
      INSERT INTO requests (id, task_id, placement_id, placement_revision, task_hash, wait_cycle_id, head_run_id, about_run_id, mode, body, purpose, author, submitted_at, delivery_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('req-1', taskExt, 'pl-1', 1, 'hash-1', 'wc-1', 'R1', 'R1', 'continue', 'fix it', 'review_send_back', placementAuthor, now, 'recorded_unconfirmed');

    // Return with boundary_run_id = 'R1'.
    db.prepare('INSERT INTO returns (id, request_id, to_task_id, outcome, boundary_run_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('ret-1', 'req-1', taskExt, 'succeeded', 'R1', now);

    // Result decision with actor_run_id = 'R1' and subject_run_id = 'R1'.
    db.prepare(`
      INSERT INTO result_decisions (id, task_id, source_id, at, origin, actor_kind, actor_task_id, actor_placement_id, actor_run_id, subject_request_id, subject_run_id, code, aspects)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('dec-1', taskExt, 'src-1', now, 'review', 'agent', taskExt, 'pl-1', 'R1', 'req-1', 'R1', 'adopted', '[]');

    // Check catalog event with run_id = 'R1'.
    db.prepare(`
      INSERT INTO check_catalog_events (seq, project_task_id, entry, kind, definition, at, actor, source_task_id, run_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(1, 'proj-1', 'cat-1', 'added', JSON.stringify({ text: 'Verify build' }), now, JSON.stringify({ kind: 'agent' }), 'task-1', 'R1');

    // Checklist events: added + dropped (must become excluded) + ok, all with run_id = 'R1'.
    db.prepare('INSERT INTO checklist_events (seq, task_id, item, kind, at, run_id, because, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(1, 'task-1', 1, 'added', now, 'R1', null, JSON.stringify({ text: 'Check 1' }));
    db.prepare('INSERT INTO checklist_events (seq, task_id, item, kind, at, run_id, because, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(2, 'task-1', 1, 'dropped', now, 'R1', 'No longer needed', JSON.stringify({}));
    db.prepare('INSERT INTO checklist_events (seq, task_id, item, kind, at, run_id, because, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(3, 'task-1', 2, 'added', now, 'R1', null, JSON.stringify({ text: 'Check 2' }));
    db.prepare('INSERT INTO checklist_events (seq, task_id, item, kind, at, run_id, because, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(4, 'task-1', 2, 'ok', now, 'R1', 'Verified', JSON.stringify({}));

    // Derived table row and retired 0.1.x migration evidence rows that must NOT be migrated.
    // Insert evidence before sealing with control_migration_sources (0.1.15 trigger enforces sealed snapshots).
    db.prepare('INSERT INTO analysis_run_skills (run_id, parser_version, state, names, observed_at) VALUES (?, ?, ?, ?, ?)')
      .run(1, 1, 'complete', JSON.stringify(['dontspaghettimycode']), 123456);
    db.prepare('INSERT INTO control_migration_evidence (source_id, table_name, source_rowid, cells) VALUES (?, ?, ?, ?)')
      .run('legacy-src-1', 'tasks', '1', JSON.stringify({ id: 'task-1' }));
    db.prepare('INSERT INTO control_migration_sources (id, metadata, evidence_digest) VALUES (?, ?, ?)')
      .run('legacy-src-1', JSON.stringify({ migratedAt: now }), '0'.repeat(64));

    // Legacy field_defs and project_fields.
    db.prepare('INSERT INTO field_defs (id, definition, updated_at) VALUES (?, ?, ?)')
      .run('artifact', JSON.stringify({
        id: 'artifact', title: 'Deliverables', type: 'text', many: true, maxChars: 100, maxItems: 8,
        hint: '', members: [], required: true, direction: false,
      }), now);
    db.prepare('INSERT INTO field_defs (id, definition, updated_at) VALUES (?, ?, ?)')
      .run('bundle_mixed', JSON.stringify({
        id: 'bundle_mixed', title: 'Mixed', type: 'schema', many: false, maxChars: null, maxItems: null,
        hint: '', members: ['goal', 'artifact'], required: false, direction: false,
      }), now);
    db.prepare('INSERT INTO field_defs (id, definition, updated_at) VALUES (?, ?, ?)')
      .run('bundle_only_legacy', JSON.stringify({
        id: 'bundle_only_legacy', title: 'Legacy Only', type: 'schema', many: false, maxChars: null, maxItems: null,
        hint: '', members: ['artifact'], required: false, direction: false,
      }), now);
    db.prepare('INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)').run('proj-1', 0, 'goal');
    db.prepare('INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)').run('proj-1', 1, 'artifact');
    db.prepare('INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)').run('proj-1', 2, 'pr');
    db.prepare('INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)').run('proj-1', 3, 'bundle_only_legacy');
    db.prepare('INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)').run('proj-1', 4, 'conclusion');

    // Current task_values including artifact, pr, and normal field.
    db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
      .run('task-1', 'goal', JSON.stringify('Ship v0.2.0'));
    db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
      .run('task-1', 'artifact', JSON.stringify([
        '[Report](work/report.md) — final spec',
        '[Review PR](https://github.com/Acme/App/pull/42)',
        '[Fix commit](https://github.com/Acme/App/commit/0123456789abcdef0123456789abcdef01234567)',
        '[Docs](https://example.com/docs/v2)',
        '[Folder](work)',
        '[Outside](/etc/hosts)',
        '[Escape](../other.txt)',
        'Plain text deliverable without link',
        '[Missing](work/missing.png)',
      ]));
    db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
      .run('task-1', 'pr', JSON.stringify([
        'https://github.com/acme/app/pull/42',
        'https://github.com/acme/app/pull/99',
      ]));

    // Historical task_value_versions for artifact, pr, and goal.
    db.prepare('INSERT INTO task_value_versions (id, task_id, field_id, replaced_at, value) VALUES (?, ?, ?, ?, ?)')
      .run(1, 'task-1', 'artifact', priorAt, JSON.stringify(['[Old Draft](work/old.md)']));
    db.prepare('INSERT INTO task_value_versions (id, task_id, field_id, replaced_at, value) VALUES (?, ?, ?, ?, ?)')
      .run(2, 'task-1', 'pr', priorAt, JSON.stringify(['https://github.com/acme/app/pull/10']));
    db.prepare('INSERT INTO task_value_versions (id, task_id, field_id, replaced_at, value) VALUES (?, ?, ?, ?, ?)')
      .run(3, 'task-1', 'goal', priorAt, JSON.stringify('Initial goal'));
    db.exec('PRAGMA foreign_keys = ON');
  } finally {
    db.close();
  }

  // 1. Copy & Verify using the default v020DataTransform.
  const copy = await runMigrateCopy({ workspace, env });
  assert.equal(copy.manifest.transformId, v020DataTransform.id);
  assert.equal(copy.manifest.transformImplemented, true);

  const summary = copy.manifest.transformSummary;
  // 9 artifact lines + 1 non-duplicate PR line (#99) = 10 deliverables (PR #42 deduplicated).
  assert.equal(summary.deliverablesCreated, 10);
  assert.equal(summary.versionsCreated, 10);
  // 4 convertible artifact parts (file, pr #42, commit, url) + 1 PR part (#99) = 5 parts.
  assert.equal(summary.partsCreated, 5);
  assert.equal(summary.checklistEventsUpdated, 1);
  assert.equal(summary.missingSourceFiles.length, 1);
  assert.equal(summary.missingSourceFiles[0]!.path, 'work/missing.png');
  assert.equal(summary.unconvertedRows.length, 4);
  assert.equal(summary.failedCopies.length, 0);
  assert.deepEqual(summary.priorValueFiles, [taskExt]);
  for (const col of RUN_ID_INTEGER_COLUMNS) {
    assert.ok((summary.runIdColumnsConverted[col] ?? 0) >= 1, `expected conversion count >= 1 for ${col}`);
  }

  const verify = await runMigrateVerify({ workspace, env });
  assert.equal(verify.ok, true, verify.failures.join('; '));
  const reportText = readFileSync(verify.reportPath, 'utf8');
  assert.match(reportText, /### Deliverable Mappings \(Traceability\)/);
  assert.match(reportText, /deduplicated_pr/);
  assert.match(reportText, /work\/report\.md/);
  assert.match(reportText, /tasks\/T101\/migration\/0\.1-deliverables\.md/);

  // Inspect transformed staged DB directly.
  const nextDbPath = join(nextWorkspacePath(workspace), '.alpacawork', 'alpacawork.sqlite');
  const nextDb = new DatabaseSync(nextDbPath, { readOnly: true });
  try {
    // 8 deliverable tables exist & contents match.
    const deliverables = nextDb.prepare('SELECT id, name, note FROM deliverables ORDER BY id').all() as Array<{ id: number; name: string; note: string }>;
    assert.equal(deliverables.length, 10);
    assert.ok(deliverables.some(d => d.name === 'Report' && d.note.includes('last updated 2026-12-05')));
    assert.ok(deliverables.some(d => d.name === 'PR #99' && d.note.includes('last updated 2026-12-05')));
    assert.ok(!deliverables.some(d => d.name === 'PR #42'), 'duplicate PR #42 must not create a second deliverable');

    // Every imported version has source='import', run_id IS NULL, change IS NULL.
    const badVersions = Number(nextDb.prepare("SELECT count(*) AS n FROM deliverable_versions WHERE source <> 'import' OR run_id IS NOT NULL OR change IS NOT NULL").get()!.n);
    assert.equal(badVersions, 0);

    // Parts & blobs match exact kinds and content.
    const parts = nextDb.prepare('SELECT kind, blob, path, ref, repo FROM deliverable_parts ORDER BY id').all() as Array<{
      kind: string; blob: string | null; path: string | null; ref: string | null; repo: string | null;
    }>;
    assert.deepEqual(parts.map(p => p.kind), ['file', 'pr', 'commit', 'url', 'pr']);
    assert.equal(parts[0]!.blob, reportDigest);
    assert.equal(parts[0]!.path, 'work/report.md');
    assert.equal(parts[1]!.ref, 'https://github.com/acme/app/pull/42');
    assert.equal(parts[2]!.ref, '0123456789abcdef0123456789abcdef01234567');
    assert.equal(parts[2]!.repo, 'https://github.com/acme/app');
    assert.equal(parts[3]!.ref, 'https://example.com/docs/v2');
    assert.equal(parts[4]!.ref, 'https://github.com/acme/app/pull/99');

    // Blob file exists at .alpacawork/blobs/<prefix2>/<digest>.
    const blobFile = join(nextWorkspacePath(workspace), '.alpacawork', 'blobs', reportDigest.slice(0, 2), reportDigest);
    assert.equal(existsSync(blobFile), true);
    assert.deepEqual(readFileSync(blobFile), reportBytes);

    // All 7 Run ID columns are integers (1) with zero strings.
    assert.equal(nextDb.prepare("SELECT typeof(head_run_id) AS t, head_run_id AS v FROM requests WHERE id='req-1'").get()!.v, 1);
    assert.equal(nextDb.prepare("SELECT typeof(about_run_id) AS t, about_run_id AS v FROM requests WHERE id='req-1'").get()!.v, 1);
    assert.equal(nextDb.prepare("SELECT typeof(boundary_run_id) AS t, boundary_run_id AS v FROM returns WHERE id='ret-1'").get()!.v, 1);
    assert.equal(nextDb.prepare("SELECT typeof(actor_run_id) AS t, actor_run_id AS v FROM result_decisions WHERE id='dec-1'").get()!.v, 1);
    assert.equal(nextDb.prepare("SELECT typeof(subject_run_id) AS t, subject_run_id AS v FROM result_decisions WHERE id='dec-1'").get()!.v, 1);
    assert.equal(nextDb.prepare('SELECT typeof(run_id) AS t, run_id AS v FROM check_catalog_events WHERE seq=1').get()!.v, 1);
    assert.equal(nextDb.prepare('SELECT typeof(run_id) AS t, run_id AS v FROM checklist_events WHERE seq=2').get()!.v, 1);

    // checklist_events kind='dropped' became 'excluded'.
    assert.equal(nextDb.prepare('SELECT kind FROM checklist_events WHERE seq=2').get()!.kind, 'excluded');

    // Legacy fields stripped and project_fields positions compacted.
    assert.equal(Number(nextDb.prepare("SELECT count(*) AS n FROM field_defs WHERE id IN ('artifact', 'pr', 'bundle_only_legacy')").get()!.n), 0);
    const mixedDef = JSON.parse(String(nextDb.prepare("SELECT definition FROM field_defs WHERE id='bundle_mixed'").get()!.definition)) as { members: string[] };
    assert.deepEqual(mixedDef.members, ['goal']);
    const projFields = nextDb.prepare("SELECT position, field_id FROM project_fields WHERE project_task_id='proj-1' ORDER BY position").all();
    assert.deepEqual(projFields.map(r => [Number(r.position), String(r.field_id)]), [[0, 'goal'], [1, 'conclusion']]);
    assert.equal(Number(nextDb.prepare("SELECT count(*) AS n FROM task_values WHERE field_id IN ('artifact', 'pr')").get()!.n), 0);
    assert.equal(Number(nextDb.prepare("SELECT count(*) AS n FROM task_value_versions WHERE field_id IN ('artifact', 'pr')").get()!.n), 0);
    assert.equal(Number(nextDb.prepare("SELECT count(*) AS n FROM task_value_versions WHERE field_id = 'goal'").get()!.n), 1);

    // Derived table omitted, retired 0.1.x migration evidence tables dropped, user_version=17, and workspace_identity preserved.
    assert.equal(Number(nextDb.prepare('SELECT count(*) AS n FROM analysis_run_skills').get()!.n), 0);
    assert.equal(
      Number(nextDb.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('control_migration_sources','control_migration_evidence')").get()!.n),
      0,
    );
    assert.equal(Number(nextDb.prepare('PRAGMA user_version').get()!.user_version), 17);
    assert.equal(String(nextDb.prepare('SELECT id FROM workspace_identity WHERE singleton=1').get()!.id), wsIdentity);
  } finally {
    nextDb.close();
  }

  // Record blob mtime before switch to confirm preserveBlobs reuses the blob without rewriting.
  const stagedBlobPath = join(nextWorkspacePath(workspace), '.alpacawork', 'blobs', reportDigest.slice(0, 2), reportDigest);
  const mtimeBefore = statSync(stagedBlobPath).mtimeMs;

  // 2. Full lifecycle: switch -> verify no prior doc yet -> back -> switch -> open -> prior doc placed -> remove-old.
  const sw1 = await runMigrateSwitch({ workspace, env, yes: true, runtime: offlineRuntime() });
  assert.equal(sw1.switched, true);
  assert.equal(statSync(join(workspace, '.alpacawork', 'blobs', reportDigest.slice(0, 2), reportDigest)).mtimeMs, mtimeBefore);
  assert.equal(existsSync(join(workspace, 'tasks', taskExt, 'migration', '0.1-deliverables.md')), false);

  const back = await runMigrateBack({ workspace, env, runtime: offlineRuntime() });
  assert.equal(back.reverted, true);
  assert.equal(existsSync(join(workspace, 'tasks', taskExt, 'migration', '0.1-deliverables.md')), false);

  const sw2 = await runMigrateSwitch({ workspace, env, yes: true, runtime: offlineRuntime() });
  assert.equal(sw2.switched, true);

  const opened = await runMigrateOpen({ workspace, env });
  assert.equal(opened.opened, true);
  assert.deepEqual(opened.placedPriorDocs, [join('tasks', taskExt, 'migration', '0.1-deliverables.md')]);
  const priorDoc = readFileSync(join(workspace, 'tasks', taskExt, 'migration', '0.1-deliverables.md'), 'utf8');
  assert.match(priorDoc, /Prior 0\.1 deliverable field values for T101/);
  assert.match(priorDoc, /Old Draft/);
  assert.match(priorDoc, /github\.com\/acme\/app\/pull\/10/);

  const removed = await runMigrateRemoveOld({ workspace, env, yes: true });
  assert.equal(removed.removed, true);
  assert.equal(readWorkspaceIdentity(workspace), wsIdentity);
  const finalIdentityRows = readWorkspaceIdentityRows(join(workspace, '.alpacawork', 'alpacawork.sqlite'));
  assert.equal(finalIdentityRows.length, 1);
  assert.equal(finalIdentityRows[0]!.id, wsIdentity);
});

test('v020DataTransform fails verify on unreadable existing file and rejects dangling Run IDs', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-errors-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);

  // Case A: Existing file that fails to read -> failedCopies -> verify fails & switch is blocked.
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    const ws = await createSyntheticWorkspace(root, 'ws-unreadable');
    const now = '2026-12-10T09:00:00.000Z';
    const secretFile = join(ws, 'tasks', 'T102', 'secret.txt');
    mkdirSync(join(ws, 'tasks', 'T102'), { recursive: true });
    writeFileSync(secretFile, 'top-secret\n');
    chmodSync(secretFile, 0o000);
    t.after(() => { try { chmodSync(secretFile, 0o644); } catch { /* ignore */ } });

    const db = new DatabaseSync(join(ws, '.alpacawork', 'alpacawork.sqlite'));
    try {
      db.prepare('INSERT INTO tasks (id, number, kind, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('p1', 100, 'project', 'P', 'active', 'todo', 0, 1, now, now);
      db.prepare('INSERT INTO tasks (id, number, kind, parent_id, project_task_id, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('t1', 102, 'task', 'p1', 'p1', 'T', 'active', 'doing', 0, 1, now, now);
      db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
        .run('t1', 'artifact', JSON.stringify(['[Secret](secret.txt)']));
    } finally {
      db.close();
    }

    const copied = await runMigrateCopy({ workspace: ws, env });
    assert.equal(copied.manifest.transformSummary.failedCopies.length, 1);

    const verified = await runMigrateVerify({ workspace: ws, env });
    assert.equal(verified.ok, false);
    assert.ok(verified.failures.some(f => f.includes('Failed copy')));

    await assert.rejects(
      runMigrateSwitch({ workspace: ws, env, yes: true, runtime: offlineRuntime() }),
      (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict,
    );
  }

  // Case B: Dangling Run ID ('R999') in checklist_events is rejected explicitly.
  const wsBadRun = await createSyntheticWorkspace(root, 'ws-bad-run');
  const now = '2026-12-10T09:00:00.000Z';
  const db = new DatabaseSync(join(wsBadRun, '.alpacawork', 'alpacawork.sqlite'));
  try {
    db.prepare('INSERT INTO tasks (id, number, kind, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('p1', 100, 'project', 'P', 'active', 'todo', 0, 1, now, now);
    db.prepare('INSERT INTO tasks (id, number, kind, parent_id, project_task_id, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('t1', 103, 'task', 'p1', 'p1', 'T', 'active', 'doing', 0, 1, now, now);
    db.prepare('INSERT INTO checklist_events (seq, task_id, item, kind, at, run_id, because, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(1, 't1', 1, 'added', now, 'R999', null, JSON.stringify({ text: 'Dangling' }));
  } finally {
    db.close();
  }

  await assert.rejects(
    runMigrateCopy({ workspace: wsBadRun, env }),
    (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict && /R999/.test(err.message),
  );
});
