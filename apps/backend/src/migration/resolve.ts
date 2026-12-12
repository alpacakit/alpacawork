/** Shared resolution, Run-guard, and local server lookup for migrate commands. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localCaller } from '@alpacawork/contract/access-boundaries';
import { connectionPath, readConnection } from '@alpacawork/contract/connection';
import { cliPackageVersion } from '@alpacawork/core/package-version';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { appRoot } from '../app-paths.js';
import { InstallationStore, installationPath, type Installation } from '../installation/store.js';
import { linkTarget } from '../release/layout.js';
import { selectWorkspace } from '../workspace.js';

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
  try {
    return cliPackageVersion(appRoot(import.meta.url)) ?? '0.2.0';
  } catch {
    return cliPackageVersion(fileURLToPath(import.meta.url)) ?? '0.2.0';
  }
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
