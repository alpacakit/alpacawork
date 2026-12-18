import { expect, test } from "vitest";
import type { FeedTurn } from "@/domain/history-turns";
import type { HistoryRow } from "@/domain/history-rows";
import type { ReportEvent } from "@/domain/report-events";
import { summarizeTurn } from "@/features/reader/turns/history-turn-summary";

const resultAt = "2026-12-18T06:41:00.000Z";
const requestedAt = "2026-12-18T06:12:00.000Z";
const head = { number: 3, from: requestedAt, to: null, live: true, seats: 1, tokens: null, version: "3", reasons: [] };
const turn = { key: "turn", head, above: [], asks: [] } satisfies Pick<FeedTurn, "key" | "head" | "above" | "asks">;
const row = (report: ReportEvent, party: "you" | "self") => ({ key: report.key, report, flow: { from: { party } } }) as HistoryRow;

test("turn summaries prefer the pending question to the previous report and use its note heading", () => {
  const report: ReportEvent = { key: "report", id: "report", taskId: "T1", at: resultAt, kind: "report", text: "Previous report", description: null, mark: null };
  const question: ReportEvent = {
    ...report, key: "question", id: "question", kind: "question", text: "Original heading",
    note: { title: "R123   Which receipt?", description: "" }, question: "question", currentWait: true,
  };
  expect(summarizeTurn({ ...turn, above: [row(question, "self"), row(report, "self")] })).toEqual({
    key: "turn", number: 3, heading: "Which receipt?", status: "waitingQuestion", at: resultAt,
  });
});

test("an unreported turn uses the original request or its start time, and a standalone record has no turn", () => {
  const request: ReportEvent = { key: "request", id: "request", taskId: "T1", at: requestedAt,
    kind: "request", text: "Check   receipts", description: null, mark: null };
  expect(summarizeTurn({ ...turn, asks: [row(request, "you")] })).toMatchObject({
    heading: "Check receipts", status: "working", at: requestedAt,
  });
  expect(summarizeTurn(turn)).toMatchObject({ heading: "", status: "working", at: requestedAt });
  expect(summarizeTurn({ ...turn, head: null })).toBeNull();
});

test("an unreported latest turn is only working while it is live", () => {
  const latest = { ...turn, head: { ...head, live: false } };
  expect(summarizeTurn(latest)?.status).toBe("unreported");
  expect(summarizeTurn(latest, latest.key)?.status).toBe("working");
});
