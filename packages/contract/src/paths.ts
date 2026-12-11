/**
 * Browser-safe path and segment syntax rules shared across CLI, backend, and web UI.
 * Real existence, symlinks, and OS canonicalization belong to `@alpacawork/core`'s HostAdapter.
 */
import { z } from 'zod';

/** Accepts POSIX (`/…`) and Windows drive (`C:\…`, `C:/…`) absolute paths; rejects relative and UNC paths. */
export const ABSOLUTE_PATH_PATTERN = /^(?:\/(?!\/)|[A-Za-z]:[/\\])/;

export const absolutePathSchema = z.string().regex(ABSOLUTE_PATH_PATTERN, 'Expected an absolute path');

export function isAbsolutePath(value: string): boolean {
  return ABSOLUTE_PATH_PATTERN.test(value) && !value.includes('\0');
}

export function isHomeRelativePath(value: string): boolean {
  return value === '~' || value.startsWith('~/') || value.startsWith('~\\');
}

export function isUncPath(value: string): boolean {
  return /^[/\\]{2}/.test(value);
}

/** Windows reserved device names (including DOS superscript COM¹²³/LPT¹²³ and console handles). */
const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$/i;

export function isWindowsReservedName(name: string): boolean {
  return WINDOWS_RESERVED_NAME.test(name.split('.')[0]!.trimEnd());
}

/** One path segment safe across POSIX and Windows NTFS (no reserved names, trailing dot/space, or forbidden chars). */
export function isValidPortableSegment(name: string): boolean {
  return !!name && name !== '.' && name !== '..'
    && !/[<>:"/\\|?*\x00-\x1f]/.test(name)
    && !/[ .]$/.test(name)
    && !isWindowsReservedName(name);
}
