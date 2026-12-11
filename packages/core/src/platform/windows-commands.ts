/**
 * Windows command resolution, PATHEXT lookup, case-insensitive environment handling,
 * npm `.cmd` shim unwrapping to direct `node.exe <JS>`, and safe `.cmd`/`.bat` launch planning.
 */
import { accessSync, closeSync, constants, openSync, readSync, statSync } from 'node:fs';
import { win32 } from 'node:path';
import type { HostAdapter, LaunchPlan } from './types.js';
import { isWindowsAbsolutePath, normalizeWindowsPathPure } from './windows-paths.js';

const DEFAULT_PATHEXT = ['.COM', '.EXE', '.BAT', '.CMD'] as const;

export const WINDOWS_CHILD_ENV_NAMES = [
  'SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATHEXT',
  'USERPROFILE', 'USERNAME', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'ProgramData',
  'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles',
  'TEMP', 'TMP', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
  'LANG', 'LC_ALL', 'TERM', 'TZ',
] as const;

export function winEnvGet(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(env, name)) return env[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower) return env[key];
  }
  return undefined;
}

export function winEnvDelete(env: Record<string, string | undefined>, name: string): void {
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower) delete env[key];
  }
}

export function winEnvSet(env: Record<string, string | undefined>, name: string, value: string): void {
  winEnvDelete(env, name);
  env[name] = value;
}

export function winNormalizeEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const result: Record<string, string> = {};
  const seen = new Map<string, string>();
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    const canonicalKey = lower === 'path' ? 'PATH' : key;
    const prev = seen.get(lower);
    if (prev !== undefined) delete result[prev];
    seen.set(lower, canonicalKey);
    result[canonicalKey] = value;
  }
  return result;
}

/** Parse PATHEXT entries into normalized uppercase dot-prefixed extensions. */
export function parsePathExt(value: string | undefined): string[] {
  const raw = (value ?? '').split(';').map(s => s.trim()).filter(Boolean);
  if (!raw.length) return [...DEFAULT_PATHEXT];
  return raw.map(ext => (ext.startsWith('.') ? ext : '.' + ext).toUpperCase());
}

/**
 * Parse an npm `cmd-shim` `.cmd` file and extract the relative Node script path (plus any node flags)
 * when the shim invokes `node` / `node.exe`. Returns null for non-npm or non-Node shims (e.g. `/bin/sh`).
 */
export function parseNpmNodeCmdShim(content: string): { relativeScript: string; nodeFlags: string[] } | null {
  // Reject shims targeting /bin/sh or other non-node interpreters.
  if (!/SET\s+"_prog=node"/i.test(content) && !/IF\s+EXIST\s+"%dp0%\\node\.exe"/i.test(content)) {
    return null;
  }
  if (/SET\s+"_prog=\/bin\/sh"/i.test(content)) return null;
  const line = content.split(/\r?\n/).find(l => l.includes('"%_prog%"') && l.includes('%dp0%'));
  if (!line) return null;
  const afterProg = line.slice(line.indexOf('"%_prog%"') + '"%_prog%"'.length);
  const match = /^((?:\s+(?:"[^"]*"|[^\s"]+))*?)\s+"%dp0%\\([^"]+\.(?:[cm]?js))"\s+%\*/i.exec(afterProg);
  if (!match) return null;
  const rawFlags = (match[1] ?? '').trim();
  const nodeFlags = rawFlags ? (rawFlags.match(/"[^"]*"|\S+/g) ?? []).map(tok => tok.replace(/^"|"$/g, '')) : [];
  return { relativeScript: match[2]!, nodeFlags };
}

/**
 * Quote an executable and arguments into one verbatim command string for `cmd.exe /d /s /c "..."`.
 * Rejects characters that `cmd.exe` cannot safely pass verbatim (CR, LF, NUL, `"`, `%`) instead of
 * relying on fragile batch escaping. npm `.cmd` shims unwrap to `node.exe <JS>` and bypass this path.
 */
