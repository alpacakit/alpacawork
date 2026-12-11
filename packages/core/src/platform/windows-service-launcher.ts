import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, constants, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { hasCode } from '../errors.js';
import { validateService, type ServiceDefinition } from './service-definition.js';
import { windowsCommands } from './windows-commands.js';
import { listenForStop, requestWindowsStop, stopEventApi } from './windows-events.js';
import { windowsFiles } from './windows-files.js';
import { koffi, windowless } from './windows-native.js';
import { windowsPaths } from './windows-user.js';

export const scheduledServeEvent = 'ALPACAWORK_SCHEDULED_SERVICE';
const retryIntervalMs = 5000;
const maxRetries = 3;

export function readServiceFile(path: string): string {
  const fd = windowsFiles.openNoFollow(path, constants.O_RDONLY);
  try { return readFileSync(fd, 'utf8'); } finally { closeSync(fd); }
}

/** Serve may still be creating its private event when the task receives stop. */
function relayStop(event: string, launcher: ReturnType<typeof listenForStop>): () => void {
  let request: ReturnType<typeof requestWindowsStop> = null;
  const timer = setInterval(() => {
    if (!launcher.requested()) return;
    request ??= requestWindowsStop(event);
    if (request?.drained()) {
      launcher.acknowledge();
      clearInterval(timer);
    }
  }, 30).unref();
  return () => { clearInterval(timer); request?.close(); };
}

export type ScheduledDefinition = ServiceDefinition & { stopEvent: string };

export async function launchScheduledService(path: string): Promise<number> {
  const definition: ScheduledDefinition = JSON.parse(readServiceFile(path));
  validateService(definition, windowsPaths.isAbsolute);
  if (!/^Global\\alpacawork-service-[a-f0-9]{64}$/.test(definition.stopEvent))
    throw new Error('Invalid scheduled service stop event');

  const sleep = new AbortController();
  const listener = listenForStop(stopEventApi(koffi()), definition.stopEvent, () => sleep.abort());
  try {
    for (let retries = 0; !listener.requested(); retries++) {
      const event = `${definition.stopEvent}-${randomUUID()}`;
      const env = windowsCommands.childEnvironment({ ...process.env, ...definition.environment, [scheduledServeEvent]: event });
      const child = spawn(definition.executable, definition.args, { cwd: definition.workingDirectory, env,
        windowsHide: windowless.windowsHide, stdio: 'inherit' });
      const stopRelay = relayStop(event, listener);

      let status: number;
      try {
        const [code] = await once(child, 'exit');
        status = code ?? 1;
      } catch (error) {
        console.error(error);
        status = 1;
      } finally {
        stopRelay();
      }

      if (listener.requested() || status === 0 || retries === maxRetries) return status;
      try { await delay(retryIntervalMs, undefined, { signal: sleep.signal }); }
      catch (error) { if (!hasCode(error, 'ABORT_ERR')) throw error; }
    }
    return 0;
  } finally {
    listener.close();
  }
}
