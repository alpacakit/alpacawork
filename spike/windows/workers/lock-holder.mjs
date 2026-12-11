import readline from 'node:readline';
import {
  CreateFileW,
  LockFileEx,
  UnlockFileEx,
  CloseHandle,
  GetLastError,
  GENERIC_READ,
  GENERIC_WRITE,
  FILE_SHARE_ALL,
  OPEN_ALWAYS,
  FILE_ATTRIBUTE_NORMAL,
  LOCKFILE_FAIL_IMMEDIATELY,
  LOCKFILE_EXCLUSIVE_LOCK,
  isInvalidHandle,
  handleAddress,
} from '../win32.mjs';

// Usage: node lock-holder.mjs <lockFilePath>
const [lockFilePath] = process.argv.slice(2);

const hFile = CreateFileW(
  lockFilePath,
  GENERIC_READ | GENERIC_WRITE,
  FILE_SHARE_ALL,
  null,
  OPEN_ALWAYS,
  FILE_ATTRIBUTE_NORMAL,
  null,
);
const openErr = isInvalidHandle(hFile) ? GetLastError() : 0;

function reply(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

reply({
  event: 'opened',
  pid: process.pid,
  ok: !isInvalidHandle(hFile),
  handle: handleAddress(hFile).toString(),
  lastError: openErr,
});

if (isInvalidHandle(hFile)) {
  process.exit(1);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const cmd = line.trim();
  const overlapped = Buffer.alloc(32);
  if (cmd === 'lock-ex') {
    const ok = Boolean(LockFileEx(hFile, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, overlapped));
    reply({ cmd, ok, lastError: ok ? 0 : GetLastError() });
  } else if (cmd === 'lock-sh') {
    const ok = Boolean(LockFileEx(hFile, LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, overlapped));
    reply({ cmd, ok, lastError: ok ? 0 : GetLastError() });
  } else if (cmd === 'unlock') {
    const ok = Boolean(UnlockFileEx(hFile, 0, 1, 0, overlapped));
    reply({ cmd, ok, lastError: ok ? 0 : GetLastError() });
  } else if (cmd === 'exit') {
    CloseHandle(hFile);
    reply({ cmd, ok: true });
    process.exit(0);
  }
});

setTimeout(() => {
  CloseHandle(hFile);
  process.exit(0);
}, 60_000);
