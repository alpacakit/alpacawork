/**
 * Windows process isolation and lifecycle using named Win32 Job Objects and a shared Named Event stop channel.
 *
 * Every detached launch enters its named Job Object BEFORE spawning the target executable,
 * eliminating the race window where a grandchild could spawn before Job assignment.
 * - `unit` launches break out of Task Scheduler's outer Job (`detached: true`) and enter
 *   `Local\alpacawork-unit-<unit>`, so stopping `serve` never stops running Runs.
 * - Non-unit (agent) launches enter a nested named Job `Local\alpacawork-pg-<pid>` inside
 *   the manager's unit Job with `KILL_ON_JOB_CLOSE` and without `BREAKAWAY_OK`, so stopping
 *   the Run terminates every child and `detached: true` grandchild.
 * - Graceful stop uses one Win32 Named Event (`Local\alpacawork-stop-...`) shared by `serve` and Runs.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import type { HostAdapter, HostProcess, ProcessGroupHandle, RunProcess } from './types.js';
import { processDescendants } from './posix-process.js';
import { planWindowsLaunch, WINDOWS_HIDDEN_SPAWN_OPTIONS, winEnvGet, winNormalizeEnv } from './windows-commands.js';
import {
  closeHandleWin32, createNamedEventWin32, isEventSignaledWin32,
  isProcessAliveWin32, listOwnProcessCommandLinesWin32, listProcessParentsWin32,
  processCreationFiletime, processSessionIdWin32, queryJobPids, readBootIdWin32,
  signalNamedEventWin32, terminateNamedJob, terminateProcessWin32,
} from './windows-native.js';

const JOB_LAUNCH_ENV = 'ALPACAWORK_WIN_JOB_LAUNCH';
export const WIN_UNIT_JOB_ENV = 'ALPACAWORK_WIN_UNIT_JOB';
export const WIN_UNIT_HOLDER_ENV = 'ALPACAWORK_WIN_UNIT_HOLDER_PID';
export const WIN_UNIT_TRAPPED_ENV = 'ALPACAWORK_WIN_UNIT_TRAPPED';
export const WIN_SERVICE_PID_ENV = 'ALPACAWORK_WIN_SERVICE_PID';
export const WIN_STOP_EVENT_ENV = 'ALPACAWORK_STOP_EVENT';

const UNIT_JOB_PREFIX = 'Local\\alpacawork-unit-';
const GROUP_JOB_PREFIX = 'Local\\alpacawork-pg-';
const GROUP_STOP_EVENT_PREFIX = 'Local\\alpacawork-stop-pg-';
const SCOPE_PREFIX = 'winjob:';

const FILETIME_EPOCH_OFFSET_MS = 11_644_473_600_000n;

/**
 * Self-contained CJS trampoline executed by `node.exe -e`.
 * Creates and assigns itself to the named Job Object BEFORE spawning the target command with inherited stdio,
 * so the target and every descendant (including `detached: true` grandchildren) are born inside the Job.
 */
