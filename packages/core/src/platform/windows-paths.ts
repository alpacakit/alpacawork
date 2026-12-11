/**
 * Windows path normalization, comparisons, and filename validation.
 * Pure rules are separated from filesystem `realpathSync.native` so they can be unit-tested on any OS.
 */
import { realpathSync } from 'node:fs';
import { win32 } from 'node:path';
import { hasCode } from '../errors.js';
import type { FileNameIssue, HostAdapter } from './types.js';

const WINDOWS_DRIVE_ABSOLUTE = /^[A-Za-z]:[\\/]/;
const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const WINDOWS_RESERVED_CHAR = /[<>:"|?*]/;
const WINDOWS_CONTROL_CHAR = /[\x00-\x1f]/;

/** Strip `\\?\` extended-length prefix returned by some Win32 APIs when the path is a normal drive path. */
export function stripExtendedPrefix(value: string): string {
  if (/^\\\\\?\\[A-Za-z]:\\/.test(value)) return value.slice(4);
  return value;
}

/** Normalize separators to `\`, uppercase drive letter, and strip trailing `\` except for drive roots (`C:\`). */
export function normalizeWindowsPathPure(value: string): string {
  const cleaned = stripExtendedPrefix(value).replace(/\//g, '\\');
  let normalized = win32.normalize(cleaned);
  if (/^[a-z]:/.test(normalized)) {
    normalized = normalized[0]!.toUpperCase() + normalized.slice(1);
  }
  if (/^[A-Za-z]:\\$/.test(normalized)) return normalized;
  return normalized.replace(/\\+$/, '');
}

function resolveRealWindowsPath(value: string): string {
  const resolved = normalizeWindowsPathPure(win32.resolve(value));
  const realNative = realpathSync.native ?? realpathSync;
  try {
    return normalizeWindowsPathPure(realNative(resolved));
  } catch (error) {
    if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTDIR')) throw error;
  }
  const missing: string[] = [];
  let current = resolved;
  while (true) {
    const parent = win32.dirname(current);
    if (parent === current) return resolved;
    missing.unshift(win32.basename(current));
    current = parent;
    try {
      const real = normalizeWindowsPathPure(realNative(current));
      return normalizeWindowsPathPure(win32.join(real, ...missing));
    } catch (error) {
      if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTDIR')) throw error;
    }
  }
}

export function validateWindowsFileName(name: string): FileNameIssue | null {
  if (!name.length) return 'empty';
  if (name === '.' || name === '..') return 'dot_segment';
  if (WINDOWS_CONTROL_CHAR.test(name)) return 'control_char';
  if (name.includes('/') || name.includes('\\')) return 'path_separator';
  if (WINDOWS_RESERVED_CHAR.test(name)) return 'reserved_char';
  if (/[. ]$/.test(name)) return 'trailing_dot_or_space';
  if (WINDOWS_RESERVED_NAME.test(name)) return 'reserved_name';
  return null;
}

export function isWindowsAbsolutePath(value: string): boolean {
  return WINDOWS_DRIVE_ABSOLUTE.test(value) && !value.includes('\0');
}

export function isWindowsRootPath(value: string): boolean {
  if (!isWindowsAbsolutePath(value)) return false;
  return /^[A-Za-z]:\\$/.test(normalizeWindowsPathPure(value));
}

export function sameWindowsPath(a: string, b: string): boolean {
  return normalizeWindowsPathPure(a).toLowerCase() === normalizeWindowsPathPure(b).toLowerCase();
}

export function windowsPathContains(parent: string, child: string): boolean {
  const normParent = normalizeWindowsPathPure(parent).toLowerCase();
  const normChild = normalizeWindowsPathPure(child).toLowerCase();
  if (normChild === normParent) return true;
  const prefix = normParent.endsWith('\\') ? normParent : normParent + '\\';
  return normChild.startsWith(prefix);
}

export const windowsPaths: HostAdapter['paths'] = {
  sep: '\\',
  caseSensitive: false,
  isAbsolute: isWindowsAbsolutePath,
  isRoot: isWindowsRootPath,
  normalize(value, options) {
    if (options?.real) return resolveRealWindowsPath(value);
    return normalizeWindowsPathPure(isWindowsAbsolutePath(value) ? value : win32.resolve(value));
  },
  same: sameWindowsPath,
  contains: windowsPathContains,
  validateFileName: validateWindowsFileName,
  fileNameKey(name) {
    return name.toLowerCase();
  },
};
