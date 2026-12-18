import type { TurnJob, TurnSeat, TurnVerdict, TurnWork } from "@alpacawork/contract";
import { expect, test } from "vitest";
import { flowLanes, flowParticipants, flowProjection, flowRowNumber, flowRowSelected, flowRowTarget, flowSeatMatches, flowTouches } from "../src/domain/flow-participants";
import { capAt, flowSizes, layoutTurnFlow, placePinches, waitDots, workingAmong, type RowPosition } from "../src/domain/turn-flow-layout";
import { workItems } from "../src/domain/history-turns";
import { historyRows, type HistoryRow } from "../src/domain/history-rows";
import type { ReportEvent } from "../src/domain/report-events";
import { conversationBySeat, judgeSeat, workRows } from "../src/domain/work-rows";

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
const rowsFor = (value: TurnWork, events: ReportEvent[] = []) => workRows(workItems(value, records(events)), value);

// An owner replaced on another model: two owners of one Task, told apart by what their Runs ran with.
const first = seat("o1", "owner"), second = seat("o2", "owner", { modelId: "anthropic/claude-opus-5", effort: "medium" });
const seats = [seat("k", "coordinator"), first, second, seat("m", "member")];
const toSecond = { role: "owner" as const, profileKey: "p", modelId: "anthropic/claude-opus-5", effort: "medium" };

test("a hand-over names the recorded owner and leaves an ambiguous recipient unresolved", () => {
  const value = work([job("by-first", 2, "o1"), job("by-second", 3, "o2")], seats);
  const passed = event("passed", 1, { by: "main", recipient: toSecond });
  expect(rowsFor(value, [passed])[0]).toMatchObject({ seat: "k", to: "o2" });
  expect(rowsFor(value, [{ ...passed, recipient: { role: "owner", profileKey: "p" } }])[0]).toMatchObject({ to: null });
  const reply = event("reply", 1, { kind: "answer", by: "main", answers: "q", recipient: null });
  expect(rowsFor(value, [reply])[0]).toMatchObject({ seat: "k", to: null });
});

test("a report carries its settled result and follows the recorded request to another placement", () => {
  const verdict: TurnVerdict = { code: "redo", at: at(6), by: "asker", actorTask: "T1", origin: "request", cause: null, aspects: [], note: "Revise",
    next: { job: "next", end: "working", later: false, at: at(6), last: { end: "working", at: at(6) } } };
  const asked = job("by-second", 3, "o2", { placement: "a", report: { at: at(5), run: "R1", words: "done", more: false, failure: null }, verdicts: [verdict] });
  const next = job("next", 6, "o2", { placement: "b" });
  next.requests[0]!.again = { job: asked.id, at: at(5) };
  const value = flowParticipants(work([asked, next], seats));
  const rows = rowsFor(value);
  expect(rows.map(row => row.kind)).toEqual(["request", "report", "request"]);
  expect(rows[1]).toMatchObject({ seat: "placement:a", to: "o2", result: { kind: "sentBack", judge: "o2", next: { seat: "placement:b" } } });
  expect(rows[2]).toMatchObject({ to: "placement:b", previous: { seat: "placement:a" } });
  const outside = { ...verdict, actorTask: "T9" };
  expect(judgeSeat(asked, outside, work([], [...seats, seat("p", "parent", { task: "T9" })]))).toBe("p");
  expect(judgeSeat(asked, outside, work([], [...seats, seat("p", "parent", { task: "T9" }), seat("p2", "parent", { task: "T9", effort: "low" })]))).toBeNull();
});

