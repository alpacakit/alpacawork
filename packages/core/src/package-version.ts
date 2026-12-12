/** The local distribution facts and CLI routing list shared by every CLI entry. No host adapter or server access. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readPackageVersion(root: string) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const source = readFileSync(join(root, 'SOURCE'), 'utf8').trim();
  if (!pkg.alpacawork || pkg.alpacawork.source !== source) throw new Error('Package/SOURCE mismatch');
  const format = readFileSync(join(root, 'FORMAT'), 'utf8').trim();
  if (pkg.alpacawork.format !== format) throw new Error('Package/FORMAT mismatch');
  return { name: pkg.name, version: pkg.version, node: process.versions.node, ...pkg.alpacawork };
}

/** Local installation management commands dispatched directly by the launcher without a server. */
export const LOCAL_MANAGEMENT_COMMANDS: readonly string[] = [
  'setup',
  'uninstall',
  'telemetry',
  'deploy',
  'migrate',
  'start',
  'stop',
  'restart',
  'status',
];

/**
 * Single authoritative list of commands that never redirect to ALPACAWORK_RUN_CLI inside a Run.
 * Shared by both the packaged launcher (`apps/launcher/launcher.mjs`) and the CLI entry (`apps/cli/src/cli-entry.ts`).
 */
export const NON_REDIRECTED_CLI_COMMANDS: readonly string[] = [
  'backend',
  'skills',
  ...LOCAL_MANAGEMENT_COMMANDS,
];

const OPTIONS_WITH_VALUE = new Set(['--workspace', '--server']);

function firstPositionalCommand(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') return args[i + 1] ?? null;
    if (arg.startsWith('-')) {
      if (OPTIONS_WITH_VALUE.has(arg)) i++;
      continue;
    }
    return arg;
  }
  return null;
}

/** True when `args` invokes a local/management command that must run in this package rather than ALPACAWORK_RUN_CLI. */
export function skipsRunCliRedirect(args: readonly string[]): boolean {
  const first = args[0];
  if (first !== undefined && NON_REDIRECTED_CLI_COMMANDS.includes(first)) return true;
  const positional = firstPositionalCommand(args);
  return positional !== null && NON_REDIRECTED_CLI_COMMANDS.includes(positional);
}
