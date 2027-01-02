import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { desktopServer, uninstallArguments, uninstallBlocker } from '@alpacawork/core/desktop-app';

/** Opens the app on its uninstall window; Windows runs it this way, before it removes the app (`build/installer.nsh`). */
export const uninstallArgument = '--uninstall';
/** With the argument above: show nothing and keep the data. */
export const quietArgument = '--quiet';
/** What the Windows uninstaller reads from the app that it ran. Any other code: the app could not ask. */
export const uninstallExit = { remove: 10, cancel: 20 };

/**
 * Remove the server the app installed, with the alpacawork command that came with it. Returns undefined once it is
 * gone, or what is in the way: `agents` still working, `updating`, or `failed`.
 */
export async function uninstallServer([executable, ...command], options, logPath, env = process.env) {
  const log = await open(logPath, 'a', 0o600);
  try {
    const child = spawn(executable, [...command, ...uninstallArguments(options)], { env, windowsHide: true, stdio: ['ignore', log.fd, 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
    const code = await new Promise((resolve, reject) => {
      child.once('close', resolve);
      child.once('error', reject);
    });
    await log.write(stderr);
    return code === 0 ? undefined : uninstallBlocker(stderr);
  } finally {
    await log.close();
  }
}

/**
 * How each OS removes the app's program:
 * - `remove(executable, trash)`: while the app still runs, so it can say when that failed.
 * - `removeAfterQuit(executable)`: what has to wait until the app has quit.
 */
const programs = {
  darwin: {
    remove: (executable, trash) => trash(macBundle(executable)),
  },
  linux: {
    remove: () => promisify(execFile)('/usr/bin/pkexec', ['/usr/bin/apt-get', 'remove', '--yes', 'alpacawork-desktop']),
  },
  win32: {
    removeAfterQuit(executable) {
      // The same flag as when an installer replaces the app: the person has already answered here.
      spawn(join(dirname(executable), 'Uninstall alpacawork.exe'), ['/currentuser', '/S', '/KEEP_APP_DATA'],
        { cwd: process.env.SystemRoot, detached: true, stdio: 'ignore' }).unref();
    },
  },
};

export const macBundle = executable => join(executable, '..', '..', '..');

/** Removes the program as far as the running app can. True: it is still there, and the person has to remove it. */
export async function removeProgram(executable, trash, fault, platform = process.platform) {
  const { remove } = programs[platform];
  if (!remove) return false;
  try {
    await remove(executable, trash);
  } catch (error) {
    fault(error);
  }
  return existsSync(executable);
}

export const removeProgramAfterQuit = (executable, platform = process.platform) => programs[platform].removeAfterQuit?.(executable);

/** What the uninstall window says of the server on this PC. Only the one the app installed can go with the app. */
export function uninstallTarget(env = process.env) {
  const server = desktopServer(env);
  if (server.from === 'app') return { server: 'app', folder: server.workspace, command: server.command };
  return { server: server.from === 'none' ? null : 'person' };
}
