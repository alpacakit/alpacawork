/**
 * Remove old 0.1.x workspace backup and obsolete release (`alpacawork migrate remove-old`).
 * Strictly refused until `migrate open` has completed normal operation.
 */
import { existsSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { syncFile } from '@alpacawork/db';
import { confirmPrompt, type InstallationTerminal } from '../installation/confirmation.js';
import { assertDeployConfirmation, deployConfirmation } from '../installation/deploy.js';
import { holdReleases, linkTarget, point } from '../release/layout.js';
import { formatBytes, resolveMigrationTarget } from './resolve.js';
import {
  detachedReleaseSwitchJournalPath,
  directorySizeBytes,
  entryExists,
  isLegacyReleaseJournal,
  isMigrationVerifying,
  migrationJournalPath,
  oldWorkspacePath,
  readMigrationJournal,
  removeMigrationJournal,
} from './state.js';

export type RemovalItem = {
  kind: 'old_workspace' | 'previous_release' | 'legacy_release_journal' | 'journal';
  path: string;
  bytes: number;
};

export type MigrateRemoveOldResult =
  | {
      removed: false;
      reason: 'confirmation_required' | 'cancelled' | 'eof' | 'invalid_input' | 'interrupted' | 'not_terminal';
      confirm?: string;
      plan?: { workspace: string; items: RemovalItem[]; kept: string[]; totalBytes: number };
    }
  | {
      removed: true;
      workspace: string;
      items: RemovalItem[];
      kept: string[];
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
    items.push({ kind: 'old_workspace', path: oldWorkspace, bytes: directorySizeBytes(oldWorkspace) });
  }

  let removePreviousRelease: { releasesDir: string; path: string } | null = null;
  if (journal.releasesDir && journal.previousRelease
      && dirname(resolve(journal.previousRelease)) === resolve(journal.releasesDir)
      && existsSync(journal.previousRelease)) {
    const current = linkTarget(journal.releasesDir, 'current');
    if (current && resolve(current) !== resolve(journal.previousRelease)) {
      removePreviousRelease = { releasesDir: journal.releasesDir, path: resolve(journal.previousRelease) };
      items.push({ kind: 'previous_release', path: removePreviousRelease.path, bytes: directorySizeBytes(removePreviousRelease.path) });
    }
  }

  const kept: string[] = [];
  const keep = (path: string) => { if (!kept.includes(path)) kept.push(path); };

  const legacyDigest = journal.legacyReleaseJournalSha256 ?? null;
  const legacyPath = journal.releasesDir ? detachedReleaseSwitchJournalPath(journal.releasesDir) : null;
  const legacyMatches = !!legacyPath && isLegacyReleaseJournal(legacyPath, legacyDigest);
  let legacyKept = false;
  if (legacyMatches && legacyPath) {
    items.push({ kind: 'legacy_release_journal', path: legacyPath, bytes: directorySizeBytes(legacyPath) });
  } else if (legacyPath && entryExists(legacyPath)) {
    keep(legacyPath);
    legacyKept = true;
  }

  if (existsSync(journalFile)) {
    if (legacyKept) keep(journalFile);
    else items.push({ kind: 'journal', path: journalFile, bytes: directorySizeBytes(journalFile) });
  }

  const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
  const preview = { action: 'migrate_remove_old', workspace, items, kept, totalBytes };
  const confirmation = deployConfirmation(preview);
  const isTTY = Boolean((options.terminal?.input ?? process.stdin).isTTY && (options.terminal?.output ?? process.stdout).isTTY);

  if (options.confirm !== undefined) {
    assertDeployConfirmation(preview, options.confirm);
  } else if (!isTTY) {
    return { removed: false, reason: 'confirmation_required', confirm: confirmation, plan: { workspace, items, kept, totalBytes } };
  } else {
    const approved = await confirmPrompt(
      {
        title: `Remove old 0.1.x migration backup (${formatBytes(totalBytes)})`,
        rows: [
          ...items.map(item => `${item.kind}: ${item.path} (${formatBytes(item.bytes)})`),
          ...kept.map(path => `kept: ${path}`),
        ],
        note: 'This deletion cannot be undone.',
      },
      options.terminal,
      { yes: options.yes },
    );
    if (!approved.approved) {
      return { removed: false, reason: approved.reason };
    }
  }

  const removed: RemovalItem[] = [];
  const itemFor = (kind: RemovalItem['kind']) => items.find(item => item.kind === kind);

  if (existsSync(oldWorkspace)) {
    rmSync(oldWorkspace, { recursive: true, force: true });
    const item = itemFor('old_workspace');
    if (item) removed.push(item);
  }

  if (journal.releasesDir && (removePreviousRelease || legacyMatches)) {
    const unlock = holdReleases(journal.releasesDir);
    try {
      if (removePreviousRelease) {
        const current = linkTarget(removePreviousRelease.releasesDir, 'current');
        if (current && resolve(current) !== removePreviousRelease.path) {
          const previous = linkTarget(removePreviousRelease.releasesDir, 'previous');
          if (previous && resolve(previous) === removePreviousRelease.path) {
            point(removePreviousRelease.releasesDir, 'previous', null);
          }
          rmSync(removePreviousRelease.path, { recursive: true, force: true });
          const item = itemFor('previous_release');
          if (item) removed.push(item);
        } else {
          keep(removePreviousRelease.path);
        }
      }
      if (legacyMatches && legacyPath) {
        if (entryExists(legacyPath) && isLegacyReleaseJournal(legacyPath, legacyDigest)) {
          rmSync(legacyPath, { force: true });
          syncFile(journal.releasesDir);
          const item = itemFor('legacy_release_journal');
          if (item) removed.push(item);
        } else if (entryExists(legacyPath)) {
          keep(legacyPath);
          legacyKept = true;
        }
      }
    } finally {
      unlock();
    }
  }

  if (existsSync(journalFile) && !legacyKept) {
    removeMigrationJournal(journalFile);
    const item = itemFor('journal');
    if (item) removed.push(item);
  } else if (existsSync(journalFile)) {
    keep(journalFile);
  }

  return {
    removed: true,
    workspace,
    items: removed,
    kept,
    freedBytes: removed.reduce((sum, item) => sum + item.bytes, 0),
  };
}
