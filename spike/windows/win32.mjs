import koffi from 'koffi';

const kernel32 = koffi.load('kernel32.dll');

// Constants
export const JOB_OBJECT_ALL_ACCESS = 0x001f001f;
export const JOB_OBJECT_TERMINATE = 0x0008;
export const JOB_OBJECT_QUERY = 0x0004;
export const JobObjectExtendedLimitInformation = 9;
export const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

export const GENERIC_READ = 0x80000000;
export const GENERIC_WRITE = 0x40000000;
export const FILE_SHARE_READ = 0x00000001;
export const FILE_SHARE_WRITE = 0x00000002;
export const FILE_SHARE_DELETE = 0x00000004;
export const FILE_SHARE_ALL = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
export const OPEN_ALWAYS = 4;
export const OPEN_EXISTING = 3;
export const FILE_ATTRIBUTE_NORMAL = 0x00000080;

export const LOCKFILE_FAIL_IMMEDIATELY = 0x00000001;
export const LOCKFILE_EXCLUSIVE_LOCK = 0x00000002;

export const PROCESS_TERMINATE = 0x0001;
export const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
export const STILL_ACTIVE = 259;

// Struct definitions to verify layout sizes/offsets on x64
export const JOBOBJECT_BASIC_LIMIT_INFORMATION = koffi.struct('JOBOBJECT_BASIC_LIMIT_INFORMATION', {
  PerProcessUserTimeLimit: 'int64',
  PerJobUserTimeLimit: 'int64',
  LimitFlags: 'uint32',
  MinimumWorkingSetSize: 'size_t',
  MaximumWorkingSetSize: 'size_t',
  ActiveProcessLimit: 'uint32',
  Affinity: 'uintptr_t',
  PriorityClass: 'uint32',
  SchedulingClass: 'uint32',
});

export const IO_COUNTERS = koffi.struct('IO_COUNTERS', {
  ReadOperationCount: 'uint64',
  WriteOperationCount: 'uint64',
  OtherOperationCount: 'uint64',
  ReadTransferCount: 'uint64',
  WriteTransferCount: 'uint64',
  OtherTransferCount: 'uint64',
});

export const JOBOBJECT_EXTENDED_LIMIT_INFORMATION = koffi.struct('JOBOBJECT_EXTENDED_LIMIT_INFORMATION', {
  BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION,
  IoInfo: IO_COUNTERS,
  ProcessMemoryLimit: 'size_t',
  JobMemoryLimit: 'size_t',
  PeakProcessMemoryUsed: 'size_t',
  PeakJobMemoryUsed: 'size_t',
});

// Functions
export const GetLastError = kernel32.func('uint32 GetLastError()');
export const GetCurrentProcess = kernel32.func('void *GetCurrentProcess()');
export const GetCurrentProcessId = kernel32.func('uint32 GetCurrentProcessId()');
export const ProcessIdToSessionId = kernel32.func('int ProcessIdToSessionId(uint32 dwProcessId, _Out_ uint32 *pSessionId)');
export const CloseHandle = kernel32.func('int CloseHandle(void *hObject)');

export const CreateJobObjectW = kernel32.func('void *CreateJobObjectW(void *lpJobAttributes, str16 lpName)');
export const OpenJobObjectW = kernel32.func('void *OpenJobObjectW(uint32 dwDesiredAccess, int bInheritHandles, str16 lpName)');
export const AssignProcessToJobObject = kernel32.func('int AssignProcessToJobObject(void *hJob, void *hProcess)');
export const SetInformationJobObject = kernel32.func(
  'int SetInformationJobObject(void *hJob, int JobObjectInformationClass, void *lpJobObjectInformation, uint32 cbJobObjectInformationLength)',
);
export const TerminateJobObject = kernel32.func('int TerminateJobObject(void *hJob, uint32 uExitCode)');
export const IsProcessInJob = kernel32.func('int IsProcessInJob(void *ProcessHandle, void *JobHandle, _Out_ int *Result)');

export const OpenProcess = kernel32.func('void *OpenProcess(uint32 dwDesiredAccess, int bInheritHandles, uint32 dwProcessId)');
export const TerminateProcess = kernel32.func('int TerminateProcess(void *hProcess, uint32 uExitCode)');
export const GetExitCodeProcess = kernel32.func('int GetExitCodeProcess(void *hProcess, _Out_ uint32 *lpExitCode)');

