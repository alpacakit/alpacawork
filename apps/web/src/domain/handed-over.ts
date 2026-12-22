import type { HomeList } from "@/data/queries";
import type { Task } from "@/data/types";
import { stateSince } from "./tasks";

/** A message the coordinator has not finished with: when it came, and the tasks it answers or acts on. */
export type OpenMessage = { at: string; tasks: readonly string[] };

/**
 * The home list while the coordinator still has messages to finish. What a message hands over (a task it creates, or a
 * question or a stop it answers) moves in the server's list only once an agent is asked, seconds later. To the person
 * who sent it the work is already handed over, so it stands first among the work in progress from the start, where it
 * stays once its agent begins. When the messages end without that, or the task has moved on since (it asks something
 * new), it is listed where the server lists it.
 */
export function withHandedOver(home: HomeList, tasks: ReadonlyMap<string, Task>, messages: readonly OpenMessage[]): HomeList {
  if (!messages.length) return home;
  const counts = { ...home.counts };
  const handed: HomeList["rows"][number][] = [], rest: typeof handed = [];
  for (const row of home.rows) {
    const task = tasks.get(row.taskId);
    if (row.section === "done" || !isHandedOver(row, task, messages)) { rest.push(row); continue; }
    handed.push({ ...row, section: "doing" });
    counts[row.section]--;
    counts.doing++;
  }
  return handed.length ? { rows: [...handed, ...rest], counts } : home;
}

/** Whether an open message hands this row's task over, so it no longer waits where the server lists it. */
export function isHandedOver({ section }: Pick<HomeList["rows"][number], "section">, task: Task | undefined, messages: readonly OpenMessage[]): boolean {
  return !!task && messages.some(message => handsOver(message, section, task));
}

function handsOver({ at, tasks }: OpenMessage, section: HomeList["rows"][number]["section"], task: Task): boolean {
  const came = Date.parse(at);
  if (section === "todo") return !!task.createdInChat && !!task.createdAt && Date.parse(task.createdAt) >= came;
  if (section !== "review" && section !== "error") return false;
  return tasks.includes(task.id) && Date.parse(stateSince(task) ?? "") <= came;
}
