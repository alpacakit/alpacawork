import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { platform } from '@alpacawork/core/platform';
import { signalGroup } from '@alpacawork/core/posix-process';
import { powerShellExecutable, systemExecutable, windowless } from '@alpacawork/core/windows-native';

/**
 * What differs between OSes when the app installs the server on this PC:
 * - `script`: the file in `installers/` to run. Every script keeps the contract at the top of `unix.sh`.
 * - `command(path)`: the command that runs the script at `path`, before the script's own arguments.
 * - `options`: spawn options that keep the script out of sight and let `stop` reach its commands.
 * - `stop(pid)`: end the script and every command it started.
 */
const posix = {
  script: 'unix.sh',
  command: path => ['/bin/sh', path],
  options: { detached: true },
  async stop(pid) { signalGroup(pid, 'SIGKILL'); },
};

const windows = {
  script: 'windows.ps1',
  command: path => [powerShellExecutable(), '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path],
  options: windowless,
  async stop(pid) {
    try {
      await promisify(execFile)(systemExecutable('taskkill.exe'), ['/T', '/F', '/PID', String(pid)], windowless);
    } catch (error) {
      if (error.code !== 128) throw error; // The script has already ended.
    }
  },
};

const hosts = { 'linux-x64-glibc': posix, 'darwin-arm64': posix, 'win32-x64': windows };

export const installerHost = hosts[platform.target];
