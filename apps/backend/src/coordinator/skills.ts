/** Read-only local skill catalogs. A read cannot start a CLI or initialize a plugin. */
import { platform } from '@alpacawork/core';
import type { SkillInvocation } from '@alpacawork/contract/coordinator';
import { coordinatorCwd } from '../runs/execution-control.js';
import { projectRoots, type CatalogInput } from './skill-catalog/context.js';
import type { Definition } from './skill-catalog/definitions.js';
import { Files, CatalogUnavailable, type CatalogReason } from './skill-catalog/files.js';
import { checkCatalogLaunch } from './skill-catalog/launch.js';
import { skillProvider } from './skill-catalog/providers.js';

type CatalogSkill = { name: string; description: string; invocation: SkillInvocation };
type Catalog = { status: 'ready'; profile: string; skills: CatalogSkill[]; skillLimit?: 1 } |
  { status: 'unavailable'; profile: string; skills: []; reason: CatalogReason };

export async function coordinatorSkills(input: CatalogInput & { adapter: string }): Promise<Catalog> {
  const { profile, argv, env } = input, cwd = coordinatorCwd(input.root);
  try {
    const provider = skillProvider(input.adapter);
    if (provider === undefined) throw new CatalogUnavailable('launch');
    if (provider === null) throw new CatalogUnavailable('invocation');
    checkCatalogLaunch(provider.launch, argv, env);
    const home = platform.user.home(env);
    if (!home || !platform.paths.isAbsolute(home)) throw new CatalogUnavailable('launch');
    const files = new Files();
    if (await files.kind(cwd) === 'file') throw new CatalogUnavailable('unreadable');
    const roots = await projectRoots(files, cwd);
    const { locations, exclude, ambiguousNames } = await provider.discover({ ...input, cwd, home, files, roots });
    const definitions = new Map<string, Definition>(), ambiguous = new Set<string>();
    for (const location of locations) for (const definition of await location.read(files)) {
      if (exclude?.(definition)) continue;
      if (ambiguousNames) {
        // A symlink alias is one Codex definition, whereas a second file makes the name ambiguous.
        if ([...definitions.values()].some(item => platform.paths.same(item.path, definition.path))) continue;
        if (definitions.has(definition.name)) ambiguous.add(definition.name);
      }
      if (!definitions.has(definition.name)) definitions.set(definition.name, definition);
    }
    const skills = [...definitions.values()].filter(definition => definition.invocable && !ambiguous.has(definition.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'))
      .map(({ name, commandName, description }) => ({ name: commandName ?? name, description, invocation: provider.invocation }));
    return { status: 'ready', profile, skills, ...(provider.leadingCommand ? { skillLimit: 1 } : {}) };
  } catch (error) {
    return { status: 'unavailable', profile, skills: [], reason: error instanceof CatalogUnavailable ? error.reason : 'unreadable' };
  }
}
