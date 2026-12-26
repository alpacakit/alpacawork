import { noticeStateSchema } from "@alpacawork/contract";
import { isFinished } from "@alpacawork/contract/branch";
import type { TaskRowDTO } from "@alpacawork/contract/control";

export type TaskBaseline = {
  log: number;
  state: TaskRowDTO["state"];
  body: string;
  turnKey?: string | null;
};

/**
 * The row's notice facts as a reader's baseline: how long the log was, the state, the body's hash and the key of the
 * user's turn, each as the server projects it.
 */
export function taskBaseline(task: Pick<TaskRowDTO, "notice" | "state">): TaskBaseline {
  return { log: task.notice.logCount, state: task.state, body: task.notice.bodyHash,
    turnKey: task.notice.turnKey };
}

/**
 * Whether the task holds news for this reader: compare facts only, for Tasks not finished.
 * A report is news when the latest noticed log entry (NOTICED_LOG_KINDS: a report, a question or its answer, a
 * change of the responsible person, a review decision, a move or shelving) came after the baseline. A turn is news
 * when the row's turn key differs from the baseline's: the key is compared as projected, never derived here.
 */
export function hasNews(task: TaskRowDTO, baselines: Record<string, TaskBaseline>): boolean {
  // A finished Task is read: what ended is seldom looked at again, and a reader who opens Done is not catching up on news.
  // Work taken up again is news once more, against the baseline read before it finished.
  if (isFinished(task.state)) return false;
  const baseline = baselines[task.id];
  if (!baseline) return true;
  const current = taskBaseline(task), noticed = task.notice.lastNoticed;
  return !!current.turnKey && baseline.turnKey !== current.turnKey
    || baseline.state !== current.state || baseline.body !== current.body
    || !!noticed && noticed.position >= baseline.log;
}

/**
 * Whether opening the task records something the saved baseline lacks: its news, or, for a finished task (which has none),
 * the end itself (an end after an earlier one adds to the log). Push notifications close an end the reader has seen by this baseline; the list shows no mark for it.
 */
export function unseen(task: TaskRowDTO, baselines: Record<string, TaskBaseline>): boolean {
  const baseline = baselines[task.id];
  return hasNews(task, baselines)
    || isFinished(task.state) && (baseline?.state !== task.state || baseline.log < task.notice.logCount);
}

export type NoticeCheckpoint = { at: string; tasks: Record<string, TaskBaseline> };
/** The saved read marks' version: the contract's (`noticeStateSchema`), the only one the server takes. */
export const NOTICE_VERSION = noticeStateSchema.shape.version.value;
export type NoticeSaved = { version: typeof NOTICE_VERSION; checkpoint: NoticeCheckpoint; reads: Record<string, TaskBaseline> };

export function readTaskIds(tasks: TaskRowDTO[], checkpoint: NoticeCheckpoint | undefined, reads: Record<string, TaskBaseline>) {
  const baselines = { ...checkpoint?.tasks, ...reads };
  return new Set(tasks.filter((task) => !hasNews(task, baselines)).map((task) => task.id));
}
