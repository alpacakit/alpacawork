import { spawn } from 'node:child_process';
import { mkdirSync, chmodSync, closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, realpathSync, renameSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { hasCode } from '../errors.js';
import { posixExecutableCandidates, posixExecutablePaths } from './executables.js';
import { withResources } from '../resource-scope.js';
import { shellQuote } from '../shell.js';
import { fileOperations, releaseName, writePrivateFile } from './files.js';
import { tryLock, trySharedLock, unlock } from './posix-locks.js';
import { posixTerminalPath } from './posix-terminal-path.js';
import { claudeManagedPaths, grokManagedPaths } from './user-config.js';
import { DESKTOP_UPDATER_FOLDER } from './product-folders.js';
import type { HostAdapter, PrivateFileStatus } from './types.js';

function syncDirectory(path: string): void {
  withResources(resources => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY);
    resources.defer(() => closeSync(fd));
    fileOperations.syncFile(fd);
  });
}

function syncFilePath(path: string): void {
  withResources(resources => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    resources.defer(() => closeSync(fd));
    fileOperations.syncFile(fd);
  });
}

export function posixRealPathOfFd(fd: number, fallbackPath: string, checkProc: boolean): string | null {
  if (checkProc) {
    try { return readlinkSync(`/proc/self/fd/${fd}`); } catch { /* fall back below */ }
  }
  let now: string;
  try { now = realpathSync(fallbackPath); } catch { return null; }
  try {
    const opened = fstatSync(fd), there = statSync(now);
    return opened.dev === there.dev && opened.ino === there.ino ? now : null;
  } catch { return null; }
}

// The pid, the folder to remove when it is empty, then what to remove. It gives up on a process that stays.
const REMOVE_AFTER_EXIT = `
pid=$1 folder=$2
shift 2
waited=0
while kill -0 "$pid" 2>/dev/null; do
  [ "$waited" -lt 600 ] || exit 1
  waited=$((waited + 1))
  sleep 0.2
done
# The process's own helpers may write for a moment after it.
for _ in 1 2 3 4 5 6 7 8 9 10; do
  rm -rf -- "$@" && break
  sleep 0.5
done
rmdir "$folder" 2>/dev/null
exit 0
`;

export const posixFiles: HostAdapter['files'] = {
  ...fileOperations, tryLock, trySharedLock, unlock, syncFilePath, syncDirectory,
  replace: (source, destination) => renameSync(source, destination),
  writePrivate: (path, data) => writePrivateFile(path, data, posixFiles, posixUser),
  openNoFollow: (path, flags, mode) => openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, mode),
  openReadOnly: path => openSync(path, constants.O_RDONLY | constants.O_NONBLOCK),
  linkFile: (target, path) => { symlinkSync(target, path); return true; },
  linkDirectory: (target, path) => symlinkSync(target, path),
  unlinkDirectoryLink: unlinkSync,
  removeAfterExit(pid, paths, folder) {
    spawn('/bin/sh', ['-c', REMOVE_AFTER_EXIT, 'sh', String(pid), folder, ...paths],
      { cwd: '/', detached: true, stdio: 'ignore' }).unref();
  },
  realPathOfFd: (fd, fallbackPath) => posixRealPathOfFd(fd, fallbackPath, false),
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
  isAbsolute,
  acceptsWorkspacePathSyntax: value => !/^[a-z]:|^\/\//i.test(value),
  normalize: realpathSync.native,
  same: (a, b) => resolve(a) === resolve(b),
  contains(directory, path) {
    const child = relative(directory, path);
    return child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
  },
  validName: name => name !== '' && name !== '.' && name !== '..' && !/[\/\\\0]/.test(name),
  safeName: name => name,
  compareNames: (a, b) => a < b ? -1 : a > b ? 1 : 0,
  sameName: (a, b) => a === b,
  caseInsensitiveNames: false,
  isValidAbsolute: value =>
    !!value && !value.includes('\0') && !value.includes('\\') && isAbsolute(value) && normalize(value) === value && value !== '/',
  workspaceLocationIssue: () => null,
  managedAgentConfigPaths(kind) {
    switch (kind) {
      case 'claude': return claudeManagedPaths('/etc/claude-code');
      case 'codex': return ['/etc/codex/managed_config.toml', '/etc/codex/requirements.toml', '/etc/codex/skills'];
      case 'grok': return grokManagedPaths();
      case 'opencode': return ['/etc/opencode'];
    }
  },
  desktopAppFiles: env => [join(env.XDG_CACHE_HOME || join(posixUser.home(env), '.cache'), DESKTOP_UPDATER_FOLDER)],
};

