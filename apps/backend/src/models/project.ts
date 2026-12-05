import type { DatabaseSync } from 'node:sqlite';
import { TaskRepository, TaskTree } from '../control/task-store.js';

/** Use the same project ancestry as task policy, including for a Run in a nested project. */
export function modelProject(root: string, db: DatabaseSync, task: string): string {
  const path = new TaskRepository(root, db).ancestry(task);
  return new TaskTree(path).projects(task)[0]!.id;
}

export function modelProjects(db: DatabaseSync): string[] {
  return db.prepare("SELECT external_id FROM tasks WHERE kind='project' AND parent_id IS NULL ORDER BY number")
    .all().map(row => String(row.external_id));
}

/** Project IDs, without walking the usually much larger tree of Tasks. */
export function modelProjectIds(db: DatabaseSync, project: string): string {
  return JSON.stringify(db.prepare(`WITH RECURSIVE projects(id) AS (
    SELECT id FROM tasks WHERE external_id=?
    UNION ALL SELECT t.id FROM projects p JOIN tasks t ON t.parent_id=p.id AND t.kind='project'
  ) SELECT id FROM projects`).all(project).map(row => row.id));
}
