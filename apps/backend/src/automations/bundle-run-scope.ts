import type { DatabaseSync } from 'node:sqlite';
import {
  AUTOMATION_AI_CALL_OPERATIONS, automationOperations, type AutomationOperation,
} from '@alpacawork/contract/automation-program';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { AutomationOrigin } from '@alpacawork/raw/automation';
import { authorize, type Caller } from '../control/authorize.js';
import { AlpacaworkError } from './bundle-ipc.js';

export type BundleProjectRef = { id: string; uuid: string };

/** Build a SQL `IN (...)` literal list from validated automation operation names. */
export function sqlOperationList(operations: readonly AutomationOperation[]): string {
  return operations.map(name => {
    if (!Object.hasOwn(automationOperations, name)) throw new Error(`Unknown automation operation: ${String(name)}`);
    return `'${name}'`;
  }).join(',');
}

/** SQL `IN (...)` literal list for operations counted as automation AI calls. */
export const AUTOMATION_AI_CALL_OPERATIONS_SQL = sqlOperationList(AUTOMATION_AI_CALL_OPERATIONS);

export const AUTOMATION_TASK_CREATE_OPERATIONS = ['tasks.create', 'tasks.createAndRequest'] as const satisfies readonly AutomationOperation[];
export const AUTOMATION_TASK_TOUCH_OPERATIONS = ['tasks.create', 'tasks.createAndRequest', 'tasks.request'] as const satisfies readonly AutomationOperation[];
export const AUTOMATION_TASK_WRITE_OPERATIONS = [
  'tasks.create', 'tasks.createAndRequest', 'tasks.request', 'tasks.stop',
] as const satisfies readonly AutomationOperation[];
export const AUTOMATION_DESTINATION_OPERATIONS = ['destinations.get', 'destinations.send'] as const satisfies readonly AutomationOperation[];
export const AUTOMATION_PREVIEW_RUN_OPERATIONS = [
  'tasks.createAndRequest', 'tasks.request', 'coordinator.run',
] as const satisfies readonly AutomationOperation[];
export const AUTOMATION_AI_UNAVAILABLE_OPERATIONS = [
  ...AUTOMATION_AI_CALL_OPERATIONS, ...AUTOMATION_TASK_TOUCH_OPERATIONS,
] as const satisfies readonly AutomationOperation[];

export const AUTOMATION_TASK_CREATE_OPERATIONS_SQL = sqlOperationList(AUTOMATION_TASK_CREATE_OPERATIONS);
export const AUTOMATION_TASK_TOUCH_OPERATIONS_SQL = sqlOperationList(AUTOMATION_TASK_TOUCH_OPERATIONS);
export const AUTOMATION_TASK_WRITE_OPERATIONS_SQL = sqlOperationList(AUTOMATION_TASK_WRITE_OPERATIONS);
export const AUTOMATION_DESTINATION_OPERATIONS_SQL = sqlOperationList(AUTOMATION_DESTINATION_OPERATIONS);
export const AUTOMATION_PREVIEW_RUN_OPERATIONS_SQL = sqlOperationList(AUTOMATION_PREVIEW_RUN_OPERATIONS);
export const AUTOMATION_AI_UNAVAILABLE_OPERATIONS_SQL = sqlOperationList(AUTOMATION_AI_UNAVAILABLE_OPERATIONS);

export const isTaskCreateOperation = (name: string): name is (typeof AUTOMATION_TASK_CREATE_OPERATIONS)[number] =>
  (AUTOMATION_TASK_CREATE_OPERATIONS as readonly string[]).includes(name);
export const isDestinationOperation = (name: string): name is (typeof AUTOMATION_DESTINATION_OPERATIONS)[number] =>
  (AUTOMATION_DESTINATION_OPERATIONS as readonly string[]).includes(name);

/** SQL resolution of a run number stored on an evidence row through the same fold rule as resolveBundleRunNumber. */
export function resolvedRunNumberSql(alias: string): string {
  return `coalesce((SELECT fold.into_number FROM automation_run_folds fold
    WHERE fold.automation_id=${alias}.automation_id AND fold.number=${alias}.run_number), ${alias}.run_number)`;
}

/** Shared definitions do not grant access to runs or their evidence. */
export type RunScope = ReturnType<typeof bundleRunScope>;
export function bundleRunScope(project: string | null) {
  const projectId = project === null ? 'NULL' : '(SELECT id FROM tasks WHERE external_id=$readProject)';
  const owned = (alias: string) => project === null ? '1' : `${alias}.project_task_id=${projectId}`;
  const evidence = (alias: string) => project === null ? '1' : `EXISTS(
    SELECT 1 FROM automation_runs visible
    WHERE visible.automation_id=${alias}.automation_id AND visible.number=${resolvedRunNumberSql(alias)} AND ${owned('visible')})`;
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

export function findBundleProject(db: DatabaseSync, project: string): BundleProjectRef | null {
  const row = db.prepare("SELECT id, external_id FROM tasks WHERE external_id=? AND kind='project' AND lifecycle='active'").get(project);
  return row ? { id: String(row.external_id), uuid: String(row.id) } : null;
}

export function bundleProject(db: DatabaseSync, project: string): string {
  const found = findBundleProject(db, project);
  if (!found) throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist', undefined,
    { reason: { kind: 'project_does_not_exist' } });
  return found.uuid;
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

export type PreviewReadOperation = 'tasks.get' | 'tasks.list' | 'tasks.wait' | 'runs.get' | 'automation.get';

const PREVIEW_READ_ACTION: Record<PreviewReadOperation, 'task.read' | 'task.list' | 'automation.get'> = {
  'tasks.get': 'task.read',
  'tasks.wait': 'task.read',
  'runs.get': 'task.read',
  'tasks.list': 'task.list',
  'automation.get': 'automation.get',
};

/**
 * Single owner for preview read authorization (Spec 3.3).
 * Delegates directly to `authorize()` with no preview-only permission copy, returning the caller's `readScope`
 * (`null` outside preview or for workspace-wide callers).
 */
export function authorizePreviewRead(
  db: DatabaseSync,
  target: { previewId: string; caller: Caller } | { runNumber: number },
  operation: PreviewReadOperation,
  taskId: string | null = null,
): string | null {
  if (!('previewId' in target)) return null;
  try {
    return authorize(db, target.caller, { name: PREVIEW_READ_ACTION[operation] }, { task: taskId, quote: null }).readScope;
  } catch (error) {
    if (error instanceof Problem && error.code === PROBLEM_CODE.forbidden) {
      throw new AlpacaworkError('forbidden', operation, `Preview caller is not allowed to perform ${operation}`);
    }
    if (error instanceof Problem && error.code === PROBLEM_CODE.notFound) {
      throw new AlpacaworkError('not_found', operation, operation === 'runs.get' ? 'Run does not exist' : 'Task does not exist');
    }
    throw error;
  }
}

/** Single authoritative public projection of a Task's automation origin. */
export function publicOrigin(value: unknown): { automationId: string; name: string; runNumber: number } | null {
  if (typeof value !== 'string') return null;
  const { automationId, name, runNumber } = JSON.parse(value) as AutomationOrigin;
  return { automationId, name, runNumber };
}
