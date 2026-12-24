import { userTurn, type Ball } from "@alpacawork/contract";
import type { Task } from "@/data/types";
import type { PeopleIndex } from "./people";
import type { ErrorCause } from "./run-labels";

/**
 * The user's turn whose reason the screen writes out (TurnReason): automatic wakes stopped at their limit, a delivery
 * whose receipt is unknown, a refused wake, a failure of what the user asked. A review and a question say themselves.
 */
export const reasonedTurn = (ball: Ball | null) => {
  const turn = userTurn(ball);
  return turn && turn.reason !== "review" && turn.reason !== "question" ? turn : null;
};
export type ReasonedTurn = NonNullable<ReturnType<typeof reasonedTurn>>;

/** Display priority when a delivery is blocked by the task agent's setup. The server's ball still owns the workflow. */
export function taskSetup(task: Pick<Task, "state" | "ball" | "userQuestionId">): "blocking" | "aside" | null {
  const turn = userTurn(task.ball);
  if (turn?.reason !== "blocked" || turn.code !== "no_profile") return null;
  return task.userQuestionId && task.state !== "held" && task.state !== "error" ? "aside" : "blocking";
}

/** What a waiting or stopped row says it is for: a question asked while its setup is missing comes first. */
export const rowKind = (task: Pick<Task, "state" | "ball" | "userQuestionId" | "rowFacts">) =>
  taskSetup(task) === "aside" ? { kind: "question" as const } : task.rowFacts.kind;

/** The record that put a failed Task in error, as the ball reads it: not a hold's return. */
const failureRecord = (task: Task, turn: ReasonedTurn) => task.stateLog.find(entry => entry.id === turn.key);

/**
 * The turn the reader says under a task's title (TurnReason): the ball's own reason, or the failure the ball carries
 * beneath the user's question. The question stays the ball, but its answer waits for a retry while the Task is
 * failed, so the failure still offers Retry and Stop there.
 */
export function titleTurn(task: Task): ReasonedTurn | null {
  const turn = reasonedTurn(task.ball);
  if (turn) return turn;
  const asked = userTurn(task.ball);
  return asked?.reason === "question" && asked.failure
    ? { ...asked, reason: "failed", at: asked.failure.at, key: asked.failure.key, questionId: null, failure: null } : null;
}

/**
 * The cause the backend read in the error words of the Run whose end failed the Task, while the reader says that
 * failure (titleTurn). The turn's key is the record that put the Task in error, as the ball chose it; that record names
 * its Run, which must still be an unresolved failure. Another failure, an end with no report, or a Run without a known
 * cause gives null.
 */
export function failureCause(task: Task, people: PeopleIndex): ErrorCause | null {
  const turn = titleTurn(task);
  if (turn?.reason !== "failed") return null;
  const record = failureRecord(task, turn);
  const failure = record?.runId === undefined ? undefined
    : people.failuresByTask.get(task.id)?.find(({ run, resolvedBy }) => run.id === record.runId && resolvedBy === null);
  return failure?.run.errorCause ?? null;
}
