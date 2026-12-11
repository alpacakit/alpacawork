import { native, kernel32, windowsError, type Handle } from './windows-native.js';
import { creation, QUERY_AND_WAIT, withProcess } from './windows-processes.js';

export const serviceJobEnvironment = 'ALPACAWORK_SERVICE_JOB';

/** The process owns its Job handle for its lifetime, including abrupt exits. */
export function joinJob(role: 'run' | 'service' = 'run'): string {
  const win = api ??= load();
  const self = win.self(), start = creation(self);
  if (start === null) throw new Error('Cannot establish Job owner identity');
  const name = jobName(process.pid, start);
  const job = win.create(null, name);
  if (!job) throw windowsError('CreateJobObjectW');
  try {
    if (kernel32().error() === 183) throw new Error('A Job already exists for this process incarnation');
    const limits = Buffer.alloc(144); // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on x64
    const killOnClose = 0x2000, silentBreakaway = 0x1000;
    // A service owns its lifetime; its detached Run managers own theirs.
    limits.writeUInt32LE(killOnClose | (role === 'service' ? silentBreakaway : 0), 16);
    if (!win.set(job, 9, limits, limits.length)) throw windowsError('SetInformationJobObject');
    if (!win.assign(job, self)) throw windowsError('AssignProcessToJobObject');
    return name;
  } catch (error) {
    kernel32().close(job);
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
    create: dll.func('intptr_t CreateJobObjectW(void *, str16)'),
    set: dll.func('int SetInformationJobObject(intptr_t, int, const void *, uint32_t)'),
    assign: dll.func('int AssignProcessToJobObject(intptr_t, intptr_t)'),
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

export function inJob(name: string): boolean {
  return withJob(name, 4, job => {
    const win = api ??= load(), result = [0];
    if (!win.inJob(win.self(), job, result)) throw windowsError('IsProcessInJob');
    return Boolean(result[0]);
  }) ?? false;
}
