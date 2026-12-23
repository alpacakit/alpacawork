/** Pure Task tree and schema lookups over caller-supplied summary and schema readers. */
import { DEFAULT_SCHEMA } from '@alpacawork/contract';
import type { ControlTreeDTO } from '@alpacawork/contract/control';
import type { TaskId, TaskSummary } from './projection-contract.js';

export type SummaryLookup = (task: TaskId) => TaskSummary | undefined;

export function parentOf(summary: SummaryLookup, task: TaskId): TaskId | null {
  return summary(task)?.parentId ?? null;
}

export function* subtreeOf(
  summary: SummaryLookup,
  children: (task: TaskId) => readonly TaskId[],
  task: TaskId,
): Iterable<TaskId> {
  if (!summary(task)) return;
  const pending = [task], seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    yield id;
    pending.push(...children(id));
  }
}

export function ancestorsOf(summary: SummaryLookup, task: TaskId): readonly TaskId[] {
  const found: TaskId[] = [], seen = new Set([task]);
  let parent = parentOf(summary, task);
  while (parent !== null) {
    if (seen.has(parent) || found.length >= 31 || !summary(parent)) throw new Error(`Invalid Task ancestry: ${task}`);
    seen.add(parent);
    found.push(parent);
    parent = parentOf(summary, parent);
  }
  return found;
}

export function projectOf(summary: SummaryLookup, task: TaskId): TaskId {
  for (const id of [task, ...ancestorsOf(summary, task)]) {
    if (summary(id)?.kind === 'project') return id;
  }
  throw new Error(`Task has no project: ${task}`);
}

/** The scopes a Task is counted in: every project's (`root`) and each listed project that holds it. A shelved project
 * itself is counted where it stands, in the project above it; what is below it only in `root`. */
export function scopesOf(summary: SummaryLookup, listed: ReadonlySet<string>, task: TaskId): readonly string[] {
  const own = projectOf(summary, task), above = parentOf(summary, task);
  const project = own === task && !listed.has(own) && above !== null ? projectOf(summary, above) : own;
  return !listed.has(project) ? ['root'] : ['root', ...[project, ...ancestorsOf(summary, project)].reverse()
    .filter(id => summary(id)?.kind === 'project' && listed.has(id))];
}

export function schemaOf(
  summary: SummaryLookup,
  schemaPart: (project: TaskId) => readonly string[] | undefined,
  project: TaskId,
): ControlTreeDTO['projectSchemas'][string] {
  for (const id of [project, ...ancestorsOf(summary, project)]) {
    const fields = schemaPart(id);
    if (fields) return { fields: [...fields], from: id };
  }
  return { fields: [...DEFAULT_SCHEMA], from: null };
}
