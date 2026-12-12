/**
 * Side-by-side 0.2.0 copy (`alpacawork migrate copy`).
 * Installs 0.2.0 alongside the existing release (when managed), copies the 0.1.15 SQLite DB via node:sqlite backup()
 * into <workspace>.next-0.2.0 without modifying the live workspace, and invokes the pluggable data transform hook.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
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
  copyManifestPath,
  nextWorkspacePath,
  priorValuesStagingDir,
  readMigrationJournal,
} from './state.js';
import { passthroughDataTransform, type CopyManifest, type MigrateDataTransform } from './types.js';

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
] as const;

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function readTableCounts(dbPath: string): Record<string, number> {
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 2_000 });
  try {
    const counts: Record<string, number> = {};
    for (const table of CORE_COUNT_TABLES) {
      const exists = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
      counts[table] = exists ? Number(db.prepare(`SELECT count(*) AS n FROM "${table}"`).get()!.n) : 0;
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
  const transform = options.transform ?? passthroughDataTransform;
  const resolved = resolveMigrationTarget(options);
  const workspace = resolve(resolved.workspace);

  const journal = readMigrationJournal(workspace);
  if (journal && ['paused', 'stopped', 'delta_copied', 'swapped', 'verifying'].includes(journal.phase)) {
    throw new Problem(
      PROBLEM_CODE.conflict,
      `A migration switch is already in phase "${journal.phase}". Resume or roll back the switch before running migrate copy again.`,
      { phase: journal.phase },
    );
  }

  const plan = runMigratePlan({ workspace, cwd: options.cwd, env: options.env });
  if (plan.db.kind !== '0.1.15') {
    throw new Problem(PROBLEM_CODE.conflict, plan.db.message, { db: plan.db });
  }
  if (!plan.sizes.enoughSpace) {
    throw new Problem(
      PROBLEM_CODE.conflict,
      `Insufficient free disk space: ${plan.sizes.freeBytes} bytes free, ${plan.sizes.requiredFreeBytes} bytes required`,
    );
  }

  const targetRelease = await installTargetReleaseAlongside(resolved.releasesDir, say);
  const nextWorkspace = nextWorkspacePath(workspace);
  // Idempotent: always rebuild <workspace>.next-0.2.0 from scratch without touching <workspace>.
  rmSync(nextWorkspace, { recursive: true, force: true });
  const nextDataDir = join(nextWorkspace, '.alpacawork');
  const stagingDir = priorValuesStagingDir(nextWorkspace);
  mkdirSync(stagingDir, { recursive: true });

  const sourceDbPath = join(workspace, '.alpacawork', 'alpacawork.sqlite');
  const targetDbPath = join(nextDataDir, 'alpacawork.sqlite');

  say(`Backing up ${sourceDbPath} -> ${targetDbPath}`);
  await backupSqliteReadOnly(sourceDbPath, targetDbPath);

  const sourceCounts = readTableCounts(sourceDbPath);
  const sourceDbSha256 = sha256File(sourceDbPath);

  say(`Running migration transform (${transform.id})`);
  const transformSummary = await transform.transform({
    sourceWorkspace: workspace,
    targetWorkspace: nextWorkspace,
    targetDbPath,
    stagingPriorValuesDir: stagingDir,
  });

  const targetCounts = readTableCounts(targetDbPath);
  const targetDbSha256 = sha256File(targetDbPath);

  const manifest: CopyManifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    sourceWorkspace: workspace,
    nextWorkspace,
    fromVersion: '0.1.15',
    toVersion: currentCliVersion(),
    targetRelease,
    releasesDir: resolved.releasesDir,
    sourceDbSha256,
    targetDbSha256,
    sourceCounts,
    targetCounts,
    transformId: transform.id,
    transformImplemented: transform.implemented,
    transformSummary,
  };

  const manifestFile = copyManifestPath(nextWorkspace);
  platform.files.writePrivate(manifestFile, JSON.stringify(manifest, null, 2) + '\n');

  return {
    ok: true,
    workspace,
    nextWorkspace,
    targetRelease,
    manifestPath: manifestFile,
    manifest,
  };
}
