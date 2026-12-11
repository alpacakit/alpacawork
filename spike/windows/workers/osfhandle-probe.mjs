import fs from 'node:fs';
import {
  tryGetOsfHandle,
  GetFileType,
  getFinalPathName,
  LockFileEx,
  UnlockFileEx,
  GetLastError,
  LOCKFILE_EXCLUSIVE_LOCK,
  LOCKFILE_FAIL_IMMEDIATELY,
} from '../win32.mjs';

// Usage: node osfhandle-probe.mjs <dllNameOrNull> <filePath> [holdMs]
const [dllArg, filePath, holdMsArg] = process.argv.slice(2);
const dllName = dllArg === 'NULL' ? null : dllArg;
const holdMs = Number(holdMsArg || 0);

const fd = fs.openSync(filePath, 'r+');
const probe = tryGetOsfHandle(dllName, fd);

const result = {
  dllArg,
  fd,
  loaded: probe.loaded,
  error: probe.error || null,
  raw: probe.raw || null,
  isInvalid: probe.isInvalid ?? true,
  fileType: null,
  finalPath: null,
  lockOk: false,
  lockLastError: null,
};

if (probe.loaded && !probe.isInvalid) {
  result.fileType = GetFileType(probe.handle);
  result.finalPath = getFinalPathName(probe.handle);
  const overlapped = Buffer.alloc(32);
  const lockOk = Boolean(
    LockFileEx(probe.handle, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, overlapped),
  );
  result.lockOk = lockOk;
  result.lockLastError = lockOk ? 0 : GetLastError();
  process.stdout.write(JSON.stringify(result) + '\n');

  if (lockOk && holdMs > 0) {
    setTimeout(() => {
      UnlockFileEx(probe.handle, 0, 1, 0, overlapped);
      fs.closeSync(fd);
      process.exit(0);
    }, holdMs);
  } else {
    if (lockOk) UnlockFileEx(probe.handle, 0, 1, 0, overlapped);
    fs.closeSync(fd);
  }
} else {
  process.stdout.write(JSON.stringify(result) + '\n');
  fs.closeSync(fd);
}
