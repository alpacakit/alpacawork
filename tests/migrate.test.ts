import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { platform, PROBLEM_CODE, Problem, type ServiceDefinition } from '@alpacawork/core';
import { installationPath } from '@alpacawork/core/installation-path';
import {
  controlSchemaDifference, controlSchemaFingerprint, databaseMigrationHistory, packagedMigrations,
  shippedControlSchemaFingerprint, validateControlMigrations,
} from '@alpacawork/db';
import { RESTORE_HEADER } from '@alpacawork/contract/recovery';
import { initialAgentsTemplate } from '@alpacawork/backend/test-dist/agents-settings.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { restoreId, workspaceJournal } from '@alpacawork/backend/test-dist/release/journal.js';
import { readManagedSwitch } from '@alpacawork/backend/test-dist/release/update-record.js';
import { linkTarget, point } from '@alpacawork/backend/test-dist/release/layout.js';
import { applyDeployArtifact } from '@alpacawork/backend/test-dist/installation/deploy.js';
import { InstallationStore, installationVersion, workspaceIdentity as readWorkspaceIdentity, type Installation } from '@alpacawork/backend/test-dist/installation/store.js';
import { formatMigratePlan, runMigratePlan } from '@alpacawork/backend/test-dist/migration/plan.js';
import { runMigrateCopy } from '@alpacawork/backend/test-dist/migration/copy.js';
import { runMigrateVerify } from '@alpacawork/backend/test-dist/migration/verify.js';
import { defaultSwitchRuntime, runMigrateSwitch, type MigrateSwitchResult, type SwitchRuntime } from '@alpacawork/backend/test-dist/migration/switch.js';
import { runMigrateOpen } from '@alpacawork/backend/test-dist/migration/open.js';
import { runMigrateBack } from '@alpacawork/backend/test-dist/migration/back.js';
import { runMigrateRemoveOld, type MigrateRemoveOldResult } from '@alpacawork/backend/test-dist/migration/remove-old.js';
import {
  isMigrationVerifying,
  migrationJournalPath,
  nextWorkspacePath,
  oldWorkspacePath,
  readMigrationJournal,
  writeMigrationJournal,
} from '@alpacawork/backend/test-dist/migration/state.js';
import {
  RUN_ID_INTEGER_COLUMNS,
  type MigrateDataTransform,
} from '@alpacawork/backend/test-dist/migration/types.js';
import { readWorkspaceIdentityRows } from '@alpacawork/backend/test-dist/migration/resolve.js';
import { v020DataTransform } from '@alpacawork/backend/test-dist/migration/transform-v020.js';
import { automaticLimits, resolveScopedSettings } from '@alpacawork/backend/test-dist/control/scoped-settings.js';

const CONTROL_0_1_15_FIXTURE_SQL = readFileSync(new URL('./fixtures/control-0.1.15.sql', import.meta.url), 'utf8');

/** The receipt of opening the migrated workspace, as its control database keeps it. */
function openReceipt(workspace: string) {
  const db = new DatabaseSync(join(workspace, '.alpacawork', 'alpacawork.sqlite'), { readOnly: true });
  try { return db.prepare("SELECT 1 FROM cli_operations WHERE operation = 'migration/open'").get(); }
  finally { db.close(); }
}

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

function nonTtyTerminal(env: NodeJS.ProcessEnv) {
  return {
    input: { isTTY: false } as NodeJS.ReadStream,
    output: { isTTY: false } as NodeJS.WriteStream,
    discardPendingInput: () => {},
    env,
  };
}

async function switchWithConfirm(
  options: Parameters<typeof runMigrateSwitch>[0],
): Promise<MigrateSwitchResult> {
  const env = options?.env ?? process.env;
  const terminal = options?.terminal ?? nonTtyTerminal(env);
  const preview = await runMigrateSwitch({ ...options, confirm: undefined, terminal });
  if (preview.switched || !('reason' in preview) || preview.reason !== 'confirmation_required' || !preview.confirm) {
    return preview;
  }
  return runMigrateSwitch({ ...options, confirm: preview.confirm, terminal });
}

async function removeOldWithConfirm(
  options: Parameters<typeof runMigrateRemoveOld>[0],
): Promise<MigrateRemoveOldResult> {
  const env = options?.env ?? process.env;
  const terminal = options?.terminal ?? nonTtyTerminal(env);
  const preview = await runMigrateRemoveOld({ ...options, confirm: undefined, terminal });
  if (preview.removed || preview.reason !== 'confirmation_required' || !preview.confirm) {
    return preview;
  }
  return runMigrateRemoveOld({ ...options, confirm: preview.confirm, terminal });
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

  // Release records (journal, update state, setup, target placement) block migration.
  const releases = join(root, 'releases');
  mkdirSync(releases, { recursive: true });
  const recordFile = installationPath(env);
  mkdirSync(dirname(recordFile), { recursive: true, mode: 0o700 });
  writeFileSync(recordFile, JSON.stringify({
    version: installationVersion,
    home: env.HOME!,
    owner: platform.user.owner(),
    nodeExecutable: process.execPath,
    releases,
    workspace,
    workspaceIdentity: readRawWorkspaceIdentity(workspace),
    service: null,
  }) + '\n', { mode: 0o600 });
  const releaseJournalFile = join(releases, 'switch.json');
  const releaseJournal = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    version: 4,
    opId: 'legacy-release-switch',
    workspace,
    old: null,
    target: join(releases, '0.1.15-cur'),
    previous: null,
    skillsWriteStarted: true,
    phase: 'committed',
    schema: 16,
    control: { version: 16, history: [] },
    ...overrides,
  }) + '\n';
  writeFileSync(releaseJournalFile, releaseJournal({ phase: 'old_stopped' }));
  const blockedPlan = runMigratePlan({ workspace, env });
  assert.ok(blockedPlan.blockers.some(blocker => blocker.includes(releaseJournalFile)));
  assert.ok(blockedPlan.blockers.some(blocker => blocker.includes('outside the releases directory')));

  writeFileSync(releaseJournalFile, releaseJournal({ workspace: '/synthetic/other' }));
  assert.ok(runMigratePlan({ workspace, env }).blockers.some(blocker => blocker.includes('not a finished journal for this workspace')));

  writeFileSync(releaseJournalFile, releaseJournal({ version: 5 }));
  assert.ok(runMigratePlan({ workspace, env }).blockers.some(blocker => blocker.includes('has version 5')));

  writeFileSync(join(workspace, '.alpacawork', 'release-location.json'), JSON.stringify({ releases }) + '\n');
  rmSync(releaseJournalFile);
  assert.ok(runMigratePlan({ workspace, env }).blockers.some(blocker => blocker.includes('no release switch journal')));

  writeFileSync(releaseJournalFile, releaseJournal());

  writeFileSync(join(releases, 'setup-skills.json'), JSON.stringify({
    version: 2, workspace, root: '/tmp',
    request: { version: 2, operationId: randomUUID(), release: '/tmp/release', intent: { place: ['alpacawork'], remove: [] } },
  }));
  assert.ok(runMigratePlan({ workspace, env }).blockers.some(blocker => blocker.includes('saved setup record')));
  rmSync(join(releases, 'setup-skills.json'), { force: true });

  mkdirSync(join(releases, '.updates'), { recursive: true });
  writeFileSync(join(releases, '.updates', 'state.json'), JSON.stringify({ version: 3, offer: null, operation: null, lastResult: {} }));
  assert.ok(runMigratePlan({ workspace, env }).blockers.some(blocker => blocker.includes('rejected by the update reader')));
  rmSync(join(releases, '.updates'), { recursive: true, force: true });

  const detachedFile = join(releases, 'switch-0.1.x.json');
  writeFileSync(detachedFile, 'stray\n');
  assert.ok(runMigratePlan({ workspace, env }).blockers.some(blocker => blocker.includes('Unexpected detached release switch journal')));
  rmSync(detachedFile, { force: true });

  const otherReleases = join(root, 'other-releases');
  mkdirSync(otherReleases, { recursive: true });
  writeFileSync(join(workspace, '.alpacawork', 'release-location.json'), JSON.stringify({ releases: otherReleases }) + '\n');
  assert.ok(runMigratePlan({ workspace, env }).blockers.some(blocker => blocker.includes('not the installation releases directory')));

  const insideReleases = join(workspace, 'releases-inside');
  mkdirSync(insideReleases, { recursive: true });
  writeFileSync(recordFile, JSON.stringify({
    version: installationVersion,
    home: env.HOME!,
    owner: platform.user.owner(),
    nodeExecutable: process.execPath,
    releases: insideReleases,
    workspace,
    workspaceIdentity: readRawWorkspaceIdentity(workspace),
    service: null,
  }) + '\n', { mode: 0o600 });
  writeFileSync(join(workspace, '.alpacawork', 'release-location.json'), JSON.stringify({ releases: insideReleases }) + '\n');
  assert.ok(runMigratePlan({ workspace, env }).blockers.some(blocker => blocker.includes('inside the workspace')));
});

