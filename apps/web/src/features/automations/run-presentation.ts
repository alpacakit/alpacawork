import type { Operation, RunDetail } from "./shape";

const isReadOnlyOperation = (op: Operation) =>
  op.name.startsWith("tasks.list") || op.name.endsWith(".read");

/**
 * Whether an `ai.ask` operation ran during `trigger` (before `runStartedAt`).
 * When timestamps are absent, an `ai.ask` operation defaults to the trigger stage.
 */
export function isTriggerAsk(op: Operation, runStartedAt?: string | null): boolean {
  if (op.name !== "ai.ask") return false;
  if (op.at && runStartedAt) {
    const opAt = Date.parse(op.at);
    const runAt = Date.parse(runStartedAt);
    if (Number.isFinite(opAt) && Number.isFinite(runAt)) return opAt < runAt;
  }
  return true;
}

export type RunPresentation = {
  /** Task ID named in the triggering event's fields, if any. */
  eventTaskId: string | null;
  /** `ai.ask` calls made while evaluating the trigger condition. */
  triggerAsks: Operation[];
  /** `ai.ask` calls made inside the run handler. */
  runAsks: Operation[];
  /** Visible non-`ai.ask` operations (silent read-only reads are omitted unless they failed). */
  runOperations: Operation[];
  /** Explicit program error banner, or fallback failure reason when no failed operation already explains it. */
  errorBanner: { message: string; file?: string | null; line?: number | null } | null;
  /** True when the run finished without operations, summary, tasks, report, or error. */
  showDidNothing: boolean;
};

/**
 * Single owner for how one automation run is partitioned and summarized across both the AutomationWindow
 * history drawer (`RunFacts`) and the task center tab (`AutomationRunStage`).
 */
export function presentRunDetail(run: RunDetail, fallbackReason: string | null): RunPresentation {
  const triggerAsks: Operation[] = [];
  const runAsks: Operation[] = [];
  const runOperations: Operation[] = [];
  let hasFailedOperation = false;

  for (const op of run.operations) {
    if (op.failed) hasFailedOperation = true;
    if (op.name === "ai.ask") {
      if (isTriggerAsk(op, run.runStartedAt)) triggerAsks.push(op);
      else runAsks.push(op);
    } else if (!isReadOnlyOperation(op) || op.failed) {
      runOperations.push(op);
    }
  }

  const errorBanner = run.error?.message
    ? { message: run.error.message, file: run.error.file, line: run.error.line }
    : run.state === "failed" && !hasFailedOperation && fallbackReason
      ? { message: fallbackReason }
      : null;

  const showDidNothing =
    (run.state === "done" || run.state === "stopped")
    && runOperations.length === 0
    && runAsks.length === 0
    && !run.summary
    && run.tasks.length === 0
    && !run.report
    && !errorBanner;

  const eventTaskId = run.event.fields?.find(([name]) => name === "task")?.[1] ?? null;

  return { eventTaskId, triggerAsks, runAsks, runOperations, errorBanner, showDidNothing };
}
