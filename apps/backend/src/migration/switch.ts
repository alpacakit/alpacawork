/**
 * Live cutover into verification mode (`alpacawork migrate switch`) and single rollback Owner (`rollbackSwitch`).
 * Persists every phase in the sibling migration journal so interruptions can resume or roll back cleanly.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { RUN_ENDED_STATES } from '@alpacawork/contract';
import { platform, Problem, PROBLEM_CODE, type ServiceDefinition } from '@alpacawork/core';
import { assertControlWriterAvailable } from '@alpacawork/db';
import { confirmPrompt, type InstallationTerminal } from '../installation/confirmation.js';
import { assertDeployConfirmation, deployConfirmation } from '../installation/deploy.js';
import { serviceDefinition } from '../installation/setup.js';
import { InstallationStore, installationPath, type Installation } from '../installation/store.js';
import { holdReleases, linkTarget, point } from '../release/layout.js';
import { buildStagedCopy } from './copy.js';
import { runMigratePlan, type LegacyFieldFinding } from './plan.js';
import { assertNotInsideRun, planInstallationTransition, probeLocalServer, readWorkspaceIdentityRows, resolveMigrationTarget } from './resolve.js';
import {
  assertNoMovedEntriesIn,
  classifyWorkspaceEntries,
  copyManifestPath,
  listStagedPriorDocTaskIds,
  migrationJournalPath,
  nextWorkspacePath,
  oldWorkspacePath,
  readMigrationJournal,
  removeVerifyMarker,
  scanPriorDocCollisions,
  writeMigrationJournal,
  writeVerifyMarker,
} from './state.js';
import { v020DataTransform } from './transform-v020.js';
import {
  IN_PROGRESS_SWITCH_PHASES,
  ROLLBACKABLE_SWITCH_PHASES,
  type CopyManifest,
  type MigrateDataTransform,
  type MigrationJournal,
  type MigrationPhase,
} from './types.js';
import { verifyStagedCopyAndWriteReport } from './verify.js';

export type SwitchRuntime = {
  probeServer: (workspace: string) => Promise<{ url: string; generation: string } | null>;
  quiesceServer: (url: string) => Promise<void>;
  /** Resume admission on a quiesced server when rolling back before stopping or swapping. */
  resumeServer?: (url: string) => Promise<void>;
  stopOldServer: (journal: MigrationJournal) => Promise<void>;
  startOldServer: (journal: MigrationJournal) => Promise<void>;
  startNewServer: (journal: MigrationJournal) => Promise<void>;
  stopNewServer: (journal: MigrationJournal) => Promise<void>;
  updateServiceDefinition: (next: ServiceDefinition, previous: ServiceDefinition | null) => Promise<void>;
  restoreServiceDefinition: (previous: ServiceDefinition, current: ServiceDefinition | null) => Promise<void>;
  verifyNewServerReadiness: (workspace: string) => Promise<void>;
  /** Optional hook invoked immediately after persisting each phase (used by tests for fault injection). */
  afterPhase?: (phase: MigrationPhase, journal: MigrationJournal) => Promise<void> | void;
};

function checkpointSqlite(dbPath: string): void {
  if (!existsSync(dbPath)) return;
  const db = new DatabaseSync(dbPath, { timeout: 5_000 });
  try {
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  } finally {
    db.close();
  }
}

function countUnfinishedRuns(workspace: string): number {
  const dbPath = join(workspace, '.alpacawork', 'alpacawork.sqlite');
  if (!existsSync(dbPath)) return 0;
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 2_000 });
  try {
    const hasRuns = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='runs'").get();
    if (!hasRuns) return 0;
    const placeholders = RUN_ENDED_STATES.map(() => '?').join(',');
    const row = db.prepare(`SELECT count(*) AS n FROM runs WHERE state IS NULL OR state NOT IN (${placeholders})`).get(...RUN_ENDED_STATES);
    return Number(row?.n ?? 0);
  } finally {
    db.close();
  }
}

