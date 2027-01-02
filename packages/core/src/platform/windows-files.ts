import { closeSync, fstatSync, constants, lstatSync, openSync, readFileSync, renameSync, rmdirSync, symlinkSync } from 'node:fs';
import { isAbsolute, toNamespacedPath } from 'node:path';
import { hasCode } from '../errors.js';
import { fileOperations, releaseName, writePointer, writePrivateFile } from './files.js';
import { realPathOfFdWin32 } from './windows-boundaries.js';
import { check, kernel32, native, pause, powerShell, powerShellArgs, powerShellExecutable, windowsError } from './windows-native.js';
import { restrictPrivateFile } from './windows-security.js';
import type { HostAdapter } from './types.js';

let api: ReturnType<typeof load> | undefined;
function load() {
  const kernel = native('kernel32.dll'), uv = native(process.execPath);
  return {
    handle: uv.func('intptr_t uv_get_osfhandle(int)'),
    fd: uv.func('int uv_open_osfhandle(intptr_t)'),
    lock: kernel.func('int LockFileEx(intptr_t, uint32_t, uint32_t, uint32_t, uint32_t, void *)'),
    unlock: kernel.func('int UnlockFileEx(intptr_t, uint32_t, uint32_t, uint32_t, void *)'),
    open: kernel.func('intptr_t CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, intptr_t)'),
    attributes: kernel.func('int GetFileInformationByHandleEx(intptr_t, int, void *, uint32_t)'),
    truncate: kernel.func('int SetEndOfFile(intptr_t)'),
  };
}

/** Byte ranges past EOF keep Windows' mandatory locks away from the file's contents. */
function position(byte: 0 | 1): Buffer {
  const overlap = Buffer.alloc(32); // OVERLAPPED x64
  overlap.writeUInt32LE(byte, 16);
  overlap.writeUInt32LE(1, 20);
  return overlap;
}
function lockByte(fd: number, byte: 0 | 1, exclusive: boolean): boolean {
  const win = api ??= load();
  const handle = check(win.handle(fd), 'uv_get_osfhandle');
  const flags = 1 | (exclusive ? 2 : 0); // FAIL_IMMEDIATELY, EXCLUSIVE_LOCK
  if (win.lock(handle, flags, 0, 1, 0, position(byte))) return true;
  const code = kernel32().error();
  if (code === 33) return false; // ERROR_LOCK_VIOLATION
  throw windowsError('LockFileEx', code);
}
function unlockByte(fd: number, byte: 0 | 1): void {
  const win = api ??= load();
  check(win.unlock(check(win.handle(fd), 'uv_get_osfhandle'), 0, 1, 0, position(byte)), 'UnlockFileEx');
}
const reservation = 0, ownership = 1;
function tryLock(fd: number, exclusive: boolean): boolean {
  if (!lockByte(fd, reservation, exclusive)) return false;
  let acquired = false;
  try { return acquired = lockByte(fd, ownership, exclusive); }
  finally { if (!acquired) unlockByte(fd, reservation); }
}
function unlock(fd: number): void {
  try { unlockByte(fd, ownership); } finally { unlockByte(fd, reservation); }
}

/** The caller retains the reservation until the new manager holds ownership. */
export const releaseForTransfer = (fd: number) => unlockByte(fd, ownership);
export function claimTransferredLock(fd: number): void {
  if (!fstatSync(fd).isFile() || !lockByte(fd, ownership, true)) throw new Error('Cannot claim the manager lock');
}

function openNoFollow(path: string, flags: number): number {
  const win = api ??= load();
  const write = Boolean(flags & (constants.O_WRONLY | constants.O_RDWR));
  const read = !(flags & constants.O_WRONLY);
  const append = Boolean(flags & constants.O_APPEND);
  const access = ((read ? 0x80000000 : 0) | (write ? append ? 0x4 : 0x40000000 : 0)) >>> 0;
  const create = flags & constants.O_CREAT ? (flags & constants.O_EXCL ? 1 : 4) : 3;
  const handle = check(win.open(toNamespacedPath(path), access, 7, null, create, 0x02200000, 0), 'CreateFileW'); // OPEN_REPARSE_POINT | BACKUP_SEMANTICS
  let adopted = false;
  try {
    const attributes = Buffer.alloc(8);
    check(win.attributes(handle, 9, attributes, attributes.length), 'GetFileInformationByHandleEx');
    if (attributes.readUInt32LE() & 0x400)
      throw Object.assign(new Error(`Refusing a reparse point: ${path}`), { code: 'ELOOP' });
    if (attributes.readUInt32LE() & 0x10)
      throw Object.assign(new Error(`Expected a file: ${path}`), { code: 'EISDIR' });
    if (flags & constants.O_TRUNC) check(win.truncate(handle), 'SetEndOfFile');
    const fd = win.fd(handle);
    if (fd < 0) throw new Error('uv_open_osfhandle could not allocate a descriptor');
    adopted = true;
    return fd;
  } finally { if (!adopted) kernel32().close(handle); }
}

