/** The reviewed repository revisions travel with the accepted operation across the release handoff. */
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { publishRecord, readRecord } from '../installation/skill-files.js';
import { repositorySkillUpdatePlanSchema, type RepositorySkillUpdatePlan } from '../installation/repository-skill-update.js';

const directory = (releases: string) => join(releases, '.updates', 'repository-skills');
const pathFor = (releases: string, opId: string) => join(directory(releases), z.uuid().parse(opId) + '.json');

export function readRepositorySkillPlan(releases: string, opId: string): RepositorySkillUpdatePlan {
  // Some internal switch callers generate synthetic operation identities; none can carry a reviewed plan.
  if (!z.uuid().safeParse(opId).success) return [];
  return repositorySkillUpdatePlanSchema.parse(readRecord(pathFor(releases, opId)) ?? []);
}

/** Called under the release decision lock, before publishing acceptance. */
export function saveRepositorySkillPlan(releases: string, opId: string, plan: RepositorySkillUpdatePlan): void {
  if (!plan.length) return;
  publishRecord(pathFor(releases, opId), repositorySkillUpdatePlanSchema.parse(plan));
}

/** Only the accepted operation can run a plan. Prune after publishing the new identity, never before. */
export function pruneRepositorySkillPlans(releases: string, opId: string): void {
  try {
    for (const file of readdirSync(directory(releases))) {
      if (file !== opId + '.json' && z.uuid().safeParse(file.replace(/\.json$/, '')).success)
        rmSync(join(directory(releases), file), { force: true });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Could not prune old repository skill plans', error);
  }
}


const reviewDirectory = (releases: string) => join(releases, '.updates', 'repository-skill-reviews');
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const reviewLifetime = 15 * 60_000;

/** Failed version lookups are part of the approved snapshot and never retried as part of confirmation. */
export function readRepositorySkillReview(releases: string, digest: string): RepositorySkillUpdatePlan {
  if (!digestSchema.safeParse(digest).success) return [];
  const path = join(reviewDirectory(releases), digest);
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat || Date.now() - stat.mtimeMs > reviewLifetime) return [];
  return repositorySkillUpdatePlanSchema.parse(readRecord(path) ?? []);
}

export function saveRepositorySkillReview(releases: string, digest: string, plan: RepositorySkillUpdatePlan): void {
  if (!plan.length) return;
  const folder = reviewDirectory(releases), name = digestSchema.parse(digest);
  publishRecord(join(folder, name), repositorySkillUpdatePlanSchema.parse(plan));
  const now = Date.now();
  const past = readdirSync(folder).filter(file => file !== name && digestSchema.safeParse(file).success).flatMap(file => {
    const path = join(folder, file), stat = statSync(path, { throwIfNoEntry: false });
    return stat ? [{ path, modified: stat.mtimeMs }] : [];
  }).sort((a, b) => b.modified - a.modified);
  for (const [index, entry] of past.entries()) {
    if (index >= 63 || now - entry.modified > reviewLifetime) rmSync(entry.path, { force: true });
  }
}
