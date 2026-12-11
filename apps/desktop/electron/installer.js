import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const stages = new Set(['step download', 'step install', 'step setup']);
const outcomes = new Map([
  ['restart', 'restart'],
  ['fail network', 'network'],
  ['fail disk', 'disk'],
  ['fail unsupported', 'unsupported'],
]);

export async function runInstaller(script, language, logPath, signal, progress) {
  if (!['linux', 'darwin'].includes(process.platform)) return 'unsupported';
  const log = await open(logPath, 'a', 0o600);
  try {
    if (signal.aborted) return 'cancelled';
    const child = spawn('/bin/sh', [script, language, logPath], {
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
    let logWrites = Promise.resolve();
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      if (terminal) return;
      if (stages.has(line)) progress(line.slice(5));
      else if (outcomes.has(line)) terminal = outcomes.get(line);
      else logWrites = logWrites.then(() => log.appendFile(line + '\n')).catch(error => {
        console.error('Write the server installer log:', error);
      });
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
      await logWrites;
    }
  } finally {
    await log.close();
  }
}
