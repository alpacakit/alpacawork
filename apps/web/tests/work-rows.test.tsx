import type { TurnJob, TurnSeat, TurnVerdict, TurnWork } from "@alpacawork/contract";
import { expect, test } from "vitest";
import { workItems } from "../src/domain/history-turns";
import { historyRows, type HistoryRow } from "../src/domain/history-rows";
import type { ReportEvent } from "../src/domain/report-events";
import { judgeSeat, workRows, workThreads } from "../src/domain/work-rows";

const at = (minute: number) => `2030-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
const seat = (key: string, role: TurnSeat["role"], more: Partial<TurnSeat> = {}): TurnSeat => ({ key, role, task: "T1", title: null, agent: "a",
  modelId: "openai/gpt-6.2-sol", effort: "high", agents: 1, ms: 0, tokens: null, skills: [], mcp: [], anew: 0, compacted: 0, aim: null, ...more });
const job = (id: string, minute: number, asker: string, more: Partial<TurnJob> = {}): TurnJob => {
  const request = { id, at: at(minute), words: id, more: false, again: null, answers: null, asker };
  return { id, seat: "m", asker, request, requests: [request], ending: null, report: null, verdicts: [], runs: [], skills: [], mcp: [], conversation: [], placed: null, ...more };
};
const work = (jobs: TurnJob[], seats: TurnSeat[]): TurnWork => ({ version: "1", ms: 0, toResult: true, tokens: null, seats, jobs, notes: [], working: [], verdicts: [] });
const event = (id: string, minute: number, values: Partial<ReportEvent>): ReportEvent =>
  ({ key: id, id, at: at(minute), kind: "request", taskId: "T1", text: id, description: null, mark: null, ...values });
const records = (events: ReportEvent[]): HistoryRow[] => historyRows([...events].reverse(), { id: "T1", parentId: null }, () => undefined);
/** Each row's key with the row that took it up, the lanes in the order of the work's seats. */
const threads = (value: TurnWork, rows: HistoryRow[], visible = value.seats) => {
  const list = workRows(workItems(value, rows), value), lanes = new Map(visible.map((each, index) => [each.key, index]));
  const { acts } = workThreads(list, key => key ? lanes.get(key) ?? -1 : -1);
  return new Map(list.map((row, index) => [row.key, { seat: row.seat, to: row.to, taken: acts[index]!.taken === undefined ? null : list[acts[index]!.taken!]!.key, open: !!acts[index]!.open }]));
};

// An owner replaced on another model: two owners of one Task, told apart by what their Runs ran with.
const first = seat("o1", "owner"), second = seat("o2", "owner", { modelId: "anthropic/claude-opus-5", effort: "medium" });
const seats = [seat("k", "coordinator"), first, second, seat("m", "member")];
const toSecond = { role: "owner" as const, profileKey: "p", modelId: "anthropic/claude-opus-5", effort: "medium" };

test("a request the Coordinator recorded is taken up by the next row of the very owner it went to, not by another owner's", () => {
  const value = work([job("by-first", 2, "o1"), job("by-second", 3, "o2")], seats);
  const rows = records([event("passed", 1, { by: "main", recipient: toSecond })]);
  const lines = threads(value, rows);
  expect(lines.get("record:passed")).toMatchObject({ seat: "k", to: "o2", taken: "request:by-second:by-second", open: false });
});

test("a hand-over whose receiver has no later row here is taken up by nobody, and one whose receiver is not told apart goes to no seat", () => {
  const value = work([job("by-first", 2, "o1"), job("by-coordinator", 3, "k")], seats);
  expect(threads(value, records([event("passed", 1, { by: "main", recipient: toSecond })])).get("record:passed")).toMatchObject({ to: "o2", taken: null });
  // A Run with no model said: either owner could be meant, so no lane is guessed and the row names the receiver in words.
  expect(threads(value, records([event("passed", 1, { by: "main", recipient: { role: "owner", profileKey: "p" } })])).get("record:passed")).toMatchObject({ to: null, taken: null });
});

test("a receiver omitted from the visible lanes does not turn the hand-over into a line to the sender's next row", () => {
  const value = work([job("by-coordinator", 2, "k"), job("by-second", 3, "o2")], seats);
  const rows = records([event("passed", 1, { by: "main", recipient: toSecond })]);
  expect(threads(value, rows, seats.filter(seat => seat !== second)).get("record:passed")).toMatchObject({ seat: "k", to: "o2", taken: null });
});

test("an answer is taken up by its receiver's next row, and one no Run received ends open", () => {
  const value = work([job("by-first", 2, "o1"), job("by-second", 3, "o2")], seats);
  const answered = event("reply", 1, { kind: "answer", by: "main", answers: "q", recipient: toSecond });
  expect(threads(value, records([answered])).get("record:reply")).toMatchObject({ to: "o2", taken: "request:by-second:by-second", open: false });
  const lost = threads(value, records([{ ...answered, recipient: null }])).get("record:reply");
  expect(lost).toMatchObject({ taken: null });
});

test("the verdict on work the second owner asked for stands on the second owner's lane and takes up its report", () => {
  const verdict: TurnVerdict = { code: "adopted", at: at(6), by: "asker", actorTask: "T1", origin: "review", cause: null, aspects: [], note: null, next: null };
  const asked = job("by-second", 3, "o2", { report: { at: at(5), run: "R1" as never, words: "done", more: false, failure: null }, verdicts: [verdict] });
  const value = work([job("by-first", 2, "o1"), asked], seats);
  expect(judgeSeat(asked, verdict, value)).toBe("o2");
  const lines = threads(value, []);
  expect(lines.get("report:by-second")).toMatchObject({ to: "o2", taken: "verdict:by-second:0" });
  expect(lines.get("verdict:by-second:0")?.seat).toBe("o2");
  // A judge from another Task: its one seat, or none where that Task has two.
  const outside = { ...verdict, actorTask: "T9" };
  expect(judgeSeat(asked, outside, work([], [...seats, seat("p", "parent", { task: "T9" })]))).toBe("p");
  expect(judgeSeat(asked, outside, work([], [...seats, seat("p", "parent", { task: "T9" }), seat("p2", "parent", { task: "T9", effort: "low" })]))).toBeNull();
});

test("work that only used something is said under the first record its Run wrote, and stands as a note of its own where none is here", () => {
  const used = (id: string, minute: number, run: string) => ({ ...job(id, minute, "o1", { seat: "o1", request: null, requests: [], runs: [run as never], skills: ["s"] }), at: at(minute) });
  const value = work([used("read", 1, "R1"), used("alone", 5, "R2")], seats);
  const rows = records([event("first", 2, { kind: "report", by: "main", wroteIn: "R1" }), event("second", 3, { kind: "report", by: "main", wroteIn: "R1" })]);
  const list = workRows(workItems(value, rows), value);
  const under = (key: string) => { const row = list.find(each => each.key === key); return row?.kind === "record" ? row.used?.id ?? null : undefined; };
  expect(under("record:first")).toBe("read");
  expect(under("record:second")).toBeNull();
  expect(list.filter(row => row.kind === "note").map(row => row.key)).toEqual(["used:alone"]);
});
