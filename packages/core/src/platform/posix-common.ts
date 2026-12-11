/** Shared POSIX (Linux / macOS) host operations with lazy libc loading. */
import {
  accessSync, chmodSync, closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync,
  openSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { getSystemErrorName } from 'node:util';
import type { LibraryHandle } from 'koffi';
import { hasCode } from '../errors.js';
import { shellQuote } from '../shell.js';
import type {
  ClaimedLock, FileNameIssue, HostAdapter, LaunchPlan, LockHandoff, PrivateFileStatus,
} from './types.js';

type KoffiModule = typeof import('koffi');
type FlockFn = (fd: number, operation: number) => number;

const LOCK_SH = 1;
const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;

const libcHandles = new Map<string, { koffi: KoffiModule; libc: LibraryHandle; flock: FlockFn }>();

/** Load koffi and the host libc only when a POSIX native call is actually needed. */
export function loadPosixLibc(soname: string): { koffi: KoffiModule; libc: LibraryHandle; flock: FlockFn } {
  let cached = libcHandles.get(soname);
  if (!cached) {
    const koffi = createRequire(import.meta.url)('koffi') as KoffiModule;
    const libc = koffi.load(soname);
    const flock = libc.func('int flock(int fd, int operation)') as FlockFn;
    cached = { koffi, libc, flock };
    libcHandles.set(soname, cached);
  }
  return cached;
}

function posixIoError(koffi: KoffiModule, operation: string): NodeJS.ErrnoException {
  const errno = koffi.errno();
  const code = getSystemErrorName(-errno);
  return Object.assign(new Error(`${operation}: ${code}`), { code, errno: -errno, syscall: operation });
}

function resolveRealAncestor(value: string): string {
  const resolved = resolve(value);
  try { return realpathSync(resolved); } catch (error) {
    if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTDIR')) throw error;
  }
  const missing: string[] = [];
  let current = resolved;
  while (true) {
    const parent = dirname(current);
    if (parent === current) return resolved;
    missing.unshift(current.slice(parent === '/' ? 1 : parent.length + 1));
    current = parent;
    try {
      const real = realpathSync(current);
      return join(real, ...missing);
    } catch (error) {
      if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTDIR')) throw error;
    }
  }
}

export const posixPaths: HostAdapter['paths'] = {
  sep: '/',
  caseSensitive: true,
  isAbsolute(value) {
    return value.startsWith('/') && !value.includes('\0');
  },
  isRoot(value) {
    return resolve(value) === '/';
  },
  normalize(value, options) {
    return options?.real ? resolveRealAncestor(value) : resolve(value);
  },
  same(a, b) {
    return resolve(a) === resolve(b);
  },
  contains(parent, child) {
    const normParent = resolve(parent);
    const normChild = resolve(child);
    return normChild === normParent || normChild.startsWith(normParent === '/' ? '/' : normParent + '/');
  },
  validateFileName(name): FileNameIssue | null {
    if (!name.length) return 'empty';
    if (name === '.' || name === '..') return 'dot_segment';
    if (name.includes('\0')) return 'control_char';
    if (name.includes('/')) return 'path_separator';
    return null;
  },
  fileNameKey(name) {
    return name;
  },
};

export const posixUser: HostAdapter['user'] = {
  home(env = process.env) {
    return env.HOME || homedir();
  },
  owner() {
    return String(process.getuid!());
  },
  isPrivileged() {
    return process.getuid?.() === 0 || process.geteuid?.() === 0;
  },
  checkPrivateFile(path): PrivateFileStatus {
    let fd: number;
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === 'ENOENT' ? 'absent' : code === 'ELOOP' ? 'not_regular_file' : 'unreadable';
    }
    try {
      const facts = fstatSync(fd);
      if (!facts.isFile()) return 'not_regular_file';
      if (facts.uid !== process.getuid!()) return 'owner';
      if ((facts.mode & 0o077) !== 0) return 'permissions';
      return 'ok';
    } catch {
      return 'unreadable';
    } finally {
      closeSync(fd);
    }
  },
  restrictPrivateFile(path) {
    chmodSync(path, 0o600);
  },
};

