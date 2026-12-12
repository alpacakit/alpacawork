/**
 * Browser-safe path syntax rules shared across CLI, backend, and web UI.
 * Real existence, symlinks, and OS canonicalization belong to `@alpacawork/core`'s HostAdapter.
 */
import { z } from 'zod';

/** Matches POSIX (`/…`) and Windows drive (`C:\…`, `C:/…`) absolute paths; rejects relative and UNC paths. */
const ABSOLUTE_PATH_PATTERN = /^(?:\/(?!\/)|[A-Za-z]:[/\\])/;

/** Returns `'/'` for POSIX absolute paths, the 3-character drive root (`C:\` or `C:/`) for Windows drive paths, or null. */
export function pathRoot(value: string): string | null {
  if (value.includes('\0')) return null;
  const match = ABSOLUTE_PATH_PATTERN.exec(value);
  return match ? match[0] : null;
}

export const absolutePathSchema = z.string().refine(isAbsolutePath, 'Expected an absolute path');

export function isAbsolutePath(value: string): boolean {
  return pathRoot(value) !== null;
}

export function isHomeRelativePath(value: string): boolean {
  return value === '~' || value.startsWith('~/') || value.startsWith('~\\');
}
