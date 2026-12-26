import { homeRowAt, type HomeSection } from "@alpacawork/contract";
import type { Task, WorkspaceInfo } from "@/data/types";

/** A task the home list lists, with its row there; null: a loaded page lists it. */
export type Listed = { task: Task; row: WorkspaceInfo["home"][number] | null; dated?: boolean };

/**
 * The home list's rows by the section they are drawn in, for the list and for the reader that goes on through it. What
 * stopped waits for the person too: it stands with the reviews, and keeps its own row for its reason icon.
 */
export function listedSections(rows: WorkspaceInfo["home"], byId: ReadonlyMap<string, Task>): Record<Exclude<HomeSection, "error">, Listed[]> {
  const listed: Record<HomeSection, Listed[]> = { doing: [], error: [], review: [], awaited: [], held: [], todo: [], done: [] };
  for (const row of rows) {
    const task = byId.get(row.taskId);
    if (task) listed[row.section].push({ task, row });
  }
  const { error, ...sections } = listed;
  return { ...sections, review: [...error, ...sections.review] };
}

/** When a waiting row began to wait. */
export const waitingAt = ({ task, row }: Listed) => homeRowAt(row?.section ?? "review", task.ball, task.movedAt);

/** What a waiting row stands for: the automation that made the task (its trials apart), or the task alone. */
export const waitingKey = ({ id, madeBy }: Pick<Task, "id" | "madeBy">) => madeBy ? `${madeBy.trial ? "trial" : "auto"}:${madeBy.automationId}` : id;

/**
 * What waits for the person, stopped or not, as the list draws it and the reader goes on through it: read from the
 * newest down like a mailbox, whatever each waits for. Each row holds the tasks it stands for: those one automation made
 * share a row, standing where the newest of them does, and any other task has its own. No row is empty. Tasks of the
 * same time keep the order they were given in.
 */
export function waitingRows(listed: readonly Listed[]): Listed[][] {
  const held = new Map<string, Listed[]>();
  for (const each of [...listed].sort((a, b) => waitingAt(b) - waitingAt(a))) {
    const key = waitingKey(each.task), row = held.get(key);
    if (row) row.push(each);
    else held.set(key, [each]);
  }
  return [...held.values()];
}
