import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import type { ExecutableIssue } from '../business-reasons.js';

export function executableIssue(path: string, isAbsolute: (path: string) => boolean): ExecutableIssue | null {
  try {
    if (!isAbsolute(path)) return 'not_absolute';
    if (!statSync(path).isFile()) return 'not_file';
    accessSync(path, constants.X_OK);
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'not_found';
    if (code === 'EACCES' || code === 'EPERM') return 'not_executable';
    throw error;
  }
}
export function posixExecutablePaths(command: string, path: string, cwd: string): string[] {
  return [...new Set(path.split(delimiter).map(directory => resolve(cwd, directory, command)))];
}
export function posixExecutableCandidates(command: string, path: string, cwd: string, isAbsolute: (path: string) => boolean): string[] {
  return posixExecutablePaths(command, path, cwd).filter(path => executableIssue(path, isAbsolute) === null);
}
