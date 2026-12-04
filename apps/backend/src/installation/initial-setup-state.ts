import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { InstalledSkillsStore } from '@alpacawork/core/installed-skills';
import { loadJournal, terminal, workspaceReleaseLocation } from '../release/journal.js';
import { linkTarget, validateRelease } from '../release/layout.js';
import { readUpdateRecord } from '../release/update-record.js';
import { equal } from './skill-write-contract.js';
import { installationSkillsRoot } from './setup.js';
import { readSetupSkills, type SetupSkills } from './setup-skills.js';
import type { SetupPlan } from './public-setup.js';

type InitialSetupState = { status: 'new' } | { status: 'resume'; locatorOnly?: true } |
  { status: 'installed'; completed?: SetupSkills };

/** Read-only projection of setup ownership. Writers repeat it under the release lock. */
export function initialSetupState(plan: SetupPlan, env: Readonly<NodeJS.ProcessEnv>): InitialSetupState {
  const { releases, workspace, installation } = plan;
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
      (!journal || journal.old === null && journal.previous === null && !journal.recovery &&
        journal.skillsWriteStarted && journal.target === saved.request.release && journal.opId === saved.request.operationId)) {
    const receipt = statSync(root, { throwIfNoEntry: false }) ? new InstalledSkillsStore(root).read()?.receipt : null;
    if (receipt?.state === 'complete' && receipt.operationId === saved.request.operationId &&
        equal(receipt.request, { release: saved.request.release, ...saved.request.intent })) {
      validateRelease(releases, saved.request.release);
      // The locator is published before the first journal, while no release has been selected.
      if (!journal && !current) return { status: 'resume', locatorOnly: true };
      if (journal && !terminal(journal)) return { status: 'resume' };
      // Committed readiness makes the remaining setup record safe to retire even with the service stopped.
      if (journal?.phase === 'committed' && current === journal.target &&
          journal.ready?.release === basename(current) && journal.ready.generation &&
          journal.ready.url === new URL('http://127.0.0.1:' + service.port).href)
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
