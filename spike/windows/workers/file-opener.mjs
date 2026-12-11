import fs from 'node:fs';
import {
  CreateFileW,
  LockFileEx,
  CloseHandle,
  GetLastError,
  GENERIC_READ,
  GENERIC_WRITE,
  FILE_SHARE_READ,
  FILE_SHARE_ALL,
  OPEN_EXISTING,
  FILE_ATTRIBUTE_NORMAL,
  LOCKFILE_EXCLUSIVE_LOCK,
  LOCKFILE_FAIL_IMMEDIATELY,
  isInvalidHandle,
} from '../win32.mjs';

// Usage: node file-opener.mjs <mode> <filePath>
const [mode, filePath] = process.argv.slice(2);

let fd = null;
let hFile = null;

try {
  if (mode === 'node-r') {
    fd = fs.openSync(filePath, 'r');
  } else if (mode === 'node-rplus') {
    fd = fs.openSync(filePath, 'r+');
  } else if (mode === 'win32-share-read') {
    hFile = CreateFileW(filePath, GENERIC_READ, FILE_SHARE_READ, null, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, null);
    if (isInvalidHandle(hFile)) throw new Error(`CreateFileW failed: ${GetLastError()}`);
  } else if (mode === 'win32-share-all') {
    hFile = CreateFileW(filePath, GENERIC_READ, FILE_SHARE_ALL, null, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, null);
    if (isInvalidHandle(hFile)) throw new Error(`CreateFileW failed: ${GetLastError()}`);
  } else if (mode === 'win32-locked') {
    hFile = CreateFileW(
      filePath,
      GENERIC_READ | GENERIC_WRITE,
      FILE_SHARE_ALL,
      null,
      OPEN_EXISTING,
      FILE_ATTRIBUTE_NORMAL,
      null,
    );
    if (isInvalidHandle(hFile)) throw new Error(`CreateFileW failed: ${GetLastError()}`);
    const ov = Buffer.alloc(32);
    if (!LockFileEx(hFile, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, ov)) {
      throw new Error(`LockFileEx failed: ${GetLastError()}`);
    }
  } else {
    throw new Error(`Unknown mode: ${mode}`);
  }
  process.stdout.write(JSON.stringify({ ready: true, mode, pid: process.pid }) + '\n');
} catch (err) {
  process.stdout.write(JSON.stringify({ ready: false, mode, error: String(err?.message || err) }) + '\n');
  process.exit(1);
}

process.stdin.resume();
process.stdin.on('end', () => {
  if (fd !== null) fs.closeSync(fd);
  if (hFile !== null) CloseHandle(hFile);
  process.exit(0);
});
setTimeout(() => {
  if (fd !== null) fs.closeSync(fd);
  if (hFile !== null) CloseHandle(hFile);
  process.exit(0);
}, 30_000);
