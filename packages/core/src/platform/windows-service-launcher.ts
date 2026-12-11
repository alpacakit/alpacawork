import { spawn, type ChildProcess } from 'node:child_process';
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
import { watchParentProcess } from './windows-processes.js';
import { windowsPaths } from './windows-user.js';

export const scheduledServeEvent = 'ALPACAWORK_SCHEDULED_SERVICE';
const retryIntervalMs = 5000;
const maxRetries = 3;
const orphanGraceMs = 4000;

export function readServiceFile(path: string): string {
  const fd = windowsFiles.openNoFollow(path, constants.O_RDONLY);
  try { return readFileSync(fd, 'utf8'); } finally { closeSync(fd); }
}

export type ScheduledDefinition = ServiceDefinition & { stopEvent: string };

export async function launchScheduledService(path: string): Promise<number> {
  const wrapper = watchParentProcess();
  if (!wrapper) return 0;
  try { return await supervise(path, wrapper); } finally { wrapper.close(); }
}

async function supervise(path: string, wrapper: NonNullable<ReturnType<typeof watchParentProcess>>): Promise<number> {
  const definition: ScheduledDefinition = JSON.parse(readServiceFile(path));
  validateService(definition, windowsPaths.isAbsolute);
  if (!/^Global\\alpacawork-service-[a-f0-9]{64}$/.test(definition.stopEvent))
    throw new Error('Invalid scheduled service stop event');

  const stopping = new AbortController();
  const listener = listenForStop(stopEventApi(koffi()), definition.stopEvent, () => stopping.abort());
  let attempt: { child: ChildProcess; event: string; request: ReturnType<typeof requestWindowsStop> } | undefined;
  let forceAt = Infinity;
  let monitorError: unknown;
  const monitor = setInterval(() => {
    try {
      // Scheduler can end wscript while leaving this launcher and serve running.
      if (forceAt === Infinity && wrapper.exited()) {
        forceAt = performance.now() + orphanGraceMs;
        stopping.abort();
      }
      if (!attempt || !stopping.signal.aborted) return;
      if (performance.now() >= forceAt) {
        attempt.child.kill();
        return;
      }
      // Serve may still be creating its private event.
      attempt.request ??= requestWindowsStop(attempt.event);
      if (attempt.request?.drained()) listener.acknowledge();
    } catch (error) {
      monitorError = error;
      stopping.abort();
      attempt?.child.kill();
      clearInterval(monitor);
    }
  }, 30).unref();
  const stopRequested = () => stopping.signal.aborted || listener.requested() || wrapper.exited();
  try {
    for (let retries = 0; !stopRequested(); retries++) {
      const event = `${definition.stopEvent}-${randomUUID()}`;
      const env = windowsCommands.childEnvironment({ ...process.env, ...definition.environment, [scheduledServeEvent]: event });
      const child = spawn(definition.executable, definition.args, { cwd: definition.workingDirectory, env,
        windowsHide: windowless.windowsHide, stdio: 'inherit' });
      attempt = { child, event, request: null };

      let status: number;
      try {
        const [code] = await once(child, 'exit');
        status = code ?? 1;
      } catch (error) {
        console.error(error);
        status = 1;
      } finally {
        // The acknowledgement may have arrived in the same tick as the exit.
        if (attempt.request?.drained()) listener.acknowledge();
        attempt.request?.close();
        attempt = undefined;
      }

      if (monitorError) throw monitorError;
      if (stopRequested() || status === 0 || retries === maxRetries) return status;
      try { await delay(retryIntervalMs, undefined, { signal: stopping.signal }); }
      catch (error) { if (!hasCode(error, 'ABORT_ERR')) throw error; }
    }
    if (monitorError) throw monitorError;
    return 0;
  } finally {
    clearInterval(monitor);
    listener.close();
  }
}
