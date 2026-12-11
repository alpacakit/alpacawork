/**
 * Windows file locking (`LockFileEx`), zero-gap lock handoff, bounded-retry atomic replace,
 * no-follow regular file open, release text pointers, and NTFS directory junctions.
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import {
  closeSync, constants, fsyncSync, linkSync, lstatSync, openSync, readFileSync,
  readlinkSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createConnection, createServer, type Server } from 'node:net';
import { win32 } from 'node:path';
import { hasCode } from '../errors.js';
import type { ClaimedLock, HostAdapter, LockHandoff, ReplaceFileOptions } from './types.js';
import {
  FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_TYPE_DISK,
  getOsfHandle, lockFileRange, probeNoFollowFile, readHandleFileInfo, unlockFileRange,
} from './windows-native.js';
import { normalizeWindowsPathPure } from './windows-paths.js';

const HANDOFF_ENV = 'ALPACAWORK_LOCK_HANDOFF';
const RETRYABLE_REPLACE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const sleepWaitBuf = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  Atomics.wait(sleepWaitBuf, 0, 0, ms);
}

function errnoError(code: string, syscall: string, path: string, message: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: ${message}, ${syscall} '${path}'`), { code, syscall, path });
}

/**
 * Lock layout on Windows:
 * - Normal `tryLock` / `trySharedLock` lock the 2-byte range `[0, 2)` atomically.
 * - Lock handoff uses two disjoint 1-byte slots:
 *   - Byte 0 (`[0, 1)`): active child holder slot.
 *   - Byte 1 (`[1, 1)`): parent handoff reservation slot.
 * Because every observer probes `[0, 2)` in one kernel call, it conflicts with BOTH slots:
 * parent holds Byte 1 while child acquires Byte 0, and parent releases Byte 1 only after child
 * confirms holding Byte 0 — leaving zero nanosecond gap where `[0, 2)` appears free.
 */
function winTryLock(fd: number): boolean {
  return lockFileRange(fd, 0, 2, true);
}

function winTrySharedLock(fd: number): boolean {
  return lockFileRange(fd, 0, 2, false);
}

function winUnlock(fd: number): void {
  if (unlockFileRange(fd, 0, 2, true)) return;
  unlockFileRange(fd, 0, 1, true);
  unlockFileRange(fd, 1, 1, true);
}

type HandoffPayload = { path: string; pipe: string; token: string };

function winPrepareLockHandoff(lockPath: string): LockHandoff | null {
  const fd = openSync(lockPath, constants.O_RDWR | constants.O_CREAT, 0o600);
  if (!lockFileRange(fd, 1, 1, true)) {
    closeSync(fd);
    return null;
  }
  // Confirm no active child currently holds Byte 0.
  if (!lockFileRange(fd, 0, 1, true)) {
    unlockFileRange(fd, 1, 1, true);
    closeSync(fd);
    return null;
  }
  // Release Byte 0 for the child to claim while keeping Byte 1 held against all observers.
  unlockFileRange(fd, 0, 1, false);

  const pipe = `\\\\.\\pipe\\alpacawork-handoff-${randomUUID()}`;
  const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
  const expectedBuf = Buffer.from(token, 'utf8');

  let released = false;
  let serverClosed = false;
  let resolveClaim!: () => void;
  let rejectClaim!: (error: Error) => void;
  const claimed = new Promise<void>((res, rej) => { resolveClaim = res; rejectClaim = rej; });
  // Avoid unhandled rejection if caller calls release() without calling complete().
  claimed.catch(() => undefined);

  const server: Server = createServer(socket => {
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      data += chunk;
      if (data.length > 256) { socket.destroy(); return; }
      const nl = data.indexOf('\n');
      if (nl < 0) return;
      const received = Buffer.from(data.slice(0, nl), 'utf8');
      if (received.length === expectedBuf.length && timingSafeEqual(received, expectedBuf)) {
        socket.end('OK\n', () => {
          closeServer();
          releaseBaton();
          resolveClaim();
        });
      } else {
        socket.destroy();
      }
    });
    socket.on('error', () => { /* Ignore transient client errors. */ });
  });

  const closeServer = () => {
    if (!serverClosed) {
      serverClosed = true;
      try { server.close(); } catch { /* Already closed. */ }
    }
  };

  const releaseBaton = () => {
    if (!released) {
      released = true;
      try { unlockFileRange(fd, 1, 1, true); }
      finally { closeSync(fd); }
    }
  };

  server.on('error', err => rejectClaim(err));
  server.listen(pipe);
  server.unref();

  const payload: HandoffPayload = { path: lockPath, pipe, token };
  return {
    env: { [HANDOFF_ENV]: JSON.stringify(payload) },
    async complete(child: ChildProcess, timeoutMs = 15_000): Promise<void> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onExit = (code: number | null, signal: NodeJS.Signals | null) =>
        rejectClaim(new Error(`Child exited before claiming lock handoff (code=${code}, signal=${signal})`));
      const onError = (error: Error) => rejectClaim(error);
      child.once('exit', onExit);
      child.once('error', onError);
      try {
        await Promise.race([
          claimed,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Timed out waiting for child to claim lock handoff')), timeoutMs);
            timer.unref();
          }),
        ]);
      } catch (error) {
        // Keep Byte 1 locked until caller explicitly calls release() after recording launch failure.
        closeServer();
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
        child.off('exit', onExit);
        child.off('error', onError);
      }
    },
    release() {
      closeServer();
      releaseBaton();
    },
  };
}

