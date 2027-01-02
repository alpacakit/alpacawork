/**
 * The desktop app on this PC, as the app and the server both know it: whether the server came with the app, where the
 * app is, and what goes with it. The server may outlive the app, and either may be the one that takes the rest away.
 */
import { readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { hasCode } from './errors.js';
import { installationPath } from './installation-path.js';
import { platform, productFolders } from './platform/index.js';
import type { Environment } from './platform/types.js';

/**
 * Who installed the server of this PC. `app`: the desktop app, with the Node.js in its own folder; `command` runs the
 * alpacawork command installed with that Node.js, before the command's own arguments. `terminal`: a person. `unknown`:
 * a record is there and does not say.
 */
export type DesktopServer = { from: 'none' | 'terminal' | 'unknown' } |
  { from: 'app'; workspace: string; command: [executable: string, script: string] };

const real = (path: string) => { try { return realpathSync.native(path); } catch { return null; } };

export function desktopServer(env: Environment): DesktopServer {
  let record: { nodeExecutable?: unknown; workspace?: unknown };
  try { record = JSON.parse(readFileSync(installationPath(env), 'utf8')); }
  catch (error) { return { from: hasCode(error, 'ENOENT') ? 'none' : 'unknown' }; }
  if (typeof record?.nodeExecutable !== 'string' || typeof record.workspace !== 'string') return { from: 'unknown' };
  const executable = real(record.nodeExecutable), folder = real(productFolders(env).desktopNode);
  if (!folder || !platform.paths.contains(folder, executable ?? record.nodeExecutable)) return { from: 'terminal' };
  if (!executable) return { from: 'unknown' };
  for (const name of readdirSync(folder)) {
    const node = join(folder, name);
    if (!platform.paths.contains(node, executable)) continue;
    const installed = join(platform.commands.npmGlobalModules(node), 'alpacawork');
    try {
      const { bin } = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
      return { from: 'app', workspace: record.workspace, command: [executable, join(installed, bin.alpacawork)] };
    } catch { /* The command is gone, so nothing here can take the server away. */ }
  }
  return { from: 'unknown' };
}

/** How an app or a server asks the alpacawork command to take the server away; the person has already answered there. */
export const uninstallArguments = (options: { deleteData?: boolean; stopAgents?: boolean; deleteAppLeftovers?: boolean }): string[] =>
  ['uninstall', '--yes', ...(options.deleteData ? ['--delete-data'] : []), ...(options.stopAgents ? ['--stop-agents'] : []),
    ...(options.deleteAppLeftovers ? ['--delete-app-leftovers'] : [])];

const BLOCKERS: Partial<Record<string, 'agents' | 'updating'>> = { uninstall_agents_running: 'agents', uninstall_update_running: 'updating' };
/** What was in the way of that command: it gives its reason in the last line it writes to stderr. */
export function uninstallBlocker(stderr: string): 'agents' | 'updating' | 'failed' {
  try { return BLOCKERS[JSON.parse(stderr.trimEnd().split('\n').at(-1)!).error.reason.kind] ?? 'failed'; }
  catch { return 'failed'; }
}

const locationPath = (env: Environment) => join(productFolders(env).config, 'desktop-app.json');

/** Where the app is, while the server it installed is to ask about itself once the app is gone; null otherwise. */
export function readDesktopAppLocation(env: Environment): string | null {
  try {
    const { path } = JSON.parse(readFileSync(locationPath(env), 'utf8'));
    return typeof path === 'string' && platform.paths.isAbsolute(path) ? path : null;
  } catch (error) {
    if (hasCode(error, 'ENOENT') || error instanceof SyntaxError) return null;
    throw error;
  }
}
export function saveDesktopAppLocation(env: Environment, path: string): void {
  if (readDesktopAppLocation(env) !== path) platform.files.writePrivate(locationPath(env), JSON.stringify({ path }) + '\n');
}
export const forgetDesktopApp = (env: Environment): void => rmSync(locationPath(env), { force: true });

const needsAppNode = (env: Environment) => !['none', 'terminal'].includes(desktopServer(env).from);
/** Everything the app leaves beside its own program. Its Node.js stays as long as an installation needs it. */
export function desktopAppLeftovers(env: Environment, nodeStays = needsAppNode(env)): string[] {
  const folders = productFolders(env);
  return [folders.desktop, ...(nodeStays ? [] : [folders.desktopNode]), ...platform.paths.desktopAppFiles(env)];
}
/**
 * Removed once process `pid` has ended: that process is the app, or runs on the app's Node.js. alpacawork's folder goes
 * with its last part.
 */
export function removeDesktopAppLeftovers(env: Environment, pid: number): void {
  const leftovers = desktopAppLeftovers(env);
  forgetDesktopApp(env);
  platform.files.removeAfterExit(pid, leftovers, productFolders(env).root);
}
