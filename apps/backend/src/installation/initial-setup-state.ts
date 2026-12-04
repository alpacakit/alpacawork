import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { InstalledSkillsStore } from '@alpacawork/core/installed-skills';
import { loadJournal, terminal, workspaceReleaseLocation, type SwitchJournal } from '../release/journal.js';
import { linkTarget, validateRelease } from '../release/layout.js';
import { readUpdateRecord } from '../release/update-record.js';
import { equal } from './skill-write-contract.js';
import { installationSkillsRoot } from './setup.js';
import { completeSetup, readSetupSkills, type SetupSkills } from './setup-skills.js';
import type { Installation } from './store.js';

type InitialSetupState = { status: 'new' } | { status: 'resume'; locatorOnly?: true } |
  { status: 'installed'; completed?: SetupSkills };

type Receipt = NonNullable<ReturnType<InstalledSkillsStore['read']>>['receipt'] | null | undefined;

function firstSwitch(journal: SwitchJournal, saved: SetupSkills): boolean {
  return journal.workspace === saved.workspace && journal.old === null && journal.previous === null && !journal.recovery &&
    journal.skillsWriteStarted && journal.target === saved.request.release && journal.opId === saved.request.operationId;
}

function completedSkills(receipt: Receipt, saved: SetupSkills): boolean {
  return receipt?.state === 'complete' && receipt.operationId === saved.request.operationId &&
    equal(receipt.request, { release: saved.request.release, ...saved.request.intent });
}

function committedOnPort(journal: SwitchJournal, current: string | null, port: number): boolean {
  return journal.phase === 'committed' && current === journal.target &&
    journal.ready?.release === basename(current) && !!journal.ready.generation &&
    journal.ready.url === new URL('http://127.0.0.1:' + port).href;
}

/** Read-only projection of setup ownership. Writers repeat it under the release lock. */
export function initialSetupState(
  { releases, workspace, installation }: { releases: string; workspace: string; installation: Installation | null },
  env: Readonly<NodeJS.ProcessEnv>,
): InitialSetupState {
  const saved = readSetupSkills(releases);
  if (installation?.service && !saved) return { status: 'installed' };

  const current = linkTarget(releases, 'current');
  const previous = linkTarget(releases, 'previous');
  const journal = loadJournal({ releases, workspace });
  const location = workspaceReleaseLocation(workspace);
  const update = readUpdateRecord(releases).operation;
  const root = installationSkillsRoot(env);
  const owned = saved?.workspace === workspace && saved.root === root &&
    installation?.workspace === workspace && installation.releases === releases && !previous && !update;
  const service = installation?.service;
  if (owned && !location && !journal && !current) return { status: 'resume' };
  if (owned && service && location?.releases === releases && (!current || current === saved.request.release) &&
      (!journal || firstSwitch(journal, saved))) {
    const receipt = statSync(root, { throwIfNoEntry: false }) ? new InstalledSkillsStore(root).read()?.receipt : null;
    if (completedSkills(receipt, saved)) {
      validateRelease(releases, saved.request.release);
      // The locator is published before the first journal, while no release has been selected.
      if (!journal && !current) return { status: 'resume', locatorOnly: true };
      if (journal && !terminal(journal)) return { status: 'resume' };
      // Committed readiness makes the remaining setup record safe to retire even with the service stopped.
      if (journal && committedOnPort(journal, current, service.port))
        return { status: 'installed', completed: saved };
    }
  }

  if (location && (location.releases !== releases || !journal))
    throw new Problem(PROBLEM_CODE.conflict, 'Workspace release location has no matching switch journal; maintenance required.');
  if (service) return { status: 'installed' };
  if (saved || current || previous || journal || update || location)
    throw new Problem(PROBLEM_CODE.conflict, 'Existing release state cannot be resumed as an initial setup. Inspect it in a terminal.');
  return { status: installation?.releases ? 'resume' : 'new' };
}

/** Retire a completed setup before an accepted update can replace its proof. Caller holds the release lock. */
export function finishInitialSetupBeforeUpdate(
  scope: { releases: string; workspace: string; current: string; journal: SwitchJournal },
  { root, receipt, port }: { root: string; receipt: Receipt; port: number },
): void {
  const { releases, workspace, current, journal } = scope;
  const saved = readSetupSkills(releases);
  if (!saved) return;
  if (saved.workspace !== workspace || saved.root !== root || !firstSwitch(journal, saved) ||
      !completedSkills(receipt, saved) || !committedOnPort(journal, current, port) ||
      linkTarget(releases, 'previous') || workspaceReleaseLocation(workspace)?.releases !== releases) {
    throw new Problem(PROBLEM_CODE.conflict, 'The initial setup is still recorded. Finish it from the setup screen or terminal before updating.');
  }
  completeSetup(releases, saved);
}
