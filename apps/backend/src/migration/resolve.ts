/** Shared resolution, installation transition planning, Run-guard, and local server lookup for migrate commands. */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { localCaller } from '@alpacawork/contract/access-boundaries';
import { connectionPath, readConnection } from '@alpacawork/contract/connection';
import { readPackageVersion } from '@alpacawork/core/package-version';
import { platform, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { appRoot } from '../app-paths.js';
import { absolutePath } from '../installation/files.js';
import { serviceDefinition } from '../installation/setup.js';
import { InstallationStore, installationPath, installationVersion, type Installation } from '../installation/store.js';
import { linkTarget, releasePath } from '../release/layout.js';
import { selectWorkspace } from '../workspace.js';
import type { InstallationTransition } from './types.js';

export type ResolvedMigrationTarget = {
  workspace: string;
  installation: Installation | null;
  installationRecordPath: string;
  releasesDir: string | null;
  currentRelease: string | null;
};

/** Resolve the workspace using the existing installation and workspace Owners. */
export function resolveMigrationTarget(options: {
  workspace?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}): ResolvedMigrationTarget {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const recordPath = installationPath(env);
  const store = new InstallationStore(recordPath);
  const installation = store.read();
  const workspace = resolve(
    selectWorkspace({ explicit: options.workspace, cwd, env, record: installation, intent: 'inspect' }).root,
  );

  const matchedInstallation = installation && resolve(installation.workspace) === workspace ? installation : null;
  const releasesDir = matchedInstallation?.releases ? resolve(matchedInstallation.releases) : null;
  const currentRelease = releasesDir ? linkTarget(releasesDir, 'current') : null;

  return {
    workspace,
    installation: matchedInstallation,
    installationRecordPath: recordPath,
    releasesDir,
    currentRelease,
  };
}

/** Single Run-caller refusal using the existing access-boundaries Owner. */
export function assertNotInsideRun(env: NodeJS.ProcessEnv, verb: string): void {
  if (localCaller.claimsRun(env)) {
    throw new Problem(
      PROBLEM_CODE.forbidden,
      `alpacawork migrate ${verb} cannot be run from inside an alpacawork Run because it stops or switches the server. Run this command directly in a terminal outside alpacawork.`,
      { verb },
    );
  }
}

export function currentCliVersion(): string {
  const root = appRoot(import.meta.url);
  try {
    return readPackageVersion(root).version;
  } catch (packageError) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown };
      if (typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim();
    } catch { /* throw below */ }
    throw new Problem(
      PROBLEM_CODE.unavailable,
      `Unable to determine current alpacawork package version from ${root}`,
      { root },
      { cause: packageError },
    );
  }
}

/** Predict the managed release path that `migrate copy` will install or link to. */
export function plannedTargetRelease(releasesDir: string | null): string {
  const selfRoot = appRoot(import.meta.url);
  if (!releasesDir) return selfRoot;
  if (!existsSync(join(selfRoot, 'SOURCE')) || !existsSync(join(selfRoot, 'FORMAT'))) return selfRoot;
  try {
    const facts = readPackageVersion(selfRoot);
    return releasePath(releasesDir, facts);
  } catch {
    return selfRoot;
  }
}

/** Read the workspace_identity table rows verbatim for equality checks across migration. */
export function readWorkspaceIdentityRows(dbPath: string): Record<string, unknown>[] {
  if (!existsSync(dbPath)) return [];
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 2_000 });
  try {
    const exists = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workspace_identity'").get();
    if (!exists) return [];
    return db.prepare('SELECT * FROM workspace_identity').all() as Record<string, unknown>[];
  } finally {
    db.close();
  }
}

/**
 * Single Owner for computing before/after installation record (`installation.json`) and OS service definition
 * values for 0.1.x -> 0.2.0 migration. Used by both `migrate plan` and `migrate switch`.
 */
export function planInstallationTransition(
  resolved: ResolvedMigrationTarget,
  targetReleaseOverride?: string | null,
): InstallationTransition {
  const workspace = resolve(resolved.workspace);
  const identityRows = readWorkspaceIdentityRows(join(workspace, '.alpacawork', 'alpacawork.sqlite'));
  const dbIdentity = identityRows[0] && typeof identityRows[0].id === 'string' ? identityRows[0].id : null;
  const workspaceIdentity = dbIdentity ?? resolved.installation?.workspaceIdentity ?? null;

  const before = resolved.installation;
  const beforeRelease = resolved.currentRelease;
  const afterRelease = targetReleaseOverride ?? plannedTargetRelease(resolved.releasesDir);

  if (!before) {
    return {
      recordPath: resolved.installationRecordPath,
      workspaceIdentity,
      beforeRelease,
      afterRelease,
      before: null,
      after: null,
      serviceBefore: null,
      serviceAfter: null,
    };
  }

  const serviceBefore = before.service && before.releases
    ? serviceDefinition(before, resolved.installationRecordPath)
    : null;

  const after: Installation = {
    ...before,
    version: installationVersion,
    nodeExecutable: absolutePath(platform.paths.normalize(process.execPath)),
    releases: before.releases,
    workspace,
    workspaceIdentity: workspaceIdentity ?? before.workspaceIdentity,
    service: before.service ? { ...before.service } : null,
  };

  const serviceAfter = after.service && after.releases
    ? serviceDefinition(after, resolved.installationRecordPath)
    : null;

  return {
    recordPath: resolved.installationRecordPath,
    workspaceIdentity,
    beforeRelease,
    afterRelease,
    before,
    after,
    serviceBefore,
    serviceAfter,
  };
}

/** Verify whether the local server described by connection.json is currently reachable and owns this workspace. */
export async function probeLocalServer(workspace: string): Promise<{ url: string; generation: string } | null> {
  const file = connectionPath(workspace);
  if (!existsSync(file)) return null;
  let connection: ReturnType<typeof readConnection>;
  try {
    connection = readConnection(file);
  } catch {
    return null;
  }
  try {
    const response = await fetch(new URL('/api/identity', connection.url), {
      redirect: 'error',
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) return null;
    const identity = await response.json() as { root?: unknown; generation?: unknown };
    if (identity.root !== workspace || identity.generation !== connection.generation) return null;
    return { url: connection.url.href, generation: connection.generation };
  } catch {
    return null;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = -1;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[unit]}`;
}
