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
import { assertControlWriterAvailable, syncFile } from '@alpacawork/db';
import { confirmPrompt, type InstallationTerminal } from '../installation/confirmation.js';
import { assertDeployConfirmation, deployConfirmation } from '../installation/deploy.js';
import { serviceDefinition } from '../installation/setup.js';
import { InstallationStore, installationPath, type Installation } from '../installation/store.js';
import { loadJournal, migrationCommittedJournal, saveJournal, type SwitchJournal } from '../release/journal.js';
import { holdReleases, linkTarget, point } from '../release/layout.js';
import { buildStagedCopy } from './copy.js';
import { detectReleaseRecordsBlockers, runMigratePlan, type LegacyFieldFinding } from './plan.js';
import { assertNotInsideRun, planInstallationTransition, probeLocalServer, resolveMigrationTarget } from './resolve.js';
import {
  assertNoMovedEntriesIn,
  classifyWorkspaceEntries,
  copyManifestPath,
  detachedReleaseSwitchJournalPath,
  hasTable,
  isLegacyReleaseJournal,
  listStagedPriorDocTaskIds,
  migrationJournalPath,
  nextWorkspacePath,
  oldWorkspacePath,
  readMigrationJournal,
  releaseJournalDigest,
  releaseSwitchJournalPath,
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
    if (!hasTable(db, 'runs')) return 0;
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

async function saveInstallationRecord(recordPath: string, next: Installation): Promise<void> {
  const store = new InstallationStore(recordPath);
  await store.locked(async (_before, publish) => {
    publish(next);
  });
}

/** Write the 0.1.x record bytes back verbatim under the installation lock. */
async function restoreInstallationBytes(recordPath: string, base64: string): Promise<void> {
  const store = new InstallationStore(recordPath);
  await store.locked(async () => {
    platform.files.writePrivate(store.path, Buffer.from(base64, 'base64'));
  });
}

function isThisHandover(journal: SwitchJournal | null, expected: SwitchJournal): boolean {
  return !!journal && journal.version === expected.version && journal.opId === expected.opId
    && journal.workspace === expected.workspace && journal.old === expected.old && journal.target === expected.target
    && journal.previous === expected.previous && journal.skillsWriteStarted === expected.skillsWriteStarted
    && journal.phase === expected.phase && journal.schema === expected.schema;
}

function readJournalOpId(path: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { opId?: unknown };
    return typeof raw.opId === 'string' ? raw.opId : null;
  } catch { return null; }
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
        { unmanagedRunningServer: true },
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
    stopOldServer: stopService('npx alpacawork@0.2.0 migrate switch --resume'),
    stopNewServer: stopService('npx alpacawork@0.2.0 migrate back'),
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

export type RollbackSwitchResult = {
  journal: MigrationJournal;
  restartRequired: boolean;
  restartNotice?: string;
};

/**
 * Single authoritative rollback Owner shared by:
 * - automatic rollback on mid-switch failure
 * - `alpacawork migrate switch --rollback`
 * - `alpacawork migrate back`
 *
 * Uses one path regardless of phase: stops whichever server needs stopping (including a quiesced
 * 0.1.15 server, which has no resume endpoint and must be restarted to accept writes again),
 * restores release links / directories / installation record / OS service definition if changed,
 * and restarts the 0.1.x server when managed (or explicitly instructs manual restart otherwise).
 */
export async function rollbackSwitch(
  journal: MigrationJournal,
  runtime: SwitchRuntime,
  say: (line: string) => void = () => {},
): Promise<RollbackSwitchResult> {
  say(`Rolling back migration ${journal.migrationId} from phase "${journal.phase}"...`);
  const workspace = resolve(journal.workspace);
  const nextWorkspace = resolve(journal.nextWorkspace);
  const oldWorkspace = resolve(journal.oldWorkspace);
  const journalFile = migrationJournalPath(workspace);
  let restartRequired = false;

  // 1. Stop the active server so files can be restored or a quiesced 0.1.15 server can be restarted cleanly.
  if (journal.phase === 'swapped' || journal.phase === 'verifying' || existsSync(oldWorkspace)) {
    await runtime.stopNewServer(journal);
  } else if (journal.phase === 'paused') {
    const live = await runtime.probeServer(workspace);
    if (live) {
      try {
        await runtime.stopOldServer(journal);
      } catch (error) {
        const detail = error instanceof Problem ? (error.detail as { unmanagedRunningServer?: boolean } | undefined) : undefined;
        if (detail?.unmanagedRunningServer) {
          restartRequired = true;
        } else {
          throw error;
        }
      }
    }
  }

  // 2. Restore managed release pointers (`current` and `previous`) if we switched them,
  // and put the 0.1.x release journal back over the committed 0.2.0 journal.
  if (journal.releasesDir) {
    const releasesDir = journal.releasesDir;
    const releaseJournal = releaseSwitchJournalPath(releasesDir);
    const detachedJournal = detachedReleaseSwitchJournalPath(releasesDir);
    const digest = journal.legacyReleaseJournalSha256 ?? null;
    const restorePointers = isManagedReleasePath(releasesDir, journal.previousRelease);
    if (restorePointers || digest !== null || journal.releaseJournalHandedOver || existsSync(releaseJournal) || existsSync(detachedJournal)) {
      const unlock = holdReleases(releasesDir);
      try {
        if (restorePointers) {
          point(releasesDir, 'current', journal.previousRelease);
          if (journal.previousBeforeSwitch !== undefined) {
            point(releasesDir, 'previous', journal.previousBeforeSwitch);
          }
        }
        if (digest !== null) {
          if (existsSync(detachedJournal)) {
            if (!isLegacyReleaseJournal(detachedJournal, digest)) {
              throw new Problem(PROBLEM_CODE.conflict, `Detached release switch journal ${detachedJournal} no longer matches this migration; refusing to restore it.`);
            }
            if (existsSync(releaseJournal) && readJournalOpId(releaseJournal) !== journal.migrationId
                && !isLegacyReleaseJournal(releaseJournal, digest)) {
              throw new Problem(PROBLEM_CODE.conflict, `Release switch journal ${releaseJournal} is not this migration's committed journal; refusing to replace it.`);
            }
            platform.files.replace(detachedJournal, releaseJournal);
            syncFile(releasesDir);
          } else if (!isLegacyReleaseJournal(releaseJournal, digest)) {
            throw new Problem(PROBLEM_CODE.conflict, `Release switch journal ${releaseJournal} no longer matches this migration; cannot restore the 0.1.x journal.`);
          }
        } else if (existsSync(detachedJournal)) {
          throw new Problem(PROBLEM_CODE.conflict, `Unexpected detached release switch journal ${detachedJournal}; refusing to restore the 0.1.x journal.`);
        } else if (existsSync(releaseJournal)) {
          if (readJournalOpId(releaseJournal) !== journal.migrationId) {
            throw new Problem(PROBLEM_CODE.conflict, `Release switch journal ${releaseJournal} is not this migration's committed journal; refusing to remove it.`);
          }
          rmSync(releaseJournal, { force: true });
          syncFile(releasesDir);
        }
      } finally {
        unlock();
      }
    }
  }

  // 3. Reverse the directory swap if oldWorkspace exists.
  // Restore ONLY entries from the move list recorded BEFORE renameSync (plannedMove*Entries),
  // falling back to moved*Entries if absent, so a crash mid-swap never loses moved data and
  // brand-new 0.2.0-only files are never moved back into 0.1.x.
  if (existsSync(oldWorkspace)) {
    const oldDataDir = join(oldWorkspace, '.alpacawork');
    mkdirSync(oldDataDir, { recursive: true });
    if (existsSync(workspace)) {
      const dataToRestore = journal.plannedMoveDataEntries ?? journal.movedDataEntries;
      for (const name of [...dataToRestore].reverse()) {
        const from = join(workspace, '.alpacawork', name);
        const to = join(oldDataDir, name);
        if (existsSync(from) && !existsSync(to)) {
          renameSync(from, to);
        }
      }
      journal.movedDataEntries = [];
      writeMigrationJournal(journalFile, journal);

      const rootToRestore = journal.plannedMoveRootEntries ?? journal.movedRootEntries;
      for (const name of [...rootToRestore].reverse()) {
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

  // 4. Restore installation record and OS service definition back to the prior 0.1.x values.
  if (journal.installationRecordPath && journal.previousInstallationBytesBase64) {
    say('Restoring installation record to prior 0.1.x bytes...');
    await restoreInstallationBytes(journal.installationRecordPath, journal.previousInstallationBytesBase64);
  }
  if (journal.previousServiceDefinition) {
    say('Restoring OS service definition to prior 0.1.x values...');
    await runtime.restoreServiceDefinition(journal.previousServiceDefinition, journal.targetServiceDefinition ?? null);
  }

  // 5. Restart the 0.1.x server when it was running before switch (restarting clears quiesce on 0.1.15).
  if (!restartRequired && journal.serviceWasRunning) {
    await runtime.startOldServer(journal);
    if (!journal.previousServiceDefinition && !journal.serviceName && !(await runtime.probeServer(workspace))) {
      restartRequired = true;
    }
  }

  const rolledBack: MigrationJournal = {
    ...journal,
    phase: 'rolled_back',
    rolledBackAt: new Date().toISOString(),
    plannedMoveRootEntries: undefined,
    plannedMoveDataEntries: undefined,
    movedRootEntries: [],
    movedDataEntries: [],
    placedPriorDocs: [],
    lastError: undefined,
  };
  writeMigrationJournal(journalFile, rolledBack);

  if (restartRequired) {
    const restartNotice = journal.phase === 'paused'
      ? 'Rollback complete, but the 0.1.x server is not managed by a registered service and remains paused (refusing writes). Stop the running 0.1.x server process and restart it manually (e.g., `alpacawork start`).'
      : 'Rollback complete. Restart the 0.1.x server manually to resume normal operation (e.g., `alpacawork start`).';
    say(restartNotice);
    return { journal: rolledBack, restartRequired: true, restartNotice };
  }

  say('Rollback complete. Original 0.1.x workspace is restored.');
  return { journal: rolledBack, restartRequired: false };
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
      restartRequired: boolean;
      restartNotice?: string;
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
    const rolled = await rollbackSwitch(existing, runtime, say);
    return {
      switched: false,
      rolledBack: true,
      workspace,
      journal: rolled.journal,
      restartRequired: rolled.restartRequired,
      restartNotice: rolled.restartNotice,
    };
  }

  let journal: MigrationJournal;
  let legacyFieldUsageForReport: readonly LegacyFieldFinding[] = [];

  if (existing && IN_PROGRESS_SWITCH_PHASES.includes(existing.phase)) {
    if (!options.resume) {
      throw new Problem(
        PROBLEM_CODE.conflict,
        `A previous migrate switch stopped at phase "${existing.phase}" (${existing.lastError ?? 'interrupted'}). Run \`npx alpacawork@0.2.0 migrate switch --resume\` to continue or \`npx alpacawork@0.2.0 migrate switch --rollback\` to restore 0.1.x.`,
        { phase: existing.phase, journalPath: journalFile },
      );
    }
    journal = existing;
    say(`Resuming migrate switch from phase "${journal.phase}"...`);
  } else if (existing?.phase === 'verifying') {
    throw new Problem(
      PROBLEM_CODE.conflict,
      'Workspace is already in migration verification mode. Run `npx alpacawork@0.2.0 migrate open` to start normal operation or `npx alpacawork@0.2.0 migrate back` to restore 0.1.x.',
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
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as CopyManifest;
    const legacyReleaseJournalSha256 = releaseJournalDigest(resolved.releasesDir);
    const plan = runMigratePlan({ workspace, cwd: options.cwd, env, includeWorkspaceSize: false, targetRelease: manifest.targetRelease });
    if (plan.releaseRecordsBlockers.length > 0) {
      throw new Problem(PROBLEM_CODE.conflict, plan.releaseRecordsBlockers.join('\n'), {
        blockers: plan.releaseRecordsBlockers,
        releasesDir: resolved.releasesDir,
      });
    }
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

    const transition = planInstallationTransition(resolved, manifest.targetRelease);
    const previousInstallationBytesBase64 = transition.before
      ? readFileSync(transition.recordPath).toString('base64') : null;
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
      legacyReleaseJournalSha256,
      installationRecordPath: transition.recordPath,
      previousInstallationBytesBase64,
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
    // Phase 1: paused — record `paused` before sending quiesce so the single rollback path
    // always stops and restarts 0.1.15 if waiting for Runs times out (and --resume re-checks Runs).
    if (phaseOrder[journal.phase] <= phaseOrder.paused) {
      if (journal.phase !== 'paused') {
        journal.phase = 'paused';
        writeMigrationJournal(journalFile, journal);
      }
      const live = await runtime.probeServer(workspace);
      if (live) {
        say(`Quiescing running server at ${live.url}...`);
        await runtime.quiesceServer(live.url);
      }
      await waitForRunsToFinish(workspace, options.waitTimeoutMs ?? 300_000, say);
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

    // Phase 4: swapped — record move plan before any rename, re-check release records under the
    // releases lock, swap directories, move entries, update release links, installation record & service definition
    if (needsPhase('swapped')) {
      say('Swapping workspace directories into verification mode...');
      if (!journal.plannedMoveRootEntries || !journal.plannedMoveDataEntries) {
        const sourceForPlan = existsSync(oldWorkspace) ? oldWorkspace : workspace;
        const planned = classifyWorkspaceEntries(sourceForPlan);
        journal.plannedMoveRootEntries = [...planned.root.moved];
        journal.plannedMoveDataEntries = [...planned.data.moved];
        writeMigrationJournal(journalFile, journal);
      }

      const releaseLock = journal.releasesDir ? holdReleases(journal.releasesDir) : null;
      try {
        if (journal.releasesDir) {
          const blockers = detectReleaseRecordsBlockers(
            journal.releasesDir,
            workspace,
            journal.targetRelease,
            journal.legacyReleaseJournalSha256,
          );
          if (blockers.length > 0) {
            throw new Problem(PROBLEM_CODE.conflict, blockers.join('\n'), {
              blockers,
              releasesDir: journal.releasesDir,
            });
          }
          if (!isManagedReleasePath(journal.releasesDir, journal.targetRelease)) {
            throw new Problem(
              PROBLEM_CODE.conflict,
              `Target release ${journal.targetRelease ?? '(none)'} is not present inside the releases directory ${journal.releasesDir}; restore it before resuming the switch.`,
              { releasesDir: journal.releasesDir, targetRelease: journal.targetRelease },
            );
          }
        }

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

        // Move all pre-recorded non-recreated root and .alpacawork entries from oldWorkspace into workspace.
        for (const name of journal.plannedMoveRootEntries) {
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
        for (const name of journal.plannedMoveDataEntries) {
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

        if (journal.releasesDir) {
          if (journal.previousRelease && journal.previousRelease !== journal.targetRelease) {
            point(journal.releasesDir, 'previous', journal.previousRelease);
          }
          point(journal.releasesDir, 'current', journal.targetRelease!);

          // Hand the release journal over: keep the 0.1.x journal beside `switch.json`,
          // then publish this migration's committed 0.2.0 journal and locator.
          const released = journal.releasesDir;
          const releaseJournal = releaseSwitchJournalPath(released);
          const detachedJournal = detachedReleaseSwitchJournalPath(released);
          const digest = journal.legacyReleaseJournalSha256 ?? null;
          const handover = migrationCommittedJournal({
            opId: journal.migrationId,
            workspace,
            old: journal.previousRelease,
            target: journal.targetRelease!,
            previous: linkTarget(released, 'previous'),
          });
          const readHandover = () => {
            try { return loadJournal({ releases: released }); } catch { return null; }
          };
          const handoverPresent = isThisHandover(readHandover(), handover);
          if (journal.releaseJournalHandedOver) {
            if (!handoverPresent) {
              throw new Problem(PROBLEM_CODE.conflict, `Committed release switch journal ${releaseJournal} changed after this migration handed it over; refusing to continue.`);
            }
            if (digest !== null && !isLegacyReleaseJournal(detachedJournal, digest)) {
              throw new Problem(PROBLEM_CODE.conflict, `Detached release switch journal ${detachedJournal} no longer matches this migration; refusing to continue.`);
            }
          } else {
            if (digest !== null) {
              if (existsSync(detachedJournal) && !isLegacyReleaseJournal(detachedJournal, digest)) {
                throw new Problem(PROBLEM_CODE.conflict, `Unexpected detached release switch journal ${detachedJournal}; refusing to hand over the release journal.`);
              }
              if (existsSync(releaseJournal)) {
                if (isLegacyReleaseJournal(releaseJournal, digest)) {
                  renameSync(releaseJournal, detachedJournal);
                  syncFile(released);
                } else if (!handoverPresent) {
                  throw new Problem(PROBLEM_CODE.conflict, `Release switch journal ${releaseJournal} changed after migration preflight; refusing to replace it.`);
                }
              }
              if (!isLegacyReleaseJournal(detachedJournal, digest)) {
                throw new Problem(PROBLEM_CODE.conflict, `Detached release switch journal ${detachedJournal} is missing or changed; refusing to hand over the release journal.`);
              }
            } else if (existsSync(detachedJournal)) {
              throw new Problem(PROBLEM_CODE.conflict, `Unexpected detached release switch journal ${detachedJournal}; refusing to hand over the release journal.`);
            } else if (existsSync(releaseJournal) && !handoverPresent) {
              throw new Problem(PROBLEM_CODE.conflict, `Release switch journal ${releaseJournal} is not this migration's committed journal; refusing to replace it.`);
            }
            if (!handoverPresent) saveJournal({ releases: released, workspace }, handover);
            journal.releaseJournalHandedOver = true;
            writeMigrationJournal(journalFile, journal);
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
      } finally {
        releaseLock?.();
      }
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
          `Migration switch failed at phase "${journal.phase}" (${message}) and automatic rollback also failed (${rbMessage}). Inspect ${journalFile} and run \`npx alpacawork@0.2.0 migrate switch --rollback\` or \`--resume\`.`,
          { phase: journal.phase, journalPath: journalFile },
          { cause: error },
        );
      }
    }
    throw error;
  }
}
