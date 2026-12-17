/** Resolve executable files without a shell. Explicit locations never fall back to PATH. */
import { accessSync, constants, statSync } from 'node:fs';
import { executableIssue as platformExecutableIssue } from './platform/executables.js';
import { platform } from './platform/index.js';
import { hasCode } from './errors.js';
import type { ExecutableIssue } from './business-reasons.js';
export type { ExecutableIssue } from './business-reasons.js';
export const executableIssue = (path: string): ExecutableIssue | null => platformExecutableIssue(path, platform.paths.isAbsolute);
const messages: Record<ExecutableIssue, string> = { not_absolute: 'Executable path must be absolute', not_found: 'Executable was not found', not_file: 'Executable path is not a file', not_executable: 'Executable is not accessible or executable' };
/** A process can change into a directory only when it exists and has search permission. */
export function workingDirectoryIssue(path: string): 'not_directory' | 'missing' | 'unavailable' | null {
  try {
    if (!statSync(path).isDirectory()) return 'not_directory';
    accessSync(path, constants.X_OK);
    return null;
  } catch (error) {
    if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR')) return 'missing';
    if (['EACCES', 'EPERM', 'ELOOP'].some(code => hasCode(error, code))) return 'unavailable';
    throw error;
  }
}
export function executableCandidates(command: string, path: string, cwd = process.cwd()): string[] {
  return platform.commands.find(command, { ...platform.commands.childEnvironment(process.env), PATH: path }, cwd);
}
export class ExecutableUnavailable extends Error {
  constructor(readonly path: string, readonly detail: ExecutableIssue) { super(`${messages[detail]}: ${path}`); }
}
export function resolveExecutable(command: string, explicit: string | undefined, path: string, cwd = process.cwd()): string {
  const target = explicit ?? executableCandidates(command, path, cwd)[0];
  const issue = target ? executableIssue(target) : 'not_found';
  if (issue) throw new ExecutableUnavailable(target ?? command, issue);
  return target!;
}