const JOB_TRAMPOLINE_SOURCE = `
'use strict';
const { spawn } = require('node:child_process');
const raw = process.env[${JSON.stringify(JOB_LAUNCH_ENV)}];
delete process.env[${JSON.stringify(JOB_LAUNCH_ENV)}];
if (!raw) { console.error('Missing job launch payload'); process.exit(126); }
const payload = JSON.parse(raw);
const koffi = require(payload.koffiPath);
const kernel32 = koffi.load('kernel32.dll');
const CreateJobObjectW = kernel32.func('uintptr_t __stdcall CreateJobObjectW(void *sec, str16 name)');
const SetInformationJobObject = kernel32.func('int32_t __stdcall SetInformationJobObject(uintptr_t hJob, int32_t cls, void *info, uint32_t len)');
const QueryInformationJobObject = kernel32.func('int32_t __stdcall QueryInformationJobObject(uintptr_t hJob, int32_t cls, void *info, uint32_t len, void *retLen)');
const AssignProcessToJobObject = kernel32.func('int32_t __stdcall AssignProcessToJobObject(uintptr_t hJob, uintptr_t hProc)');
const IsProcessInJob = kernel32.func('int32_t __stdcall IsProcessInJob(uintptr_t hProc, uintptr_t hJob, void *result)');
const GetCurrentProcess = kernel32.func('uintptr_t __stdcall GetCurrentProcess()');
const GetLastError = kernel32.func('uint32_t __stdcall GetLastError()');

// Before joining our own unit Job, check whether we are still trapped in a terminating Job shared with serve.
// Benign OS/session-wide outer Jobs do not set JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (0x2000).
let unitTrapped = false;
if (payload.isUnit) {
  const svcPid = Number(process.env[${JSON.stringify(WIN_SERVICE_PID_ENV)}] || '0');
  if (svcPid > 0) {
    const inJobBuf = Buffer.alloc(4);
    if (IsProcessInJob(GetCurrentProcess(), 0n, inJobBuf) && inJobBuf.readInt32LE(0) !== 0) {
      const extBuf = Buffer.alloc(144);
      const extLen = Buffer.alloc(4);
      const hasKillOnClose = QueryInformationJobObject(0n, 9, extBuf, extBuf.length, extLen) !== 0
        && (extBuf.readUInt32LE(16) & 0x00002000) !== 0;
      if (hasKillOnClose) {
        let cap = 64;
        for (;;) {
          const listBuf = Buffer.alloc(8 + cap * 8);
          const retLen = Buffer.alloc(4);
          if (QueryInformationJobObject(0n, 3, listBuf, listBuf.length, retLen)) {
            const count = listBuf.readUInt32LE(4);
            for (let i = 0; i < count; i++) {
              const memberPid = Number(listBuf.readBigUInt64LE(8 + i * 8));
              if (memberPid === svcPid || (payload.parentPid > 0 && memberPid === payload.parentPid)) {
                unitTrapped = true;
                break;
              }
            }
            break;
          }
          if (GetLastError() === 234 && cap < 65536) { cap *= 2; continue; }
          break;
        }
      }
    }
  }
}

const jobName = payload.jobName || (${JSON.stringify(GROUP_JOB_PREFIX)} + process.pid);
const hJob = CreateJobObjectW(null, jobName);
if (BigInt(hJob) === 0n || BigInt(hJob) === 0xffffffffffffffffn) {
  console.error('CreateJobObjectW failed:', GetLastError());
  process.exit(126);
}
if (payload.killOnClose) {
  // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on x64 is 144 bytes; LimitFlags (DWORD) is at offset 16.
  const info = Buffer.alloc(144);
  info.writeUInt32LE(0x00002000, 16); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (no BREAKAWAY_OK)
  if (!SetInformationJobObject(hJob, 9, info, info.length)) {
    console.error('SetInformationJobObject failed:', GetLastError());
    process.exit(126);
  }
}
if (!AssignProcessToJobObject(hJob, GetCurrentProcess())) {
  console.error('AssignProcessToJobObject failed:', GetLastError());
  process.exit(126);
}
const childEnv = { ...process.env };
childEnv[${JSON.stringify(WIN_STOP_EVENT_ENV)}] = ${JSON.stringify(GROUP_STOP_EVENT_PREFIX)} + process.pid;
if (payload.isUnit) {
  childEnv[${JSON.stringify(WIN_UNIT_JOB_ENV)}] = jobName;
  childEnv[${JSON.stringify(WIN_UNIT_HOLDER_ENV)}] = String(process.pid);
  if (unitTrapped) childEnv[${JSON.stringify(WIN_UNIT_TRAPPED_ENV)}] = '1';
  else delete childEnv[${JSON.stringify(WIN_UNIT_TRAPPED_ENV)}];
}
const child = spawn(payload.executable, payload.args, {
  cwd: payload.cwd,
  env: childEnv,
  stdio: 'inherit',
  shell: false,
  windowsHide: true,
  windowsVerbatimArguments: !!payload.verbatimArgs,
});
// Keep hJob referenced until exit so KILL_ON_JOB_CLOSE fires only when the job ends.
child.on('error', err => {
  console.error('Job trampoline spawn failed:', err && err.message || err);
  process.exit(err && err.code === 'ENOENT' ? 127 : 126);
});
child.on('exit', (code, signal) => {
  void hJob;
  if (typeof code === 'number') process.exit(code);
  process.exit(signal ? 1 : 0);
});
`.trim();

/** Track scopes of detached children spawned by this process so `scope(child.pid)` works from the parent. */
const trackedScopes = new Map<number, string>();

let cachedKoffiPath: string | undefined;
function resolveKoffiPath(): string {
  return cachedKoffiPath ??= createRequire(import.meta.url).resolve('koffi');
}

export function unitJobName(unit: string): string {
  return UNIT_JOB_PREFIX + unit;
}

export function groupJobName(pid: number): string {
  return GROUP_JOB_PREFIX + pid;
}

export function groupStopEventName(pid: number): string {
  return GROUP_STOP_EVENT_PREFIX + pid;
}

export function scopeForUnit(unit: string): string {
  return SCOPE_PREFIX + unitJobName(unit);
}

export function parseUnitFromWindowsScope(scope: string | null): string | null {
  if (!scope || !scope.startsWith(SCOPE_PREFIX + UNIT_JOB_PREFIX)) return null;
  const unit = scope.slice((SCOPE_PREFIX + UNIT_JOB_PREFIX).length);
  return unit.length > 0 ? unit : null;
}

