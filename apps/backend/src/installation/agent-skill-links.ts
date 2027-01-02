/** The one real copy of a managed skill is under ~/.agents/skills. An agent kind that does not read that folder gets a
 * link from the folder it does read: the writer links each skill it places, and unlinks each one it removes. A HOME uses
 * a kind when the folder holding that kind's skills folder exists, or setup found the kind's command; no other HOME
 * gets that folder. */
import { lstatSync, mkdirSync, readlinkSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { hasCode, platform } from '@alpacawork/core';
import { managedSkillsRoot } from '@alpacawork/core/installed-skills';
import type { BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';

const SHARED = '.agents/skills';
/** The personal skills folders each agent reads, relative to HOME. */
const PERSONAL_SKILLS: Readonly<Record<BuiltinAdapterId, readonly string[]>> = {
  claude: ['.claude/skills'], // https://code.claude.com/docs/en/skills
  codex: [SHARED, '.codex/skills'],
  agy: [SHARED, '.gemini/config/skills', '.gemini/antigravity-cli/skills', '.gemini/skills'], // https://antigravity.google/docs/customization-discovery?tab=cli
  grok: [SHARED, '.grok/skills', '.claude/skills'],
  copilot: [SHARED, '.copilot/skills'],
  pi: [SHARED, '.pi/agent/skills'],
  opencode: [SHARED, '.config/opencode/skills', '.claude/skills'], // https://opencode.ai/docs/skills
};
/** Where a link stands for each managed skill: the folder of an agent that does not read the shared one and follows links. */
const LINKED_SKILLS: Readonly<Partial<Record<BuiltinAdapterId, string>>> = { claude: '.claude/skills' };

/** Every personal skills folder an agent reads, relative to HOME. */
export const PERSONAL_SKILL_FOLDERS: readonly string[] = [...new Set(Object.values(PERSONAL_SKILLS).flat())];
/** Where a project keeps skills of its own for any agent, relative to its code location. */
export const PROJECT_SKILL_FOLDERS = ['.claude/skills', '.agents/skills', '.agent/skills', '.grok/skills', '.github/skills', '.pi/skills', '.opencode/skills'] as const;

/** The personal skills folders an agent of `kind` reads; the shared one for a kind alpacawork does not know. */
export const personalSkillFolders = (kind: string, home: string): string[] =>
  (Object.hasOwn(PERSONAL_SKILLS, kind) ? PERSONAL_SKILLS[kind as BuiltinAdapterId] : [SHARED]).map(folder => join(home, folder));

export type AgentSkillLink = { path: string; target: string; action: 'create-folder' | 'create' | 'keep' | 'conflict' };

/** The links live in the HOME that owns the root, never in the caller's: one folder for each linked kind that HOME uses. */
function linkFolders(root: string, detected: readonly string[]): string[] {
  const home = dirname(dirname(root));
  if (!platform.paths.same(managedSkillsRoot(home), root)) return [];
  return Object.entries(LINKED_SKILLS).flatMap(([kind, folder]) =>
    (detected.includes(kind) || statSync(join(home, dirname(folder)), { throwIfNoEntry: false })?.isDirectory()) ? [join(home, folder)] : []);
}
const ours = (path: string, target: string) =>
  !!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() && platform.paths.same(resolve(dirname(path), readlinkSync(path)), target);

const sameFiles = (path: string, target: string) => {
  try { return platform.paths.same(platform.paths.normalize(path), platform.paths.normalize(target)); } catch (error) { if (hasCode(error, 'ENOENT') || hasCode(error, 'ELOOP') || hasCode(error, 'ENOTDIR')) return false; throw error; }
};

/** Read-only. Before placement this is the plan; after it, every entry is keep or conflict. */
export function inspectAgentSkillLinks(root: string, names: readonly string[], detected: readonly string[]): AgentSkillLink[] {
  return linkFolders(root, detected).flatMap(directory => {
    const folder = statSync(directory, { throwIfNoEntry: false })?.isDirectory();
    return names.map((name): AgentSkillLink => {
      const path = join(directory, name), target = join(root, name);
      return { path, target, action: !folder ? 'create-folder' : sameFiles(path, target) || ours(path, target) && !lstatSync(target, { throwIfNoEntry: false }) ? 'keep'
        : lstatSync(path, { throwIfNoEntry: false }) ? 'conflict' : 'create' };
    });
  });
}
/** Anything else already at a link's path is the person's own content: it stays, and is never replaced or removed. */
export function syncAgentSkillLinks(root: string, intent: { place: readonly string[]; remove: readonly string[] }, detected: readonly string[]): void {
  for (const directory of linkFolders(root, detected)) {
    if (intent.place.length) mkdirSync(directory, { recursive: true });
    for (const name of intent.place) {
      try { platform.files.linkDirectory(join(root, name), join(directory, name)); }
      catch (error) { if (!hasCode(error, 'EEXIST')) throw error; }
    }
    for (const name of intent.remove) if (ours(join(directory, name), join(root, name))) platform.files.unlinkDirectoryLink(join(directory, name));
  }
}
