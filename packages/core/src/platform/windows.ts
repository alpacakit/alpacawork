/** Windows x64 (`win32-x64`) host adapter implementation. Zero native DLLs load on import. */
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import type { HostAdapter } from './types.js';
import { winEnvGet, windowsCommands } from './windows-commands.js';
import { windowsFiles } from './windows-files.js';
import {
  checkPrivateFileWin32, currentUserSid, isCurrentTokenElevated, isCurrentTokenSandboxed,
  restrictPrivateFileWin32,
} from './windows-native.js';
import { windowsPaths } from './windows-paths.js';
import { windowsRun } from './windows-process.js';
import { windowsService } from './windows-service.js';

export const windowsAdapter: HostAdapter = {
  target: 'win32-x64',
  arch: 'x64',
  // Usage telemetry is disabled on Windows until the telemetry contract adds a Windows OS value.
  telemetryOs: () => null,
  isSandboxed() {
    return isCurrentTokenSandboxed();
  },
  canDecodeImage(absolute) {
    try {
      execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        'Add-Type -AssemblyName System.Drawing; $img = [System.Drawing.Image]::FromFile($env:AW_IMAGE_PATH); try { $null = $img.Width } finally { $img.Dispose() }',
      ], {
        env: { ...process.env, AW_IMAGE_PATH: absolute },
        timeout: 5000,
        stdio: 'ignore',
        windowsHide: true,
      });
      return true;
    } catch {
      return false;
    }
  },
  folderDialog(start, title, env) {
    if (winEnvGet(env, 'SESSIONNAME')?.toLowerCase() === 'services') return null;
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      `$d.Description = '${title.replace(/'/g, "''")}'`,
      `$d.SelectedPath = '${start.replace(/'/g, "''")}'`,
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($d.SelectedPath); exit 0 } else { exit 1 }',
    ].join('; ');
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      cancelled: (status, stderr) => status === 1 && !stderr.trim(),
    };
  },
  user: {
    home(env) {
      // Windows home uses USERPROFILE / os.homedir() and deliberately ignores POSIX HOME (e.g. Git Bash).
      if (env) {
        const profile = winEnvGet(env, 'USERPROFILE');
        if (profile) return profile;
      }
      return homedir();
    },
    owner() {
      return currentUserSid();
    },
    isPrivileged() {
      return isCurrentTokenElevated();
    },
    checkPrivateFile(path) {
      return checkPrivateFileWin32(path);
    },
    restrictPrivateFile(path) {
      restrictPrivateFileWin32(path);
    },
  },
  paths: windowsPaths,
  files: windowsFiles,
  commands: windowsCommands,
  run: windowsRun,
  service: windowsService,
};
