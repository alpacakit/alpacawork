import { posixLibc } from './posix-locks.js';
import { posixCommands, posixFiles, posixPaths, posixUser } from './posix-boundary.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostAdapter } from './types.js';
import { posixRun } from './posix-process.js';
import { launchdService } from './launchd-service.js';
import { DESKTOP_APP_ID, DESKTOP_UPDATER_FOLDER } from './product-folders.js';
import { claudeManagedPaths } from './user-config.js';


function isSandboxed(): boolean {
  const result = posixLibc().func('int sandbox_check(int pid, const char *operation, int type)')(process.pid, null, 0);
  if (result === 1) return true;
  if (result === 0) return false;
  throw new Error('Cannot determine whether the caller is sandboxed');
}

export const darwinAdapter: HostAdapter = {
  target: 'darwin-arm64',
  telemetry: { os: 'darwin', arch: 'arm64' },
  paths: {
    ...posixPaths,
    managedAgentConfigPaths(kind, env) {
      switch (kind) {
        case 'claude': return claudeManagedPaths('/Library/Application Support/ClaudeCode');
        case 'opencode': return ['/Library/Application Support/opencode'];
        default: return posixPaths.managedAgentConfigPaths(kind, env);
      }
    },
    desktopAppFiles: env => [
      `Caches/${DESKTOP_UPDATER_FOLDER}`, `Caches/${DESKTOP_APP_ID}`, `Caches/${DESKTOP_APP_ID}.ShipIt`,
      `HTTPStorages/${DESKTOP_APP_ID}`, 'Logs/alpacawork', `Preferences/${DESKTOP_APP_ID}.plist`,
      `Saved Application State/${DESKTOP_APP_ID}.savedState`,
    ].map(name => join(posixUser.home(env), 'Library', name)),
  },
  files: posixFiles,
  commands: { ...posixCommands, browser: (url, env) => posixCommands.plan('/usr/bin/open', [url], env) },
  user: { ...posixUser, isSandboxed },
  decodeImage(absolute) {
    const scratch = mkdtempSync(join(tmpdir(), 'alpacawork-report-image-'));
    try {
      execFileSync('/usr/bin/sips', ['-s', 'format', 'png', '--out', join(scratch, 'decoded.png'), absolute],
        { timeout: 5000, stdio: 'ignore' });
      return true;
    } catch { return false; }
    finally { rmSync(scratch, { recursive: true, force: true }); }
  },
  folderDialog(start, title) {
    // Finder's chooser, brought to the front (a background service's window opens behind the others otherwise). Every
    // AppleScript error ends osascript with status 1; a cancel is error -128.
    return { command: '/usr/bin/osascript', args: ['-e', 'on run argv', '-e', 'tell current application to activate',
      '-e', 'POSIX path of (choose folder with prompt (item 2 of argv) default location (POSIX file (item 1 of argv)))',
      '-e', 'end run', start, title],
    cancelled: (status, stderr) => status === 1 && stderr.includes('(-128)') };
  },
  run: posixRun,
  service: launchdService,
};
