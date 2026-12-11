import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { hasCode } from '../errors.js';
import { claimTransferredLock } from './windows-files.js';
import { windowsCommands } from './windows-commands.js';
import { koffiEntry } from './windows-native.js';
import { age, bootId, commandLine, creation, processSnapshot, QUERY_AND_WAIT, started, terminateProcess, withProcess } from './windows-processes.js';
import { jobMembers, jobName, joinJob, runningJob, stopJob } from './windows-jobs.js';
import { processDescendants } from './posix-process.js';
import type { HostAdapter } from './types.js';

const settings = { detached: true, windowsHide: true } as const;
function plan(command: string, args: readonly string[], options: SpawnOptions) {
  return windowsCommands.plan(command, args, options.env);
}
function detach(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const launch = plan(command, args, options);
  return spawn(launch.command, launch.args, { ...options, ...settings, env: launch.env,
    windowsVerbatimArguments: launch.windowsVerbatimArguments });
}

function inJob(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const launch = plan(command, args, options);
  const module = `import { createRequire } from 'node:module';
    const koffi = createRequire(${JSON.stringify(pathToFileURL(koffiEntry()).href)})(${JSON.stringify(koffiEntry())});
    (${joinJob.toString()})(koffi, process.pid, ${jobName.toString()});`;
  if (launch.command.toUpperCase() === process.execPath.toUpperCase()) {
    // Executing the main module directly preserves Node's argv and an optional IPC channel.
    const preload = 'data:text/javascript;base64,' + Buffer.from(module).toString('base64');
    return spawn(launch.command, ['--import', preload, ...launch.args], { ...options, ...settings, env: launch.env });
  }
  const bootstrap = module + `
    const { spawn } = await import('node:child_process');
    const [command, verbatim, ...argv] = process.argv.slice(1);
    const child = spawn(command, argv, { stdio: 'inherit', windowsHide: true, windowsVerbatimArguments: verbatim === '1' });
    child.once('error', error => { console.error(error); process.exitCode = 1; });
    child.once('exit', code => { process.exitCode = code ?? 1; });`;
  return spawn(process.execPath, ['--input-type=module', '--eval', bootstrap, '--', launch.command,
    launch.windowsVerbatimArguments ? '1' : '0', ...launch.args], { ...options, ...settings, env: launch.env });
}

const CLAIMED = 'manager-lock-claimed', ACCEPTED = 'manager-lock-accepted';
function handshake(listen: NodeJS.EventEmitter, success: string, run: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Manager lock handoff timed out')), 10_000);
    const closed = () => finish(new Error('Manager lock handoff disconnected'));
    const failed = (error: Error) => finish(error);
    const message = (value: unknown) => { if (value === success) finish(); };
    function finish(error?: Error) {
      clearTimeout(timeout);
      listen.off('disconnect', closed).off('exit', closed).off('error', failed).off('message', message);
      if (error) reject(error); else resolve();
    }
    listen.once('disconnect', closed).once('exit', closed).once('error', failed).on('message', message);
    try { run(); } catch (error) { finish(error as Error); }
  });
}
function observable<T>(inspect: () => T): T | null {
  try { return inspect(); }
  catch (error) { if (hasCode(error, 'EACCES')) return null; throw error; }
}

export const windowsRun: HostAdapter['run'] = {
  spawnDetached(command, args, options, unit) {
    return unit === undefined ? inJob(command, args, options) : detach(command, args, options);
  },
  async spawnManager(command, args, options, lock) {
    const stdio = Array.isArray(options.stdio) ? options.stdio : [options.stdio, options.stdio, options.stdio];
    const child = detach(command, args, { ...options, stdio: [...stdio, lock, 'ipc'] });
    try {
      await handshake(child, CLAIMED, () => {});
      await new Promise<void>((resolve, reject) => child.send(ACCEPTED, error => error ? reject(error) : resolve()));
      return child;
    } catch (error) { child.kill(); throw error; }
  },
  async claimManagerLock() {
    if (!process.connected || !process.send) throw new Error('A manager lock handoff channel is required');
    claimTransferredLock(3);
    await handshake(process, ACCEPTED, () => process.send!(CLAIMED));
    process.disconnect!();
  },
  signalGroup(pid, signal) {
    return withProcess(pid, QUERY_AND_WAIT | (signal === 'SIGKILL' ? 1 : 0), handle => {
      const birth = creation(handle);
      if (birth === null) return false;
      // There is no portable graceful signal in Windows. The caller's grace interval still runs.
      if (signal === 'SIGTERM' || signal === 0) return true;
      if (signal !== 'SIGKILL') throw new Error(`Unsupported Windows group signal: ${signal}`);
      // Also handles a stop before the bootstrap created its Job. If the Job was created in that
      // interval, closing the bootstrap's process releases its kill-on-close handle.
      if (!stopJob(jobName(pid, birth))) terminateProcess(handle);
      return true;
    }) ?? false;
  },
  groupMembers(group) {
    const scope = runningJob(group);
    const members = scope === null ? (started(group) === null ? [] : [group]) : jobMembers(scope) ?? [];
    return members.map(pid => ({ pid, pgid: group, state: 'R', command: '' }));
  },
  async stopUnitOthers(recorded) {
    if (!recorded || !recorded.ours(recorded.scope) || recorded.scope === runningJob(process.pid)) return false;
    return stopJob(recorded.scope);
  },
  bootId,
  scope: runningJob,
  started: pid => observable(() => started(pid)),
  commandProcesses(root, scope) {
    const members = scope ? new Set(jobMembers(scope) ?? []) : null;
    const rows = processSnapshot().flatMap(row => {
      if (members && !members.has(row.pid)) return [];
      const birth = observable(() => withProcess(row.pid, QUERY_AND_WAIT, creation));
      return birth === null ? [] : [{ ...row, started: birth.toString(), ageMs: age(birth), session: root }];
    });
    return members ? rows : processDescendants(rows, root);
  },
  environment: [],
  processes() {
    // The process DACL filters protected and other users' processes. The command line is read from
    // the same process handle that established liveness, so PID reuse cannot substitute text here.
    return processSnapshot().flatMap(({ pid }) => {
      const command = observable(() => withProcess(pid, QUERY_AND_WAIT, handle =>
        creation(handle) === null ? null : commandLine(handle)));
      return command ? [{ pid, command }] : [];
    });
  },
};