export const CreateFileW = kernel32.func(
  'void *CreateFileW(str16 lpFileName, uint32 dwDesiredAccess, uint32 dwShareMode, void *lpSecurityAttributes, uint32 dwCreationDisposition, uint32 dwFlagsAndAttributes, void *hTemplateFile)',
);
export const LockFileEx = kernel32.func(
  'int LockFileEx(void *hFile, uint32 dwFlags, uint32 dwReserved, uint32 nNumberOfBytesToLockLow, uint32 nNumberOfBytesToLockHigh, void *lpOverlapped)',
);
export const UnlockFileEx = kernel32.func(
  'int UnlockFileEx(void *hFile, uint32 dwReserved, uint32 nNumberOfBytesToUnlockLow, uint32 nNumberOfBytesToUnlockHigh, void *lpOverlapped)',
);
export const GetFileType = kernel32.func('uint32 GetFileType(void *hFile)');
export const GetFinalPathNameByHandleW = kernel32.func(
  'uint32 GetFinalPathNameByHandleW(void *hFile, void *lpszFilePath, uint32 cchFilePath, uint32 dwFlags)',
);

export function handleAddress(h) {
  if (h === null || h === undefined) return 0n;
  return koffi.address(h);
}

export function isNullHandle(h) {
  return handleAddress(h) === 0n;
}

export function isInvalidHandle(h) {
  const addr = handleAddress(h);
  return addr === 0n || addr === 0xffffffffffffffffn;
}

export function isCurrentProcessInJob() {
  const out = [0];
  const ok = IsProcessInJob(GetCurrentProcess(), null, out);
  const err = ok ? 0 : GetLastError();
  return { ok: Boolean(ok), inJob: Boolean(out[0]), lastError: err };
}

export function getCurrentSessionId() {
  const out = [0];
  const ok = ProcessIdToSessionId(GetCurrentProcessId(), out);
  return ok ? out[0] : -1;
}

export function setJobKillOnClose(hJob) {
  const size = koffi.sizeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION);
  const limitFlagsOffset = koffi.offsetof(JOBOBJECT_BASIC_LIMIT_INFORMATION, 'LimitFlags');
  const buf = Buffer.alloc(size);
  buf.writeUInt32LE(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, limitFlagsOffset);
  const ok = SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, buf, size);
  const lastError = ok ? 0 : GetLastError();
  return { ok: Boolean(ok), lastError, structSize: size, limitFlagsOffset };
}

export function getFinalPathName(hFile) {
  const buf = Buffer.alloc(1024 * 2);
  const len = GetFinalPathNameByHandleW(hFile, buf, 1024, 0);
  if (len === 0) return { ok: false, path: '', lastError: GetLastError() };
  return { ok: true, path: buf.toString('utf16le', 0, len * 2), lastError: 0 };
}

export function isPidAlive(pid) {
  if (!pid || pid <= 0) return false;
  const h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (isNullHandle(h)) {
    const err = GetLastError();
    // ERROR_ACCESS_DENIED (5) means process exists but we lack query rights
    if (err === 5) return true;
    return false;
  }
  try {
    const code = [0];
    const ok = GetExitCodeProcess(h, code);
    return Boolean(ok) && code[0] === STILL_ACTIVE;
  } finally {
    CloseHandle(h);
  }
}

export function forceKillPid(pid) {
  const h = OpenProcess(PROCESS_TERMINATE, 0, pid);
  if (isNullHandle(h)) {
    return { ok: false, lastError: GetLastError() };
  }
  try {
    const ok = TerminateProcess(h, 137);
    return { ok: Boolean(ok), lastError: ok ? 0 : GetLastError() };
  } finally {
    CloseHandle(h);
  }
}

export function tryGetOsfHandle(dllName, fd) {
  try {
    const lib = koffi.load(dllName);
    const fn = lib.func('intptr_t _get_osfhandle(int fd)');
    const raw = fn(fd);
    const bigintVal = typeof raw === 'bigint' ? raw : BigInt(raw);
    const isInvalid = bigintVal === -1n || bigintVal === 0xffffffffffffffffn || bigintVal === 0n;
    // Also fetch as void* so we can pass directly to Win32 APIs
    const fnPtr = lib.func('void *_get_osfhandle(int fd)');
    const handle = fnPtr(fd);
    return { loaded: true, dllName, raw: bigintVal.toString(), isInvalid, handle };
  } catch (err) {
    return { loaded: false, dllName, error: String(err?.message || err) };
  }
}