export function createPosixFiles(soname: string): HostAdapter['files'] {
  const checkedFlock = (fd: number, operation: number): void => {
    const { koffi, flock } = loadPosixLibc(soname);
    if (flock(fd, operation) < 0) throw posixIoError(koffi, 'flock');
  };

  const tryLock = (fd: number): boolean => {
    try {
      checkedFlock(fd, LOCK_EX | LOCK_NB);
      return true;
    } catch (error) {
      if (hasCode(error, 'EWOULDBLOCK') || hasCode(error, 'EAGAIN')) return false;
      throw error;
    }
  };

  const trySharedLock = (fd: number): boolean => {
    try {
      checkedFlock(fd, LOCK_SH | LOCK_NB);
      return true;
    } catch (error) {
      if (hasCode(error, 'EWOULDBLOCK') || hasCode(error, 'EAGAIN')) return false;
      throw error;
    }
  };

  const unlock = (fd: number): void => {
    checkedFlock(fd, LOCK_UN);
  };

  const syncDirectory = (directory: string): void => {
    const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY);
    try { fsyncSync(fd); } finally { closeSync(fd); }
  };

  return {
    tryLock,
    trySharedLock,
    unlock,
    prepareLockHandoff(lockPath: string): LockHandoff | null {
      const fd = openSync(lockPath, constants.O_RDWR | constants.O_CREAT, 0o600);
      if (!tryLock(fd)) {
        closeSync(fd);
        return null;
      }
      let closed = false;
      const closeOnce = () => {
        if (!closed) {
          closed = true;
          closeSync(fd);
        }
      };
      return {
        inheritFd: fd,
        env: {},
        async complete() {
          // On POSIX the child already inherited the locked open file description at stdio[3].
          closeOnce();
        },
        release() {
          closeOnce();
        },
      };
    },
    async claimLockHandoff(): Promise<ClaimedLock> {
      if (!fstatSync(3).isFile()) throw new Error('Manager lock fd 3 is missing');
      let released = false;
      return {
        fd: 3,
        release() {
          if (!released) {
            released = true;
            try { unlock(3); } finally { closeSync(3); }
          }
        },
      };
    },
    syncFile(path) {
      const fd = openSync(path, constants.O_RDONLY);
      try { fsyncSync(fd); } finally { closeSync(fd); }
    },
    syncDirectory,
    replaceFile(from, to) {
      renameSync(from, to);
    },
    publishExclusive(from, to) {
      try {
        linkSync(from, to);
        return 'published';
      } catch (error) {
        if (hasCode(error, 'EEXIST')) return 'exists';
        throw error;
      }
    },
    openNoFollow(path, flags = constants.O_RDONLY) {
      return openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    },
    releasePointer: {
      read(dir, name) {
        try { return readlinkSync(join(dir, name)); }
        catch (error) {
          if (hasCode(error, 'ENOENT')) return null;
          throw error;
        }
      },
      write(dir, name, targetName) {
        const path = join(dir, name);
        if (targetName === null) {
          rmSync(path, { force: true });
          syncDirectory(dir);
          return;
        }
        const temporary = join(dir, `.${name}.${process.pid}`);
        rmSync(temporary, { force: true });
        symlinkSync(targetName, temporary);
        renameSync(temporary, path);
        syncDirectory(dir);
      },
    },
    linkDirectory(target, linkPath) {
      symlinkSync(target, linkPath, 'dir');
    },
    readDirectoryLink(linkPath) {
      const info = lstatSync(linkPath, { throwIfNoEntry: false });
      if (!info?.isSymbolicLink()) return null;
      return resolve(dirname(linkPath), readlinkSync(linkPath));
    },
    removeDirectoryLink(linkPath) {
      try { unlinkSync(linkPath); }
      catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
    },
  };
}

const POSIX_CHILD_ENV_NAMES = [
  'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TMPDIR', 'TZ',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
  'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
] as const;

function isRunnablePosix(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function createPosixCommands(
  browserCommand: HostAdapter['commands']['browserCommand'],
): HostAdapter['commands'] {
  const findExecutable: HostAdapter['commands']['findExecutable'] = (command, env, cwd = process.cwd()) => {
    if (!command) return null;
    if (command.includes('/')) {
      const candidate = isAbsolute(command) ? command : resolve(cwd, command);
      return isRunnablePosix(candidate) ? candidate : null;
    }
    for (const dir of (env.PATH ?? '').split(':')) {
      const candidate = resolve(cwd, dir || '.', command);
      if (isRunnablePosix(candidate)) return candidate;
    }
    return null;
  };

  return {
    pathDelimiter: ':',
    defaultPath: '/usr/bin:/bin',
    childEnvironmentNames: POSIX_CHILD_ENV_NAMES,
    envGet: (env, name) => env[name],
    envSet: (env, name, value) => { env[name] = value; },
    envDelete: (env, name) => { delete env[name]; },
    normalizeEnv(env) {
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(env)) {
        if (value !== undefined) result[key] = value;
      }
      return result;
    },
    childEnvironment(source, pathValue, extra) {
      const env: Record<string, string> = {};
      for (const name of POSIX_CHILD_ENV_NAMES) {
        const value = source[name];
        if (value !== undefined) env[name] = value;
      }
      env.PATH = pathValue;
      if (extra) {
        for (const [key, value] of Object.entries(extra)) {
          if (value !== undefined) env[key] = value;
        }
      }
      return env;
    },
    findExecutable,
    planLaunch(command, args, env, cwd): LaunchPlan {
      const resolved = findExecutable(command, env, cwd) ?? command;
      return { executable: resolved, args: [...args], resolvedPath: resolved };
    },
    npmCliPath(nodeExecutable) {
      return realpathSync(join(dirname(nodeExecutable), 'npm'));
    },
    npmGlobalPackageDir(prefix, packageName) {
      return join(prefix, 'lib', 'node_modules', packageName);
    },
    browserCommand,
    quoteForDisplay: shellQuote,
  };
}

export function onPosixShutdownSignal(handler: () => void): () => void {
  process.once('SIGINT', handler);
  process.once('SIGTERM', handler);
  return () => {
    process.off('SIGINT', handler);
    process.off('SIGTERM', handler);
  };
}
