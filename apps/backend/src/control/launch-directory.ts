import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { hasCode, Problem, PROBLEM_CODE, platform, workingDirectoryIssue, type ProblemReason } from '@alpacawork/core';
import { isHomeRelativePath } from '@alpacawork/contract/paths';

/** A path a person wrote: `~` and `~/…` are under home; anything else is as written. */
export const underHome = (written: string) =>
  written === '~' ? platform.user.home() : isHomeRelativePath(written) ? join(platform.user.home(), written.slice(2)) : written;

/** Whether a path is below the workspace; callers resolve symlinks before deciding. */
function insideWorkspace(base: string, path: string): boolean {
  return platform.paths.contains(base, path) && !platform.paths.same(base, path);
}

/** Creation also excludes the workspace itself, before mkdir can answer EEXIST. */
export const workspaceContains = (base: string, path: string) => platform.paths.contains(base, path);

type DirectoryFailure = 'absolute_path' | 'missing_directory' | 'not_directory' | 'inside_workspace';
export type DirectoryState =
  | { state: 'available'; cwd: string; resolved: string }
  | { state: 'gone'; cwd: string }
  | { state: 'unusable'; cwd: string; code: DirectoryFailure };

/** One reading of a launch directory: only a proven absence is gone; every other failed rule is unusable. */
function inspectLaunchDirectory(root: string, written: string): DirectoryState {
  const cwd = underHome(written);
  if (!platform.paths.isAbsolute(cwd)) return { state: 'unusable', cwd, code: 'absolute_path' };
  let resolved: string;
  try {
    const issue = workingDirectoryIssue(cwd);
    if (issue === 'not_directory') return { state: 'unusable', cwd, code: 'not_directory' };
    if (issue === 'missing') return { state: 'gone', cwd };
    if (issue === 'unavailable') return { state: 'unusable', cwd, code: 'missing_directory' };
    resolved = realpathSync(cwd);
  } catch (error) {
    if (error instanceof Problem) throw error;
    if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR')) return { state: 'gone', cwd };
    return { state: 'unusable', cwd, code: 'missing_directory' };
  }
  if (insideWorkspace(root, cwd) || insideWorkspace(realpathSync(root), resolved))
    return { state: 'unusable', cwd, code: 'inside_workspace' };
  return { state: 'available', cwd, resolved };
}

/** Where a Run may start: an existing absolute directory outside the data directory. */
export function launchDirectory(root: string, written: string, field = 'cwd'): string {
  const check = inspectLaunchDirectory(root, written);
  const invalid = (code: DirectoryFailure, message: string, reason: ProblemReason): never => {
    throw new Problem(PROBLEM_CODE.invalidInput, message, undefined, { reason: reason, issues: [{ path: field, code, message }] });
  };
  if (check.state === 'available') return check.resolved;
  if (check.state === 'gone')
    return invalid('missing_directory', `cwd must be an existing directory: ${check.cwd}`,
      { kind: 'cwd_must_existing_directory', cwd: check.cwd });
  switch (check.code) {
    case 'absolute_path': return invalid('absolute_path', 'cwd must be an absolute path', { kind: 'cwd_must_absolute_path' });
    case 'not_directory': return invalid('not_directory', `cwd must be a directory, not a file: ${check.cwd}`,
      { kind: 'cwd_must_directory_not_file', cwd: check.cwd });
    case 'inside_workspace': return invalid('inside_workspace', 'cwd cannot be inside the task workspace root',
      { kind: 'cwd_cannot_inside_task_workspace_root' });
    case 'missing_directory': return invalid('missing_directory', `cwd must be an existing directory: ${check.cwd}`,
      { kind: 'cwd_must_existing_directory', cwd: check.cwd });
  }
}

/** A provider session can resume only in the same directory it originally used. */
export type DirectoryResume = 'available' | 'gone' | 'unusable';
export function canResumeInDirectory(root: string, cwd: string): DirectoryResume {
  const check = inspectLaunchDirectory(root, cwd);
  if (check.state === 'gone') return 'gone';
  if (check.state === 'unusable') return 'unusable';
  return platform.paths.same(check.resolved, cwd) || platform.paths.same(cwd, root) ? 'available' : 'unusable';
}
