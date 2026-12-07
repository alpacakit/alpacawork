import type { Task } from "@/data/types";
import { taskLook } from "@/components/ui/tone";
import { childrenOf, type TaskIndex } from "@/domain/tasks";

/**
 * Why a Waiting row (the home list's `awaited`: no work runs on it or below it, and nothing is asked of the reader on
 * it) does not move: the tasks under it that stopped on an error, wait on a question or a review (told apart by the
 * row's kind; a review may be the reader's or not yet theirs), or were set aside, each by its position (the server's
 * rowFacts.position). A row with none of them under it waits for no reason the reader can act on, and says none.
 */
export type AwaitedReason = "error" | "question" | "review" | "held";
/** What to look at first: a failure, then what is asked of the reader, then what they set aside. */
const REASON_ORDER: readonly AwaitedReason[] = ["error", "question", "review", "held"];

function reasonOf(task: Task): AwaitedReason | null {
  switch (task.rowFacts.position) {
    case "error": return "error";
    case "review": return task.rowFacts.kind?.kind === "question" ? "question" : "review";
    case "held": return "held";
    default: return null;
  }
}

export type AwaitedReasons = {
  /**
   * The reason to say, the first task's, with how many tasks under the row are said as it is: of the same reason and
   * alike in whether they wait on the reader (taskLook's turn), so the count never joins a review of yours to one not yet yours.
   */
  reason: AwaitedReason; count: number;
  /** Every task under the row with a reason: in REASON_ORDER, those that wait on the reader first, then in tree order. */
  tasks: { task: Task; reason: AwaitedReason }[];
};

const yours = (task: Task) => taskLook(task).tone === "turn";

export function awaitedReasons(id: string, index: TaskIndex): AwaitedReasons | null {
  const found: { task: Task; reason: AwaitedReason }[] = [];
  const walk = (parent: string) => {
    for (const child of childrenOf(parent, index)) {
      const reason = reasonOf(child);
      if (reason) found.push({ task: child, reason });
      walk(child.id);
    }
  };
  walk(id);
  if (!found.length) return null;
  const tasks = REASON_ORDER.flatMap(reason => [true, false].flatMap(turn =>
    found.filter(each => each.reason === reason && yours(each.task) === turn)));
  const first = tasks[0]!;
  return { reason: first.reason, count: tasks.filter(each => each.reason === first.reason && yours(each.task) === yours(first.task)).length, tasks };
}
