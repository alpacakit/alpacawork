import { parseLaunchOptions } from '@alpacawork/contract/launch-options';
import { CatalogUnavailable } from './files.js';

export const claudeDiscoveryEnv = /^(?:CLAUDE_CODE_.*(?:SKILL|PLUGIN|SIMPLE|SAFE_MODE))$/;
export const codexDiscoveryEnv = /^CODEX_.*(?:SKILL|PLUGIN)$/;
type ValueCheck = (value: string) => boolean;
export type CatalogLaunch = {
  offset: number;
  values: readonly string[];
  flags?: readonly string[];
  checked?: Readonly<Record<string, ValueCheck>>;
  tools?: boolean;
  finalSession?: boolean;
  unsupportedEnv?: RegExp;
};

/** The Codex overrides below affect presentation, model reasoning or subagents. */
export function safeCodexOverride(value: string): boolean {
  const split = value.indexOf('=');
  if (!['model_reasoning_effort', 'service_tier', 'model_verbosity', 'agents.enabled'].includes(value.slice(0, split))) return false;
  try {
    const ast = parseLaunchOptions(value.slice(split + 1));
    const node = ast.length === 1 ? ast[0] : undefined;
    const part = node?.kind === 'word' && node.parts.length === 1 ? node.parts[0] : undefined;
    return part?.kind === 'literal' && /^[a-z_]+$/.test(part.value);
  } catch { return false; }
}

/** Validate the admitted arguments before interpreting settings. Unknown options keep their effect unknown. */
export function checkCatalogLaunch(launch: CatalogLaunch, argv: string[], env: NodeJS.ProcessEnv) {
  if (Object.entries(env).some(([name, value]) => value && launch.unsupportedEnv?.test(name)))
    throw new CatalogUnavailable('launch');
  for (let at = launch.offset; at < argv.length; at++) {
    const arg = argv[at]!;
    if (launch.values.includes(arg)) {
      if (!argv[++at]) throw new CatalogUnavailable('launch');
    } else if (launch.checked && Object.hasOwn(launch.checked, arg)) {
      if (!launch.checked[arg]!(argv[++at] ?? '')) throw new CatalogUnavailable('launch');
    } else if (launch.tools && ['--tools', '--allowedTools', '--disallowedTools'].includes(arg)) {
      const items: string[] = [];
      while (at + 1 < argv.length && !argv[at + 1]!.startsWith('-')) items.push(argv[++at]!);
      if (!items.length) throw new CatalogUnavailable('launch');
      const tools = items.flatMap(item => item.split(/[\s,]+/)).filter(Boolean);
      if (arg === '--tools' && !tools.includes('default') && !(tools.includes('Skill') && tools.includes('Read')))
        throw new CatalogUnavailable('launch');
    } else if (launch.finalSession && arg === '--' && at === argv.length - 2) at++;
    else if (!launch.flags?.includes(arg)) throw new CatalogUnavailable('launch');
  }
}
