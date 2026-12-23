import type { Task } from "@/data/types";

/**
 * Lists that are each latest first, as one list latest first: what waits for the person stands in one group whatever
 * it waits for, read from the newest down like a mailbox. Rows of the same time keep the order they were given in.
 */
export function latestFirst<R>(lists: readonly (readonly R[])[], at: (row: R) => number): R[] {
  return lists.flat().sort((a, b) => at(b) - at(a));
}

type Made = { task: Pick<Task, "id" | "madeBy"> };

/** What a waiting row stands for: the automation that made the task (its trials apart), or the task alone. */
export const waitingKey = ({ id, madeBy }: Made["task"]) => madeBy ? `${madeBy.trial ? "trial" : "auto"}:${madeBy.automationId}` : id;

/**
 * The waiting rows as the list draws them, each holding the tasks it stands for: those one automation made share a row,
 * standing where the first of them does, and any other task has its own. No row is empty.
 */
export function waitingRows<R extends Made>(rows: readonly R[]): R[][] {
  const held = new Map<string, R[]>();
  for (const row of rows) {
    const key = waitingKey(row.task), group = held.get(key);
    if (group) group.push(row);
    else held.set(key, [row]);
  }
  return [...held.values()];
}