function inspectPrivateFile(fd: number): PrivateFileStatus {
  const facts = fstatSync(fd);
  if (!facts.isFile()) return 'not_regular_file';
  if (facts.uid !== process.getuid!()) return 'owner';
  if (facts.mode & 0o077) return 'permissions';
  return 'ok';
}

const underSudo: HostAdapter['user']['underSudo'] = env => env.SUDO_USER !== undefined || env.SUDO_UID !== undefined;

export const posixUser: Omit<HostAdapter['user'], 'isSandboxed'> = {
  homeEnvironment: home => ({ HOME: home }),
  home: (env = process.env) => env.HOME || homedir(),
  underSudo,
  installationIssue: env => underSudo(env) ? 'sudo' : null,
  owner: () => String(process.getuid!()),
  owns(path, policy = {}) {
    const st = lstatSync(path);
    return !st.isSymbolicLink() && (!policy.directory || st.isDirectory()) && st.uid === process.getuid!() &&
      (st.mode & (policy.private ? 0o077 : 0o022)) === 0;
  },
  createPrivateDirectory: path => { mkdirSync(path, { recursive: true, mode: 0o700 }); },
  restrictPrivate(path, policy) {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) throw Object.assign(new Error(`Refusing to change permissions on symbolic link: ${path}`), { code: 'ELOOP' });
    if (policy?.directory && !st.isDirectory()) throw Object.assign(new Error(`Expected a directory: ${path}`), { code: 'ENOTDIR' });
    if (!policy?.directory && st.isDirectory()) throw Object.assign(new Error(`Expected a regular file: ${path}`), { code: 'EISDIR' });
    if (policy?.directory && st.uid !== process.getuid!()) throw Object.assign(new Error(`The current user does not own the directory: ${path}`), { code: 'EACCES' });
    chmodSync(path, policy?.directory ? 0o700 : 0o600);
  },
  inspectPrivateFile,
};

export const posixCommands: Omit<HostAdapter['commands'], 'browser'> = {
  supportsRepositoryBuild: true,
  path: env => env.PATH ?? '',
  terminalPath: (env, timeoutMs, running) => posixTerminalPath(env, timeoutMs, undefined, running),
  runPath: (value, _node, releaseBin) => releaseBin ? releaseBin + delimiter + value : value,
  pathDelimiter: delimiter,
  defaultPath: () => '/usr/bin:/bin',
  npmCli: node => realpathSync(join(dirname(node), 'npm')),
  npmConfig: (env, node, home) => ({ userConfig: env.npm_config_userconfig ?? join(home, '.npmrc'),
    globalConfig: env.npm_config_globalconfig ?? join(dirname(dirname(node)), 'etc', 'npmrc') }),
  executablePaths: (command, env, cwd = process.cwd()) => posixExecutablePaths(command, env.PATH ?? '', cwd),
  find: (command, env, cwd) => posixExecutableCandidates(command, env.PATH ?? '', cwd ?? process.cwd(), posixPaths.isAbsolute),
  plan: (command, args, env = process.env) => ({ command, args: [...args], env: { ...env } }),
  npmGlobalModules: prefix => join(prefix, 'lib', 'node_modules'),
  npmDirectory: prefix => join(prefix, 'bin'),
  environmentKey: name => name,
  childEnvironment: env => ({ ...env }),
  quote: shellQuote,
  containsPath: (command, path) => command.includes(path),
};
