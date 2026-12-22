import type { HomeList } from "@/data/queries";
import type { Task } from "@/data/types";

/**
 * The home list while the coordinator is at work on a message (`since`: when that message came; none when it is idle).
 * A task it has created for the message is a plan to the server until it has an agent, seconds later. To the person who
 * asked it is work already handed over, so it stands first among the work in progress from the start, where it
 * stays once its agent begins. Left without an agent as the coordinator ends, it is listed where the server lists it.
 */
export function withHandoff(home: HomeList, tasks: ReadonlyMap<string, Task>, since: string | undefined): HomeList {
  if (!since) return home;
  const from = Date.parse(since);
  const handed: HomeList["rows"][number][] = [], rest: typeof handed = [];
  for (const row of home.rows) {
    const task = row.section === "todo" ? tasks.get(row.taskId) : undefined;
    if (task?.createdInChat && task.createdAt && Date.parse(task.createdAt) >= from) handed.push({ ...row, section: "doing" });
    else rest.push(row);
  }
  if (!handed.length) return home;
  const { todo, doing } = home.counts;
  return { rows: [...handed, ...rest], counts: { ...home.counts, todo: todo - handed.length, doing: doing + handed.length } };
}
