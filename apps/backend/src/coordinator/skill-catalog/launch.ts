import { CatalogUnavailable } from './files.js';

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
