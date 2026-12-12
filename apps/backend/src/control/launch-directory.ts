import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { Problem, PROBLEM_CODE, platform, workingDirectoryIssue, type ProblemReason } from '@alpacawork/core';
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

/** Where a Run may start: an existing absolute directory outside the data directory. */
export function launchDirectory(root: string, written: string, field = 'cwd'): string {
  const cwd = underHome(written);
  const invalid = (code: 'absolute_path' | 'missing_directory' | 'not_directory' | 'inside_workspace', message: string, reason: ProblemReason): never => {
    throw new Problem(PROBLEM_CODE.invalidInput, message, undefined, { reason: reason, issues: [{ path: field, code, message }] });
  };
  if (!platform.paths.isAbsolute(cwd)) return invalid('absolute_path', 'cwd must be an absolute path', { kind: 'cwd_must_absolute_path' });
  let resolved: string;
  try {
    const issue = workingDirectoryIssue(cwd);
    if (issue === 'not_directory') return invalid('not_directory', `cwd must be a directory, not a file: ${cwd}`, { kind: 'cwd_must_directory_not_file', cwd });
    if (issue) return invalid('missing_directory', `cwd must be an existing directory: ${cwd}`, { kind: 'cwd_must_existing_directory', cwd });
    resolved = realpathSync(cwd);
  } catch (error) {
    if (error instanceof Problem) throw error;
    return invalid('missing_directory', `cwd must be an existing directory: ${cwd}`, { kind: 'cwd_must_existing_directory', cwd: String(cwd) });
  }
  if (insideWorkspace(root, cwd) || insideWorkspace(realpathSync(root), resolved))
    return invalid('inside_workspace', 'cwd cannot be inside the task workspace root', { kind: 'cwd_cannot_inside_task_workspace_root' });
  return resolved;
}

/** A provider session can resume only in the same directory it originally used. */
export function canResumeInDirectory(root: string, cwd: string): boolean {
  try { return platform.paths.same(launchDirectory(root, cwd), cwd) || platform.paths.same(cwd, root); }
  catch (error) {
    if (!(error instanceof Problem) || error.code !== PROBLEM_CODE.invalidInput) throw error;
    return false;
  }
}