function retrySharingViolation<T>(operation: () => T): T {
  const deadline = performance.now() + 1500;
  for (;;) {
    try { return operation(); }
    catch (error) {
      if ((!hasCode(error, 'EPERM') && !hasCode(error, 'EBUSY')) || performance.now() >= deadline) throw error;
      pause(25);
    }
  }
}

// Node.js packages nest deeper than the 260 characters Windows PowerShell allows in an ordinary path.
const REMOVE_AFTER_EXIT = `
  $request = $env:ALPACAWORK_REMOVE_AFTER_EXIT | ConvertFrom-Json
  $process = Get-Process -Id $request.pid -ErrorAction SilentlyContinue
  if ($process -and !$process.WaitForExit(120000)) { exit 1 }
  foreach ($path in $request.paths) {
    $long = '\\\\?\\' + $path
    for ($try = 0; $try -lt 20 -and (Test-Path -LiteralPath $long); $try++) {
      try { Remove-Item -LiteralPath $long -Recurse -Force } catch { Start-Sleep -Milliseconds 500 }
    }
  }
  if ((Test-Path -LiteralPath $request.folder) -and !(Get-ChildItem -LiteralPath $request.folder -Force)) {
    Remove-Item -LiteralPath $request.folder -Force
  }
`;

export const windowsFiles: HostAdapter['files'] = {
  ...fileOperations,
  tryLock: fd => tryLock(fd, true),
  trySharedLock: fd => tryLock(fd, false),
  unlock,
  syncFilePath(path) {
    // Windows FlushFileBuffers requires write access on the handle; skip only when the file itself is marked read-only.
    let fd: number;
    try { fd = retrySharingViolation(() => openNoFollow(path, constants.O_RDWR)); }
    catch (error) {
      if ((hasCode(error, 'EACCES') || hasCode(error, 'EPERM'))) {
        try {
          const st = lstatSync(path);
          if (st.isFile() && (st.mode & 0o222) === 0) return;
        } catch { /* fall through and rethrow original error */ }
      }
      throw error;
    }
    try { retrySharingViolation(() => fileOperations.syncFile(fd)); } finally { closeSync(fd); }
  },
  syncDirectory() {},
  replace: (source, destination) => retrySharingViolation(() => renameSync(source, destination)),
  writePrivate: (path, data) => writePrivateFile(path, data, windowsFiles, { restrictPrivate: restrictPrivateFile }),
  openNoFollow,
  openReadOnly: path => openSync(path, constants.O_RDONLY),
  linkFile: () => false,
  linkDirectory: (target, path) => {
    if (!isAbsolute(target)) throw new Error('A junction requires an absolute target');
    symlinkSync(target, path, 'junction');
  },
  unlinkDirectoryLink: rmdirSync,
  removeAfterExit(pid, paths, folder) {
    // Windows PowerShell without a console, as `detached` starts it, exits with 0 and runs nothing. A process that
    // Start-Process starts has a hidden one, and outlives this process too.
    const started = powerShell(`Start-Process -FilePath '${powerShellExecutable()}' -WindowStyle Hidden -WorkingDirectory $env:SystemRoot -ArgumentList '${powerShellArgs(REMOVE_AFTER_EXIT).join(' ')}'`,
      { ...process.env, ALPACAWORK_REMOVE_AFTER_EXIT: JSON.stringify({ pid, paths, folder }) });
    if (started.status !== 0) throw new Error(`Cannot start the removal after exit: ${started.stderr}`);
  },
  realPathOfFd: fd => realPathOfFdWin32(fd),
  releasePointer: {
    read(path) {
      let fd;
      try { fd = openNoFollow(path, constants.O_RDONLY); }
      catch (error) { if (hasCode(error, 'ENOENT')) return null; throw error; }
      try {
        if (fstatSync(fd).size > 255) throw new Error('Release pointer is too large');
        return releaseName(readFileSync(fd, 'utf8').replace(/\n$/, ''));
      } finally { closeSync(fd); }
    },
    write(path, release) { writePointer(path, releaseName(release) + '\n', windowsFiles); },
  },
};
