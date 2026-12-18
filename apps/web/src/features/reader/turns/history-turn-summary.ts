import { taskStatement } from "@alpacawork/contract/coordinator";
import type { HistoryRow } from "@/domain/history-rows";
import { turnEnd, type FeedTurn } from "@/domain/history-turns";
import type { ReportEvent } from "@/domain/report-events";

export const recordHeading = (report: ReportEvent) => taskStatement(
  (report.note?.title ?? report.text).replace(/\bR\d+\b/g, "").replace(/\s+/g, " ").trim(), report.taskId,
);

export const questionInBody = (report: ReportEvent) => report.note?.description ? undefined : report.question;
export const isWaitingReview = (report: ReportEvent) =>
  !!report.currentWait && (report.kind === "review" || (report.kind === "report" && report.set === "done"));
export const waitingCheckRecord = (turn: Pick<FeedTurn, "above">) =>
  turn.above.find(({ report }) => questionInBody(report) || isWaitingReview(report));

export function turnResult(turn: Pick<FeedTurn, "above">) {
  const waiting = waitingCheckRecord(turn);
  return { record: waiting ?? turnEnd(turn), waiting };
}

export const firstTurnAsk = (asks: readonly HistoryRow[]) =>
  [...asks].reverse().find(row => row.flow.from.party === "you") ?? asks.at(-1);
