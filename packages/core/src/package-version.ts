/** The local distribution facts and CLI routing list shared by every CLI entry. No host adapter or server access. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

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

/** True when `args` invokes a local/management command that must run in this package rather than ALPACAWORK_RUN_CLI. */
export function skipsRunCliRedirect(args: readonly string[]): boolean {
  const first = args[0];
  if (first !== undefined && NON_REDIRECTED_CLI_COMMANDS.includes(first)) return true;
  const { tokens } = parseArgs({
    args: [...args],
    options: { workspace: { type: 'string' }, server: { type: 'string' } },
    strict: false,
    allowPositionals: true,
    tokens: true,
  });
  const command = tokens.find(token => token.kind === 'positional');
  return command !== undefined && NON_REDIRECTED_CLI_COMMANDS.includes(command.value);
}