export function quoteForCmdExe(executable: string, args: readonly string[]): string {
  const all = [executable, ...args];
  for (const value of all) {
    if (/[\x00\r\n"%]/.test(value)) {
      throw new Error('Windows .cmd/.bat arguments cannot contain CR, LF, NUL, double quotes, or percent signs');
    }
  }
  // Inside double quotes without `"` or `%`, cmd.exe treats `& | < > ( ) ^` and spaces as literals.
  // Outer quotes are stripped by `cmd.exe /s /c`.
  return `"${all.map(value => `"${value}"`).join(' ')}"`;
}

function isExistingFile(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function readSmallText(path: string, limit = 4096): string | null {
  try {
    const fd = openSync(path, constants.O_RDONLY);
    try {
      const buf = Buffer.alloc(limit);
      const n = readSync(fd, buf, 0, limit, 0);
      return buf.subarray(0, n).toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function findWindowsExecutable(
  command: string,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string = process.cwd(),
): string | null {
  if (!command) return null;
  const exts = parsePathExt(winEnvGet(env, 'PATHEXT'));
  const hasExplicitExt = /\.[A-Za-z0-9]{1,8}$/.test(command);
  const tryBase = (base: string): string | null => {
    const normalized = normalizeWindowsPathPure(base);
    if (hasExplicitExt) {
      return isExistingFile(normalized) ? normalized : null;
    }
    for (const ext of exts) {
      const candidate = normalized + ext.toLowerCase();
      if (isExistingFile(candidate)) return candidate;
      const upperCandidate = normalized + ext;
      if (isExistingFile(upperCandidate)) return upperCandidate;
    }
    return isExistingFile(normalized) ? normalized : null;
  };

  if (command.includes('\\') || command.includes('/') || isWindowsAbsolutePath(command)) {
    const target = isWindowsAbsolutePath(command) ? command : win32.resolve(cwd, command);
    return tryBase(target);
  }

  const pathValue = winEnvGet(env, 'PATH') ?? '';
  for (const rawDir of pathValue.split(';')) {
    const dir = rawDir.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    const found = tryBase(win32.join(dir, command));
    if (found) return found;
  }
  return null;
}

export function planWindowsLaunch(
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  cwd: string = process.cwd(),
): LaunchPlan {
  const resolved = findWindowsExecutable(command, env, cwd) ?? command;
  const lower = resolved.toLowerCase();

  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
    const text = readSmallText(resolved);
    const shim = text ? parseNpmNodeCmdShim(text) : null;
    if (shim) {
      const shimDir = win32.dirname(resolved);
      const targetJs = normalizeWindowsPathPure(win32.resolve(shimDir, shim.relativeScript));
      if (isExistingFile(targetJs)) {
        const siblingNode = normalizeWindowsPathPure(win32.join(shimDir, 'node.exe'));
        const nodeExe = isExistingFile(siblingNode)
          ? siblingNode
          : findWindowsExecutable('node.exe', env, cwd) ?? process.execPath;
        return {
          executable: nodeExe,
          args: [...shim.nodeFlags, targetJs, ...args],
          resolvedPath: resolved,
          windowsHide: true,
        };
      }
    }
    const comSpec = winEnvGet(env, 'ComSpec') || 'C:\\Windows\\System32\\cmd.exe';
    return {
      executable: comSpec,
      args: ['/d', '/s', '/c', quoteForCmdExe(resolved, args)],
      resolvedPath: resolved,
      verbatimArgs: true,
      windowsHide: true,
    };
  }

  if (lower.endsWith('.ps1')) {
    throw new Error(`PowerShell script launch is not supported: ${resolved}`);
  }

  return {
    executable: resolved,
    args: [...args],
    resolvedPath: resolved,
    ...WINDOWS_HIDDEN_SPAWN_OPTIONS,
  };
}

/** Single Windows window-suppression rule applied to every child process spawned by the adapter. */
export const WINDOWS_HIDDEN_SPAWN_OPTIONS = { windowsHide: true } as const;

export function quoteForWindowsDisplay(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export const windowsCommands: HostAdapter['commands'] = {
  pathDelimiter: ';',
  defaultPath: 'C:\\Windows\\System32;C:\\Windows',
  childEnvironmentNames: WINDOWS_CHILD_ENV_NAMES,
  envGet: winEnvGet,
  envSet: winEnvSet,
  envDelete: winEnvDelete,
  normalizeEnv: winNormalizeEnv,
  childEnvironment(source, pathValue, extra) {
    const env: Record<string, string> = {};
    for (const name of WINDOWS_CHILD_ENV_NAMES) {
      const value = winEnvGet(source, name);
      if (value !== undefined) winEnvSet(env, name, value);
    }
    winEnvSet(env, 'PATH', pathValue);
    if (extra) {
      for (const [key, value] of Object.entries(extra)) {
        if (value !== undefined) winEnvSet(env, key, value);
      }
    }
    return env;
  },
  findExecutable: findWindowsExecutable,
  planLaunch: planWindowsLaunch,
  npmCliPath(nodeExecutable) {
    return normalizeWindowsPathPure(win32.join(win32.dirname(nodeExecutable), 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  },
  npmGlobalPackageDir(prefix, packageName) {
    return normalizeWindowsPathPure(win32.join(prefix, 'node_modules', packageName));
  },
  browserCommand(url, env) {
    if (winEnvGet(env, 'SESSIONNAME')?.toLowerCase() === 'services') return null;
    return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] };
  },
  quoteForDisplay: quoteForWindowsDisplay,
};
