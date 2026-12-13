/**
 * Side-by-side 0.2.0 copy (`alpacawork migrate copy`).
 * Owns `buildStagedCopy`, shared by both `migrate copy` (live read-only backup) and
 * `migrate switch` (final rebuild from the stopped 0.1.15 DB while keeping existing blobs by digest).
 */
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { platform, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { readPackageVersion } from '@alpacawork/core/package-version';
import { appRoot } from '../app-paths.js';
import { publishSelfRelease } from '../release/build.js';
import { holdReleases } from '../release/layout.js';
import { runMigratePlan } from './plan.js';
import { currentCliVersion, resolveMigrationTarget } from './resolve.js';
import {
  assertNoMovedEntriesIn,
  copyManifestPath,
  hasTable,
  nextWorkspacePath,
  priorValuesStagingDir,
  readMigrationJournal,
  sha256FileStream,
} from './state.js';
import { v020DataTransform } from './transform-v020.js';
import { ROLLBACKABLE_SWITCH_PHASES, type CopyManifest, type MigrateDataTransform } from './types.js';

export const CORE_COUNT_TABLES = [
  'tasks',
  'task_log',
  'requests',
  'runs',
  'placements',
  'checklist_events',
  'automations',
  'field_defs',
  'project_fields',
  'task_values',
  'task_value_versions',
  'deliverables',
  'deliverable_versions',
  'deliverable_parts',
  'version_parts',
  'blobs',
] as const;

export function readTableCounts(dbPath: string): Record<string, number> {
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 2_000 });
  try {
    const counts: Record<string, number> = {};
    for (const table of CORE_COUNT_TABLES) {
      counts[table] = hasTable(db, table) ? Number(db.prepare(`SELECT count(*) AS n FROM "${table}"`).get()!.n) : 0;
    }
    return counts;
  } finally {
    db.close();
  }
}

/**
 * Copy a live or stopped SQLite DB into destination using SQLite's online backup API.
 * Opens the source read-only so the live 0.1.15 server is never modified or blocked.
 */
export async function backupSqliteReadOnly(sourceDbPath: string, destinationDbPath: string): Promise<void> {
  if (!existsSync(sourceDbPath)) {
    throw new Problem(PROBLEM_CODE.notFound, `Source SQLite database not found: ${sourceDbPath}`);
  }
  const source = new DatabaseSync(sourceDbPath, { readOnly: true, timeout: 5_000 });
  try {
    await backup(source, destinationDbPath);
  } finally {
    source.close();
  }
}

async function installTargetReleaseAlongside(
  releasesDir: string | null,
  say: (line: string) => void,
): Promise<string | null> {
  const selfRoot = appRoot(import.meta.url);
  if (!releasesDir) return selfRoot;
  // Packaged releases carry SOURCE and FORMAT; repo checkouts record selfRoot directly.
  if (!existsSync(join(selfRoot, 'SOURCE')) || !existsSync(join(selfRoot, 'FORMAT'))) {
    return selfRoot;
  }
  const facts = readPackageVersion(selfRoot);
  mkdirSync(releasesDir, { recursive: true });
  const unlock = holdReleases(releasesDir);
  try {
    return await publishSelfRelease(releasesDir, {
      source: facts.source,
      edition: facts.edition,
      targets: facts.targets,
    }, say);
  } finally {
    unlock();
  }
}

export type BuildStagedCopyOptions = {
  workspace: string;
  nextWorkspace: string;
  targetRelease: string | null;
  releasesDir: string | null;
  transform: MigrateDataTransform;
  /** When true (used by `migrate switch`), preserve existing content-addressed blobs under `.alpacawork/blobs`. */
  preserveBlobs: boolean;
  say?: (line: string) => void;
};

/**
 * Single Owner for building `<workspace>.next-0.2.0` from `<workspace>`:
 * backs up SQLite read-only, runs the pluggable transform hook, and writes `copy-manifest.json`.
 * Used by both `migrate copy` and the final rebuild step of `migrate switch`.
 */