async function winClaimLockHandoff(env: Readonly<Record<string, string | undefined>> = process.env): Promise<ClaimedLock> {
  const raw = env[HANDOFF_ENV];
  if (!raw) throw new Error('Missing Windows lock handoff environment variable');
  const payload = JSON.parse(raw) as HandoffPayload;
  if (!payload?.path || !payload?.pipe || !payload?.token) {
    throw new Error('Malformed Windows lock handoff payload');
  }
  const fd = openSync(payload.path, constants.O_RDWR | constants.O_CREAT, 0o600);
  if (!lockFileRange(fd, 0, 1, true)) {
    closeSync(fd);
    throw new Error(`Cannot claim lock handoff for ${payload.path}: lock is held`);
  }
  try {
    // Notify parent over the authenticated local named pipe; retry briefly on ENOENT while pipe finishes binding.
    const deadline = performance.now() + 5_000;
    for (;;) {
      try {
        await new Promise<void>((resolve, reject) => {
          const client = createConnection(payload.pipe, () => {
            client.write(payload.token + '\n');
          });
          let reply = '';
          client.setEncoding('utf8');
          client.on('data', chunk => {
            reply += chunk;
            if (reply.includes('OK\n')) {
              client.end();
              resolve();
            }
          });
          client.on('end', () => {
            if (reply.includes('OK\n')) resolve();
            else reject(new Error('Lock handoff pipe closed without acknowledgement'));
          });
          client.on('error', reject);
        });
        break;
      } catch (error) {
        if (hasCode(error, 'ENOENT') && performance.now() < deadline) {
          await new Promise(r => setTimeout(r, 20));
          continue;
        }
        throw error;
      }
    }
  } catch (error) {
    try { unlockFileRange(fd, 0, 1, true); } finally { closeSync(fd); }
    throw error;
  }

  delete process.env[HANDOFF_ENV];
  let released = false;
  return {
    fd,
    release() {
      if (!released) {
        released = true;
        try { winUnlock(fd); } finally { closeSync(fd); }
      }
    },
  };
}

function winReplaceFile(from: string, to: string, options: ReplaceFileOptions = {}): void {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 10);
  let delayMs = Math.max(1, options.initialDelayMs ?? 15);
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (!code || !RETRYABLE_REPLACE_CODES.has(code) || attempt === maxAttempts) {
        throw error;
      }
      sleepSync(delayMs);
      delayMs = Math.min(delayMs * 2, 150);
    }
  }
  throw lastError;
}

