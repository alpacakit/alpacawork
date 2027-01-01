import { execFileSync } from 'node:child_process';
import { platform } from '@alpacawork/core/platform';
import { signalGroup } from '@alpacawork/core/posix-process';
import { powerShellExecutable, systemExecutable, windowless } from '@alpacawork/core/windows-native';

/**
 * What differs between OSes when the app installs the server on this PC:
 * - `script`: the file in `installers/` to run. Every script keeps the contract at the top of `unix.sh`.
 * - `command(path)`: the command that runs the script at `path`, before the script's own arguments.
 * - `options`: spawn options that keep the script out of sight and let `stop` reach its commands.
 * - `stop(pid)`: end the script and every command it started before returning, since the app may be quitting.
 */
const posix = {
  script: 'unix.sh',
  command: path => ['/bin/sh', path],
  options: { detached: true },
  stop(pid) { signalGroup(pid, 'SIGKILL'); },
};

const windows = {
  script: 'windows.ps1',
  command: path => [powerShellExecutable(), '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path],
  options: windowless,
  stop(pid) {
    try {
      execFileSync(systemExecutable('taskkill.exe'), ['/T', '/F', '/PID', String(pid)], { ...windowless, stdio: 'ignore' });
    } catch (error) {
      if (error.status !== 128) throw error; // The script has already ended.
    }
  },
};

const hosts = { 'linux-x64-glibc': posix, 'darwin-arm64': posix, 'win32-x64': windows };

export const installerHost = hosts[platform.target];
