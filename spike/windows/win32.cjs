const koffi = require('koffi');

if (process.arch !== 'x64') {
  throw new Error(`The experimental Win32 structure layouts require x64, got ${process.arch}`);
}

const kernel = koffi.load('kernel32.dll');
const api = {
  lastError: kernel.func('uint32_t GetLastError()'),
  currentProcess: kernel.func('intptr_t GetCurrentProcess()'),
  openProcess: kernel.func('intptr_t OpenProcess(uint32_t, int, uint32_t)'),
  close: kernel.func('int CloseHandle(intptr_t)'),
  isInJob: kernel.func('int IsProcessInJob(intptr_t, intptr_t, _Out_ int *)'),
  createJob: kernel.func('intptr_t CreateJobObjectW(void *, str16)'),
  openJob: kernel.func('intptr_t OpenJobObjectW(uint32_t, int, str16)'),
  setJob: kernel.func('int SetInformationJobObject(intptr_t, int, const void *, uint32_t)'),
  assignJob: kernel.func('int AssignProcessToJobObject(intptr_t, intptr_t)'),
  terminateJob: kernel.func('int TerminateJobObject(intptr_t, uint32_t)'),
  createFile: kernel.func('intptr_t CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, intptr_t)'),
  filePath: kernel.func('uint32_t GetFinalPathNameByHandleW(intptr_t, void *, uint32_t, uint32_t)'),
  lock: kernel.func('int LockFileEx(intptr_t, uint32_t, uint32_t, uint32_t, uint32_t, void *)'),
  unlock: kernel.func('int UnlockFileEx(intptr_t, uint32_t, uint32_t, uint32_t, void *)'),
};

function check(value, operation) {
  if (value === 0 || value === 0n || value === -1 || value === -1n) {
    const win32 = api.lastError();
    throw Object.assign(new Error(`${operation} failed (Win32 ${win32})`), { win32 });
  }
  return value;
}

function inJob(processHandle = api.currentProcess(), job = 0) {
  const result = [0];
  check(api.isInJob(processHandle, job, result), 'IsProcessInJob');
  return Boolean(result[0]);
}

function joinNewJob(name, killOnClose) {
  const job = check(api.createJob(null, name), 'CreateJobObjectW');
  try {
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION (x64): LimitFlags at offset 16.
    const limits = Buffer.alloc(144);
    limits.writeUInt32LE(killOnClose ? 0x2000 : 0, 16); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    check(api.setJob(job, 9, limits, limits.length), 'SetInformationJobObject');
    check(api.assignJob(job, api.currentProcess()), 'AssignProcessToJobObject');
    return job;
  } catch (error) {
    api.close(job);
    throw error;
  }
}

function openLockFile(file, sharing = 0x7) {
  return check(api.createFile(file, 0xc0000000, sharing, null, 3, 0x80, 0), 'CreateFileW');
}

function lock(handle, exclusive) {
  // OVERLAPPED (x64), initialized to lock one byte at offset zero.
  const overlap = Buffer.alloc(32);
  const flags = 1 | (exclusive ? 2 : 0);
  return api.lock(handle, flags, 0, 1, 0, overlap)
    ? { acquired: true }
    : { acquired: false, win32: api.lastError() };
}

function unlock(handle) {
  check(api.unlock(handle, 0, 1, 0, Buffer.alloc(32)), 'UnlockFileEx');
}

module.exports = { api, check, inJob, joinNewJob, lock, openLockFile, unlock };
