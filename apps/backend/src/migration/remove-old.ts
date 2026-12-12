/**
 * Remove old 0.1.x workspace backup and obsolete release (`alpacawork migrate remove-old`).
 * Strictly refused until `migrate open` has completed normal operation.
 */
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { confirmPrompt, type InstallationTerminal } from '../installation/confirmation.js';
import { assertDeployConfirmation, deployConfirmation } from '../installation/deploy.js';
import { holdReleases, linkTarget, point } from '../release/layout.js';
import { formatBytes, resolveMigrationTarget } from './resolve.js';
import {
  isMigrationVerifying,
  migrationJournalPath,
  oldWorkspacePath,
  readMigrationJournal,
  removeMigrationJournal,
} from './state.js';

function directorySize(path: string): number {
  if (!existsSync(path)) return 0;
  let total = 0;
  const stack = [path];
  while (stack.length) {
    const current = stack.pop()!;
    let stat;
    try { stat = lstatSync(current); } catch { continue; }
    if (stat.isSymbolicLink()) continue;
    if (stat.isFile()) { total += stat.size; continue; }
    if (!stat.isDirectory()) continue;
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) stack.push(join(current, entry.name));
  }
  return total;
}

export type RemovalItem = {
  kind: 'old_workspace' | 'previous_release' | 'journal';
  path: string;
  bytes: number;
};

export type MigrateRemoveOldResult =
  | {
      removed: false;
      reason: 'confirmation_required' | 'cancelled' | 'eof' | 'invalid_input' | 'interrupted' | 'not_terminal';
      confirm?: string;
      plan?: { workspace: string; items: RemovalItem[]; totalBytes: number };
    }
  | {
      removed: true;
      workspace: string;
      items: RemovalItem[];
      freedBytes: number;
    };

export async function runMigrateRemoveOld(options: {
  workspace?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  confirm?: string;
  yes?: boolean;
  terminal?: InstallationTerminal;
} = {}): Promise<MigrateRemoveOldResult> {
  const env = options.env ?? process.env;
  const resolved = resolveMigrationTarget({ workspace: options.workspace, cwd: options.cwd, env });
  const workspace = resolve(resolved.workspace);
  const journalFile = migrationJournalPath(workspace);
  const journal = readMigrationJournal(journalFile);
  const verifying = isMigrationVerifying(workspace);

  if (verifying || !journal || journal.phase !== 'opened') {
    throw new Problem(
      PROBLEM_CODE.conflict,
      'Cannot remove old 0.1.x data before `alpacawork migrate open` has completed. Run `alpacawork migrate open` first.',
      { phase: journal?.phase ?? null, verifying },
    );
  }

  const items: RemovalItem[] = [];
  const oldWorkspace = resolve(journal.oldWorkspace || oldWorkspacePath(workspace));
  if (existsSync(oldWorkspace)) {
    items.push({ kind: 'old_workspace', path: oldWorkspace, bytes: directorySize(oldWorkspace) });
  }

  let removePreviousRelease: { releasesDir: string; path: string } | null = null;
  if (journal.releasesDir && journal.previousRelease
      && dirname(resolve(journal.previousRelease)) === resolve(journal.releasesDir)
      && existsSync(journal.previousRelease)) {
    const current = linkTarget(journal.releasesDir, 'current');
    if (current && resolve(current) !== resolve(journal.previousRelease)) {
      removePreviousRelease = { releasesDir: journal.releasesDir, path: resolve(journal.previousRelease) };
      items.push({ kind: 'previous_release', path: removePreviousRelease.path, bytes: directorySize(removePreviousRelease.path) });
    }
  }

  if (existsSync(journalFile)) {
    items.push({ kind: 'journal', path: journalFile, bytes: directorySize(journalFile) });
  }

  const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
  const preview = { action: 'migrate_remove_old', workspace, items, totalBytes };
  const confirmation = deployConfirmation(preview);

  if (options.confirm !== undefined) {
    assertDeployConfirmation(preview, options.confirm);
  } else if (!options.yes && (!(options.terminal?.input ?? process.stdin).isTTY || !(options.terminal?.output ?? process.stdout).isTTY)) {
    return { removed: false, reason: 'confirmation_required', confirm: confirmation, plan: { workspace, items, totalBytes } };
  } else {
    const approved = await confirmPrompt(
      {
        title: `Remove old 0.1.x migration backup (${formatBytes(totalBytes)})`,
        rows: items.map(item => `${item.kind}: ${item.path} (${formatBytes(item.bytes)})`),
        note: 'This deletion cannot be undone.',
      },
      options.terminal,
      { yes: options.yes },
    );
    if (!approved.approved) {
      return { removed: false, reason: approved.reason };
    }
  }

  if (existsSync(oldWorkspace)) {
    rmSync(oldWorkspace, { recursive: true, force: true });
  }

  if (removePreviousRelease) {
    const unlock = holdReleases(removePreviousRelease.releasesDir);
    try {
      const current = linkTarget(removePreviousRelease.releasesDir, 'current');
      if (current && resolve(current) !== removePreviousRelease.path) {
        const previous = linkTarget(removePreviousRelease.releasesDir, 'previous');
        if (previous && resolve(previous) === removePreviousRelease.path) {
          point(removePreviousRelease.releasesDir, 'previous', null);
        }
        rmSync(removePreviousRelease.path, { recursive: true, force: true });
      }
    } finally {
      unlock();
    }
  }

  removeMigrationJournal(journalFile);

  return {
    removed: true,
    workspace,
    items,
    freedBytes: totalBytes,
  };
}
