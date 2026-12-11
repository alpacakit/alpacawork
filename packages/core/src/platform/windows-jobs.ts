import { native, kernel32, windowsError, type Handle } from './windows-native.js';
import { creation, QUERY_AND_WAIT, withProcess } from './windows-processes.js';

// This function also runs in the Node bootstrap, before any Run code or descendants can execute.
export function joinJob(koffi: typeof import('koffi'), pid: number, name: (pid: number, start: bigint) => string) {
  const dll = koffi.load('kernel32.dll');
  const self = dll.func('intptr_t GetCurrentProcess()')();
  const lastError = dll.func('uint32_t GetLastError()');
  const check = (value: Handle, operation: string) => {
    if (!value) throw new Error(`${operation}: Windows error ${lastError()}`);
    return value;
  };
  const start = Buffer.alloc(8), exit = Buffer.alloc(8), kernel = Buffer.alloc(8), user = Buffer.alloc(8);
  check(dll.func('int GetProcessTimes(intptr_t, void *, void *, void *, void *)')(self, start, exit, kernel, user), 'GetProcessTimes');
  const job = check(dll.func('intptr_t CreateJobObjectW(void *, str16)')(null, name(pid, start.readBigUInt64LE())), 'CreateJobObjectW');
  try {
    if (lastError() === 183) throw new Error('A Job already exists for this process incarnation');
    const limits = Buffer.alloc(144); // JOBOBJECT_EXTENDED_LIMIT_INFORMATION x64
    limits.writeUInt32LE(0x2000, 16); // KILL_ON_JOB_CLOSE; no descendant may break away.
    check(dll.func('int SetInformationJobObject(intptr_t, int, const void *, uint32_t)')(job, 9, limits, limits.length), 'SetInformationJobObject');
    check(dll.func('int AssignProcessToJobObject(intptr_t, intptr_t)')(job, self), 'AssignProcessToJobObject');
    // The bootstrap owns the only persistent handle. The OS closes it on exit, including a crash.
    return name(pid, start.readBigUInt64LE());
  } catch (error) {
    dll.func('int CloseHandle(intptr_t)')(job);
    throw error;
  }
}

export function jobName(pid: number, start: bigint): string {
  return 'Local\\alpacawork-job-' + pid + '-' + start;
}
const validName = /^Local\\alpacawork-job-[1-9]\d*-[1-9]\d*$/;
let api: ReturnType<typeof load> | undefined;
function load() {
  const dll = native('kernel32.dll');
  return {
    open: dll.func('intptr_t OpenJobObjectW(uint32_t, int, str16)'),
    terminate: dll.func('int TerminateJobObject(intptr_t, uint32_t)'),
    inJob: dll.func('int IsProcessInJob(intptr_t, intptr_t, _Out_ int *)'),
    self: dll.func('intptr_t GetCurrentProcess()'),
    query: dll.func('int QueryInformationJobObject(intptr_t, int, void *, uint32_t, void *)'),
  };
}
function withJob<T>(name: string, access: number, use: (job: Handle) => T): T | null {
  if (!validName.test(name)) throw new Error('Invalid Windows Job name');
  const win = api ??= load();
  const job = win.open(access, 0, name);
  if (!job) {
    const code = kernel32().error();
    if (code === 2) return null;
    throw windowsError('OpenJobObjectW', code);
  }
  try { return use(job); } finally { kernel32().close(job); }
}
function members(job: Handle): number[] {
  const win = api ??= load();
  for (let capacity = 32; capacity <= 65536; capacity *= 2) {
    const rows = Buffer.alloc(8 + capacity * 8);
    if (win.query(job, 3, rows, rows.length, null)) {
      const count = rows.readUInt32LE(4);
      if (count === rows.readUInt32LE(0) && count <= capacity)
        return Array.from({ length: count }, (_, index) => Number(rows.readBigUInt64LE(8 + 8 * index)));
    } else if (kernel32().error() !== 234) {
      throw windowsError('QueryInformationJobObject');
    }
  }
  throw new Error('Windows Job contains too many processes to inspect');
}
export const jobMembers = (name: string) => withJob(name, 4, members);
export function stopJob(name: string): boolean {
  return withJob(name, 8, job => {
    if (!(api ??= load()).terminate(job, 1)) throw windowsError('TerminateJobObject');
    return true;
  }) ?? false;
}
export function runningJob(pid: number): string | null {
  return withProcess(pid, QUERY_AND_WAIT, handle => {
    const born = creation(handle);
    if (born === null) return null;
    const name = jobName(pid, born);
    return jobMembers(name) === null ? null : name;
  });
}

export function inEnclosingJob(pid = process.pid): boolean {
  const win = api ??= load(), result = [0];
  if (!win.inJob(win.self(), 0, result)) throw windowsError('IsProcessInJob');
  if (!result[0]) return false;
  // NULL queries the current process's immediate Job, including membership in its nested Jobs.
  return pid === process.pid || members(0).includes(pid);
}
