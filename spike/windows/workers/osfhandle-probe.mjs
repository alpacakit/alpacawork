import fs from 'node:fs';
import koffi from 'koffi';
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

// Usage: node osfhandle-probe.mjs <dllNameOrNull> <symbolName> <filePath> [holdMs]
const [dllArg, symArg, filePath, holdMsArg] = process.argv.slice(2);
const dllName = dllArg === 'NULL' ? null : dllArg === 'NODE_EXE' ? process.execPath : dllArg;
const symbolName = symArg || '_get_osfhandle';
const holdMs = Number(holdMsArg || 0);

const fd = fs.openSync(filePath, 'r+');

let probe;
if (symbolName === '_get_osfhandle') {
  probe = tryGetOsfHandle(dllName, fd);
} else {
  try {
    const lib = koffi.load(dllName);
    const fn = lib.func(`intptr_t ${symbolName}(int fd)`);
    const raw = fn(fd);
    const bigintVal = typeof raw === 'bigint' ? raw : BigInt(raw);
    const isInvalid = bigintVal === -1n || bigintVal === 0xffffffffffffffffn || bigintVal === 0n;
    const fnPtr = lib.func(`void *${symbolName}(int fd)`);
    const handle = fnPtr(fd);
    probe = { loaded: true, dllName: dllArg, raw: bigintVal.toString(), isInvalid, handle };
  } catch (err) {
    probe = { loaded: false, dllName: dllArg, error: String(err?.message || err), isInvalid: true };
  }
}

const result = {
  dllArg,
  symbolName,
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
