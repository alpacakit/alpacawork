import { managerLockDescriptor, managerStdio } from './manager-lock.js';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hasCode } from '../errors.js';
import { claimTransferredLock, releaseForTransfer } from './windows-files.js';
import { windowsCommands } from './windows-commands.js';
import { attachHiddenConsole, windowless, type Handle } from './windows-native.js';
import { age, bootId, commandLine, creation, hasExited, processSnapshot, QUERY_AND_WAIT, QUERY_LIMITED, started, terminateProcess, withProcess } from './windows-processes.js';
import { inJob, jobMembers, jobName, joinJob, runningJob, serviceJobEnvironment, stopJob } from './windows-jobs.js';
import { captureGroup, processDescendants } from './posix-process.js';
import { listenForStop, requestWindowsStop } from './windows-events.js';
import { currentUserSid, processOwner } from './windows-security.js';
import type { HostAdapter, HostProcess, ProcessGroup } from './types.js';

const groupEntry = 'ALPACAWORK_GROUP_ENTRY';

function detach(command: string, args: readonly string[], options: SpawnOptions, launchExternal?: string, serviceJob?: string): ChildProcess {
  const cwd = options.cwd;
  const launch = windowsCommands.plan(command, args, options.env, typeof cwd === 'string' ? cwd : cwd && fileURLToPath(cwd));
  const env = windowsCommands.childEnvironment({ ...launch.env, [groupEntry]: '1',
    [serviceJobEnvironment]: serviceJob }, {});
  const argv = launchExternal
    ? [launchExternal, launch.command, launch.windowsVerbatimArguments ? '1' : '0', ...launch.args]
    : launch.args;
  return spawn(launchExternal ? process.execPath : launch.command, argv, {
    ...options, ...windowless, detached: true, env,
    windowsVerbatimArguments: !launchExternal && launch.windowsVerbatimArguments,
  });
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

function groupName(group: ProcessGroup): string {
  return jobName(group.pid, BigInt(group.started!));
}

/** Some processes, such as elevated ones, refuse only the query for their user. Their command line still tells what they run. */
function ownedByOther(handle: Handle, own: string): boolean {
  try { return processOwner(handle) !== own; } catch { return false; }
}
function readableCommand(handle: Handle): string | null {
  try { return commandLine(handle); } catch { return null; }
}

export const windowsRun: HostAdapter['run'] = {
  supportsCommandTimeout: false,
  signalCommand(row, signal) {
    if (signal !== 'SIGKILL') throw new Error(`Windows cannot send ${signal} to one process`);
    return withProcess(row.pid, QUERY_AND_WAIT | 1, handle => {
      if (creation(handle)?.toString() !== row.started) return 'stale';
      terminateProcess(handle);
      return 'sent';
    }) ?? 'ESRCH';
  },
  spawnGroup(command, args, options, entry) {
    const child = entry.kind === 'external' ? detach(command, args, options, entry.bootstrap)
      : entry.nodeEntry ? detach(process.execPath, [entry.nodeEntry, ...args], options)
      : detach(command, args, options);
    return captureGroup(child, this.started);
  },
  runExternalCommand() {
    this.enterGroup();
    const [command, verbatim, ...args] = process.argv.slice(2);
    if (!command || (verbatim !== '0' && verbatim !== '1')) throw new Error('Expected a Windows command plan');
    const child = spawn(command, args, { stdio: 'inherit', windowsVerbatimArguments: verbatim === '1' });
    child.once('error', error => { console.error(error); process.exitCode = 1; });
    child.once('exit', code => { process.exitCode = code ?? 1; });
  },
  enterGroup(stop) {
    const group = { pid: process.pid, started: started(process.pid) };
    if (process.env[groupEntry] !== '1') return group;
    delete process.env[groupEntry];
    const serviceJob = process.env[serviceJobEnvironment];
    delete process.env[serviceJobEnvironment];
    if (serviceJob && inJob(serviceJob)) throw new Error('Run manager still belongs to the scheduled service Job');
    // Allocate the console before joining the Job so its OS host can live until this entry exits.
    attachHiddenConsole();
    const job = joinJob();
    if (stop) {
      const listener = listenForStop(job.slice('Local\\'.length), stop);
      process.once('exit', () => listener.close(true));
    }
    return group;
  },
  groupAlive(group) {
    if (group.started === null) return false;
    return Boolean(jobMembers(groupName(group))?.length) || started(group.pid) === group.started;
  },
  requestStop(group) {
    if (!this.groupAlive(group)) return 'gone';
    const request = requestWindowsStop(groupName(group).slice('Local\\'.length));
    if (!request) return this.groupAlive(group) ? 'unavailable' : 'gone';
    request.close();
    return 'requested';
  },
  forceStop(group) {
    if (group.started === null) return false;
    if (stopJob(groupName(group))) return true;
    return withProcess(group.pid, QUERY_AND_WAIT | 1, handle => {
      if (creation(handle)?.toString() !== group.started) return false;
      // If the bootstrap joined its Job during this call, closing the process also closes that Job.
      terminateProcess(handle);
      return true;
    }) ?? false;
  },
  async transferManagerLock(command, args, options, lock) {
    releaseForTransfer(lock);
    const child = detach(command, args, { ...options, stdio: managerStdio(options, lock, true) }, undefined, process.env[serviceJobEnvironment]);
    try {
      await handshake(child, CLAIMED, () => {});
      await new Promise<void>((resolve, reject) => child.send(ACCEPTED, error => error ? reject(error) : resolve()));
      return child;
    } catch (error) { child.kill(); throw error; }
  },
  async receiveManagerLock() {
    if (!process.connected || !process.send) throw new Error('A manager lock handoff channel is required');
    claimTransferredLock(managerLockDescriptor);
    await handshake(process, ACCEPTED, () => process.send!(CLAIMED));
    process.disconnect!();
  },
  async groupProcesses(group) {
    if (group.started === null) return [];
    return jobMembers(groupName(group)) ?? (started(group.pid) === group.started ? [group.pid] : []);
  },
  // Every Run joins a no-breakaway Windows Job, which terminateAgent already emptied.
  cleanupManagerScope: async () => 'contained',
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
    const own = currentUserSid();
    return processSnapshot().flatMap(({ pid, parent }): HostProcess[] => {
      try {
        return withProcess(pid, QUERY_LIMITED, (handle): HostProcess[] => {
          if (ownedByOther(handle, own)) return [];
          const command = readableCommand(handle);
          if (hasExited(handle)) return [];
          return [command === null ? { pid, parent, command: '', unreadable: true } : { pid, parent, command }];
        }) ?? [];
      } catch (error) {
        // The release tree is accessible only to its owner and SYSTEM.
        if (hasCode(error, 'EACCES')) return [];
        throw error;
      }
    });
  },
};