async function waitForRunsToFinish(workspace: string, timeoutMs: number, say: (line: string) => void): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const remaining = countUnfinishedRuns(workspace);
    if (remaining === 0) return;
    if (performance.now() >= deadline) {
      throw new Problem(
        PROBLEM_CODE.conflict,
        `${remaining} Run(s) are still unfinished after waiting ${Math.round(timeoutMs / 1000)}s. Wait for them to finish or stop them, then retry.`,
        { remaining },
      );
    }
    say(`Waiting for ${remaining} unfinished Run(s) to finish...`);
    await delay(500);
  }
}

function installationServiceFor(workspace: string, env: NodeJS.ProcessEnv) {
  const store = new InstallationStore(installationPath(env));
  const record = store.read();
  if (!record?.service || resolve(record.workspace) !== resolve(workspace)) return null;
  return serviceDefinition(record, store.path);
}

function readLegacyWorkspaceIdentity(workspace: string): string {
  const rows = readWorkspaceIdentityRows(join(workspace, '.alpacawork', 'alpacawork.sqlite'));
  const id = rows[0]?.id;
  if (rows.length !== 1 || typeof id !== 'string' || !id) {
    throw new Error(`Expected exactly 1 workspace_identity row in ${workspace}, found ${rows.length}`);
  }
  return id;
}

async function saveInstallationRecord(
  recordPath: string,
  next: Installation,
  options?: { readIdentity?: (root: string) => string },
): Promise<void> {
  const store = new InstallationStore(recordPath);
  await store.locked(async (_before, publish) => {
    publish(next);
  }, options);
}

function replaceOsServiceDefinition(next: ServiceDefinition, previous: ServiceDefinition | null): void {
  if (previous) {
    const observed = platform.service.observe(previous);
    if (observed.state === 'matching') {
      if (!platform.service.unregister(previous)) {
        throw new Problem(PROBLEM_CODE.unavailable, `Failed to unregister previous service definition ${previous.name}`);
      }
    }
  }
  if (!platform.service.register(next)) {
    throw new Problem(PROBLEM_CODE.unavailable, `Failed to register service definition ${next.name}`);
  }
}

