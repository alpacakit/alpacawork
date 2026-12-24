/** The one real copy of a managed skill is under ~/.agents/skills. An agent kind that does not read that folder gets a
 * link from the folder it does read: the writer links each skill it places, and unlinks each one it removes. A HOME uses
 * a kind when the folder holding that kind's skills folder exists, or setup found the kind's command; no other HOME
 * gets that folder. */
import { lstatSync, mkdirSync, readlinkSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { hasCode, platform } from '@alpacawork/core';
import { managedSkillsRoot } from '@alpacawork/core/installed-skills';
import type { BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';

/** Personal skill locations that differ from the shared folder. Link only where discovery follows links. */
const PERSONAL_SKILLS: Readonly<Partial<Record<BuiltinAdapterId, { folder: string; link: boolean }>>> = {
  claude: { folder: '.claude/skills', link: true }, // https://code.claude.com/docs/en/skills
  agy: { folder: '.gemini/config/skills', link: false }, // https://antigravity.google/docs/customization-discovery?tab=cli
};

/** Every personal skills folder an agent reads, relative to HOME. */
export const PERSONAL_SKILL_FOLDERS: readonly string[] = ['.agents/skills', ...Object.values(PERSONAL_SKILLS).map(skills => skills.folder)];

/** The primary personal skills folder an agent reads, else the shared ~/.agents/skills. */
export const personalSkillsFolder = (kind: string, home: string): string => {
  const own = Object.hasOwn(PERSONAL_SKILLS, kind) ? PERSONAL_SKILLS[kind as BuiltinAdapterId] : undefined;
  return own ? join(home, own.folder) : managedSkillsRoot(home);
};

export type AgentSkillLink = { path: string; target: string; action: 'create-folder' | 'create' | 'keep' | 'conflict' };

/** The links live in the HOME that owns the root, never in the caller's: one folder for each linked kind that HOME uses. */
function linkFolders(root: string, detected: readonly string[]): string[] {
  const home = dirname(dirname(root));
  if (!platform.paths.same(managedSkillsRoot(home), root)) return [];
  return Object.entries(PERSONAL_SKILLS).flatMap(([kind, { folder, link }]) => link
    && (detected.includes(kind) || statSync(join(home, dirname(folder)), { throwIfNoEntry: false })?.isDirectory()) ? [join(home, folder)] : []);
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
