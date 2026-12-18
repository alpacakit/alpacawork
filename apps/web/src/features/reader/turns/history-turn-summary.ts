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

type TurnStatus = "report" | "question" | "waitingReview" | "waitingQuestion" | "working" | "unreported";
export type TurnSummary = { key: string; number: number; heading: string; status: TurnStatus; at: string };

export function summarizeTurn(turn: Pick<FeedTurn, "key" | "head" | "above" | "asks">, liveTurnKey?: string | null): TurnSummary | null {
  const { head, key } = turn;
  if (!head) return null;
  const { record } = turnResult(turn);
  const report = record?.report;
  const source = report ?? firstTurnAsk(turn.asks)?.report;
  const status = report
    ? isWaitingReview(report) ? "waitingReview"
      : report.kind === "question" ? report.currentWait ? "waitingQuestion" : "question"
      : "report"
    : head.live || key === liveTurnKey ? "working" : "unreported";
  return { key, number: head.number, heading: source ? recordHeading(source) : "", status, at: source?.at ?? head.from };
}