export function defaultSwitchRuntime(env: NodeJS.ProcessEnv = process.env): SwitchRuntime {
  const stopService = (retryHint: string) => async (journal: MigrationJournal) => {
    const def = installationServiceFor(journal.workspace, env);
    if (def) {
      const observed = platform.service.observe(def);
      if (observed.state === 'matching' && observed.running) {
        if (!platform.service.stop(def)) {
          throw new Problem(PROBLEM_CODE.unavailable, `Failed to stop service ${def.name}`);
        }
      }
      const deadline = performance.now() + 15_000;
      while (performance.now() < deadline) {
        if (!(await probeLocalServer(journal.workspace))) break;
        await delay(150);
      }
    }
    if (await probeLocalServer(journal.workspace)) {
      throw new Problem(
        PROBLEM_CODE.conflict,
        `Server for ${journal.workspace} is still running and not managed by a registered service. Stop it manually, then run \`${retryHint}\`.`,
      );
    }
    if (existsSync(join(journal.workspace, '.alpacawork', 'alpacawork.sqlite'))) {
      assertControlWriterAvailable(journal.workspace);
    }
  };

  const startService = async (journal: MigrationJournal) => {
    if (!journal.serviceWasRunning) return;
    const def = installationServiceFor(journal.workspace, env);
    if (!def) return;
    if (!platform.service.start(def)) {
      throw new Problem(PROBLEM_CODE.unavailable, `Failed to start service ${def.name}`);
    }
  };

  return {
    probeServer: probeLocalServer,
    quiesceServer: async (url: string) => {
      const response = await fetch(new URL('/api/runtime/quiesce', url), {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        throw new Problem(PROBLEM_CODE.unavailable, `Failed to quiesce running server (${response.status})`);
      }
    },
    resumeServer: async (url: string) => {
      try {
        await fetch(new URL('/api/runtime/resume', url), {
          method: 'POST',
          signal: AbortSignal.timeout(10_000),
        });
      } catch { /* older 0.1.x servers have no resume endpoint; best-effort */ }
    },
    stopOldServer: stopService('alpacawork migrate switch --resume'),
    stopNewServer: stopService('alpacawork migrate back'),
    startOldServer: startService,
    startNewServer: startService,
    updateServiceDefinition: async (next, previous) => {
      replaceOsServiceDefinition(next, previous);
    },
    restoreServiceDefinition: async (previous, current) => {
      replaceOsServiceDefinition(previous, current);
    },
    verifyNewServerReadiness: async (workspace: string) => {
      const def = installationServiceFor(workspace, env);
      if (!def) return;
      const deadline = performance.now() + 30_000;
      while (performance.now() < deadline) {
        const live = await probeLocalServer(workspace);
        if (live) {
          try {
            const response = await fetch(new URL('/api/runtime/readiness', live.url), { signal: AbortSignal.timeout(3_000) });
            if (response.ok) {
              const ready = await response.json() as { state?: string; migrationVerify?: boolean };
              if (ready.state === 'accepting' && ready.migrationVerify === true) return;
            }
          } catch { /* retry until deadline */ }
        }
        await delay(200);
      }
      throw new Problem(PROBLEM_CODE.unavailable, 'New server did not become ready in migration verification mode within 30s');
    },
  };
}

function isManagedReleasePath(releasesDir: string | null, releasePath: string | null): boolean {
  if (!releasesDir || !releasePath) return false;
  return dirname(resolve(releasePath)) === resolve(releasesDir) && existsSync(releasePath);
}

/**
 * Single authoritative rollback Owner shared by:
 * - automatic rollback on mid-switch failure
 * - `alpacawork migrate switch --rollback`
 * - `alpacawork migrate back`
 */
export async function rollbackSwitch(
  journal: MigrationJournal,
  runtime: SwitchRuntime,
  say: (line: string) => void = () => {},
): Promise<MigrationJournal> {
  say(`Rolling back migration ${journal.migrationId} from phase "${journal.phase}"...`);
  const workspace = resolve(journal.workspace);
  const nextWorkspace = resolve(journal.nextWorkspace);
  const oldWorkspace = resolve(journal.oldWorkspace);
  const journalFile = migrationJournalPath(workspace);

  // If nothing was stopped or moved yet (`copied` / `paused` and no `oldWorkspace`), never stop
  // an unmanaged server — simply resume admission if possible and clear the journal phase.
  const nothingMovedOrStopped = (journal.phase === 'copied' || journal.phase === 'paused') && !existsSync(oldWorkspace);
  if (nothingMovedOrStopped) {
    const live = await runtime.probeServer(workspace);
    if (live && runtime.resumeServer) {
      say(`Resuming admission on running server at ${live.url}...`);
      await runtime.resumeServer(live.url);
    }
    removeVerifyMarker(workspace);
    const rolledBack: MigrationJournal = {
      ...journal,
      phase: 'rolled_back',
      rolledBackAt: new Date().toISOString(),
      movedRootEntries: [],
      movedDataEntries: [],
      placedPriorDocs: [],
      lastError: undefined,
    };
    writeMigrationJournal(journalFile, rolledBack);
    say('Rollback complete. Original 0.1.x workspace was untouched.');
    return rolledBack;
  }

  // Only stop the new server when we may have swapped or started it.
  if (journal.phase === 'swapped' || journal.phase === 'verifying' || existsSync(oldWorkspace)) {
    await runtime.stopNewServer(journal);
  }

  // Restore managed release pointers (`current` and `previous`) if we switched them.
  if (isManagedReleasePath(journal.releasesDir, journal.previousRelease)) {
    const unlock = holdReleases(journal.releasesDir!);
    try {
      point(journal.releasesDir!, 'current', journal.previousRelease);
      if (journal.previousBeforeSwitch !== undefined) {
        point(journal.releasesDir!, 'previous', journal.previousBeforeSwitch);
      }
    } finally {
      unlock();
    }
  }

  // Reverse the directory swap if oldWorkspace exists.
  // Always select entries to move back using the single `classifyWorkspaceEntries` rule rather
  // than trusting `journal.moved*Entries`, so a crash right after renameSync never loses moved data.
  if (existsSync(oldWorkspace)) {
    const oldDataDir = join(oldWorkspace, '.alpacawork');
    mkdirSync(oldDataDir, { recursive: true });
    if (existsSync(workspace)) {
      const currentEntries = classifyWorkspaceEntries(workspace);
      for (const name of [...currentEntries.data.moved].reverse()) {
        const from = join(workspace, '.alpacawork', name);
        const to = join(oldDataDir, name);
        if (existsSync(from) && !existsSync(to)) {
          renameSync(from, to);
        }
      }
      journal.movedDataEntries = [];
      writeMigrationJournal(journalFile, journal);

      for (const name of [...currentEntries.root.moved].reverse()) {
        const from = join(workspace, name);
        const to = join(oldWorkspace, name);
        if (existsSync(from) && !existsSync(to)) {
          renameSync(from, to);
        }
      }
      journal.movedRootEntries = [];
      writeMigrationJournal(journalFile, journal);

      removeVerifyMarker(workspace);
      if (existsSync(nextWorkspace)) {
        assertNoMovedEntriesIn(nextWorkspace, 'migrate rollback');
        rmSync(nextWorkspace, { recursive: true, force: true });
      }
      renameSync(workspace, nextWorkspace);
    }
    renameSync(oldWorkspace, workspace);
  } else {
    removeVerifyMarker(workspace);
  }

  // Restore installation record and OS service definition back to the prior 0.1.x values.
  if (journal.previousInstallation && journal.installationRecordPath) {
    say('Restoring installation record to prior 0.1.x values...');
    await saveInstallationRecord(journal.installationRecordPath, journal.previousInstallation, {
      readIdentity: readLegacyWorkspaceIdentity,
    });
  }
  if (journal.previousServiceDefinition) {
    say('Restoring OS service definition to prior 0.1.x values...');
    await runtime.restoreServiceDefinition(journal.previousServiceDefinition, journal.targetServiceDefinition ?? null);
  }

  if (journal.serviceWasRunning) {
    await runtime.startOldServer(journal);
  }

  const rolledBack: MigrationJournal = {
    ...journal,
    phase: 'rolled_back',
    rolledBackAt: new Date().toISOString(),
    movedRootEntries: [],
    movedDataEntries: [],
    placedPriorDocs: [],
    lastError: undefined,
  };
  writeMigrationJournal(journalFile, rolledBack);
  say('Rollback complete. Original 0.1.x workspace is restored.');
  return rolledBack;
}

export type MigrateSwitchResult =
  | {
      switched: false;
      reason: 'confirmation_required' | 'cancelled' | 'eof' | 'invalid_input' | 'interrupted' | 'not_terminal';
      confirm?: string;
      plan?: Record<string, unknown>;
    }
  | {
      switched: false;
      rolledBack: true;
      workspace: string;
      journal: MigrationJournal;
    }
  | {
      switched: true;
      workspace: string;
      oldWorkspace: string;
      journalPath: string;
      journal: MigrationJournal;
    };

export async function runMigrateSwitch(options: {
  workspace?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  confirm?: string;
  yes?: boolean;
  resume?: boolean;
  rollback?: boolean;
  waitTimeoutMs?: number;
  transform?: MigrateDataTransform;
  runtime?: SwitchRuntime;
  terminal?: InstallationTerminal;
  say?: (line: string) => void;
  /** Disable automatic rollback on error so tests can inspect interrupted journal phases and test --resume / --rollback. */
  skipAutoRollback?: boolean;
} = {}): Promise<MigrateSwitchResult> {
  const env = options.env ?? process.env;
  assertNotInsideRun(env, 'switch');

  const say = options.say ?? (() => {});
  const transform = options.transform ?? v020DataTransform;
  const runtime = options.runtime ?? defaultSwitchRuntime(env);
  const resolved = resolveMigrationTarget({ workspace: options.workspace, cwd: options.cwd, env });
  const workspace = resolve(resolved.workspace);
  const nextWorkspace = nextWorkspacePath(workspace);
  const oldWorkspace = oldWorkspacePath(workspace);
  const journalFile = migrationJournalPath(workspace);
  const existing = readMigrationJournal(journalFile);

  if (options.rollback) {
    if (!existing || !ROLLBACKABLE_SWITCH_PHASES.includes(existing.phase)) {
      throw new Problem(
        PROBLEM_CODE.conflict,
        existing
          ? `Cannot roll back migration from phase "${existing.phase}"`
          : `No in-progress migration journal found at ${journalFile}`,
      );
    }
    const rolledBack = await rollbackSwitch(existing, runtime, say);
    return { switched: false, rolledBack: true, workspace, journal: rolledBack };
  }

  let journal: MigrationJournal;
  let legacyFieldUsageForReport: readonly LegacyFieldFinding[] = [];

  if (existing && IN_PROGRESS_SWITCH_PHASES.includes(existing.phase)) {
    if (!options.resume) {
      throw new Problem(
        PROBLEM_CODE.conflict,
        `A previous migrate switch stopped at phase "${existing.phase}" (${existing.lastError ?? 'interrupted'}). Run \`alpacawork migrate switch --resume\` to continue or \`alpacawork migrate switch --rollback\` to restore 0.1.x.`,
        { phase: existing.phase, journalPath: journalFile },
      );
    }
    journal = existing;
    say(`Resuming migrate switch from phase "${journal.phase}"...`);
  } else if (existing?.phase === 'verifying') {
    throw new Problem(
      PROBLEM_CODE.conflict,
      'Workspace is already in migration verification mode. Run `alpacawork migrate open` to start normal operation or `alpacawork migrate back` to restore 0.1.x.',
    );
  } else {
    if (options.resume) {
      throw new Problem(PROBLEM_CODE.notFound, 'No interrupted migration switch to resume');
    }

    // Fresh switch preflight
    const manifestFile = copyManifestPath(nextWorkspace);
    if (!existsSync(nextWorkspace) || !existsSync(manifestFile)) {
      throw new Problem(
        PROBLEM_CODE.notFound,
        `No staged 0.2.0 copy found at ${nextWorkspace}. Run \`alpacawork migrate copy\` and \`alpacawork migrate verify\` first.`,
      );
    }
    const plan = runMigratePlan({ workspace, cwd: options.cwd, env, includeWorkspaceSize: false });
    legacyFieldUsageForReport = plan.legacyFieldUsage;
    if (plan.db.kind !== '0.1.15') {
      throw new Problem(PROBLEM_CODE.conflict, plan.db.message, { db: plan.db });
    }
    if (plan.priorDocCollisions.length > 0) {
      throw new Problem(
        PROBLEM_CODE.conflict,
        `Cannot switch: ${plan.priorDocCollisions.length} task(s) already contain migration/0.1-deliverables.md (${plan.priorDocCollisions.join(', ')})`,
      );
    }
    if (plan.danglingRunReferences.length > 0) {
      throw new Problem(
        PROBLEM_CODE.conflict,
        `Cannot switch: ${plan.danglingRunReferences.length} column(s) contain Run IDs missing from runs table`,
        { danglingRunReferences: plan.danglingRunReferences },
      );
    }
    if (!plan.sameFilesystemRename) {
      throw new Problem(
        PROBLEM_CODE.conflict,
        `Staged copy parent and workspace must be on the same filesystem for atomic rename.`,
      );
    }

    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as CopyManifest;
    const transition = planInstallationTransition(resolved, manifest.targetRelease);
    const preview = {
      action: 'migrate_switch',
      workspace,
      nextWorkspace,
      oldWorkspace,
      fromVersion: manifest.fromVersion,
      toVersion: manifest.toVersion,
      targetRelease: manifest.targetRelease,
      previousRelease: resolved.currentRelease,
      service: resolved.installation?.service?.name ?? null,
    };
    const confirmation = deployConfirmation(preview);
    const isTTY = Boolean((options.terminal?.input ?? process.stdin).isTTY && (options.terminal?.output ?? process.stdout).isTTY);

    if (options.confirm !== undefined) {
      assertDeployConfirmation(preview, options.confirm);
    } else if (!isTTY) {
      return { switched: false, reason: 'confirmation_required', confirm: confirmation, plan: preview };
    } else {
      const approved = await confirmPrompt(
        {
          title: `Switch workspace to alpacawork ${manifest.toVersion} (verification mode)`,
          rows: [
            `Workspace:      ${workspace}`,
            `Staged copy:    ${nextWorkspace}`,
            `Old backup:     ${oldWorkspace}`,
            `Version:        ${manifest.fromVersion} -> ${manifest.toVersion}`,
            `Verify mode:    read-only until \`alpacawork migrate open\` or clicking "Start using"`,
          ],
        },
        options.terminal,
        { yes: options.yes },
      );
      if (!approved.approved) {
        return { switched: false, reason: approved.reason };
      }
    }

    const liveBefore = await runtime.probeServer(workspace);
    const serviceDef = transition.serviceBefore;
    const serviceRunning = serviceDef ? platform.service.observe(serviceDef).running : liveBefore !== null;
    const previousBeforeSwitch = resolved.releasesDir ? linkTarget(resolved.releasesDir, 'previous') : null;

    journal = {
      version: 1,
      migrationId: randomUUID(),
      workspace,
      nextWorkspace,
      oldWorkspace,
      fromVersion: manifest.fromVersion,
      toVersion: manifest.toVersion,
      phase: 'copied',
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      targetRelease: manifest.targetRelease,
      previousRelease: resolved.currentRelease,
      previousBeforeSwitch,
      releasesDir: resolved.releasesDir,
      installationRecordPath: transition.recordPath,
      previousInstallation: transition.before,
      targetInstallation: transition.after,
      previousServiceDefinition: transition.serviceBefore,
      targetServiceDefinition: transition.serviceAfter,
      serviceName: resolved.installation?.service?.name ?? null,
      serviceWasRunning: serviceRunning,
      movedRootEntries: [],
      movedDataEntries: [],
      placedPriorDocs: [],
    };
    writeMigrationJournal(journalFile, journal);
  }

  const phaseOrder: Record<MigrationPhase, number> = {
    copied: 0,
    paused: 1,
    stopped: 2,
    delta_copied: 3,
    swapped: 4,
    verifying: 5,
    opened: 6,
    rolled_back: 0,
  };
  const needsPhase = (p: MigrationPhase) => phaseOrder[journal.phase] < phaseOrder[p];

  try {
    // Phase 1: paused — quiesce running server and wait for unfinished Runs
    if (needsPhase('paused')) {
      const live = await runtime.probeServer(workspace);
      if (live) {
        say(`Quiescing running server at ${live.url}...`);
        await runtime.quiesceServer(live.url);
      }
      await waitForRunsToFinish(workspace, options.waitTimeoutMs ?? 300_000, say);
      journal.phase = 'paused';
      writeMigrationJournal(journalFile, journal);
      await runtime.afterPhase?.('paused', journal);
    }

    // Phase 2: stopped — stop old server and checkpoint SQLite WAL files
    if (needsPhase('stopped')) {
      say('Stopping old server and checkpointing SQLite databases...');
      await runtime.stopOldServer(journal);
      checkpointSqlite(join(workspace, '.alpacawork', 'alpacawork.sqlite'));
      checkpointSqlite(join(workspace, '.alpacawork', 'host.sqlite'));
      journal.phase = 'stopped';
      writeMigrationJournal(journalFile, journal);
      await runtime.afterPhase?.('stopped', journal);
    }

    // Phase 3: delta_copied — re-run `copy` rebuild once from the stopped DB (keeping existing blobs by digest),
    // verify via the single verify Owner, and write the final `migration-report.md` so it survives cutover.
    if (needsPhase('delta_copied')) {
      say('Rebuilding staged copy from stopped database and verifying...');
      const { manifest: updatedManifest } = await buildStagedCopy({
        workspace,
        nextWorkspace,
        targetRelease: journal.targetRelease,
        releasesDir: journal.releasesDir,
        transform,
        preserveBlobs: true,
        say,
      });

      const finalVerification = await verifyStagedCopyAndWriteReport({
        workspace,
        nextWorkspace,
        manifest: updatedManifest,
        transform,
        legacyFieldUsage: legacyFieldUsageForReport,
      });
      if (!finalVerification.ok) {
        throw new Problem(
          PROBLEM_CODE.conflict,
          `Final migration verification failed: ${finalVerification.failures.join('; ')}`,
          { failures: finalVerification.failures, reportPath: finalVerification.reportPath },
        );
      }

      const collisions = scanPriorDocCollisions(workspace, listStagedPriorDocTaskIds(nextWorkspace));
      if (collisions.length > 0) {
        throw new Problem(PROBLEM_CODE.conflict, `Prior-value document collision(s): ${collisions.join(', ')}`);
      }

      journal.phase = 'delta_copied';
      writeMigrationJournal(journalFile, journal);
      await runtime.afterPhase?.('delta_copied', journal);
    }

    // Phase 4: swapped — atomic directory swap + move non-recreated entries + release links + installation record & service definition
    if (needsPhase('swapped')) {
      say('Swapping workspace directories into verification mode...');
      if (existsSync(nextWorkspace) && !existsSync(oldWorkspace)) {
        writeVerifyMarker(nextWorkspace, {
          version: 1,
          migrationId: journal.migrationId,
          startedAt: journal.startedAt,
          fromVersion: journal.fromVersion,
          toVersion: journal.toVersion,
          journalPath: journalFile,
        });
        renameSync(workspace, oldWorkspace);
        renameSync(nextWorkspace, workspace);
      } else if (existsSync(oldWorkspace) && existsSync(nextWorkspace) && !existsSync(workspace)) {
        renameSync(nextWorkspace, workspace);
      }

      // Move all non-recreated root and .alpacawork entries from oldWorkspace into workspace.
      const entries = classifyWorkspaceEntries(oldWorkspace);
      for (const name of entries.root.moved) {
        const from = join(oldWorkspace, name);
        const to = join(workspace, name);
        if (existsSync(from) && !existsSync(to)) {
          renameSync(from, to);
          if (!journal.movedRootEntries.includes(name)) {
            journal.movedRootEntries.push(name);
            writeMigrationJournal(journalFile, journal);
          }
        }
      }
      const targetDataDir = join(workspace, '.alpacawork');
      mkdirSync(targetDataDir, { recursive: true });
      for (const name of entries.data.moved) {
        const from = join(oldWorkspace, '.alpacawork', name);
        const to = join(targetDataDir, name);
        if (existsSync(from) && !existsSync(to)) {
          renameSync(from, to);
          if (!journal.movedDataEntries.includes(name)) {
            journal.movedDataEntries.push(name);
            writeMigrationJournal(journalFile, journal);
          }
        }
      }

      // Switch managed release links if targetRelease lives inside releasesDir.
      if (isManagedReleasePath(journal.releasesDir, journal.targetRelease)) {
        const unlock = holdReleases(journal.releasesDir!);
        try {
          if (journal.previousRelease && journal.previousRelease !== journal.targetRelease) {
            point(journal.releasesDir!, 'previous', journal.previousRelease);
          }
          point(journal.releasesDir!, 'current', journal.targetRelease);
        } finally {
          unlock();
        }
      }

      // Update installation record and OS service definition to the 0.2.0 values.
      if (journal.targetInstallation && journal.installationRecordPath) {
        say('Updating installation record for 0.2.0...');
        await saveInstallationRecord(journal.installationRecordPath, journal.targetInstallation);
      }
      if (journal.targetServiceDefinition) {
        say('Updating OS service definition for 0.2.0...');
        await runtime.updateServiceDefinition(journal.targetServiceDefinition, journal.previousServiceDefinition ?? null);
      }

      journal.phase = 'swapped';
      writeMigrationJournal(journalFile, journal);
      await runtime.afterPhase?.('swapped', journal);
    }

    // Phase 5: verifying — start new server in read-only verification mode
    if (needsPhase('verifying')) {
      if (journal.serviceWasRunning) {
        say('Starting new server in read-only verification mode...');
        await runtime.startNewServer(journal);
        await runtime.verifyNewServerReadiness(workspace);
      }
      journal.phase = 'verifying';
      journal.lastError = undefined;
      writeMigrationJournal(journalFile, journal);
      await runtime.afterPhase?.('verifying', journal);
    }

    return { switched: true, workspace, oldWorkspace, journalPath: journalFile, journal };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    journal.lastError = message;
    writeMigrationJournal(journalFile, journal);

    if (!options.skipAutoRollback) {
      try {
        await rollbackSwitch(journal, runtime, say);
      } catch (rollbackError) {
        const rbMessage = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
        journal.lastError = `${message} (auto-rollback also failed: ${rbMessage})`;
        writeMigrationJournal(journalFile, journal);
        throw new Problem(
          PROBLEM_CODE.unavailable,
          `Migration switch failed at phase "${journal.phase}" (${message}) and automatic rollback also failed (${rbMessage}). Inspect ${journalFile} and run \`alpacawork migrate switch --rollback\` or \`--resume\`.`,
          { phase: journal.phase, journalPath: journalFile },
          { cause: error },
        );
      }
    }
    throw error;
  }
}
