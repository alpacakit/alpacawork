/**
 * Revert to 0.1.x during verification mode (`alpacawork migrate back`).
 * Strictly refused after `migrate open` and refused from inside an alpacawork Run.
 */
import { resolve } from 'node:path';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { assertNotInsideRun, resolveMigrationTarget } from './resolve.js';
import { isMigrationVerifying, migrationJournalPath, readMigrationJournal } from './state.js';
import { defaultSwitchRuntime, rollbackSwitch, type SwitchRuntime } from './switch.js';
import type { MigrationJournal } from './types.js';

export type MigrateBackResult = {
  reverted: true;
  workspace: string;
  journal: MigrationJournal;
  restartRequired: boolean;
  restartNotice?: string;
};

export async function runMigrateBack(options: {
  workspace?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  runtime?: SwitchRuntime;
  say?: (line: string) => void;
} = {}): Promise<MigrateBackResult> {
  const env = options.env ?? process.env;
  assertNotInsideRun(env, 'back');

  const resolved = resolveMigrationTarget({ workspace: options.workspace, cwd: options.cwd, env });
  const workspace = resolve(resolved.workspace);
  const journalFile = migrationJournalPath(workspace);
  const journal = readMigrationJournal(journalFile);
  const verifying = isMigrationVerifying(workspace);

  if (!verifying || !journal || journal.phase !== 'verifying') {
    throw new Problem(
      PROBLEM_CODE.conflict,
      journal?.phase === 'opened'
        ? 'Cannot run `npx alpacawork@0.2.0 migrate back` after `npx alpacawork@0.2.0 migrate open` has already started normal 0.2.0 operation.'
        : 'Workspace is not in migration verification mode; `npx alpacawork@0.2.0 migrate back` is only available during verification mode before `open`.',
      { phase: journal?.phase ?? null, verifying },
    );
  }

  const runtime = options.runtime ?? defaultSwitchRuntime(env);
  const rolled = await rollbackSwitch(journal, runtime, options.say ?? (() => {}));
  return {
    reverted: true,
    workspace,
    journal: rolled.journal,
    restartRequired: rolled.restartRequired,
    restartNotice: rolled.restartNotice,
  };
}
