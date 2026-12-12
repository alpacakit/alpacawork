import { check, kernel32, native, windowsError, type Handle } from './windows-native.js';

let api: ReturnType<typeof load> | undefined;
function load() {
  const dll = native('kernel32.dll'), nt = native('ntdll.dll');
  return {
    process: dll.func('intptr_t OpenProcess(uint32_t, int, uint32_t)'),
    exitCode: dll.func('int GetExitCodeProcess(intptr_t, _Out_ uint32_t *)'),
    times: dll.func('int GetProcessTimes(intptr_t, void *, void *, void *, void *)'),
    snapshot: dll.func('intptr_t CreateToolhelp32Snapshot(uint32_t, uint32_t)'),
    first: dll.func('int Process32FirstW(intptr_t, void *)'),
    next: dll.func('int Process32NextW(intptr_t, void *)'),
    terminate: dll.func('int TerminateProcess(intptr_t, uint32_t)'),
    system: nt.func('int NtQuerySystemInformation(int, void *, uint32_t, _Out_ uint32_t *)'),
    query: nt.func('int NtQueryInformationProcess(intptr_t, int, void *, uint32_t, _Out_ uint32_t *)'),
  };
}

function openProcess(pid: number, access: number): Handle | null {
  if (!Number.isInteger(pid) || pid < 1 || pid > 0xffffffff) throw new Error(`Invalid PID: ${pid}`);
  const handle = (api ??= load()).process(access, 0, pid);
  if (!handle) {
    const code = kernel32().error();
    if (code === 87) return null; // The PID is absent.
    throw windowsError(`OpenProcess(${pid})`, code);
  }
  return handle;
}

export function withProcess<T>(pid: number, access: number, operation: (handle: Handle) => T): T | null {
  const handle = openProcess(pid, access);
  if (!handle) return null;
  try { return operation(handle); } finally { kernel32().close(handle); }
}
export const QUERY_LIMITED = 0x1000;
export const QUERY_AND_WAIT = QUERY_LIMITED | 0x100000;
const FILETIME_EPOCH = 116444736000000000n;
export function creation(handle: Handle): bigint | null {
  const start = Buffer.alloc(8), exit = Buffer.alloc(8), kernel = Buffer.alloc(8), user = Buffer.alloc(8);
  if (kernel32().wait(handle, 0) === 0) return null;
  check((api ??= load()).times(handle, start, exit, kernel, user), 'GetProcessTimes');
  return start.readBigUInt64LE();
}
export const started = (pid: number): string | null => withProcess(pid, QUERY_AND_WAIT, creation)?.toString() ?? null;

export function watchParentProcess() {
  if (!process.ppid) return null;
  const current = withProcess(process.pid, QUERY_AND_WAIT, creation);
  const parent = openProcess(process.ppid, QUERY_AND_WAIT);
  if (!parent) return null;
  const close = () => { kernel32().close(parent); };
  try {
    const birth = creation(parent);
    // An exited parent's PID may already belong to a process created after this one.
    if (birth !== null && current !== null && birth <= current) {
      return {
        exited() {
          const state = kernel32().wait(parent, 0);
          if (state === 0 || state === 258) return state === 0;
          throw windowsError('WaitForSingleObject');
        },
        close,
      };
    }
  } catch (error) { close(); throw error; }
  close();
  return null;
}

export function terminateProcess(handle: Handle): void {
  const win = api ??= load();
  if (!win.terminate(handle, 1) && kernel32().wait(handle, 0) !== 0) throw windowsError('TerminateProcess');
}

export function processSnapshot() {
  const win = api ??= load(), handle = check(win.snapshot(2, 0), 'CreateToolhelp32Snapshot');
  try {
    const entry = Buffer.alloc(568); // PROCESSENTRY32W x64
    entry.writeUInt32LE(entry.length);
    const rows: { pid: number; parent: number }[] = [];
    for (let more = win.first(handle, entry); more; more = win.next(handle, entry)) {
      const pid = entry.readUInt32LE(8), parent = entry.readUInt32LE(32);
      if (!pid) continue; // Idle process.
      // The kernel's System process can open with query-limited access on some Windows versions.
      // It has no user-mode command line. Confirm its snapshot identity before excluding it.
      if (pid === 4 && parent === 0 && entry.toString('utf16le', 44).split('\0', 1)[0] === 'System') continue;
      rows.push({ pid, parent });
    }
    if (kernel32().error() !== 18) throw windowsError('Process32NextW');
    return rows;
  } finally { kernel32().close(handle); }
}
export const age = (start: bigint) => Math.max(0, Date.now() - Number((start - FILETIME_EPOCH) / 10000n));

export function bootId(): string {
  // SystemBootEnvironmentInformation: its first field is the boot GUID.
  const buffer = Buffer.alloc(32);
  const status = (api ??= load()).system(90, buffer, buffer.length, [0]);
  if (status !== 0) throw new Error(`Cannot read Windows boot identity (NTSTATUS ${status})`);
  const boot = buffer.subarray(0, 16);
  if (!boot.some(Boolean)) throw new Error('Windows returned an empty boot identity');
  return boot.toString('hex');
}
/** A held handle can outlive the process. An unknown exit status is not evidence of exit. */
export function hasExited(handle: Handle): boolean {
  const exitCode = [0];
  return !!(api ??= load()).exitCode(handle, exitCode) && exitCode[0] !== 259; // STILL_ACTIVE
}

export function commandLine(handle: Handle): string | null {
  const win = api ??= load();
  const size = [0];
  win.query(handle, 60, null, 0, size); // ProcessCommandLineInformation
  if (!size[0] || size[0] > 128 * 1024) return null;
  const data = Buffer.alloc(size[0]);
  const status = win.query(handle, 60, data, data.length, size);
  if (status !== 0) return null;
  const bytes = data.readUInt16LE(0);
  if (bytes % 2 || bytes + 16 > data.length) throw new Error('Invalid Windows process command line');
  // The UTF-16 bytes follow the x64 UNICODE_STRING header.
  return data.toString('utf16le', 16, 16 + bytes);
}
