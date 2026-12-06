import { join } from 'node:path';
import { z } from 'zod';
import { REPOSITORY_SKILL_OFFERS, repositorySkillNameSchema, repositorySkillUpdateResultSchema, skillVersionDateSchema, skillTool, type SkillName,
  type RepositorySkillUpdateResult } from '@alpacawork/contract';
import { skillsReceiptDirectory } from '@alpacawork/core/installed-skills';
import { executableCandidates } from '@alpacawork/core';
import { readRepositorySkillPlacement, type Placement } from './repository-skill-placement.js';
import { publishRecord, readRecord } from './skill-files.js';
import { repositorySkillRevisionSchema, repositorySkillVersions } from './repository-skill-versions.js';

export const repositorySkillUpdatePlanSchema = z.array(z.object({
  name: repositorySkillNameSchema,
  installedAt: skillVersionDateSchema.unwrap(),
  directory: z.string(),
  revision: repositorySkillRevisionSchema.nullable(),
}).strict()).max(REPOSITORY_SKILL_OFFERS.length);
export type RepositorySkillUpdatePlan = z.infer<typeof repositorySkillUpdatePlanSchema>;
export type RepositorySkillUpdateItem = RepositorySkillUpdatePlan[number];

function trackedPlacement(root: string, name: SkillName, env: NodeJS.ProcessEnv): Placement | null {
  const tool = skillTool(name);
  if (tool && executableCandidates(tool.command, env.PATH ?? '', env.HOME!).length === 0) return null;
  return readRepositorySkillPlacement(root, name) ?? null;
}

export async function planRepositorySkillUpdate(root: string, env: NodeJS.ProcessEnv = process.env, versions = repositorySkillVersions): Promise<RepositorySkillUpdatePlan> {
  const checked = await Promise.all(REPOSITORY_SKILL_OFFERS.map(async offer => {
    const placed = trackedPlacement(root, offer.name, env);
    if (!placed?.date) return null;
    const { date: installedAt, identity: directory } = placed;
    const revision = await versions.cached(offer);
    if (revision && Date.parse(revision.date) <= Date.parse(installedAt)) return null;
    return { name: offer.name, installedAt, directory, revision };
  }));
  return checked.filter(item => item !== null);
}

export function reviewedSkillState(root: string, selection: RepositorySkillUpdateItem, env: NodeJS.ProcessEnv): 'selected' | 'current' | 'changed' {
  const placed = trackedPlacement(root, selection.name, env);
  if (placed?.date && selection.revision && Date.parse(placed.date) >= Date.parse(selection.revision.date)) return 'current';
  return placed?.date === selection.installedAt && placed.identity === selection.directory ? 'selected' : 'changed';
}

const resultPath = (root: string) => join(skillsReceiptDirectory(root), 'repository-skill-update.json');
export function readRepositorySkillUpdate(root: string): RepositorySkillUpdateResult | undefined {
  const raw = readRecord(resultPath(root));
  return raw === null ? undefined : repositorySkillUpdateResultSchema.parse(raw);
}

/** The installer calls these under the skill-root lock. Retain the last batch across the application restart. */
export function saveRepositorySkillUpdate(root: string, result: RepositorySkillUpdateResult): void {
  publishRecord(resultPath(root), repositorySkillUpdateResultSchema.parse(result));
}

export function clearRepositorySkillFailure(root: string, name: string): void {
  const result = readRepositorySkillUpdate(root);
  if (!result?.failures.some(item => item.name === name)) return;
  saveRepositorySkillUpdate(root, { ...result, failures: result.failures.filter(item => item.name !== name) });
}