export async function buildStagedCopy(options: BuildStagedCopyOptions): Promise<{
  manifestPath: string;
  manifest: CopyManifest;
}> {
  const say = options.say ?? (() => {});
  const workspace = resolve(options.workspace);
  const nextWorkspace = resolve(options.nextWorkspace);
  const nextDataDir = join(nextWorkspace, '.alpacawork');
  const sourceDbPath = join(workspace, '.alpacawork', 'alpacawork.sqlite');
  const targetDbPath = join(nextDataDir, 'alpacawork.sqlite');
  const stagingDir = priorValuesStagingDir(nextWorkspace);

  if (!options.preserveBlobs) {
    assertNoMovedEntriesIn(nextWorkspace, 'migrate copy');
    rmSync(nextWorkspace, { recursive: true, force: true });
  } else {
    // Rebuild DB and migration staging while preserving existing content-addressed blobs.
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      rmSync(`${targetDbPath}${suffix}`, { force: true });
    }
    rmSync(join(nextDataDir, 'migration'), { recursive: true, force: true });
  }
  mkdirSync(stagingDir, { recursive: true });

  say(`Backing up ${sourceDbPath} -> ${targetDbPath}`);
  await backupSqliteReadOnly(sourceDbPath, targetDbPath);

  // Measure source row counts and SHA-256 from the point-in-time backup snapshot before transform,
  // never from the live source DB (which may have WAL frames or concurrent writes).
  const sourceCounts = readTableCounts(targetDbPath);
  const sourceDbSha256 = sha256FileStream(targetDbPath).digest;

  say(`Running migration transform (${options.transform.id})`);
  const transformSummary = await options.transform.transform({
    sourceWorkspace: workspace,
    targetWorkspace: nextWorkspace,
    targetDbPath,
    stagingPriorValuesDir: stagingDir,
  });

  const targetCounts = readTableCounts(targetDbPath);
  const targetDbSha256 = sha256FileStream(targetDbPath).digest;

  const manifest: CopyManifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    sourceWorkspace: workspace,
    nextWorkspace,
    fromVersion: '0.1.15',
    toVersion: currentCliVersion(),
    targetRelease: options.targetRelease,
    releasesDir: options.releasesDir,
    sourceDbSha256,
    targetDbSha256,
    sourceCounts,
    targetCounts,
    transformId: options.transform.id,
    transformSummary,
  };

  const manifestFile = copyManifestPath(nextWorkspace);
  platform.files.writePrivate(manifestFile, JSON.stringify(manifest, null, 2) + '\n');

  return { manifestPath: manifestFile, manifest };
}

export type MigrateCopyResult = {
  ok: true;
  workspace: string;
  nextWorkspace: string;
  targetRelease: string | null;
  manifestPath: string;
  manifest: CopyManifest;
};

export async function runMigrateCopy(options: {
  workspace?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  transform?: MigrateDataTransform;
  say?: (line: string) => void;
} = {}): Promise<MigrateCopyResult> {
  const say = options.say ?? (() => {});
  const transform = options.transform ?? v020DataTransform;
  const resolved = resolveMigrationTarget(options);
  const workspace = resolve(resolved.workspace);

  const journal = readMigrationJournal(workspace);
  if (journal && ROLLBACKABLE_SWITCH_PHASES.includes(journal.phase)) {
    throw new Problem(
      PROBLEM_CODE.conflict,
      `A migration switch is already in phase "${journal.phase}". Resume or roll back the switch before running migrate copy again.`,
      { phase: journal.phase },
    );
  }

  const plan = runMigratePlan({ workspace, cwd: options.cwd, env: options.env, includeWorkspaceSize: false });
  if (plan.releaseRecordsBlockers.length > 0) {
    throw new Problem(PROBLEM_CODE.conflict, plan.releaseRecordsBlockers.join('\n'), {
      blockers: plan.releaseRecordsBlockers,
      releasesDir: resolved.releasesDir,
    });
  }
  if (plan.db.kind !== '0.1.15') {
    throw new Problem(PROBLEM_CODE.conflict, plan.db.message, { db: plan.db });
  }
  if (!plan.sizes.enoughSpace) {
    throw new Problem(
      PROBLEM_CODE.conflict,
      `Insufficient free disk space: ${plan.sizes.freeBytes} bytes free, ${plan.sizes.requiredFreeBytes} bytes required`,
    );
  }
  if (plan.danglingRunReferences.length > 0) {
    const details = plan.danglingRunReferences
      .map(r => `${r.table}.${r.column} (${r.count}: ${r.samples.slice(0, 5).map(s => `${s.rowId}=${s.rawValue}`).join(', ')})`)
      .join('; ');
    throw new Problem(
      PROBLEM_CODE.conflict,
      `Refusing to copy: found Run ID reference(s) missing from runs table: ${details}`,
      { danglingRunReferences: plan.danglingRunReferences },
    );
  }

  const targetRelease = await installTargetReleaseAlongside(resolved.releasesDir, say);
  const nextWorkspace = nextWorkspacePath(workspace);
  const { manifestPath, manifest } = await buildStagedCopy({
    workspace,
    nextWorkspace,
    targetRelease,
    releasesDir: resolved.releasesDir,
    transform,
    preserveBlobs: false,
    say,
  });

  return {
    ok: true,
    workspace,
    nextWorkspace,
    targetRelease,
    manifestPath,
    manifest,
  };
}
