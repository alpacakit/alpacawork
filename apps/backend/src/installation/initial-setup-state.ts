import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { loadJournal, terminal, workspaceJournal } from '../release/journal.js';
import { linkTarget } from '../release/layout.js';
import { readUpdateRecord } from '../release/update-record.js';
import { readSetupSkills } from './setup-skills.js';
import type { SetupPlan } from './public-setup.js';

/** Read-only projection of setup ownership. Admission repeats this read under the release lock. */
export function initialSetupState(plan: SetupPlan): 'new' | 'installed' | 'resume' {
  const { releases, workspace, installation } = plan;
  const saved = readSetupSkills(releases);
  if (installation?.service && !saved) return 'installed';

  const current = linkTarget(releases, 'current');
  const previous = linkTarget(releases, 'previous');
  const journal = loadJournal({ releases, workspace });
  const update = readUpdateRecord(releases).operation;
  const initialSwitch = journal && installation?.service && !terminal(journal) && !journal.recovery &&
    journal.old === null && journal.previous === null && journal.target === saved?.request.release &&
    (current === null || current === journal.target);
  if (saved?.workspace === workspace && installation?.releases === releases && !previous && !update &&
      (journal ? initialSwitch : !current) && (workspaceJournal(workspace)?.opId ?? null) === (journal?.opId ?? null))
    return 'resume';
  if (installation?.service) return 'installed';

  if (saved || current || previous || journal || update || workspaceJournal(workspace))
    throw new Problem(PROBLEM_CODE.conflict, 'Existing release state cannot be resumed as an initial setup. Inspect it in a terminal.');
  return installation?.releases ? 'resume' : 'new';
}