test('migrate switch, open, and back are refused inside an alpacawork Run (ALPACAWORK_RUN or ALPACAWORK_RUN_TOKEN)', async t => {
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
      runMigrateOpen({ workspace, env: runEnv }),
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
    switchWithConfirm({
      workspace: wsResume,
      env,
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
    switchWithConfirm({ workspace: wsResume, env, runtime: offlineRuntime() }),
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
    switchWithConfirm({
      workspace: wsRollback,
      env,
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

test('rollback after mid-swap crash before journal write preserves moved entries and copy refuses deleting them', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-crash-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);

  await runMigrateCopy({ workspace, env });

  // Simulate crashing right after tasks/ was renamed into nextWorkspace, before journal.movedRootEntries was persisted.
  const nextWs = nextWorkspacePath(workspace);
  renameSync(join(workspace, 'tasks'), join(nextWs, 'tasks'));

  // Re-running copy must refuse deleting nextWorkspace because moved entries (`tasks`) are inside it.
  await assert.rejects(
    runMigrateCopy({ workspace, env }),
    (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict && /tasks/.test(err.message),
  );
  assert.equal(readFileSync(join(nextWs, 'tasks', 'T1', 'note.txt'), 'utf8'), 'task-note-v1\n');

  // Move tasks/ back to simulate a fresh switch that crashes mid-swap after renaming tasks/ but before recording it.
  renameSync(join(nextWs, 'tasks'), join(workspace, 'tasks'));
  await assert.rejects(
    switchWithConfirm({
      workspace,
      env,
      skipAutoRollback: true,
      runtime: offlineRuntime({
        afterPhase: phase => {
          if (phase === 'stopped') throw new Error('simulated crash before swap');
        },
      }),
    }),
    /simulated crash before swap/,
  );
  const journal = readMigrationJournal(workspace);
  assert.ok(journal);
  assert.deepEqual(journal.movedRootEntries, []);

  // Simulate mid-swap crash: old workspace renamed aside, next moved into place, tasks/ moved into new workspace,
  // journal has pre-recorded plannedMove*Entries (written before any renameSync), while moved*Entries was not updated yet.
  // Also create a new v0.2.0-only file inside workspace/.alpacawork/ that is NOT in plannedMoveDataEntries and must stay out of 0.1.x.
  const oldWs = oldWorkspacePath(workspace);
  renameSync(workspace, oldWs);
  renameSync(nextWs, workspace);
  renameSync(join(oldWs, 'tasks'), join(workspace, 'tasks'));
  writeFileSync(join(workspace, '.alpacawork', 'v020-only.tmp'), 'new-only\n');
  writeMigrationJournal(migrationJournalPath(workspace), {
    ...journal,
    phase: 'swapped',
    plannedMoveRootEntries: ['tasks', 'config.yaml'],
    plannedMoveDataEntries: ['runs'],
    movedRootEntries: [],
    movedDataEntries: [],
  });

  const rolled = await runMigrateSwitch({ workspace, env, rollback: true, runtime: offlineRuntime() });
  assert.equal('rolledBack' in rolled && rolled.rolledBack, true);
  assert.equal(readFileSync(join(workspace, 'tasks', 'T1', 'note.txt'), 'utf8'), 'task-note-v1\n');
  assert.equal(existsSync(join(nextWs, 'tasks')), false);
  assert.equal(existsSync(join(workspace, '.alpacawork', 'v020-only.tmp')), false,
    'v0.2.0-only entry not in plannedMoveDataEntries must not be moved into restored 0.1.x workspace');
  assert.equal(existsSync(join(nextWs, '.alpacawork', 'v020-only.tmp')), true);

  // Rolling back from `paused` with an unmanaged running server uses the single rollback path,
  // reports restartRequired + restart command clearly, and never claims the server was untouched.
  let stopOldCalled = false;
  const messages: string[] = [];
  writeMigrationJournal(migrationJournalPath(workspace), {
    ...journal,
    phase: 'paused',
    serviceWasRunning: true,
  });
  const pausedRollback = await runMigrateSwitch({
    workspace,
    env,
    rollback: true,
    say: msg => { messages.push(msg); },
    runtime: offlineRuntime({
      probeServer: async () => ({ url: 'http://127.0.0.1:19999', generation: 'g1' }),
      stopOldServer: async () => {
        stopOldCalled = true;
        throw new Problem(PROBLEM_CODE.conflict, 'unmanaged running server', { unmanagedRunningServer: true });
      },
    }),
  });
  assert.equal('rolledBack' in pausedRollback && pausedRollback.rolledBack, true);
  assert.equal(stopOldCalled, true);
  if ('rolledBack' in pausedRollback) {
    assert.equal(pausedRollback.restartRequired, true);
    assert.match(pausedRollback.restartNotice ?? '', /alpacawork start/i);
  }
  assert.equal(messages.some(m => /untouched/i.test(m)), false, 'rollback must not claim a paused unmanaged server is untouched');
});

test('migrate back is allowed only during verification mode, and remove-old is allowed only after open', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-lifecycle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);

  await runMigrateCopy({ workspace, env });
  const verify = await runMigrateVerify({ workspace, env });
  assert.equal(verify.ok, true);

  // Non-TTY switch without --confirm returns confirmation_required + digest even when --yes is set.
  const preview = await runMigrateSwitch({
    workspace,
    env,
    yes: true,
    runtime: offlineRuntime(),
    terminal: nonTtyTerminal(env),
  });
  assert.equal(preview.switched, false);
  assert.ok('reason' in preview && preview.reason === 'confirmation_required' && preview.confirm);

  // Confirm with digest switches into verification mode.
  const firstSwitch = await runMigrateSwitch({ workspace, env, confirm: preview.confirm, runtime: offlineRuntime(), terminal: nonTtyTerminal(env) });
  assert.equal(firstSwitch.switched, true);
  assert.equal(isMigrationVerifying(workspace), true);

  // remove-old is refused before open.
  await assert.rejects(
    runMigrateRemoveOld({ workspace, env, yes: true, terminal: nonTtyTerminal(env) }),
    (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict,
  );

  // back succeeds during verification mode and restores 0.1.x.
  const backResult = await runMigrateBack({ workspace, env, runtime: offlineRuntime() });
  assert.equal(backResult.reverted, true);
  assert.equal(isMigrationVerifying(workspace), false);
  assert.equal(existsSync(oldWorkspacePath(workspace)), false);

  // Switch again -> open -> back is now refused -> remove-old succeeds with --confirm.
  const secondSwitch = await switchWithConfirm({ workspace, env, runtime: offlineRuntime() });
  assert.equal(secondSwitch.switched, true);
  const opened = await runMigrateOpen({ workspace, env });
  assert.equal(opened.opened, true);
  assert.equal(isMigrationVerifying(workspace), false);

  await assert.rejects(
    runMigrateBack({ workspace, env, runtime: offlineRuntime() }),
    (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict,
  );

  // Non-TTY remove-old requires --confirm even when --yes is set.
  const rmPreview = await runMigrateRemoveOld({
    workspace,
    env,
    yes: true,
    terminal: nonTtyTerminal(env),
  });
  assert.equal(rmPreview.removed, false);
  assert.ok('reason' in rmPreview && rmPreview.reason === 'confirmation_required' && rmPreview.confirm);

  const removed = await runMigrateRemoveOld({ workspace, env, confirm: rmPreview.confirm, terminal: nonTtyTerminal(env) });
  assert.equal(removed.removed, true);
  assert.equal(existsSync(oldWorkspacePath(workspace)), false);
  assert.equal(existsSync(migrationJournalPath(workspace)), false);
  // Durable open receipt remains in the new DB even after remove-old deletes the journal.
  assert.ok(openReceipt(workspace));
});

test('server in verification mode on migrated 0.2.0 data serves reads, refuses writes, enforces open auth, and records open receipt', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-server-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);

  // Seed 0.1.15 project + task + file deliverable so we verify real migrated 0.2.0 tables through the live server.
  const now = '2026-12-10T09:00:00.000Z';
  mkdirSync(join(workspace, 'tasks', 'T101', 'work'), { recursive: true });
  writeFileSync(join(workspace, 'tasks', 'T101', 'work', 'spec.md'), '# Migrated Spec\n');
  const db = new DatabaseSync(join(workspace, '.alpacawork', 'alpacawork.sqlite'));
  try {
    db.prepare('INSERT INTO tasks (id, number, kind, title, lifecycle, base_state, hold, revision, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('proj-1', 100, 'project', 'Migrated Project', 'active', 'todo', 0, 1, JSON.stringify({ color: '#39659b' }), now, now);
    db.prepare('INSERT INTO tasks (id, number, kind, parent_id, project_task_id, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('task-1', 101, 'task', 'proj-1', 'proj-1', 'Migrated Task', 'active', 'doing', 0, 1, now, now);
    db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
      .run('task-1', 'artifact', JSON.stringify(['[Migrated Spec](work/spec.md)']));
  } finally {
    db.close();
  }

  await runMigrateCopy({ workspace, env });
  const switched = await switchWithConfirm({ workspace, env, runtime: offlineRuntime() });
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
    const index = await indexRes.json() as { writable?: boolean; migrationVerify?: boolean; tasks?: Array<{ id: string; title: string }> };
    assert.equal(index.writable, false);
    assert.equal(index.migrationVerify, true);
    assert.ok(index.tasks?.some(task => task.id === 'T101' && task.title === 'Migrated Task'));

    // Migrated 0.2.0 task and deliverables are readable over HTTP in verification mode.
    const taskRes = await fetch(new URL('/api/commands/task/get?task=T101', server.url));
    assert.equal(taskRes.status, 200, await taskRes.clone().text());
    const delivRes = await fetch(new URL('/api/commands/deliverable/get?task=T101', server.url));
    assert.equal(delivRes.status, 200, await delivRes.clone().text());
    const delivBody = await delivRes.json() as Array<{ name: string }>;
    assert.ok(Array.isArray(delivBody) && delivBody.some(d => d.name === 'Migrated Spec'));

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

    // POST /api/migration/open enforces screen write authorization (rejects non-human callers).
    const openByCoordinator = await fetch(new URL('/api/migration/open', server.url), {
      method: 'POST',
      headers: {
        [RESTORE_HEADER]: restoreId(workspace),
        'x-alpacawork-op-id': randomUUID(),
        'x-alpacawork-provider': 'claude',
        'x-alpacawork-conversation': 'outside-conv',
      },
    });
    assert.equal(openByCoordinator.status, 403);
    assert.equal(isMigrationVerifying(workspace), true);

    // `migrate open` hits POST /api/migration/open as human and switches to writable mode.
    const opened = await runMigrateOpen({ workspace, env });
    assert.equal(opened.mode, 'live_server');
    assert.equal(isMigrationVerifying(workspace), false);
    assert.ok(openReceipt(workspace));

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

test('migrate back restores 0.1.15 data, previous release symlink, and boots 0.1.15 server (739e95d12) when configured', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-back-0115-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);

  const now = '2026-12-10T09:00:00.000Z';
  const db = new DatabaseSync(join(workspace, '.alpacawork', 'alpacawork.sqlite'));
  let history: { name: string; hash: string }[];
  try {
    db.prepare('INSERT INTO tasks (id, number, kind, title, lifecycle, base_state, hold, revision, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('proj-1', 100, 'project', 'Original 0.1.15 Project', 'active', 'todo', 0, 1, JSON.stringify({ color: '#39659b' }), now, now);
    db.prepare('INSERT INTO tasks (id, number, kind, parent_id, project_task_id, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('task-1', 101, 'task', 'proj-1', 'proj-1', 'Original 0.1.15 Task', 'active', 'doing', 0, 1, now, now);
    db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
      .run('task-1', 'artifact', JSON.stringify(['[Original Note](note.txt)']));
    history = db.prepare('SELECT name, hash FROM __drizzle_migrations ORDER BY id').all() as typeof history;
  } finally {
    db.close();
  }

  // Seed releases with `current` (0.1.15), `previous` (0.1.14), and a managed sibling `0.2.0-next`.
  const releases = join(env.HOME!, '.local/share/alpacawork/releases');
  const rel0114 = join(releases, '0.1.14-old');
  const rel0115 = join(releases, '0.1.15-cur');
  const rel020 = join(releases, '0.2.0-next');
  mkdirSync(rel0114, { recursive: true });
  mkdirSync(rel0115, { recursive: true });
  mkdirSync(rel020, { recursive: true });
  point(releases, 'current', rel0115);
  point(releases, 'previous', rel0114);

  // A finished 0.1.x release switch journal and its locator must not be visible to the 0.2.0 server.
  const legacyReleaseJournal = JSON.stringify({
    version: 4,
    opId: 'legacy-release-switch',
    workspace,
    old: null,
    target: rel0115,
    previous: null,
    skillsWriteStarted: true,
    phase: 'committed',
    schema: 16,
    control: { version: 16, history },
  }, null, 2) + '\n';
  const legacyReleaseLocator = JSON.stringify({ releases: resolve(releases) }, null, 2) + '\n';
  writeFileSync(join(releases, 'switch.json'), legacyReleaseJournal);
  writeFileSync(join(workspace, '.alpacawork', 'release-location.json'), legacyReleaseLocator);

  // Copy from a repository checkout has no managed target yet; the record is written before switch.
  const copied = await runMigrateCopy({ workspace, env });
  const recordFile = installationPath(env);
  mkdirSync(dirname(recordFile), { recursive: true, mode: 0o700 });
  const legacyInstallation = JSON.stringify({
    version: 4,
    uid: Number(platform.user.owner()),
    home: env.HOME!,
    nodeExecutable: process.execPath,
    releases,
    workspace,
    workspaceIdentity: readRawWorkspaceIdentity(workspace),
    service: {
      name: 'alpacawork.service',
      port: 14568,
      publicHost: null,
      environmentPath: '/usr/bin:/bin',
    },
  }, null, 2) + '\n';
  writeFileSync(recordFile, legacyInstallation, { mode: 0o600 });

  // Point copy-manifest's targetRelease at the sibling managed release (as packaged 0.2.0 does) to test pointer swap & restore.
  const manifestRaw = JSON.parse(readFileSync(copied.manifestPath, 'utf8')) as Record<string, unknown>;
  manifestRaw.targetRelease = rel020;
  writeFileSync(copied.manifestPath, JSON.stringify(manifestRaw, null, 2) + '\n');

  const switched = await switchWithConfirm({ workspace, env, runtime: offlineRuntime() });
  assert.equal(switched.switched, true);
  const switchedCurrent = linkTarget(releases, 'current');
  assert.equal(switchedCurrent, resolve(rel020));
  assert.equal(linkTarget(releases, 'previous'), resolve(rel0115));
  assert.equal(readManagedSwitch(releases, workspace, switchedCurrent!).journal.phase, 'committed');
  const handedOver = workspaceJournal(workspace);
  assert.equal(handedOver?.phase, 'committed');
  assert.equal(handedOver?.target, resolve(rel020));
  assert.equal(handedOver?.old, resolve(rel0115));
  assert.equal(handedOver?.previous, resolve(rel0115));
  assert.equal(handedOver?.skillsWriteStarted, true);
  assert.equal(existsSync(join(releases, 'switch-0.1.x.json')), true);

  // Interrupt after the swap with only the locator and detached journal present; resume must finish the handover.
  const interrupted = readMigrationJournal(migrationJournalPath(workspace));
  assert.ok(interrupted);
  rmSync(join(releases, 'switch.json'));
  writeMigrationJournal(migrationJournalPath(workspace), {
    ...interrupted,
    phase: 'delta_copied',
    releaseJournalHandedOver: false,
  });
  const resumedSwitch = await runMigrateSwitch({ workspace, env, resume: true, runtime: offlineRuntime() });
  assert.equal(resumedSwitch.switched, true);
  const resumedCurrent = linkTarget(releases, 'current');
  assert.equal(resumedCurrent, resolve(rel020));
  assert.equal(readManagedSwitch(releases, workspace, resumedCurrent!).journal.phase, 'committed');
  assert.equal(workspaceJournal(workspace)?.phase, 'committed');

  // A missing detached journal is foreign: back must refuse before moving current.
  const detachedBytes = readFileSync(join(releases, 'switch-0.1.x.json'));
  const currentBeforeMissing = linkTarget(releases, 'current');
  assert.equal(currentBeforeMissing, resolve(rel020));
  rmSync(join(releases, 'switch-0.1.x.json'));
  await assert.rejects(
    runMigrateBack({ workspace, env, runtime: offlineRuntime() }),
    (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict,
  );
  assert.equal(linkTarget(releases, 'current'), currentBeforeMissing);
  writeFileSync(join(releases, 'switch-0.1.x.json'), detachedBytes);

  const reverted = await runMigrateBack({ workspace, env, runtime: offlineRuntime() });
  assert.equal(reverted.reverted, true);
  assert.equal(isMigrationVerifying(workspace), false);
  assert.equal(existsSync(oldWorkspacePath(workspace)), false);
  assert.equal(linkTarget(releases, 'current'), resolve(rel0115));
  assert.equal(linkTarget(releases, 'previous'), resolve(rel0114));
  assert.equal(readFileSync(join(workspace, '.alpacawork', 'release-location.json'), 'utf8'), legacyReleaseLocator);
  assert.equal(readFileSync(join(releases, 'switch.json'), 'utf8'), legacyReleaseJournal);
  assert.equal(readFileSync(recordFile, 'utf8'), legacyInstallation);
  assert.equal(existsSync(join(releases, 'switch-0.1.x.json')), false);

  // Verify restored 0.1.15 SQLite schema and original rows directly.
  const restoredDb = new DatabaseSync(join(workspace, '.alpacawork', 'alpacawork.sqlite'), { readOnly: true });
  try {
    assert.equal(Number(restoredDb.prepare('PRAGMA user_version').get()!.user_version), 16);
    assert.equal(Number(restoredDb.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()!.n), 23);
    assert.equal(String(restoredDb.prepare('PRAGMA integrity_check').get()!.integrity_check), 'ok');
    assert.equal(restoredDb.prepare('PRAGMA foreign_key_check').all().length, 0);
    assert.equal(
      String(restoredDb.prepare("SELECT value FROM task_values WHERE task_id='task-1' AND field_id='artifact'").get()!.value),
      JSON.stringify(['[Original Note](note.txt)']),
    );
  } finally {
    restoredDb.close();
  }

  // When a built 0.1.15 (739e95d12) backend is provided, boot it against the reverted workspace and read original data.
  const backend0115 = process.env.ALPACAWORK_MIGRATE_TEST_0115_BACKEND;
  if (backend0115) {
    assert.equal(existsSync(backend0115), true, `missing 0.1.15 backend at ${backend0115}`);
    const releaseWeb = join(rel0115, 'apps/backend/public');
    mkdirSync(releaseWeb, { recursive: true });
    for (const name of ['asset-manifest.json', 'index.html']) {
      writeFileSync(join(releaseWeb, name), readFileSync(join(dirname(backend0115), '../public', name)));
    }
    const child = spawn(process.execPath, [backend0115, '--workspace', workspace, 'workspace', 'serve', '--port', '0'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    try {
      const connectionFile = join(workspace, '.alpacawork', 'connection.json');
      const deadline = performance.now() + 20_000;
      let serverUrl: string | null = null;
      while (performance.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`0.1.15 server exited early (${child.exitCode}): ${stderr}`);
        }
        if (existsSync(connectionFile)) {
          try {
            const parsed = JSON.parse(readFileSync(connectionFile, 'utf8')) as { url?: string };
            if (parsed.url) {
              const res = await fetch(new URL('/api/runtime/readiness', parsed.url), { signal: AbortSignal.timeout(2_000) });
              if (res.ok) {
                serverUrl = parsed.url;
                break;
              }
            }
          } catch { /* wait until listening */ }
        }
        await new Promise(r => setTimeout(r, 150));
      }
      assert.ok(serverUrl, `0.1.15 server did not become ready within 20s: ${stderr}`);

      const liveRes = await fetch(new URL('/api/workspace/live', serverUrl));
      assert.equal(liveRes.status, 200);
      const liveBody = await liveRes.json() as { writable?: boolean; tasks?: Array<{ id: string; title: string }> };
      assert.equal(liveBody.writable, true);
      assert.ok(liveBody.tasks?.some(task => task.id === 'T101' && task.title === 'Original 0.1.15 Task'));

      const taskRes = await fetch(new URL('/api/commands/task/get?task=T101', serverUrl));
      assert.equal(taskRes.status, 200);
      const taskBody = await taskRes.json() as { task?: { values?: { artifact?: string[] } } };
      assert.deepEqual(taskBody.task?.values?.artifact, ['[Original Note](note.txt)']);
    } finally {
      child.kill('SIGTERM');
      await new Promise<void>(resolveExit => {
        if (child.exitCode !== null) return resolveExit();
        const timer = setTimeout(() => { child.kill('SIGKILL'); resolveExit(); }, 5_000);
        child.once('exit', () => { clearTimeout(timer); resolveExit(); });
      });
    }
  }
});

test('rolling back after Run wait timeout restarts real 0.1.15 server (739e95d12) so writes succeed again', async t => {
  const backend0115 = process.env.ALPACAWORK_MIGRATE_TEST_0115_BACKEND;
  if (!backend0115) {
    t.skip('set ALPACAWORK_MIGRATE_TEST_0115_BACKEND to exercise real 0.1.15 server rollback');
    return;
  }
  assert.equal(existsSync(backend0115), true, `missing 0.1.15 backend at ${backend0115}`);

  const root = mkdtempSync(join(tmpdir(), 'aw-migrate-paused-0115-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = createTempEnv(root);
  const workspace = await createSyntheticWorkspace(root);

  let currentChild: ReturnType<typeof spawn> | null = null;
  const stopChild = async () => {
    const child = currentChild;
    currentChild = null;
    if (!child || child.exitCode !== null) return;
    child.kill('SIGTERM');
    await new Promise<void>(resolveExit => {
      if (child.exitCode !== null) return resolveExit();
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolveExit(); }, 5_000);
      child.once('exit', () => { clearTimeout(timer); resolveExit(); });
    });
  };
  const start0115 = async (): Promise<string> => {
    await stopChild();
    const connectionFile = join(workspace, '.alpacawork', 'connection.json');
    rmSync(connectionFile, { force: true });
    const child = spawn(process.execPath, [backend0115, '--workspace', workspace, 'workspace', 'serve', '--port', '0'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    currentChild = child;
    let stderr = '';
    child.stderr?.on('data', chunk => { stderr += String(chunk); });
    const deadline = performance.now() + 20_000;
    while (performance.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`0.1.15 server exited early (${child.exitCode}): ${stderr}`);
      }
      if (existsSync(connectionFile)) {
        try {
          const parsed = JSON.parse(readFileSync(connectionFile, 'utf8')) as { url?: string };
          if (parsed.url) {
            const res = await fetch(new URL('/api/runtime/readiness', parsed.url), { signal: AbortSignal.timeout(2_000) });
            if (res.ok) return parsed.url;
          }
        } catch { /* wait until listening */ }
      }
      await new Promise(r => setTimeout(r, 150));
    }
    throw new Error(`0.1.15 server did not become ready within 20s: ${stderr}`);
  };

  t.after(async () => { await stopChild(); });

  const initialUrl = await start0115();
  await runMigrateCopy({ workspace, env });

  // Seed 1 unfinished Run so Phase 1 (`waitForRunsToFinish`) genuinely times out after quiesce.
  const db = new DatabaseSync(join(workspace, '.alpacawork', 'alpacawork.sqlite'), { timeout: 5_000 });
  try {
    const now = new Date().toISOString();
    db.prepare('INSERT INTO tasks (id, number, kind, title, settings, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('proj-1', 100, 'project', 'Demo Project', JSON.stringify({ color: '#39659b' }), 'active', 'todo', 0, 1, now, now);
    db.prepare('INSERT INTO tasks (id, number, kind, parent_id, project_task_id, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('task-1', 101, 'task', 'proj-1', 'proj-1', 'Running Task', 'active', 'doing', 0, 1, now, now);
    db.prepare('INSERT INTO agents (id, created_at) VALUES (?, ?)').run('agent-1', now);
    db.prepare('INSERT INTO placements (id, task_id, agent_id, profile_key, responsible, revision, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('pl-1', 'T101', 'agent-1', 'claude/sonnet', 1, 1, now);
    db.prepare(`
      INSERT INTO requests (id, task_id, placement_id, placement_revision, task_hash, mode, body, purpose, author, submitted_at, delivery_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('req-1', 'T101', 'pl-1', 1, 'hash-1', 'new', 'in-flight work', 'instruction', JSON.stringify({ kind: 'human' }), now, 'recorded_unconfirmed');
    db.prepare('INSERT INTO runs (id, record, prompt, result, result_state) VALUES (?, ?, ?, ?, ?)')
      .run(
        1,
        JSON.stringify({
          id: 'R1',
          task: 'T101',
          placementId: 'pl-1',
          requestId: 'req-1',
          agent: 'claude',
          role: 'owner',
          resumes: null,
          continues: false,
          session: null,
          caller: null,
          cwd: workspace,
          launch: {
            adapter: 'claude',
            argv: ['claude'],
            path: 'claude',
            values: {},
            env: [],
          },
          state: 'running',
          reason: null,
          into: null,
          stop_requested: false,
          exit: null,
          usage: null,
          created_at: now,
          started_at: now,
          ended_at: null,
          pids: { manager: null, agent: null },
        }),
        'prompt',
        null,
        'pending',
      );
  } finally {
    db.close();
  }

  const realDefault = defaultSwitchRuntime(env);
  let pausedWriteStatus = 0;
  let stopOldCount = 0;
  let startOldCount = 0;
  await assert.rejects(
    switchWithConfirm({
      workspace,
      env,
      waitTimeoutMs: 250,
      runtime: offlineRuntime({
        probeServer: realDefault.probeServer,
        quiesceServer: realDefault.quiesceServer,
        stopOldServer: async () => {
          stopOldCount++;
          // Confirm real 0.1.15 is indeed refusing writes when auto-rollback stops it after timeout.
          const blocked = await fetch(new URL('/api/commands/task/new', initialUrl), {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-alpacawork-op-id': randomUUID() },
            body: JSON.stringify({ kind: 'project', parent: 'none', color: '#39659b', title: 'Blocked while paused' }),
          });
          pausedWriteStatus = blocked.status;
          await stopChild();
        },
        startOldServer: async () => {
          startOldCount++;
          // Real OS service `start` is a no-op when the process is still running.
          if (currentChild && currentChild.exitCode === null) return;
          await start0115();
        },
      }),
    }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /1 Run\(s\) are still unfinished/);
      assert.doesNotMatch(err.message, /automatic rollback also failed/);
      return true;
    },
  );

  assert.equal(pausedWriteStatus, 503, 'real 0.1.15 server must reject writes while quiesced');
  assert.equal(stopOldCount, 1, 'auto-rollback after wait timeout must stop the quiesced 0.1.15 server');
  assert.equal(startOldCount, 1, 'auto-rollback after wait timeout must restart the 0.1.15 server');
  assert.equal(readMigrationJournal(workspace)?.phase, 'rolled_back');

  // After rollback restarts real 0.1.15, writes must succeed again.
  const restartedConn = JSON.parse(readFileSync(join(workspace, '.alpacawork', 'connection.json'), 'utf8')) as { url: string };
  const writeAfter = await fetch(new URL('/api/commands/task/new', restartedConn.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-alpacawork-op-id': randomUUID() },
    body: JSON.stringify({ kind: 'project', parent: 'none', color: '#39659b', title: 'Write after wait-timeout rollback' }),
  });
  assert.equal(writeAfter.status, 200, await writeAfter.text());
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
  const rel020 = join(releases, '0.2.0-next');
  mkdirSync(rel020, { recursive: true });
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

  // Copy runs from this repository checkout, so hide the managed record for acquisition, then
  // point the manifest at a managed release (as packaged 0.2.0 does) before verify and switch.
  const priorRecordBytes = readFileSync(recordFile);
  rmSync(recordFile);
  const copied = await runMigrateCopy({ workspace, env, transform: stagedTransform });
  writeFileSync(recordFile, priorRecordBytes, { mode: 0o600 });
  const manifestRaw = JSON.parse(readFileSync(copied.manifestPath, 'utf8')) as Record<string, unknown>;
  manifestRaw.targetRelease = rel020;
  writeFileSync(copied.manifestPath, JSON.stringify(manifestRaw, null, 2) + '\n');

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

  const switched = await switchWithConfirm({ workspace, env, transform: stagedTransform, runtime });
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
  const switched2 = await switchWithConfirm({ workspace, env, transform: stagedTransform, runtime });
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
  const nestedBytes = Buffer.from('# Nested Spec\nFrom composite field\n');
  const nestedDigest = createHash('sha256').update(nestedBytes).digest('hex');
  writeFileSync(join(taskDir, 'work', 'nested.md'), nestedBytes);

  // Seed a rich 0.1.15 database exercising every transformation rule.
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare('INSERT INTO tasks (id, number, kind, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('proj-1', 100, 'project', 'Demo Project', 'active', 'todo', 0, 1, now, now);
    db.prepare('INSERT INTO tasks (id, number, kind, parent_id, project_task_id, title, lifecycle, base_state, hold, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('task-1', 101, 'task', 'proj-1', 'proj-1', 'Deliverable Task', 'active', 'doing', 0, 1, now, now);
    db.exec('DELETE FROM automation_cursor');
    db.prepare('INSERT INTO task_log (id, task_id, ordinal, entry) VALUES (?, ?, ?, ?)')
      .run('created-1', 'task-1', 0, JSON.stringify({
        id: 'created-1', kind: 'created', at: now, actor: { kind: 'human' }, fromState: null, toState: 'todo', userRequested: false,
      }));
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
      role: 'owner',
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
    db.prepare('INSERT INTO field_defs (id, definition, updated_at) VALUES (?, ?, ?)')
      .run('raw_json_note', JSON.stringify({
        id: 'raw_json_note', title: 'Raw Note', type: 'text', many: false, maxChars: 2000, maxItems: null,
        hint: '', members: [], required: false, direction: false,
      }), now);
    db.prepare('INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)').run('proj-1', 0, 'goal');
    db.prepare('INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)').run('proj-1', 1, 'artifact');
    db.prepare('INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)').run('proj-1', 2, 'pr');
    db.prepare('INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)').run('proj-1', 3, 'bundle_only_legacy');
    db.prepare('INSERT INTO project_fields (project_task_id, position, field_id) VALUES (?, ?, ?)').run('proj-1', 4, 'conclusion');

    // Current task_values including project-level artifact/pr, dropped composite, nested artifact, and task artifact/pr.
    db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
      .run('proj-1', 'artifact', JSON.stringify(['[Project Overview](overview.md)']));
    db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
      .run('proj-1', 'pr', JSON.stringify(['https://github.com/acme/app/pull/1']));
    db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
      .run('task-1', 'goal', JSON.stringify('Ship v0.2.0'));
    // Non-schema field whose JSON happens to contain artifact/pr keys must be left untouched.
    db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
      .run('task-1', 'raw_json_note', JSON.stringify({ artifact: 'leave-non-schema-alone', pr: 'keep-raw' }));
    db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
      .run('task-1', 'bundle_only_legacy', JSON.stringify({ artifact: '[Nested Spec](work/nested.md)' }));
    db.prepare('INSERT INTO task_values (task_id, field_id, value) VALUES (?, ?, ?)')
      .run('task-1', 'bundle_mixed', JSON.stringify({
        goal: 'Keep nested goal',
        artifact: 'Plain nested note without link',
        pr: 'https://github.com/acme/app/pull/101',
      }));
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

    // Historical task_value_versions for artifact, pr, composite fields, and goal.
    db.prepare('INSERT INTO task_value_versions (id, task_id, field_id, replaced_at, value) VALUES (?, ?, ?, ?, ?)')
      .run(1, 'task-1', 'artifact', priorAt, JSON.stringify(['[Old Draft](work/old.md)']));
    db.prepare('INSERT INTO task_value_versions (id, task_id, field_id, replaced_at, value) VALUES (?, ?, ?, ?, ?)')
      .run(2, 'task-1', 'pr', priorAt, JSON.stringify(['https://github.com/acme/app/pull/10']));
    db.prepare('INSERT INTO task_value_versions (id, task_id, field_id, replaced_at, value) VALUES (?, ?, ?, ?, ?)')
      .run(3, 'task-1', 'goal', priorAt, JSON.stringify('Initial goal'));
    db.prepare('INSERT INTO task_value_versions (id, task_id, field_id, replaced_at, value) VALUES (?, ?, ?, ?, ?)')
      .run(4, 'task-1', 'bundle_only_legacy', priorAt, JSON.stringify({ artifact: '[Old Composite](work/old-comp.md)' }));
    db.prepare('INSERT INTO task_value_versions (id, task_id, field_id, replaced_at, value) VALUES (?, ?, ?, ?, ?)')
      .run(5, 'task-1', 'bundle_mixed', priorAt, JSON.stringify({ goal: 'Old nested goal', artifact: '[Old Mixed](work/old-mixed.md)' }));
    db.exec('PRAGMA foreign_keys = ON');
  } finally {
    db.close();
  }

  // 0.1.15 kept the workspace-wide notification choices and two limits in files.
  writeFileSync(join(workspace, 'config.yaml'), '# kept comment\nlimits:\n  run_minutes: 45\n  automatic_per_placement: 7\n  parallel: 3\nagents: {}\n');
  writeFileSync(join(workspace, '.alpacawork', 'personal-settings.json'), JSON.stringify({ version: 1, revision: 'synthetic-revision',
    value: { 'push.done': true, 'push.review': true, 'push.stopped': false, theme: 'dark' } }));

  // 1. Copy & Verify using the default v020DataTransform.
  const copy = await runMigrateCopy({ workspace, env });
  assert.equal(copy.manifest.transformId, v020DataTransform.id);

  const summary = copy.manifest.transformSummary;
  // 9 top-level artifact + 1 non-duplicate PR (#99) + 2 nested artifact (bundle_only_legacy, bundle_mixed) + 1 nested PR (#101) = 13 deliverables.
  assert.equal(summary.deliverablesCreated, 13);
  assert.equal(summary.versionsCreated, 13);
  // 4 convertible top-level artifact parts + 1 PR (#99) + 1 nested file part (work/nested.md) + 1 nested PR (#101) = 7 parts.
  assert.equal(summary.partsCreated, 7);
  assert.equal(summary.checklistEventsUpdated, 1);
  assert.equal(summary.missingSourceFiles.length, 1);
  assert.equal(summary.missingSourceFiles[0]!.path, 'work/missing.png');
  // 4 top-level task unconverted + 1 nested plain text unconverted + 2 project-level artifact/pr rows preserved in P100/migration/0.1-deliverables.md.
  assert.equal(summary.unconvertedRows.length, 7);
  assert.equal(summary.failedCopies.length, 0);
  assert.deepEqual([...summary.priorValueFiles].sort(), ['P100', taskExt]);
  for (const col of RUN_ID_INTEGER_COLUMNS) {
    assert.ok((summary.runIdColumnsConverted[col] ?? 0) >= 1, `expected conversion count >= 1 for ${col}`);
  }

  const verify = await runMigrateVerify({ workspace, env });
  assert.equal(verify.ok, true, verify.failures.join('; '));
  const reportText = readFileSync(verify.reportPath, 'utf8');
  assert.match(reportText, /### Deliverable Mappings \(Traceability\)/);
  assert.match(reportText, /deduplicated_pr/);
  assert.match(reportText, /work\/report\.md/);
  assert.match(reportText, /work\/nested\.md/);
  assert.match(reportText, /tasks\/T101\/migration\/0\.1-deliverables\.md/);

  // Inspect transformed staged DB directly.
  const nextDbPath = join(nextWorkspacePath(workspace), '.alpacawork', 'alpacawork.sqlite');
  const nextDb = new DatabaseSync(nextDbPath, { readOnly: true });
  try {
    assert.equal(nextDb.prepare('SELECT sequence FROM automation_event_tail').get()!.sequence, 1);
    assert.equal(nextDb.prepare('SELECT event_sequence FROM automation_cursor').get()!.event_sequence, 1);
    assert.equal(nextDb.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()!.n, packagedMigrations('control').length);
    // The values that differ from the product default move into the workspace-wide row; config.yaml loses the two limits.
    const scoped = nextDb.prepare("SELECT * FROM scoped_settings WHERE scope='global'").get()!;
    assert.deepEqual([scoped.run_minutes, scoped.automatic_per_placement, scoped.push_done, scoped.push_review, scoped.push_stopped, scoped.push_question],
      [45, 7, 1, null, 0, null]);
    assert.equal(readFileSync(join(nextWorkspacePath(workspace), 'config.yaml'), 'utf8'), '# kept comment\nlimits:\n  parallel: 3\nagents: {}\n');
    // What starts the work and what the screen shows read the migrated values through the settings' one reader.
    assert.deepEqual(automaticLimits(nextDb), { global: 7, projects: {} });
    const migrated = resolveScopedSettings(nextDb, null, ['limits.run_minutes', 'push.done', 'push.stopped', 'push.review']).settings;
    assert.deepEqual([migrated['limits.run_minutes'].effective, migrated['push.done'].effective, migrated['push.stopped'].effective, migrated['push.review'].effective],
      [45, true, false, true]);
    assert.deepEqual(nextDb.prepare('PRAGMA foreign_key_check').all(), []);

    // 8 deliverable tables exist & contents match (including converted composite/nested values).
    const deliverables = nextDb.prepare('SELECT id, name, note FROM deliverables ORDER BY id').all() as Array<{ id: number; name: string; note: string }>;
    assert.equal(deliverables.length, 13);
    assert.ok(deliverables.some(d => d.name === 'Report' && d.note.includes('last updated 2026-12-05')));
    assert.ok(deliverables.some(d => d.name === 'Nested Spec' && d.note.includes('bundle_only_legacy.artifact')));
    assert.ok(deliverables.some(d => d.name === 'Plain nested note without link' && d.note.includes('bundle_mixed.artifact')));
    assert.ok(deliverables.some(d => d.name === 'PR #99' && d.note.includes('last updated 2026-12-05')));
    assert.ok(deliverables.some(d => d.name === 'PR #101' && d.note.includes('bundle_mixed.pr')));
    assert.ok(!deliverables.some(d => d.name === 'PR #42'), 'duplicate PR #42 must not create a second deliverable');

    // Every imported version has source='import', run_id IS NULL, change IS NULL.
    const badVersions = Number(nextDb.prepare("SELECT count(*) AS n FROM deliverable_versions WHERE source <> 'import' OR run_id IS NOT NULL OR change IS NOT NULL").get()!.n);
    assert.equal(badVersions, 0);

    // Parts & blobs match exact kinds and content (including nested composite file & PR parts).
    const parts = nextDb.prepare('SELECT p.kind, p.blob, p.path, p.ref, g.remote FROM deliverable_parts p LEFT JOIN git_refs g USING(ref) ORDER BY p.id').all() as Array<{
      kind: string; blob: string | null; path: string | null; ref: string | null; remote: string | null;
    }>;
    assert.equal(parts.length, 7);
    assert.ok(parts.some(p => p.kind === 'file' && p.blob === reportDigest && p.path === 'work/report.md'));
    assert.ok(parts.some(p => p.kind === 'file' && p.blob === nestedDigest && p.path === 'work/nested.md'));
    assert.ok(parts.some(p => p.kind === 'pr' && p.ref === 'https://github.com/acme/app/pull/42'));
    assert.ok(parts.some(p => p.kind === 'commit' && p.ref === '0123456789abcdef0123456789abcdef01234567' && p.remote === 'https://github.com/acme/app'));
    assert.ok(parts.some(p => p.kind === 'url' && p.ref === 'https://example.com/docs/v2'));
    assert.ok(parts.some(p => p.kind === 'pr' && p.ref === 'https://github.com/acme/app/pull/99'));
    assert.ok(parts.some(p => p.kind === 'pr' && p.ref === 'https://github.com/acme/app/pull/101'));

    // Blob files exist at .alpacawork/blobs/<prefix2>/<digest>.
    const blobFile = join(nextWorkspacePath(workspace), '.alpacawork', 'blobs', reportDigest.slice(0, 2), reportDigest);
    assert.equal(existsSync(blobFile), true);
    assert.deepEqual(readFileSync(blobFile), reportBytes);
    const nestedBlobFile = join(nextWorkspacePath(workspace), '.alpacawork', 'blobs', nestedDigest.slice(0, 2), nestedDigest);
    assert.equal(existsSync(nestedBlobFile), true);
    assert.deepEqual(readFileSync(nestedBlobFile), nestedBytes);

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
    assert.equal(Number(nextDb.prepare("SELECT count(*) AS n FROM task_values WHERE field_id IN ('artifact', 'pr', 'bundle_only_legacy')").get()!.n), 0);
    const mixedVal = JSON.parse(String(nextDb.prepare("SELECT value FROM task_values WHERE task_id='task-1' AND field_id='bundle_mixed'").get()!.value)) as Record<string, unknown>;
    assert.deepEqual(mixedVal, { goal: 'Keep nested goal' });
    const rawNoteVal = JSON.parse(String(nextDb.prepare("SELECT value FROM task_values WHERE task_id='task-1' AND field_id='raw_json_note'").get()!.value)) as Record<string, unknown>;
    assert.deepEqual(rawNoteVal, { artifact: 'leave-non-schema-alone', pr: 'keep-raw' });
    assert.equal(Number(nextDb.prepare("SELECT count(*) AS n FROM task_value_versions WHERE field_id IN ('artifact', 'pr', 'bundle_only_legacy')").get()!.n), 0);
    assert.equal(Number(nextDb.prepare("SELECT count(*) AS n FROM task_value_versions WHERE field_id = 'goal'").get()!.n), 1);
    const mixedVer = JSON.parse(String(nextDb.prepare("SELECT value FROM task_value_versions WHERE task_id='task-1' AND field_id='bundle_mixed'").get()!.value)) as Record<string, unknown>;
    assert.deepEqual(mixedVer, { goal: 'Old nested goal' });

    // Derived table omitted, retired 0.1.x migration evidence tables dropped, user_version=17, and workspace_identity preserved.
    assert.equal(Number(nextDb.prepare('SELECT count(*) AS n FROM analysis_run_skills').get()!.n), 0);
    assert.equal(
      Number(nextDb.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('control_migration_sources','control_migration_evidence')").get()!.n),
      0,
    );
    assert.equal(Number(nextDb.prepare('PRAGMA user_version').get()!.user_version), 17);
    assert.deepEqual(databaseMigrationHistory(nextDb, 'control'), packagedMigrations('control'));
    validateControlMigrations(nextDb);
    assert.equal(controlSchemaFingerprint(nextDb), shippedControlSchemaFingerprint(),
      `v0.1.15 -> current migrated DB schema must match shippedControlSchemaFingerprint(); diff=${JSON.stringify(controlSchemaDifference(nextDb))}`);
    assert.deepEqual(controlSchemaDifference(nextDb), []);
    assert.equal(Number(nextDb.prepare('SELECT count(*) AS n FROM record_changes').get()!.n), 0);
    assert.equal(String(nextDb.prepare('SELECT id FROM workspace_identity WHERE singleton=1').get()!.id), wsIdentity);
  } finally {
    nextDb.close();
  }

  // A migrated workspace that lost its config.yaml is not passed as one that never had any.
  const migratedConfig = join(nextWorkspacePath(workspace), 'config.yaml'), keptConfig = readFileSync(migratedConfig);
  rmSync(migratedConfig);
  const lostConfig = v020DataTransform.verify({
    sourceWorkspace: workspace, targetWorkspace: nextWorkspacePath(workspace),
    sourceDbPath: join(workspace, '.alpacawork', 'alpacawork.sqlite'), targetDbPath: nextDbPath,
    blobsDir: join(nextWorkspacePath(workspace), '.alpacawork', 'blobs'),
    stagingPriorValuesDir: join(nextWorkspacePath(workspace), '.alpacawork', 'migration', 'prior-values'), summary,
  });
  assert.ok(lostConfig.failures.some(failure => /config\.yaml is missing/.test(failure)), lostConfig.failures.join('; '));
  writeFileSync(migratedConfig, keptConfig, { mode: 0o600 });

  // Verify rejects a database whose __drizzle_migrations is missing any subsequent packaged migration.
  if (packagedMigrations('control').length > 1) {
    const partialPath = join(root, 'partial-history.sqlite');
    const copyBytes = readFileSync(nextDbPath);
    writeFileSync(partialPath, copyBytes);
    const partialDb = new DatabaseSync(partialPath);
    try {
      partialDb.prepare('DELETE FROM "__drizzle_migrations" WHERE id > 1').run();
    } finally {
      partialDb.close();
    }
    const partialCheck = v020DataTransform.verify({
      sourceWorkspace: workspace,
      targetWorkspace: nextWorkspacePath(workspace),
      sourceDbPath: join(workspace, '.alpacawork', 'alpacawork.sqlite'),
      targetDbPath: partialPath,
      blobsDir: join(nextWorkspacePath(workspace), '.alpacawork', 'blobs'),
      stagingPriorValuesDir: join(nextWorkspacePath(workspace), '.alpacawork', 'migration', 'prior-values'),
      summary,
    });
    assert.equal(partialCheck.ok, false);
    assert.ok(partialCheck.failures.some(f => /migration/i.test(f)),
      `expected migration history failure, got: ${JSON.stringify(partialCheck.failures)}`);
  }

  // Record blob mtime before switch to confirm preserveBlobs reuses the blob without rewriting.
  const stagedBlobPath = join(nextWorkspacePath(workspace), '.alpacawork', 'blobs', reportDigest.slice(0, 2), reportDigest);
  const mtimeBefore = statSync(stagedBlobPath).mtimeMs;

  // 2. Full lifecycle: switch -> verify report survives & no prior doc yet -> back -> switch -> open -> prior docs placed -> remove-old.
  const sw1 = await switchWithConfirm({ workspace, env, runtime: offlineRuntime() });
  assert.equal(sw1.switched, true);
  assert.equal(statSync(join(workspace, '.alpacawork', 'blobs', reportDigest.slice(0, 2), reportDigest)).mtimeMs, mtimeBefore);
  assert.equal(existsSync(join(workspace, '.alpacawork', 'migration', 'migration-report.md')), true,
    'migration-report.md must remain after switch');
  assert.match(readFileSync(join(workspace, '.alpacawork', 'migration', 'migration-report.md'), 'utf8'), /### Deliverable Mappings/);
  assert.equal(existsSync(join(workspace, 'tasks', taskExt, 'migration', '0.1-deliverables.md')), false);
  assert.equal(existsSync(join(workspace, 'tasks', 'P100', 'migration', '0.1-deliverables.md')), false);

  const back = await runMigrateBack({ workspace, env, runtime: offlineRuntime() });
  assert.equal(back.reverted, true);
  assert.equal(existsSync(join(workspace, 'tasks', taskExt, 'migration', '0.1-deliverables.md')), false);

  const sw2 = await switchWithConfirm({ workspace, env, runtime: offlineRuntime() });
  assert.equal(sw2.switched, true);

  const opened = await runMigrateOpen({ workspace, env });
  assert.equal(opened.opened, true);
  assert.deepEqual([...opened.placedPriorDocs].sort(), [
    join('tasks', 'P100', 'migration', '0.1-deliverables.md'),
    join('tasks', taskExt, 'migration', '0.1-deliverables.md'),
  ]);
  const priorDoc = readFileSync(join(workspace, 'tasks', taskExt, 'migration', '0.1-deliverables.md'), 'utf8');
  assert.match(priorDoc, /Prior 0\.1 deliverable field values for T101/);
  assert.match(priorDoc, /Old Draft/);
  assert.match(priorDoc, /github\.com\/acme\/app\/pull\/10/);
  assert.match(priorDoc, /Old Composite/);
  assert.match(priorDoc, /Old Mixed/);
  const projectDoc = readFileSync(join(workspace, 'tasks', 'P100', 'migration', '0.1-deliverables.md'), 'utf8');
  assert.match(projectDoc, /Project Overview/);
  assert.match(projectDoc, /github\.com\/acme\/app\/pull\/1/);

  const removed = await removeOldWithConfirm({ workspace, env });
  assert.equal(removed.removed, true);
  assert.ok(openReceipt(workspace));
  assert.equal(readWorkspaceIdentity(workspace), wsIdentity);
  const finalIdentityRows = readWorkspaceIdentityRows(join(workspace, '.alpacawork', 'alpacawork.sqlite'));
  assert.equal(finalIdentityRows.length, 1);
  assert.equal(finalIdentityRows[0]!.id, wsIdentity);
});

test('v020DataTransform fails verify on unreadable existing file and plan/copy reject dangling Run IDs before writing', async t => {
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
      switchWithConfirm({ workspace: ws, env, runtime: offlineRuntime() }),
      (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict,
    );
  }

  // Case B: Dangling Run ID ('R999') in checklist_events is reported by plan and refused by copy BEFORE creating nextWorkspace.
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

  const badPlan = runMigratePlan({ workspace: wsBadRun, env });
  assert.equal(badPlan.ok, false);
  assert.equal(badPlan.danglingRunReferences.length, 1);
  assert.deepEqual(badPlan.danglingRunReferences[0], {
    table: 'checklist_events',
    column: 'run_id',
    columnSpec: 'checklist_events.run_id',
    count: 1,
    samples: [{ rowId: '1', rawValue: 'R999' }],
  });
  assert.ok(badPlan.blockers.some(b => b.includes('checklist_events.run_id') && b.includes('R999')));
  assert.match(formatMigratePlan(badPlan), /Dangling Run ID references/);

  await assert.rejects(
    runMigrateCopy({ workspace: wsBadRun, env }),
    (err: unknown) => err instanceof Problem && err.code === PROBLEM_CODE.conflict && /R999/.test(err.message),
  );
  assert.equal(existsSync(nextWorkspacePath(wsBadRun)), false,
    'copy must refuse dangling Run references before creating nextWorkspace');
});
