import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { installerHost } from './installer-hosts.js';

const stages = new Map([
  ['step download', 'download'],
  ['step install', 'install'],
  ['step setup', 'setup'],
]);
const outcomes = new Map([
  ['fail network', 'network'],
  ['fail disk', 'disk'],
]);

/** Runs this OS's installer from `directory`, reports each step it starts, and returns how it ended. */
export async function runInstaller(directory, language, logPath, recordPath, nodeFolder, signal, progress) {
  const log = await open(logPath, 'a', 0o600);
  try {
    if (signal.aborted) return 'cancelled';
    const [command, ...args] = installerHost.command(join(directory, installerHost.script));
    const child = spawn(command, [...args, language, recordPath, nodeFolder], {
      ...installerHost.options,
      stdio: ['ignore', 'pipe', log.fd],
    });
    function cancel() {
      if (!child.pid) return;
      try { installerHost.stop(child.pid); }
      catch (error) { console.error('Stop the server installer:', error); }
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
