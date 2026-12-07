import { REPOSITORY_SKILL_OFFERS, repositorySkillNameSchema, skillVersionDateSchema, type RepositorySkillOffer,
  type SkillName, type SkillsLatestResponse } from '@alpacawork/contract';
import { skillsReceiptDirectory } from '@alpacawork/core/installed-skills';
import { join } from 'node:path';
import { z } from 'zod';
import { readRecord } from './skill-files.js';

const commitSchema = z.object({
  sha: z.string().regex(/^[0-9a-f]{40}$/i),
  commit: z.object({ committer: z.object({ date: skillVersionDateSchema.unwrap() }) }),
});
export type RepositorySkillRevision = { sha: string; date: string };
export const repositorySkillRevisionSchema = z.object({ sha: commitSchema.shape.sha, date: skillVersionDateSchema.unwrap() }).strict();
const CACHE_MS = 10 * 60_000;

export class RepositorySkillVersions {
  private readonly cache = new Map<RepositorySkillOffer['name'], { until: number; revision: Promise<RepositorySkillRevision | null> }>();

  constructor(private readonly fetchCommit: typeof fetch = fetch) {}

  async latest(): Promise<SkillsLatestResponse> {
    const skills = await Promise.all(REPOSITORY_SKILL_OFFERS.map(async offer => {
      const revision = await this.cached(offer);
      return { name: offer.name, latestAt: revision?.date ?? null };
    }));
    return { skills };
  }

  cached(offer: RepositorySkillOffer): Promise<RepositorySkillRevision | null> {
    const cached = this.cache.get(offer.name);
    return cached && cached.until > Date.now() ? cached.revision : this.refresh(offer);
  }

  /** Installation reads a fresh revision and pins the download to the commit whose date it records. */
  refresh(offer: RepositorySkillOffer): Promise<RepositorySkillRevision | null> {
    const revision = this.load(offer).then(result => {
      if (result === null && this.cache.get(offer.name)?.revision === revision) this.cache.delete(offer.name);
      return result;
    });
    this.cache.set(offer.name, { until: Date.now() + CACHE_MS, revision });
    return revision;
  }

  private async load({ name, from }: RepositorySkillOffer): Promise<RepositorySkillRevision | null> {
    try {
      const url = new URL(`https://api.github.com/repos/${from.repo}/commits`);
      url.search = new URLSearchParams({ path: `skills/${name}`, per_page: '1' }).toString();
      const response = await this.fetchCommit(url, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(5000) });
      if (!response.ok) return null;
      const parsed = z.array(commitSchema).safeParse(await response.json());
      const commit = parsed.success ? parsed.data[0] : undefined;
      return commit ? { sha: commit.sha, date: commit.commit.committer.date } : null;
    } catch {
      return null;
    }
  }
}

export const repositorySkillVersions = new RepositorySkillVersions();

const installedVersionsSchema = z.partialRecord(repositorySkillNameSchema, skillVersionDateSchema);

/** Earlier installations recorded the displayed date without identifying the placed files. */
export function readRepositorySkillDates(root: string): Partial<Record<SkillName, string | null>> {
  return installedVersionsSchema.parse(readRecord(join(skillsReceiptDirectory(root), 'repository-skill-versions.json')) ?? {});
}
