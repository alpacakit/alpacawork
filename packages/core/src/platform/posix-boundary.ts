import { closeSync, constants, lstatSync, openSync, readlinkSync, realpathSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { hasCode } from '../errors.js';
import { executableCandidates } from '../executable.js';
import { shellQuote } from '../shell.js';
import { fileOperations, releaseName } from './files.js';
import { tryLock, trySharedLock, unlock } from './posix-locks.js';
import type { HostAdapter } from './types.js';

function syncDirectory(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try { fileOperations.syncFile(fd); } finally { closeSync(fd); }
}

export const posixFiles: HostAdapter['files'] = {
  ...fileOperations, tryLock, trySharedLock, unlock, syncDirectory, replace: renameSync,
  openNoFollow: (path, flags, mode) => openSync(path, flags | constants.O_NOFOLLOW, mode),
  linkDirectory: (target, path) => symlinkSync(target, path),
  releasePointer: {
    read(path) {
      try { return releaseName(readlinkSync(path)); }
      catch (error) { if (hasCode(error, 'ENOENT')) return null; throw error; }
    },
    write(path, release) {
      const temporary = path + '.' + randomUUID() + '.tmp';
      symlinkSync(releaseName(release), temporary);
      try { renameSync(temporary, path); syncDirectory(dirname(path)); }
      finally { try { unlinkSync(temporary); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; } }
    },
  },
};

export const posixPaths: HostAdapter['paths'] = {
  isAbsolute, normalize: realpathSync.native,
  same: (a, b) => resolve(a) === resolve(b),
  contains(directory, path) {
    const child = relative(directory, path);
    return child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
  },
  validName: name => name !== '' && name !== '.' && name !== '..' && !/[\/\0]/.test(name),
  sameName: (a, b) => a === b,
};

export const posixUser: Omit<HostAdapter['user'], 'isSandboxed'> = {
  home: (env = process.env) => env.HOME || homedir(),
  owner: () => String(process.getuid!()),
  owns(path, policy = {}) {
    const st = lstatSync(path);
    return !st.isSymbolicLink() && (!policy.directory || st.isDirectory()) && st.uid === process.getuid!() &&
      (st.mode & (policy.private ? 0o077 : 0o022)) === 0;
  },
};

export const posixCommands: Omit<HostAdapter['commands'], 'browser'> = {
  path: env => env.PATH ?? '',
  pathDelimiter: delimiter,
  find: (command, env, cwd) => executableCandidates(command, env.PATH ?? '', cwd),
  plan: (command, args, env = process.env) => ({ command, args: [...args], env: { ...env } }),
  fileLimit(command, args, bytes) {
    // macOS /bin/sh counts 1024-byte blocks; dash counts 512-byte blocks on both hosts.
    return { command: process.platform === 'darwin' ? '/bin/dash' : '/bin/sh',
      args: ['-c', 'ulimit -f "$1" || exit 125; shift; exec "$@"', 'file-limit', String(Math.floor(bytes / 512)), command, ...args] };
  },
  npmDirectory: prefix => join(prefix, 'bin'),
  childEnvironment: env => ({ ...env }),
  quote: shellQuote,
};
