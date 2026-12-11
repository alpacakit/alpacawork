import { managerLockDescriptor, managerStdio } from './manager-lock.js';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { hasCode } from '../errors.js';
import { claimTransferredLock, releaseForTransfer } from './windows-files.js';
import { windowsCommands } from './windows-commands.js';
import { koffiEntry, windowless } from './windows-native.js';
import { age, bootId, commandLine, creation, processSnapshot, QUERY_AND_WAIT, started, terminateProcess, withProcess } from './windows-processes.js';
import { inEnclosingJob, jobMembers, jobName, joinJob, runningJob, stopJob } from './windows-jobs.js';
import { processDescendants } from './posix-process.js';
import { listenForStop, requestWindowsStop, stopEventApi } from './windows-events.js';
import type { HostAdapter, ProcessGroup } from './types.js';

const settings = { detached: true, windowsHide: windowless.windowsHide } as const;
function plan(command: string, args: readonly string[], options: SpawnOptions) {
  return windowsCommands.plan(command, args, options.env);
}
function detach(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const launch = plan(command, args, options);
  return spawn(launch.command, launch.args, { ...options, ...settings, env: launch.env,
    windowsVerbatimArguments: launch.windowsVerbatimArguments });
}

function spawnGroup(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const launch = plan(command, args, options);
  const module = `import { createRequire } from 'node:module';
    const koffi = createRequire(${JSON.stringify(pathToFileURL(koffiEntry()).href)})(${JSON.stringify(koffiEntry())});
    const job = (${joinJob.toString()})(koffi, process.pid, ${jobName.toString()});
    const api = (${stopEventApi.toString()})(koffi);
    const listen = ${listenForStop.toString()};`;
  if (Array.isArray(options.stdio) && options.stdio.includes('ipc')) {
    if (launch.command.toUpperCase() !== process.execPath.toUpperCase())
      throw new Error('Only a Node entry can receive a Run IPC channel');
    // Node entries with IPC keep their original PID and channel. Relay only once the entry accepts SIGTERM.
    const code = module + `
      const watch = setInterval(() => {
        if (!process.listenerCount('SIGTERM')) return;
        clearInterval(watch);
        const stop = listen(api, job, () => process.emit('SIGTERM'));
        process.once('exit', () => stop.close(true));
      }, 30).unref();`;
    const preload = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
    return spawn(launch.command, ['--import', preload, ...launch.args], { ...options, ...settings, env: launch.env });
  }
  const bootstrap = module + `
    const { spawn } = await import('node:child_process');
    const [command, verbatim, ...argv] = process.argv.slice(1);
    const child = spawn(command, argv, { stdio: 'pipe', windowsHide: ${windowless.windowsHide}, windowsVerbatimArguments: verbatim === '1' });
    process.stdin.pipe(child.stdin);
    child.stdin.on('error', error => {
      if (!['EPIPE', 'ERR_STREAM_DESTROYED'].includes(error.code)) console.error(error);
    });
    child.stdout.pipe(process.stdout, { end: false });
    child.stderr.pipe(process.stderr, { end: false });
    const stop = listen(api, job, () => { process.stdin.unpipe(child.stdin); child.stdin.end(); });
    child.once('error', error => { console.error(error); process.exitCode = 1; });
    let drain;
    child.once('exit', () => {
      // A detached grandchild may keep these pipes open. Give the exited command's output time to
      // finish, then let the bootstrap exit and its Job close even if those handles were inherited.
      drain = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, 500).unref();
    });
    child.once('close', code => {
      clearTimeout(drain);
      process.stdin.pause();
      stop.close(true);
      process.exitCode = code ?? 1;
    });`;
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

function groupName(group: ProcessGroup): string {
  return jobName(group.pid, BigInt(group.started!));
}

export const windowsRun: HostAdapter['run'] = {
  spawnDetached: detach,
  spawnGroup,
  inEnclosingJob,
  groupAlive(group) {
    if (group.started === null) return false;
    return Boolean(jobMembers(groupName(group))?.length) || started(group.pid) === group.started;
  },
  requestStop(group) {
    if (group.started === null) return false;
    const request = requestWindowsStop(groupName(group));
    request?.close();
    return request !== null;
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
    const child = detach(command, args, { ...options, stdio: managerStdio(options, lock, true) });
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
  signalGroup(pid, signal) {
    const group = { pid, started: started(pid) };
    if (signal === 0) return this.groupAlive(group);
    if (signal === 'SIGTERM') return this.requestStop(group);
    if (signal === 'SIGKILL') return this.forceStop(group);
    throw new Error(`Unsupported Windows group signal: ${signal}`);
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