test("work that says no time is no row, so every row has a time for the flow to place", () => {
  const timeless = job("timeless", 1, "o1", { seat: "o1", request: null, requests: [], runs: ["R1" as never], skills: ["s"] });
  const rows = rowsFor(work([timeless, job("asked", 2, "o1")], seats));
  expect(rows.map(row => [row.key, row.at])).toEqual([["request:asked:asked", at(2)]]);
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

test("two placements on one model keep their own intervals and conversation marks while the owner runs through both requests", () => {
  const owner = seat("o", "owner"), member = seat("m", "member", { agents: 2 });
  const requested = job("a", 2, "o", { placement: "a", runs: ["R2"], conversation: [{ at: at(2), change: { change: "new", because: "asked" } }] });
  const other = job("b", 3, "o", { placement: "b", runs: ["R3"] });
  const source: TurnWork = { ...work([requested, other], [owner, member]),
    working: [
      { seat: "o", placement: "owner", run: "R1", from: at(1), to: null },
      { seat: "m", placement: "a", run: "R2", from: at(2), to: null },
      { seat: "m", placement: "b", run: "R3", from: at(3), to: null },
    ],
  };
  const value = flowParticipants(source), rows = rowsFor(value), marks = conversationBySeat(value);
  expect(source.seats.map(seat => seat.agents)).toEqual([1, 2]);
  expect(rows.map(row => [row.seat, row.to])).toEqual([["placement:owner", "placement:a"], ["placement:owner", "placement:b"]]);
  expect([...marks.keys()]).toEqual(["placement:a"]);
  for (const later of [1, -1] as const) {
    const y = (at: number) => later === 1 ? at : 200 - at;
    const positions = new Map<string, RowPosition>(rows.map((row, index) => {
      const middle = y(40 + index * 60);
      return [row.key, { y: middle, top: middle - 19, bottom: middle + 19 }];
    }));
    const graph = layoutTurnFlow(rows, positions, value.seats.map(seat => seat.key), value.working, marks, later, flowSizes.wide, { at: Date.parse(at(4)), y: y(170) }, 200);
    expect(graph.get("placement:owner")?.bars).toEqual([{ from: y(21), to: y(170), cap: false, pinches: [] }]);
    expect(graph.get("placement:a")?.bars[0]).toMatchObject({ from: capAt(y(40), later, 9), to: y(170), cap: true });
    expect(graph.get("placement:b")?.bars[0]).toMatchObject({ from: y(100), to: y(170), cap: false });
  }
});

test("compactions keep their order, clear an expanded panel and group when space runs short", () => {
  const events = [1, 2, 3, 4].map(i => ({ id: String(i), run: "R1", at: at(i), change: {
    change: "compacted" as const, beforeTokens: null, afterTokens: null, windowTokens: null,
  } }));
  for (const later of [1, -1] as const) {
    const y = (at: number) => later === 1 ? at : 100 - at;
    const blocks = later === 1 ? [[12, 35], [49, 88]] as const : [[65, 88], [12, 51]] as const;
    const marks = placePinches(events, y(0), y(100), later, blocks, () => y(42));
    expect(marks.map(mark => mark.y)).toEqual([y(36), y(48)]);
    expect(marks.map(mark => mark.events.map(event => event.id))).toEqual([["1"], ["2", "3", "4"]]);
  }
});

test("wait dots sit whole on one grid in either direction, and a wait between grid points draws none", () => {
  expect(waitDots([[7, 26], [40, 31], [13, 17]], 6)).toEqual([[12, 24], [36, 36]]);
});

test("a compaction leaves extra space for the live dot in either order", () => {
  const jobStart = job("a", 1, "owner", { runs: ["R1"] });
  const subject = work([jobStart], [seat("owner", "owner"), seat("m", "member")]);
  const [request] = rowsFor(subject);
  expect(request?.kind).toBe("request");
  const marks = new Map([["m", [{
    id: "compaction", run: "R1", at: at(3), change: {
      change: "compacted" as const, beforeTokens: null, afterTokens: null, windowTokens: null,
    },
  }]]]);
  for (const later of [1, -1] as const) {
    const y = (value: number) => later === 1 ? value : 200 - value;
    const positions = new Map([[request!.key, { y: y(40), top: y(40) - 18, bottom: y(40) + 18 }]]);
    const now = { at: Date.parse(at(3)), y: y(180) };
    const working = [{ seat: "m", run: "R1", from: at(1), to: null }];
    const lane = layoutTurnFlow([request!], positions, ["m"], working, marks, later, flowSizes.wide, now, 200).get("m");
    expect(lane?.bars[0]).toMatchObject({ to: now.y, pinches: [{ y: y(164) }] });
  }
});

test("a filtered live run keeps its compaction when its start projects close to now", () => {
  const subject = work([job("earlier request", 1, "o")], [seat("o", "owner"), seat("m", "member")]);
  const rows = rowsFor(subject);
  const working = workingAmong([{ seat: "o", run: "R1", from: at(4), to: null }], rows);
  const marks = new Map([["o", [{
    id: "compaction", run: "R1", at: at(5), change: {
      change: "compacted" as const, beforeTokens: null, afterTokens: null, windowTokens: null,
    },
  }]]]);
  for (const later of [1, -1] as const) {
    const y = (value: number) => later === 1 ? value : 200 - value;
    const positions = new Map([[rows[0]!.key, { top: Math.min(y(35), y(65)), y: y(50), bottom: Math.max(y(35), y(65)) }]]);
    const now = { at: Date.parse(at(6)), y: y(100) };
    const lane = layoutTurnFlow(rows, positions, ["o"], working, marks, later, flowSizes.dense, now, 200).get("o");
    expect(lane?.bars[0]).toMatchObject({ from: y(72), to: now.y, pinches: [{ y: y(84), events: marks.get("o") }] });
  }
});

test("a placement shows its latest instruction and a resumed child still works on its request", () => {
  const earlier = job("Outline the changes", 1, "o", { placement: "member", runs: ["R1"] });
  const latest = job("Check the revised screen", 3, "o", { placement: "member", runs: ["R2"] });
  const child = job("Check the keyboard", 4, "o", { seat: "c", runs: ["R3"] });
  const source = work([earlier, child, latest], [seat("o", "owner"), seat("m", "member"), seat("c", "child")]);
  source.working = [
    { seat: "m", placement: "member", run: "R1", request: earlier.id, from: at(1), to: at(2) },
    { seat: "m", placement: "member", run: "R2", request: latest.id, from: at(3), to: null },
    { seat: "c", run: "R3", request: child.id, from: at(4), to: at(5) },
    { seat: "c", run: "R4", request: child.id, from: at(7), to: null },
  ];
  const value = flowParticipants(source);
  for (const projection of [value, flowParticipants({ ...source, jobs: [...source.jobs].reverse() })]) {
    expect(projection.seats.find(seat => seat.key === "placement:member")?.aim).toBe(latest.id);
  }
  expect(rowsFor(value).flatMap(row => row.kind === "request" ? [[row.request.words, row.workingSince]] : [])).toEqual([
    [earlier.id, undefined], [latest.id, at(3)], [child.id, at(7)],
  ]);
});

test("filtered exchanges keep their sender's compaction, omit hidden work and keep a finished bar clear of now in either order", () => {
  const jobs = [job("first", 2, "o", { runs: ["R3"] }), job("second", 2, "o"), job("third", 6, "o")];
  for (const job of jobs) job.requests[0]!.askerRun = "R1";
  const source = work(jobs, [seat("o", "owner"), seat("m", "child")]);
  source.working = [
    { seat: "o", run: "R1", from: at(1), to: at(8) },
    { seat: "o", run: "R2", from: at(9), to: at(10) },
    { seat: "m", run: "R3", from: at(2), to: at(20) },
    { seat: "o", run: "R4", from: at(16), to: null },
  ];
  const rows = rowsFor(source);
  const visible = workingAmong(source.working, rows);
  expect(visible.map(span => span.run)).toEqual(["R1", "R3", "R4"]);
  const marks = new Map([["o", [{
    id: "compaction", run: "R1", at: at(3), change: {
      change: "compacted" as const, beforeTokens: null, afterTokens: null, windowTokens: null,
    },
  }]]]);
  for (const later of [1, -1] as const) {
    const y = (value: number) => later === 1 ? value : 220 - value;
    const positions = new Map(rows.map((row, index) => {
      const middle = y(35 + index * 38);
      return [row.key, { y: middle, top: middle - 10, bottom: middle + 10 }];
    }));
    const now = { at: Date.parse(at(20)), y: y(205) };
    const graph = layoutTurnFlow(rows, positions, ["o", "m"], visible, marks, later, flowSizes.wide, now, 220);
    const owner = graph.get("o")!, child = graph.get("m")!;
    expect(owner.bars).toHaveLength(2);
    expect(owner.bars[0]?.pinches.flatMap(mark => mark.events.map(event => event.id))).toEqual(["compaction"]);
    expect(owner.bars.at(-1)?.to).toBe(now.y);
    expect(child.live).toBe(false);
    expect((now.y - child.bars[0]!.to) * later).toBeGreaterThanOrEqual(8);
  }
});

test("an explicit staged slice lays out only its visible spans and does not invent edge waits when a row is unmeasured", () => {
  const earlier = job("earlier", 1, "o", { runs: ["R1"], report: { at: at(2), run: "R1" as never, words: "done 1", more: false, failure: null } });
  const laterJob = job("later", 5, "o", { runs: ["R2"], report: { at: at(6), run: "R2" as never, words: "done 2", more: false, failure: null } });
  const source = work([earlier, laterJob], [seat("o", "owner"), seat("m", "member")]);
  source.working = [
    { seat: "m", run: "R1", from: at(1), to: at(2) },
    { seat: "m", run: "R2", from: at(5), to: at(6) },
    { seat: "m", run: "R3", from: at(7), to: null },
  ];
  const allRows = rowsFor(source);
  const shownRows = allRows.slice(2); // only laterJob's request + report
  const shownSpans = workingAmong(source.working, shownRows);
  expect(shownSpans.map(span => span.run)).toEqual(["R2", "R3"]);

  // Even if one row in shownRows has not been measured yet, layout stays bounded to measured rows without edge waits.
  const measuredOnly = shownRows.slice(0, 1);
  const positions = new Map<string, RowPosition>(measuredOnly.map(row => [row.key, { top: 40, y: 50, bottom: 60 }]));
  const graph = layoutTurnFlow(shownRows, positions, ["o", "m"], shownSpans, new Map(), -1, flowSizes.wide, { at: Date.parse(at(8)), y: 15 }, 200);
  const member = graph.get("m")!;
  expect(member.live).toBe(true);
  expect(member.bars).toHaveLength(2);
  expect(member.waits).toEqual([]);
});

test("the flow projection owns aggregate-to-lane mapping, filter matching, and member numbering", () => {
  const owner = seat("o", "owner");
  const source = work([job("a", 1, "o", { placement: "a", seat: "m" }), job("b", 2, "o", { placement: "b", seat: "n" })], [owner, seat("m", "member"), seat("n", "member")]);
  const projection = flowProjection(source);
  expect([...projection.expanded]).toEqual([["m", ["placement:a"]], ["n", ["placement:b"]]]);
  expect(flowLanes(projection, "m")).toEqual(["placement:a"]);
  expect(flowLanes(projection, "o")).toEqual(["o"]);
  expect(flowRowTarget(projection, "m")).toBe("placement:a");
  expect(flowRowNumber(projection, "m")).toBe(1);
  expect(flowRowNumber(projection, "n")).toBe(2);
  expect(flowSeatMatches(projection, "placement:a", "placement:a")).toBe(true);
  expect(flowSeatMatches(projection, "placement:a", "placement:b")).toBe(false);
  expect(flowTouches(projection, "placement:a", { seat: "o", to: "placement:a" })).toBe(true);
  expect(flowTouches(projection, "placement:a", { seat: "o", to: "placement:b" })).toBe(false);
  expect(flowRowSelected(projection, "placement:a", "m")).toBe(true);
  expect(flowRowSelected(projection, "placement:a", "n")).toBe(false);

  const grouped = flowProjection(work([job("a", 1, "o", { placement: "a", seat: "m" }), job("b", 2, "o", { placement: "b", seat: "m" })],
    [owner, seat("m", "member", { agents: 2 })]));
  expect(flowLanes(grouped, "m")).toEqual(["placement:a", "placement:b"]);
  expect(flowRowTarget(grouped, "m")).toBe("m");
  expect(flowRowNumber(grouped, "m")).toBeUndefined();
  expect(flowSeatMatches(grouped, "m", "placement:b")).toBe(true);
  expect(flowSeatMatches(grouped, "placement:a", "placement:b")).toBe(false);
  expect(flowRowSelected(grouped, "placement:b", "m")).toBe(true);
  expect(grouped.memberNumbers).toEqual(new Map([["placement:a", 1], ["placement:b", 2]]));

  // Members absent from the timeline do not inflate numbering, and finished-only spans do not create a timeline.
  const lone = flowProjection(work([job("a", 1, "o", { placement: "a", seat: "m" })], [owner, seat("m", "member"), seat("n", "member")]));
  expect(lone.memberNumbers.size).toBe(0);
  expect(flowRowNumber(lone, "m")).toBeUndefined();
  const quietSpan = flowProjection({ ...work([], [owner, seat("m", "member")]), working: [{ seat: "m", run: "R1", from: at(1), to: at(2) }] });
  expect(quietSpan.hasTimeline).toBe(false);
});
