import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import { win32 as path } from 'node:path';
import { workspaceLocationIssueWin32 } from './windows-boundaries.js';
import { native, windowsError } from './windows-native.js';
import { createPrivateDirectory, currentToken, currentUserSid, inspectPrivateFileFd, ownsWindowsFile, restrictPrivateFile } from './windows-security.js';
import type { HostAdapter } from './types.js';
import { DESKTOP_UPDATER_FOLDER } from './product-folders.js';
import { claudeManagedPaths, grokManagedPaths } from './user-config.js';

const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$/i;
const forbiddenNameCharacter = /[<>:"/\\|?*\x00-\x1f]/;
const invalidNameEnding = /[ .]+$/;
const reservedName = (name: string) => reserved.test(name.split('.')[0]!.trimEnd());
const absolute = (value: string) => /^[a-z]:[/\\]/i.test(value) || /^[/\\]{2}[^/\\?.]+[/\\][^/\\]+/.test(value);
function key(value: string): string {
  const stripped = value.startsWith('\\\\?\\UNC\\') ? '\\\\' + value.slice(8)
    : value.startsWith('\\\\?\\') || value.startsWith('\\??\\') ? value.slice(4)
      : value;
  const normalized = path.resolve(stripped);
  return normalized.replace(/[\\]+$/, '');
}
let compare: ((a: string, aLength: number, b: string, bLength: number, ignoreCase: number) => number) | undefined;
function compareNames(a: string, b: string): number {
  if (a === b) return 0;
  compare ??= native('kernel32.dll').func('int CompareStringOrdinal(str16, int, str16, int, int)');
  const result = compare(a, a.length, b, b.length, 1);
  if (!result) throw windowsError('CompareStringOrdinal');
  return result - 2;
}
const sameName = (a: string, b: string) => compareNames(a, b) === 0;

export const windowsPaths: HostAdapter['paths'] = {
  isAbsolute: absolute,
  acceptsWorkspacePathSyntax: () => true,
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
  validName: name => !!name && !invalidNameEnding.test(name) && !forbiddenNameCharacter.test(name) && !reservedName(name),
  safeName(name) {
    const sanitized = name.replace(new RegExp(forbiddenNameCharacter.source, 'g'), '_').replace(invalidNameEnding, '');
    return reservedName(sanitized) ? `_${sanitized}` : sanitized;
  },
  compareNames,
  sameName,
  caseInsensitiveNames: true,
  isValidAbsolute: value =>
    !!value && !value.includes('\0') && absolute(value) && path.normalize(value) === value && path.dirname(value) !== value,
  workspaceLocationIssue: (value, env = process.env) => workspaceLocationIssueWin32(value, env, windowsPaths.contains),
  managedAgentConfigPaths(kind, env = process.env) {
    const programData = env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData';
    switch (kind) {
      case 'claude': {
        const programFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
        return claudeManagedPaths(path.join(programFiles, 'ClaudeCode'));
      }
      case 'codex': return [path.join(programData, 'OpenAI', 'Codex', 'requirements.toml')];
      case 'grok': return grokManagedPaths();
      case 'opencode': return [path.join(programData, 'opencode')];
    }
  },
  desktopAppFiles: env => [path.join(env.LOCALAPPDATA || path.join(windowsUser.home(env), 'AppData', 'Local'), DESKTOP_UPDATER_FOLDER)],
};

export const windowsUser: HostAdapter['user'] = {
  homeEnvironment: home => ({ HOME: home, USERPROFILE: home }),
  home: (env = process.env) => env.USERPROFILE || (env.HOMEDRIVE && env.HOMEPATH ? `${env.HOMEDRIVE}${env.HOMEPATH}` : '') || homedir(),
  owner: currentUserSid,
  underSudo: () => false,
  installationIssue: () => null,
  isSandboxed() {
    const { appContainer, integrity } = currentToken();
    return appContainer || integrity < 8192;
  },
  owns: ownsWindowsFile,
  createPrivateDirectory,
  restrictPrivate: restrictPrivateFile,
  inspectPrivateFile: inspectPrivateFileFd,
};
