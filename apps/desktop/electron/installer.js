import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const stages = new Map([
  ['step download', 'download'],
  ['step install', 'install'],
  ['step setup', 'setup'],
]);
const outcomes = new Map([
  ['fail network', 'network'],
  ['fail disk', 'disk'],
  ['fail unsupported', 'unsupported'],
]);

const unix = {
  script: 'unix.sh',
  command: script => ['/bin/sh', script],
  // A process group of its own lets Cancel stop the commands the script started.
  options: { detached: true },
  stop(pid) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') console.error('Stop the server installer:', error);
    }
  },
};
const systemFile = (...path) => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...path);
const windows = {
  script: 'windows.ps1',
  command: script => [systemFile('WindowsPowerShell', 'v1.0', 'powershell.exe'),
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
  options: { windowsHide: true },
  stop(pid) {
    spawn(systemFile('taskkill.exe'), ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' })
      .once('error', error => console.error('Stop the server installer:', error));
  },
};

/** How this PC installs the server, or undefined where it can't run one. */
export const localInstaller = {
  'linux-x64': unix,
  'darwin-arm64': unix,
  'win32-x64': windows,
}[`${process.platform}-${process.arch}`];

export async function runInstaller(script, language, logPath, recordPath, signal, progress) {
  const log = await open(logPath, 'a', 0o600);
  try {
    if (signal.aborted) return 'cancelled';
    const [command, ...args] = localInstaller.command(script);
    const child = spawn(command, [...args, language, recordPath], {
      ...localInstaller.options,
      stdio: ['ignore', 'pipe', log.fd],
    });
    function cancel() {
      if (child.pid) localInstaller.stop(child.pid);
    }
    signal.addEventListener('abort', cancel, { once: true });
    let terminal;
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      if (terminal) return;
      const step = stages.get(line);
      if (step) progress(step);
      else if (outcomes.has(line)) terminal = outcomes.get(line);
    });
    try {
      const code = await new Promise((resolve, reject) => {
        child.once('close', resolve);
        child.once('error', reject);
      });
      return signal.aborted ? 'cancelled' : terminal ?? (code === 0 ? 'done' : 'other');
    } finally {
      signal.removeEventListener('abort', cancel);
      lines.close();
    }
  } finally {
    await log.close();
  }
}