function windowsStarted(pid: number): string | null {
  const ft = processCreationFiletime(pid);
  return ft === null ? null : ft.toString();
}

function readRunProcess(pid: number, parents: ReadonlyMap<number, number>, nowMs: bigint): RunProcess | null {
  const creation = processCreationFiletime(pid);
  if (creation === null) return null;
  const createdMs = creation / 10_000n - FILETIME_EPOCH_OFFSET_MS;
  const ageMs = nowMs > createdMs ? Number(nowMs - createdMs) : 0;
  return {
    pid,
    parent: parents.get(pid) ?? 0,
    session: processSessionIdWin32(pid),
    started: creation.toString(),
    ageMs,
  };
}

function isPidReused(group: ProcessGroupHandle): boolean {
  if (group.started === null) return false;
  const current = windowsStarted(group.pid);
  return current !== null && current !== group.started;
}

export const windowsRun: HostAdapter['run'] = {
  spawnDetached(command: string, args: readonly string[], options: SpawnOptions, unit?: string): ChildProcess {
    const rawEnv = options.env ?? process.env;
    const cwd = options.cwd ? String(options.cwd) : process.cwd();
    const plan = planWindowsLaunch(command, args, rawEnv, cwd);
    // Preserve native spawn ENOENT errors when the target executable does not exist.
    if (!existsSync(plan.executable)) {
      return spawn(command, [...args], { ...options, detached: true, ...WINDOWS_HIDDEN_SPAWN_OPTIONS });
    }
    const env = winNormalizeEnv(rawEnv);
    const isUnit = unit !== undefined;
    const jobName = isUnit ? unitJobName(unit) : null;
    env[JOB_LAUNCH_ENV] = JSON.stringify({
      koffiPath: resolveKoffiPath(),
      jobName,
      isUnit,
      parentPid: process.pid,
      killOnClose: true,
      executable: plan.executable,
      args: plan.args,
      cwd,
      verbatimArgs: !!plan.verbatimArgs,
    });
    const child = spawn(process.execPath, ['-e', JOB_TRAMPOLINE_SOURCE], {
      ...options,
      cwd,
      env,
      detached: true,
      ...WINDOWS_HIDDEN_SPAWN_OPTIONS,
      shell: false,
    });
    const childScope = isUnit
      ? scopeForUnit(unit)
      : (winEnvGet(rawEnv, WIN_UNIT_JOB_ENV) ? SCOPE_PREFIX + winEnvGet(rawEnv, WIN_UNIT_JOB_ENV)! : null);
    if (child.pid !== undefined && childScope !== null) {
      trackedScopes.set(child.pid, childScope);
      child.once('exit', () => trackedScopes.delete(child.pid!));
    }
    return child;
  },

  groupHandle(pid: number, started?: string | null): ProcessGroupHandle {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`Invalid process group: ${pid}`);
    const resolved = started === undefined ? windowsStarted(pid) : started;
    return { id: `${SCOPE_PREFIX}${groupJobName(pid)}`, pid, started: resolved };
  },

  isGroupAlive(group: ProcessGroupHandle): boolean {
    if (isPidReused(group)) return false;
    const pids = queryJobPids(groupJobName(group.pid));
    if (pids !== null) return pids.some(member => isProcessAliveWin32(member));
    if (group.started !== null) return windowsStarted(group.pid) === group.started;
    return isProcessAliveWin32(group.pid);
  },

  requestGroupStop(group: ProcessGroupHandle): boolean {
    if (isPidReused(group)) return false;
    // Signal the shared Win32 Named Event if the target registered a graceful shutdown handler.
    // Returns false when the target has no stop event listener so callers proceed directly to force stop.
    return signalNamedEventWin32(groupStopEventName(group.pid));
  },

  forceStopGroup(group: ProcessGroupHandle): boolean {
    if (isPidReused(group)) return false;
    const job = groupJobName(group.pid);
    if (terminateNamedJob(job, 1)) return true;
    if (group.started !== null && windowsStarted(group.pid) !== group.started) return false;
    return terminateProcessWin32(group.pid, 1);
  },

  async stopUnitOthers(recorded): Promise<boolean> {
    const ownJob = process.env[WIN_UNIT_JOB_ENV] ?? null;
    const ownScope = ownJob ? SCOPE_PREFIX + ownJob : null;

    if (recorded === undefined) {
      if (!ownJob) return false;
      const holderPid = Number(process.env[WIN_UNIT_HOLDER_ENV] ?? '0');
      const others = () => (queryJobPids(ownJob) ?? []).filter(
        pid => pid !== process.pid && pid !== holderPid && isProcessAliveWin32(pid),
      );
      let left = others();
      if (!left.length) return false;
      const deadline = performance.now() + 10_000;
      for (; left.length; left = others()) {
        if (performance.now() >= deadline) {
          throw new Error(`Unit ${ownJob} keeps PID ${left.join(', ')} after termination`);
        }
        for (const pid of left) {
          try { terminateProcessWin32(pid, 1); } catch { /* Process may have exited. */ }
        }
        await delay(50);
      }
      return true;
    }

    const unit = parseUnitFromWindowsScope(recorded.scope);
    if (unit === null || recorded.scope === ownScope || !recorded.ours(unit)) return false;
    const job = unitJobName(unit);
    const before = queryJobPids(job);
    if (!before || !before.some(pid => isProcessAliveWin32(pid))) return false;
    terminateNamedJob(job, 1);
    const deadline = performance.now() + 10_000;
    for (;;) {
      const remaining = (queryJobPids(job) ?? []).filter(pid => isProcessAliveWin32(pid));
      if (!remaining.length) return true;
      if (performance.now() >= deadline) {
        throw new Error(`Unit ${unit} keeps PID ${remaining.join(', ')} after TerminateJobObject`);
      }
      terminateNamedJob(job, 1);
      await delay(50);
    }
  },

  bootId(): string {
    return readBootIdWin32();
  },

  scope(pid: number): string | null {
    if (pid === process.pid) {
      const ownJob = process.env[WIN_UNIT_JOB_ENV];
      if (!ownJob) return null;
      // If the unit remained trapped inside serve's immediate Job at startup, report null.
      if (process.env[WIN_UNIT_TRAPPED_ENV] === '1') return null;
      return SCOPE_PREFIX + ownJob;
    }
    if (!isProcessAliveWin32(pid)) {
      trackedScopes.delete(pid);
      return null;
    }
    return trackedScopes.get(pid) ?? null;
  },

  unitFromScope: parseUnitFromWindowsScope,

  started: windowsStarted,

  groupMembers(group: number): number[] {
    const pids = queryJobPids(groupJobName(group));
    if (pids !== null) return pids.filter(pid => isProcessAliveWin32(pid));
    return isProcessAliveWin32(group) ? [group] : [];
  },

  commandProcesses(root: number, scope: string | null): RunProcess[] {
    const parents = listProcessParentsWin32();
    const nowMs = BigInt(Date.now());
    const holderPid = Number(process.env[WIN_UNIT_HOLDER_ENV] ?? '0');

    const unit = parseUnitFromWindowsScope(scope);
    if (unit !== null) {
      const pids = queryJobPids(unitJobName(unit)) ?? [];
      return [...new Set(pids)]
        .filter(pid => (pid !== process.pid && pid !== holderPid) || pid === root)
        .flatMap(pid => {
          const row = readRunProcess(pid, parents, nowMs);
          return row ? [row] : [];
        });
    }

    const jobPids = queryJobPids(groupJobName(root));
    const allRows = [...parents.keys()].flatMap(pid => {
      const row = readRunProcess(pid, parents, nowMs);
      return row ? [row] : [];
    });
    const byPid = new Map(allRows.map(row => [row.pid, row]));
    const descendants = processDescendants(allRows, root);
    if (!jobPids) return descendants;
    const seen = new Set(descendants.map(row => row.pid));
    for (const pid of jobPids) {
      if (!seen.has(pid)) {
        const row = byPid.get(pid) ?? readRunProcess(pid, parents, nowMs);
        if (row) { seen.add(pid); descendants.push(row); }
      }
    }
    return descendants;
  },

  environment: [WIN_UNIT_JOB_ENV, WIN_UNIT_HOLDER_ENV, WIN_UNIT_TRAPPED_ENV, WIN_SERVICE_PID_ENV],

  processes(): HostProcess[] {
    return listOwnProcessCommandLinesWin32();
  },

  onShutdownSignal(handler: () => void): () => void {
    let fired = false;
    let eventHandle: bigint | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      process.off('SIGINT', trigger);
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      if (eventHandle !== null) {
        closeHandleWin32(eventHandle);
        eventHandle = null;
      }
    };

    const trigger = () => {
      if (fired) return;
      fired = true;
      cleanup();
      handler();
    };

    process.once('SIGINT', trigger);

    const stopEvent = process.env[WIN_STOP_EVENT_ENV];
    if (stopEvent) {
      try {
        eventHandle = createNamedEventWin32(stopEvent);
        timer = setInterval(() => {
          if (eventHandle !== null && isEventSignaledWin32(eventHandle)) {
            trigger();
          }
        }, 50);
        timer.unref();
      } catch {
        /* Fall back to SIGINT if the named event cannot be created. */
      }
    }

    return cleanup;
  },
};
