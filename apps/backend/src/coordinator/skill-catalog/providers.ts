import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { platform } from '@alpacawork/core';
import type { BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';
import { PI_SKILL_INVOCATION, type SkillInvocation } from '@alpacawork/contract/coordinator';
import { appRoot } from '../../app-paths.js';
import { claudeDefinitions, codexDefinitions, manifestDefinitions, type Definition, type ManifestReader } from './definitions.js';
import type { CatalogInput, projectRoots } from './context.js';
import { CatalogUnavailable, Files } from './files.js';
import { claudeSettings, codexSettings, jsonSettings } from './settings.js';
import { parseToml } from './toml.js';
import { parseLaunchOptions } from '@alpacawork/contract/launch-options';
import type { CatalogLaunch } from './launch.js';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';

type Location = { read(files: Files): Promise<Definition[]> };
type Discovery = {
  locations: Location[];
  /** An unavailable definition either takes its place in precedence or is excluded at the source. */
  exclude?: (definition: Definition) => boolean;
  ambiguousNames?: boolean;
};
type Context = Pick<CatalogInput, 'argv' | 'env' | 'session'> & {
  cwd: string; home: string; files: Files; roots: Awaited<ReturnType<typeof projectRoots>>;
};
type Provider = {
  launch: CatalogLaunch;
  invocation: SkillInvocation;
  leadingCommand?: boolean;
  discover(context: Context): Promise<Discovery>;
};

async function claude({ home, cwd, env, files, roots }: Context): Promise<Discovery> {
  const config = resolve(cwd, env.CLAUDE_CONFIG_DIR || join(home, '.claude'));
  const managed = platform.paths.managedAgentConfigPaths('claude', env);
  for (const path of [...managed, join(config, 'managed-settings.json'), join(config, 'managed-settings.d')])
    if (await files.kind(path)) throw new CatalogUnavailable('managed');
  for (const folder of [config, ...roots.chain.map(path => join(path, '.claude')), ...(roots.main ? [join(roots.main, '.claude')] : [])])
    for (const name of ['settings.json', 'settings.local.json']) claudeSettings(await jsonSettings(files, join(folder, name)));
  const location = (folder: string, command: boolean): Location => ({
    read: files => claudeDefinitions(files, join(folder, command ? 'commands' : 'skills'), command),
  });
  const locations = [config, ...roots.chain.map(folder => join(folder, '.claude'))]
    .flatMap(folder => [location(folder, false), location(folder, true)]);
  if (roots.main) {
    for (const command of [false, true]) {
      if (!await files.kind(join(roots.chain.at(-1)!, '.claude', command ? 'commands' : 'skills')))
        locations.push(location(join(roots.main, '.claude'), command));
    }
  }
  return { locations };
}

/** Codex unpacks every bundled skill, and lists these only while the feature whose tools they use is on. */
const codexFeatureSkills = new Map([['match-settings-to-the-task', 'config_tools']]);
async function codex({ home, cwd, env, files, session, roots }: Context): Promise<Discovery> {
  // Use the runtime's home selection, including the exception for an original thread, without preparing that home.
  const owner = await import(pathToFileURL(join(appRoot(import.meta.url), 'apps/agent-cli/dist/codex-home.js')).href) as {
    defaultCodexHome(env: NodeJS.ProcessEnv, home: string): { source: string; target: string } | null;
    originalCodexThread(home: { source: string; target: string }, id: string): string | null;
  };
  const isolated = owner.defaultCodexHome(env, home);
  const config = isolated ? session && owner.originalCodexThread(isolated, session) ? isolated.source : isolated.target : resolve(cwd, env.CODEX_HOME!);
  for (const path of platform.paths.managedAgentConfigPaths('codex', env))
    if (await files.kind(path)) throw new CatalogUnavailable('managed');
  const globalConfig = join(config, 'config.toml');
  const canonicalConfig = await files.kind(globalConfig) ? await files.canonical(globalConfig) : null;
  for (const folder of roots.chain) {
    const projectConfig = join(folder, '.codex', 'config.toml');
    // Outside a repo HOME may be in the ancestor chain. Its global file is the same configuration layer.
    if (await files.kind(projectConfig) && (!canonicalConfig || !platform.paths.same(await files.canonical(projectConfig), canonicalConfig)))
      throw new CatalogUnavailable('settings');
  }
  const { disabled, features } = await codexSettings(files, globalConfig);
  const system = join(config, 'skills', '.system'), marker = join(system, '.codex-system-skills.marker');
  if (!await files.kind(marker)) throw new CatalogUnavailable('system');
  await files.text(marker);
  for (const [name, feature] of codexFeatureSkills) {
    const file = join(system, name, 'SKILL.md');
    if (features[feature] !== true && await files.kind(file)) disabled.add(await files.canonical(file));
  }
  const paths = [...roots.chain.map(folder => join(folder, '.agents', 'skills')), join(config, 'skills'), join(home, '.agents', 'skills')];
  return {
    locations: paths.map(path => ({ read: files => codexDefinitions(files, path) })),
    exclude: definition => !definition.invocable || [...disabled].some(path => platform.paths.same(path, definition.path)),
    ambiguousNames: true,
  };
}

const agyRoots = ['.agents', '.agent', '_agents', '_agent'];
const agyManifest: ManifestReader = ({ name, description, attrs }, folder) =>
  description ? { name: name ?? folder, description, invocable: attrs['disable-slash-command'] !== true } : null;
// agy 1.6.1 exposes these bundled names in the headless /skills list.
const agyBuiltinSkills = new Set(['agy-customizations', 'antigravity_guide', 'automation', 'document_deliverables',
  'migrate-agent-settings', 'migrate-workflows', 'run-workflow']);
async function agy({ home, cwd, files, roots }: Context): Promise<Discovery> {
  const config = join(home, '.gemini', 'config'), cli = join(home, '.gemini', 'antigravity-cli');
  const projectFolders = roots.repository ? [...roots.chain].reverse() : [cwd];
  const project = projectFolders.flatMap(folder => agyRoots.map(name => join(folder, name)));
  const settings = await jsonSettings(files, join(roots.repository ?? cwd, '.gemini', 'config.json'));
  if (settings.personal_customization_dir || settings.plugins) throw new CatalogUnavailable('settings');
  for (const folder of [...project, config]) {
    if (await files.kind(join(folder, 'skills.json'))) throw new CatalogUnavailable('settings');
    if ((await files.children(join(folder, 'plugins'))).length) throw new CatalogUnavailable('plugins');
  }
  const locations = [...project, cli, config, join(home, '.gemini'), join(home, '.agents')]
    .map(folder => ({ read: (files: Files) => manifestDefinitions(files, join(folder, 'skills'), { depth: 1 }, agyManifest) }));
  // The unpacked bundle includes inactive feature and worker definitions. These are the 1.6.1 CLI's public commands.
  const builtinReader: ManifestReader = (manifest, folder, file) =>
    agyBuiltinSkills.has(folder) ? agyManifest(manifest, folder, file) : null;
  locations.push({ read: files => manifestDefinitions(files, join(cli, 'builtin', 'skills'), { depth: 1 }, builtinReader) });
  return { locations };
}

const grokVendors = ['.claude', '.cursor'] as const;
const vendorDefaults = new Set(['shell', 'canvas', 'statusline']);
// Grok 1.0.104 reserves these names in the headless slash dispatcher.
const grokCommands = new Set(['compact', 'always-approve', 'context', 'session-info', 'feedback', 'deep-research', 'workflow', 'goal', 'loop', 'learn-traces', 'imagine']);
type GrokScope = 'local' | 'repo' | 'user' | 'bundled';
const grokManifest = (scope: GrokScope, vendor = false): ManifestReader => ({ name, description, attrs, body }, folder) => {
  const id = (name ?? folder).toLowerCase().replace(/[ _]+/g, '-');
  if (vendor && vendorDefaults.has(id)) return null;
  return {
    name: id,
    commandName: grokCommands.has(id) ? scope + ':' + id : undefined,
    description: description ?? body.trim().split(/\r?\n\s*\r?\n/u, 1)[0]?.replace(/\s+/g, ' ') ?? '',
    invocable: attrs['user-invocable'] !== false,
  };
};
async function tomlSettings(files: Files, path: string) {
  const contents = await files.text(path);
  return contents === null ? {} : parseToml(contents);
}
function localPath(base: string, home: string, path: string): string {
  return path.startsWith('~/') ? join(home, path.slice(2)) : resolve(base, path);
}
async function grok({ home, cwd, env, files, roots }: Context): Promise<Discovery> {
  const config = resolve(cwd, env.GROK_HOME || join(home, '.grok'));
  for (const path of platform.paths.managedAgentConfigPaths('grok', env))
    if (await files.kind(join(config, basename(path))) || await files.kind(path)) throw new CatalogUnavailable('managed');
  const user = await tomlSettings(files, join(config, 'config.toml'));
  const saved = await tomlSettings(files, join(config, 'trusted_folders.toml'));
  const trusted = roots.chain.map(folder => saved.folders?.[folder]?.trusted).find(value => typeof value === 'boolean') === true;
  const trustedRoots = !trusted ? [] : roots.repository ? roots.chain : [cwd];
  if (user.skills?.ignore?.length) throw new CatalogUnavailable('settings');
  if (user.plugins?.paths?.length || (await files.children(join(config, 'installed-plugins'))).some(name => name !== 'registry.lock' && !name.startsWith('.')))
    throw new CatalogUnavailable('plugins');
  for (const path of trustedRoots) {
    const settings = await tomlSettings(files, join(path, '.grok', 'config.toml'));
    if (settings.plugins?.paths?.length || (await files.children(join(path, '.grok', 'plugins'))).length)
      throw new CatalogUnavailable('plugins');
  }
  const vendors = grokVendors.filter(folder => {
    const vendor = folder.slice(1);
    const override = env[`GROK_${vendor.toUpperCase()}_SKILLS_ENABLED`];
    return override ? override !== 'false' && override !== '0' : user.compat?.[vendor]?.skills !== false;
  });
  const locations: Location[] = [];
  const add = (base: string, scope: GrokScope, vendor = false) => {
    const read = grokManifest(scope, vendor);
    locations.push({ read: files => manifestDefinitions(files, join(base, 'skills'), { depth: 32, descendIntoSkill: true }, read) });
    locations.push({ read: files => manifestDefinitions(files, join(base, 'commands'), { depth: 0, markdown: 'root' }, read) });
  };
  for (const folder of trustedRoots) for (const base of ['.grok', '.agents']) add(join(folder, base), folder === cwd ? 'local' : 'repo');
  for (const vendor of vendors) for (const folder of trustedRoots) add(join(folder, vendor), folder === cwd ? 'local' : 'repo', true);
  add(config, 'user');
  add(join(home, '.agents'), 'user');
  for (const vendor of vendors) add(join(home, vendor), 'user', true);
  for (const path of user.skills?.paths ?? []) {
    if (typeof path !== 'string') throw new CatalogUnavailable('settings');
    const location = localPath(cwd, home, path);
    if (await files.kind(location) === 'file') throw new CatalogUnavailable('settings');
    locations.push({ read: files => manifestDefinitions(files, location, { depth: 32, descendIntoSkill: true }, grokManifest('user', false)) });
  }
  locations.push({ read: files => manifestDefinitions(files, join(config, 'bundled', 'skills'), { depth: 1 }, grokManifest('bundled')) });
  const disabled = new Set<string>(user.skills?.disabled ?? []);
  return { locations, exclude: definition => disabled.has(definition.name) };
}

const piManifest: ManifestReader = ({ attrs }, _fallback, file) => {
  const { name, description } = attrs;
  if (typeof description !== 'string' || !description.trim()) return null;
  return { name: typeof name === 'string' && name ? name : basename(dirname(file)), description: description.replace(/\s+/g, ' ').trim() };
};
async function checkPiIgnoreFiles(files: Files, directory: string) {
  for (const name of ['.gitignore', '.ignore', '.fdignore']) {
    const contents = await files.text(join(directory, name));
    if (contents?.split(/\r?\n/).some(line => line.trim() && !line.trimStart().startsWith('#')))
      throw new CatalogUnavailable('settings');
  }
}

async function pi({ home, cwd, argv, env, files, roots }: Context): Promise<Discovery> {
  const agent = resolve(cwd, env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent'));
  const settings = await jsonSettings(files, join(agent, 'settings.json'));
  if (settings.packages?.length || settings.extensions?.some((path: string) => !path.startsWith('-builtin:')) ||
      (await files.children(join(agent, 'extensions'))).length) throw new CatalogUnavailable('settings');
  const trust = await jsonSettings(files, join(agent, 'trust.json'));
  let savedTrust: boolean | undefined;
  for (let dir = await files.kind(cwd) ? await files.canonical(cwd) : cwd; ; dir = dirname(dir)) {
    const decision = Object.entries(trust).find(([path, value]) => typeof value === 'boolean' && platform.paths.same(dir, path));
    if (decision) { savedTrust = decision[1] as boolean; break; }
    if (dirname(dir) === dir) break;
  }
  const trusted = argv.includes('--approve') ||
    !argv.includes('--no-approve') && (savedTrust ?? settings.defaultProjectTrust === 'always');
  const project = trusted ? await jsonSettings(files, join(cwd, '.pi', 'settings.json')) : {};
  if (project.packages?.length || project.extensions?.length || trusted && (await files.children(join(cwd, '.pi', 'extensions'))).length)
    throw new CatalogUnavailable('settings');
  if (settings.skills?.length || project.skills?.length) throw new CatalogUnavailable('settings');
  const paths = [
    ...(trusted ? [
      { path: join(cwd, '.pi', 'skills'), markdown: 'root' as const },
      ...roots.chain.map(folder => ({ path: join(folder, '.agents', 'skills'), markdown: 'nested' as const })),
    ] : []),
    { path: join(agent, 'skills'), markdown: 'root' as const },
    { path: join(home, '.agents', 'skills'), markdown: 'nested' as const },
  ];
  return { locations: paths.map(({ path, markdown }) => ({
    read: files => manifestDefinitions(files, path, { depth: 32, markdown, rootManifest: true, checkFolder: checkPiIgnoreFiles }, piManifest),
  })) };
}

function openCodeSkillPaths(raw: string | null): string[] {
  if (raw === null) return [];
  const errors: ParseError[] = [];
  const config = parseJsonc(raw, errors, { allowTrailingComma: true });
  if (errors.length || !config || typeof config !== 'object' || Array.isArray(config))
    throw new CatalogUnavailable('settings');
  if (config.plugins?.length || config.plugin?.length) throw new CatalogUnavailable('plugins');
  if (config.permissions?.length || config.permission || config.policies?.length ||
      config.experimental?.policies?.length || Object.keys(config.mcp?.servers ?? {}).length ||
      Object.values(config.agents ?? {}).some(agent => agent && typeof agent === 'object' && 'permissions' in agent))
    throw new CatalogUnavailable('settings');
  const paths: unknown = config.skills ?? [];
  if (!Array.isArray(paths) || paths.some(path => typeof path !== 'string' || path.includes('://') || /\{(?:env|file):/.test(path)))
    throw new CatalogUnavailable('settings');
  return paths;
}

async function opencode({ cwd, home, env, files }: Context): Promise<Discovery> {
  const directories: string[] = [];
  for (let dir = cwd; ; dir = dirname(dir)) {
    directories.push(dir);
    if (dirname(dir) === dir) break;
  }
  const global = resolve(cwd, env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode');
  const projects = directories.map(dir => join(dir, '.opencode'));
  for (const path of platform.paths.managedAgentConfigPaths('opencode', env))
    if (await files.kind(path)) throw new CatalogUnavailable('managed');
  for (const dir of [global, ...projects])
    if ((await files.children(join(dir, 'plugins'))).length) throw new CatalogUnavailable('plugins');
  // Higher-priority sources go first, including the last entry of each explicit skills array.
  const explicit = openCodeSkillPaths(env.OPENCODE_CONFIG_CONTENT ?? null).reverse();
  for (const dir of [...projects, ...directories, global])
    for (const name of ['opencode.jsonc', 'opencode.json'])
      explicit.push(...openCodeSkillPaths(await files.text(join(dir, name))).reverse());
  const paths = [
    ...explicit.map(path => localPath(cwd, home, path)),
    ...[...projects, global].flatMap(dir => [join(dir, 'skills'), join(dir, 'skill')]),
    ...['.agents', '.claude'].flatMap(vendor => [...directories, home].map(dir => join(dir, vendor, 'skills'))),
  ];
  return { locations: [...new Set(paths)].map(path => ({
    // OpenCode's documented discovery walks six directories below each source root.
    read: files => manifestDefinitions(files, path, { depth: 6, markdown: 'root' },
      ({ description }, id) => ({ name: id, description: description ?? '' })),
  })) };
}

/** The Codex overrides below affect presentation, model reasoning or subagents. */
function safeCodexOverride(value: string): boolean {
  const split = value.indexOf('=');
  if (!['model_reasoning_effort', 'service_tier', 'model_verbosity', 'agents.enabled'].includes(value.slice(0, split))) return false;
  try {
    const ast = parseLaunchOptions(value.slice(split + 1));
    const node = ast.length === 1 ? ast[0] : undefined;
    const part = node?.kind === 'word' && node.parts.length === 1 ? node.parts[0] : undefined;
    return part?.kind === 'literal' && /^[a-z_]+$/.test(part.value);
  } catch { return false; }
}

const commonBridgeValues = ['--command', '--model', '-o'];
const providers = {
  claude: {
    invocation: '/',
    launch: { offset: 1, values: ['-m', '--model', '--effort', '--session-id', '--resume', '--input-format', '--output-format', '--permission-mode', '--permission-prompts'],
      flags: ['-p', '--print', '--verbose', '--no-session-persistence', '--dangerously-skip-permissions', '--include-partial-messages'],
      tools: true, unsupportedEnv: /^CLAUDE_CODE_.*(?:SKILL|PLUGIN|SIMPLE|SAFE_MODE)$/ },
    discover: claude,
  },
  codex: {
    invocation: '$',
    launch: { offset: 2, values: [...commonBridgeValues, '-m', '-s', '--sandbox', '--output-last-message'],
      flags: ['--skip-git-repo-check', '--json', 'resume'], checked: { '-c': safeCodexOverride, '--config': safeCodexOverride },
      finalSession: true, unsupportedEnv: /^CODEX_.*(?:SKILL|PLUGIN)$/ },
    discover: codex,
  },
  agy: {
    invocation: '/', leadingCommand: true,
    launch: { offset: 2, values: [...commonBridgeValues, '--effort', '--conversation'],
      unsupportedEnv: /^(?:AGY|GEMINI)_.*(?:CONFIG|SKILL|PLUGIN|HOME|PROJECT)/ },
    discover: agy,
  },
  grok: {
    invocation: '/', leadingCommand: true,
    launch: { offset: 2, values: [...commonBridgeValues, '--effort', '--session'], flags: ['--no-subagents'],
      unsupportedEnv: /^GROK_(?:SKILL|PLUGIN|AGENT|CONFIG|TRUST)/ },
    discover: grok,
  },
  pi: {
    invocation: PI_SKILL_INVOCATION, leadingCommand: true,
    launch: { offset: 2, values: [...commonBridgeValues, '--thinking', '--session', '--instructions'],
      flags: ['--approve', '--no-approve'], unsupportedEnv: /^PI_.*(?:SKILLS|EXTENSIONS|TRUST)/ },
    discover: pi,
  },
  opencode: {
    invocation: '@',
    launch: { offset: 2, values: [...commonBridgeValues, '--session', '--instructions'], flags: ['--no-subagents'],
      unsupportedEnv: /^OPENCODE_(?:CONFIG$|CONFIG_DIR|CONFIG_PROJECT_DISABLE|DISABLE_(?:CLAUDE_CODE$|.*(?:CONFIG|SKILLS))|PERMISSION)/ },
    discover: opencode,
  },
  copilot: null,
} satisfies Record<BuiltinAdapterId, Provider | null>;

export function skillProvider(adapter: string): Provider | null | undefined {
  return Object.hasOwn(providers, adapter) ? providers[adapter as BuiltinAdapterId] : undefined;
}
