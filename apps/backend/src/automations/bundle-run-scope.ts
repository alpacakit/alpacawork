import type { DatabaseSync } from 'node:sqlite';
import type { AutomationOperation } from '@alpacawork/contract/automation-program';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { AlpacaworkError } from './bundle-ipc.js';

export type BundleProjectRef = { id: string; uuid: string };

/** Shared definitions do not grant access to runs or their evidence. */
export function bundleRunScope(project: string | null) {
  const projectId = project === null ? 'NULL' : '(SELECT id FROM tasks WHERE external_id=$readProject)';
  const owned = (alias: string) => project === null ? '1' : `${alias}.project_task_id=${projectId}`;
  const evidence = (alias: string) => project === null ? '1' : `EXISTS(
    SELECT 1 FROM automation_runs visible
    WHERE visible.automation_id=${alias}.automation_id AND visible.number=${alias}.run_number AND ${owned('visible')})`;
  const params: Record<string, string> = project === null ? {} : { $readProject: project };
  return { params, owned, evidence,
    operation: (alias: string) => project === null ? '1'
      : `(${evidence(alias)} OR EXISTS(SELECT 1 FROM automation_previews preview
        WHERE preview.id=${alias}.preview_id AND ${owned('preview')}))`,
    workspaceTotals: (owner: string | null) => project === null || owner === project,
  };
}

export function bundleTaskProject(db: DatabaseSync, task: string) {
  const row = db.prepare(`SELECT p.id, p.external_id FROM tasks t
    JOIN tasks p ON p.id=t.project_task_id WHERE t.external_id=?`).get(task);
  return row ? { id: String(row.external_id), uuid: String(row.id) } : null;
}

export function bundleProject(db: DatabaseSync, project: string): string {
  const row = db.prepare("SELECT id FROM tasks WHERE external_id=? AND kind='project' AND lifecycle='active'").get(project);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist');
  return String(row.id);
}

/** Single owner for projectId scoping across automation folder and task operations. */
export function resolveAutomationProject(
  db: DatabaseSync,
  scope: { defaultProject: BundleProjectRef | null; scopeProject: BundleProjectRef | null },
  operation: AutomationOperation,
  projectId?: string,
): BundleProjectRef {
  if (projectId === undefined) {
    if (scope.defaultProject === null)
      throw new AlpacaworkError('invalid', operation, 'Specify projectId for a global automation without a task event');
    return scope.defaultProject;
  }
  if (scope.scopeProject !== null) {
    if (projectId !== scope.scopeProject.id)
      throw new AlpacaworkError('forbidden', operation, 'Only this automation’s project can be used');
    return scope.scopeProject;
  }
  if (scope.defaultProject !== null && projectId === scope.defaultProject.id) return scope.defaultProject;
  return { id: projectId, uuid: bundleProject(db, projectId) };
}
