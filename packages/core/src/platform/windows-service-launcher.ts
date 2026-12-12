import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, constants, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { hasCode } from '../errors.js';
import { releaseName } from './files.js';
import { validateService, type ServiceDefinition } from './service-definition.js';
import { windowsCommands } from './windows-commands.js';
import { listenForStop, requestWindowsStop } from './windows-events.js';
import { windowsFiles } from './windows-files.js';
import { loadReleaseNativeRuntime, windowless } from './windows-native.js';
import { started, watchParentProcess } from './windows-processes.js';
import { readLauncherInput, readServiceState, serviceArtifacts, writeServiceState, type ServiceState } from './windows-service-state.js';
import { windowsPaths } from './windows-user.js';

export const scheduledServeEvent = 'ALPACAWORK_SCHEDULED_SERVICE';
const retryIntervalMs = 5000;
const maxRetries = 5;
const stableMs = 60_000;
const orphanGraceMs = 4000;

export function readServiceFile(path: string): string {
  const fd = windowsFiles.openNoFollow(path, constants.O_RDONLY);
  try { return readFileSync(fd, 'utf8'); } finally { closeSync(fd); }
}

export type ScheduledDefinition = ServiceDefinition & { stopEvent: string; entry: string };

export async function launchScheduledService(path: string): Promise<number> {
  const definition: ScheduledDefinition = JSON.parse(readLauncherInput(path, 256 * 1024));
  validateService(definition, windowsPaths.isAbsolute);
  const releases = definition.environment.ALPACAWORK_MANAGED_RELEASES;
  if (!releases || !windowsPaths.isAbsolute(releases) || !definition.entry.split(/[\\/]/).every(windowsPaths.validName))
    throw new Error('Invalid scheduled service release location');
  const pointer = join(releases, 'current');
  const selected = releaseName(readLauncherInput(pointer, 255).replace(/\n$/, ''));
  const release = join(releases, selected);
  loadReleaseNativeRuntime(release);
  const artifacts = serviceArtifacts(path);
  const log = windowsFiles.openNoFollow(artifacts.log, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND);
  try {
    const wrapper = watchParentProcess();
    if (!wrapper) return 0;
    try {
      return await supervise(definition, join(release, definition.entry), artifacts.state, log, wrapper);
    } catch (error) {
      writeSync(log, String(error) + '\n');
      throw error;
    } finally { wrapper.close(); }
  } finally { closeSync(log); }
}

async function supervise(definition: ScheduledDefinition, entry: string, statePath: string, log: number,
  wrapper: NonNullable<ReturnType<typeof watchParentProcess>>): Promise<number> {
  if (!/^alpacawork-service-[a-f0-9]{64}$/.test(definition.stopEvent))
    throw new Error('Invalid scheduled service stop event');

  const stopping = new AbortController();
  const listener = listenForStop(definition.stopEvent, () => stopping.abort());
  let attempt: { child: ChildProcess; event: string; request: ReturnType<typeof requestWindowsStop> } | undefined;
  let forceAt = Infinity;
  let monitorError: unknown;
  const monitor = setInterval(() => {
    try {
      // Scheduler can end conhost while leaving this launcher and serve running.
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
    const previous = readServiceState(statePath);
    const status: ServiceState = { phase: 'running', restarts: previous?.restarts ?? 0, lastExitCode: previous?.lastExitCode ?? null };
    let failures = 0;
    for (let first = true; !stopRequested(); first = false) {
      if (!first) status.restarts++;
      status.phase = 'running';
      const event = `${definition.stopEvent}-${randomUUID()}`;
      const env = windowsCommands.childEnvironment({ ...process.env, ...definition.environment,
        [scheduledServeEvent]: event });
      const began = performance.now();
      const child = spawn(definition.executable, ['--', entry, ...definition.args], { cwd: definition.workingDirectory, env,
        ...windowless, stdio: ['ignore', log, log] });
      attempt = { child, event, request: null };

      const exited = once(child, 'exit');
      let code: number;
      try {
        try {
          const birth = child.pid && started(child.pid);
          if (child.pid && birth) status.serving = { pid: child.pid, started: birth };
          writeServiceState(statePath, status);
        } catch (error) {
          child.kill();
          await exited.catch(() => {});
          throw error;
        }
        try {
          const [exitCode] = await exited;
          code = exitCode ?? 1;
        } catch (error) {
          writeSync(log, String(error) + '\n');
          code = 1;
        }
      } finally {
        delete status.serving;
        // The acknowledgement may have arrived in the same tick as the exit.
        if (attempt.request?.drained()) listener.acknowledge();
        attempt.request?.close();
        attempt = undefined;
      }

      if (monitorError) throw monitorError;
      if (stopRequested() || code === 0) break;
      if (performance.now() - began >= stableMs) failures = 0;
      failures++;
      status.lastExitCode = code;
      if (failures > maxRetries) {
        status.phase = 'exhausted';
        writeSync(log, `Restart limit reached after ${failures} consecutive failures (exit code ${code}).\n`);
        writeServiceState(statePath, status);
        return code;
      }
      status.phase = 'retrying';
      writeSync(log, `Serve exited with code ${code}. Restart ${failures} of ${maxRetries} scheduled.\n`);
      writeServiceState(statePath, status);
      try { await delay(Math.min(15_000, retryIntervalMs * 2 ** (failures - 1)), undefined, { signal: stopping.signal }); }
      catch (error) { if (!hasCode(error, 'ABORT_ERR')) throw error; }
    }
    if (monitorError) throw monitorError;
    status.phase = 'stopped';
    writeServiceState(statePath, status);
    return 0;
  } finally {
    clearInterval(monitor);
    listener.close();
  }
}
