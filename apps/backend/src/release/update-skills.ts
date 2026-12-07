/** The accepted operation authorizes placement; the journal owns write start and the Store owns completion. */
import { InstalledSkillsStore, bundledSkillSelection } from '@alpacawork/core/installed-skills';
import { updateSkillsSchema } from '@alpacawork/contract';
import { readRepositorySkillUpdate } from '../installation/repository-skill-update.js';
import { installationSkillsRoot } from '../installation/setup.js';
import { FirstRunSkills } from '../installation/first-run-skills.js';
import { readRepositorySkillPlan } from './repository-skill-plan.js';
import { ManagedSkillsWriter } from '../installation/skills.js';
import { saveJournal, type SwitchJournal } from './journal.js';
import { updateTarget, type UpdateOperation } from './update-record.js';
import type { SwitchPlace } from './switch.js';
export async function completeUpdateSkills(place: SwitchPlace, journal: SwitchJournal, op: UpdateOperation): Promise<void> {
  if (journal.phase !== 'target_ready') throw new Error('Skills require the same update at target_ready');
  if (op.opId !== journal.opId || op.workspace !== place.workspace || journal.workspace !== op.workspace ||
      journal.target !== updateTarget(place.releases, op)) throw new Error('Skills require the same accepted operation, workspace and target');
  if (!journal.skillsWriteStarted) { journal.skillsWriteStarted = true; saveJournal(place, journal); }
  await new ManagedSkillsWriter({ root: op.skills.root }).install({ version: 2, operationId: op.opId,
    release: journal.target, intent: { place: bundledSkillSelection(op.skills.place), remove: [] } });
  const plan = readRepositorySkillPlan(place.releases, op.opId);
  if (!plan.length) return;
  const skills = new FirstRunSkills({ release: journal.target });
  if (skills.root !== op.skills.root) throw new Error('Repository skill update requires the same skill root');
  await skills.updateRepositories(op.opId, plan);
}

/** The update tab needs the managed bundled names and outstanding repository failures only. */
export function updateSkillSummary() {
  const root = installationSkillsRoot();
  const receipt = new InstalledSkillsStore(root).read()?.receipt;
  const failures = readRepositorySkillUpdate(root)?.failures ?? [];
  return updateSkillsSchema.parse({
    bundled: receipt?.state === 'complete' ? bundledSkillSelection(receipt.skills.map(skill => skill.name)) : [],
    failed: failures.map(item => item.name),
  });
}
