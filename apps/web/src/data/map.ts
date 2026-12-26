import type { ProjectedIndexDTO, TaskRowDTO } from "@alpacawork/contract/control";
import { readTaskIds, type NoticeCheckpoint, type TaskBaseline } from "./notice-model";
import type { Task } from "./types";

export type ReadBaselines = {
  checkpoint: NoticeCheckpoint;
  reads: Record<string, TaskBaseline>;
};
// Index deltas retain untouched rows. Keep their screen projection as long as the row is the same.
const projected = new WeakMap<TaskRowDTO, Task>();

type TaskRows = Pick<ProjectedIndexDTO, "tasks" | "staleIds">;

/**
 * The sole index-to-screen projection. Reads change only `readIds`, never a row.
 * The tree shows active tasks; archived and deleted ones are listed apart
 * (`shelved`), keeping their place in the logical tree.
 */
export function mapWorkspace(index: TaskRows, baselines: ReadBaselines, server: Pick<TaskRows, "tasks"> | undefined = index, held?: { readIds: Set<string> }) {
  const { checkpoint, reads } = baselines;
  const stale = new Set(index.staleIds);
  const current = (server?.tasks ?? []).filter((task) => !stale.has(task.id));
  const toTask = (task: TaskRowDTO): Task => {
    const previous = projected.get(task);
    if (previous) return previous;
    const mapped = rowTask(task);
    projected.set(task, mapped);
    return mapped;
  };
  const tasks: Task[] = [];
  const shelved: { task: Task; lifecycle: Exclude<TaskRowDTO["lifecycle"], "active"> }[] = [];
  for (const task of index.tasks) {
    if (task.lifecycle === "active") tasks.push(toTask(task));
    else shelved.push({ task: toTask(task), lifecycle: task.lifecycle });
  }
  // A row the server's facts do not hold as it is now (a stale one; one under its own write until the index has it) is
  // not known to be unread.
  const known = new Set(current.map((task) => task.id)), unknown = [...index.staleIds, ...index.tasks.flatMap(({ id }) => known.has(id) ? [] : [id])];
  return { tasks, shelved,
    readIds: server ? new Set([...readTaskIds(current, checkpoint, reads), ...unknown]) : held?.readIds ?? new Set<string>() };
}

/**
 * One row as the screen draws it. The workspace projection maps its current rows so; a list kept as of an earlier time
 * (HomeTaskList's dated Done rows) maps its own Query's rows so too, without joining the workspace's.
 */
export function rowTask(task: TaskRowDTO): Task {
  return {
    // The list's tree has no project rows: a task right below its project is at the top (null).
    id: task.id, parent: task.kind === "task" && task.parentId === task.projectId ? null : task.parentId, kind: task.kind, projectId: task.projectId, title: task.title, state: task.state,
    baseState: task.baseState, hold: task.hold, allowedActions: task.allowedActions, policyVersion: task.policyVersion,
    ball: task.ball, rowFacts: task.rowFacts, startOrder: task.startOrder ?? null, hash: task.hash, version: task.version, path: task.path, stateLog: task.stateLog, usage: task.usage, usageBelow: task.usageBelow, runsBelow: task.runsBelow, updatedAt: task.updatedAt ?? "", createdAt: task.createdAt,
    movedAt: task.movedAt, createdByMessage: task.createdByMessage,
    question: task.question, userQuestionId: task.userQuestionId, ...task.madeBy ? { madeBy: task.madeBy } : {},
  };
}
