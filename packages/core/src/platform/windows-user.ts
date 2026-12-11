import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import { win32 as path } from 'node:path';
import { inspectPrivateFileFdWin32, restrictPrivateFileWin32, workspaceLocationIssueWin32 } from './windows-boundaries.js';
import { native, windowsError } from './windows-native.js';
import { currentToken, currentUserSid, ownsWindowsFile } from './windows-security.js';
import type { HostAdapter } from './types.js';

const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$/i;
const absolute = (value: string) => /^[a-z]:[/\\]/i.test(value) || /^[/\\]{2}[^/\\?.]+[/\\][^/\\]+/.test(value);
function key(value: string): string {
  const stripped = value.startsWith('\\\\?\\UNC\\') ? '\\\\' + value.slice(8)
    : value.startsWith('\\\\?\\') || value.startsWith('\\??\\') ? value.slice(4)
      : value;
  const normalized = path.resolve(stripped);
  return normalized.replace(/[\\]+$/, '');
}
let compare: ((a: string, aLength: number, b: string, bLength: number, ignoreCase: number) => number) | undefined;
function sameName(a: string, b: string): boolean {
  if (a === b) return true;
  compare ??= native('kernel32.dll').func('int CompareStringOrdinal(str16, int, str16, int, int)');
  const result = compare(a, a.length, b, b.length, 1);
  if (!result) throw windowsError('CompareStringOrdinal');
  return result === 2;
}

export const windowsPaths: HostAdapter['paths'] = {
  isAbsolute: absolute,
  isCanonicalAbsolute: value => absolute(value) && path.normalize(value) === value,
  normalize(value) {
    if (!absolute(value)) throw new Error(`Expected an absolute Windows path: ${value}`);
    return realpathSync.native(value).replace(/^[a-z]:/i, drive => drive.toUpperCase());
  },
  same: (a, b) => sameName(key(a), key(b)),
  contains(directory, value) {
    const root = key(directory), candidate = key(value);
    return sameName(root, candidate) ||
      candidate[root.length] === '\\' && sameName(root, candidate.slice(0, root.length));
  },
  validName: name => !!name && !/[ .]$/.test(name) && !/[<>:"/\\|?*\x00-\x1f]/.test(name) &&
    !reserved.test(name.split('.')[0]!.trimEnd()),
  sameName,
  workspaceLocationIssue: (value, env = process.env) => workspaceLocationIssueWin32(value, env, windowsPaths.contains),
  managedAgentConfigPaths(kind: 'claude' | 'codex', env = process.env) {
    const programData = env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData';
    return kind === 'claude'
      ? null
      : [path.join(programData, 'codex', 'managed_config.toml'), path.join(programData, 'codex', 'requirements.toml'), path.join(programData, 'codex', 'skills')];
  },
};

export const windowsUser: HostAdapter['user'] = {
  homeEnvironment: home => ({ HOME: home, USERPROFILE: home }),
  home: (env = process.env) => env === process.env
    ? homedir()
    : env.USERPROFILE || (env.HOMEDRIVE && env.HOMEPATH ? `${env.HOMEDRIVE}${env.HOMEPATH}` : '') || homedir(),
  owner: currentUserSid,
  underSudo: () => false,
  installationIssue: () => null,
  restrictReleaseDirectory: value => restrictPrivateFileWin32(value, true),
  isSandboxed() {
    const { appContainer, integrity } = currentToken();
    return appContainer || integrity < 8192;
  },
  owns: ownsWindowsFile,
  restrictPrivate: restrictPrivateFileWin32,
  inspectPrivateFile: inspectPrivateFileFdWin32,
};
