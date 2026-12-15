import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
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

export const supportsLocalInstall =
  (process.platform === 'linux' && process.arch === 'x64') ||
  (process.platform === 'darwin' && process.arch === 'arm64');

export async function runInstaller(script, language, logPath, recordPath, signal, progress) {
  const log = await open(logPath, 'a', 0o600);
  try {
    if (signal.aborted) return 'cancelled';
    const child = spawn('/bin/sh', [script, language, recordPath], {
      detached: true,
      stdio: ['ignore', 'pipe', log.fd],
    });
    function cancel() {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') console.error('Stop the server installer:', error);
      }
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