function winOpenNoFollow(path: string, flags: number = constants.O_RDONLY): number {
  const probe = probeNoFollowFile(path);
  if ((probe.attributes & FILE_ATTRIBUTE_REPARSE_POINT) !== 0) {
    throw errnoError('ELOOP', 'open', path, 'reparse point refused');
  }
  if ((probe.attributes & FILE_ATTRIBUTE_DIRECTORY) !== 0) {
    throw errnoError('EISDIR', 'open', path, 'illegal operation on a directory');
  }
  if (probe.fileType !== FILE_TYPE_DISK) {
    throw errnoError('EINVAL', 'open', path, 'not a regular disk file');
  }

  const fd = openSync(path, flags);
  try {
    const opened = readHandleFileInfo(getOsfHandle(fd));
    if (opened.fileType !== FILE_TYPE_DISK ||
        (opened.attributes & FILE_ATTRIBUTE_REPARSE_POINT) !== 0 ||
        (opened.attributes & FILE_ATTRIBUTE_DIRECTORY) !== 0 ||
        opened.volumeSerial !== probe.volumeSerial ||
        opened.indexHigh !== probe.indexHigh ||
        opened.indexLow !== probe.indexLow) {
      throw errnoError('ELOOP', 'open', path, 'file identity changed during no-follow open');
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export const windowsFiles: HostAdapter['files'] = {
  tryLock: winTryLock,
  trySharedLock: winTrySharedLock,
  unlock: winUnlock,
  prepareLockHandoff: winPrepareLockHandoff,
  claimLockHandoff: winClaimLockHandoff,
  syncFile(path) {
    // Win32 FlushFileBuffers requires GENERIC_WRITE (O_RDWR).
    const fd = openSync(path, constants.O_RDWR);
    try { fsyncSync(fd); } finally { closeSync(fd); }
  },
  syncDirectory() {
    // Win32 FlushFileBuffers cannot flush a directory handle without volume-level admin rights.
  },
  replaceFile: winReplaceFile,
  publishExclusive(from, to) {
    try {
      linkSync(from, to);
      return 'published';
    } catch (error) {
      if (hasCode(error, 'EEXIST')) return 'exists';
      throw error;
    }
  },
  openNoFollow: winOpenNoFollow,
  releasePointer: {
    read(dir, name) {
      const path = win32.join(dir, name);
      let fd: number;
      try { fd = winOpenNoFollow(path, constants.O_RDONLY); }
      catch (error) {
        if (hasCode(error, 'ENOENT')) return null;
        throw error;
      }
      try {
        const value = readFileSync(fd, 'utf8').trim();
        if (!value || /[\x00\r\n\\/]/.test(value)) {
          throw new Error(`Invalid release pointer value in ${path}`);
        }
        return value;
      } finally {
        closeSync(fd);
      }
    },
    write(dir, name, targetName) {
      const path = win32.join(dir, name);
      if (targetName === null) {
        rmSync(path, { force: true });
        return;
      }
      if (!targetName || /[\x00\r\n\\/]/.test(targetName)) {
        throw new Error(`Invalid release pointer target: ${targetName}`);
      }
      const temporary = win32.join(dir, `.${name}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
      const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o600);
      try {
        writeFileSync(fd, targetName + '\n', 'utf8');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      try {
        winReplaceFile(temporary, path);
      } catch (error) {
        try { unlinkSync(temporary); } catch { /* Best-effort scratch cleanup. */ }
        throw error;
      }
    },
  },
  linkDirectory(target, linkPath) {
    const resolvedTarget = normalizeWindowsPathPure(win32.resolve(target));
    symlinkSync(resolvedTarget, linkPath, 'junction');
  },
  readDirectoryLink(linkPath) {
    const info = lstatSync(linkPath, { throwIfNoEntry: false });
    if (!info?.isSymbolicLink()) return null;
    return normalizeWindowsPathPure(readlinkSync(linkPath));
  },
  removeDirectoryLink(linkPath) {
    try {
      rmdirSync(linkPath);
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return;
      if (hasCode(error, 'ENOTDIR')) {
        try { unlinkSync(linkPath); } catch (e) { if (!hasCode(e, 'ENOENT')) throw e; }
        return;
      }
      throw error;
    }
  },
};
