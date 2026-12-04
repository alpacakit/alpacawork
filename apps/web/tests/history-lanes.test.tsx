import { afterEach, expect, test } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { LANE, LaneTrack, headPath, threadLanes, type LaneAct, type LaneInk } from "../src/features/reader/lanes";

afterEach(cleanup);

const numbers = (path: string) => path.match(/-?\d+(\.\d+)?/g)!.map(Number);

test("the head points across at the receiver's lane, its tip on the arrow's line and its base as wide as LANE.head", () => {
  const half = LANE.head.width / 2;
  expect(numbers(headPath({ x: 5, y: 10 }, "right"))).toEqual([5, 10, 5 - LANE.head.length, 10 - half, 10 + half]);
  expect(numbers(headPath({ x: 5, y: 10 }, "left"))).toEqual([5, 10, 5 + LANE.head.length, 10 - half, 10 + half]);
});

const act = (lane: number | null, ink: LaneInk, rest: Partial<LaneAct<LaneInk>> = {}): LaneAct<LaneInk> => ({ lane, ink, ...rest });
/** Whose each lane is: you, the Coordinator, then the Task. */
const seats = (lane: number): LaneInk => (["you", "coordinator", "task"] as const)[lane] ?? "task";

test("what was handed over crosses to the receiver's lane in the sender's colour and runs on in the receiver's to the row that took it up", () => {
  // You ask the Coordinator (0 -> 1), it answers you, then passes the request to the Task (1 -> 2), which works.
  const rows = threadLanes([
    act(0, "you", { to: 1, taken: 1 }),
    act(1, "coordinator", { to: 0 }),
    act(1, "coordinator", { to: 2, taken: 4 }),
    act(null, "task"),
    act(2, "task"),
  ], seats);
  // Taken up: the receiver's line runs on to the row that took it up, in the receiver's colour; the arrow is the sender's.
  expect(rows[0]!.out).toEqual({ kind: "hand", from: 0, to: 1, ink: "you", line: "coordinator", end: "line", carries: true });
  expect(rows[1]!.into).toEqual([{ lane: 1, ink: "coordinator" }]);
  // Handed over with nobody to take it up after: its head, and no line past it.
  expect(rows[1]!.out).toEqual({ kind: "hand", from: 1, to: 0, ink: "coordinator", line: "you", end: "head", carries: false });
  expect(rows[2]!.out).toMatchObject({ kind: "hand", from: 1, to: 2, ink: "coordinator", end: "line", carries: true });
  // What has no dot only lets the line pass.
  expect(rows[3]).toMatchObject({ dot: null, through: [{ lane: 2, ink: "task" }], into: [], out: null });
  expect(rows[4]!.into).toEqual([{ lane: 2, ink: "task" }]);
  // Work asked for again after a send-back runs in its own colour on the receiver's lane.
  const again = threadLanes([act(2, "redo", { to: 1, taken: 1, line: "redo" }), act(1, "coordinator")], seats);
  expect(again[1]!.into).toEqual([{ lane: 1, ink: "redo" }]);
});

test("a party that goes on holding the work stays on its lane to its next act", () => {
  const rows = threadLanes([act(2, "task", { taken: 2 }), act(1, "coordinator", { to: 0 }), act(2, "task")], seats);
  expect(rows[0]!.out).toEqual({ kind: "stay", lane: 2, ink: "task" });
  expect(rows[1]!.through).toEqual([{ lane: 2, ink: "task" }]);
  expect(rows[2]!.into).toEqual([{ lane: 2, ink: "task" }]);
});

test("a hand-over nobody took up ends in a ring", () => {
  const [row] = threadLanes([act(2, "task", { to: 0, open: true })], seats);
  expect(row!.out).toEqual({ kind: "hand", from: 2, to: 0, ink: "task", line: "you", end: "ring", carries: false });
});

test("a hand-over into a lane that already carries a line joins it", () => {
  // The Task is at work (2 stays to 3) when more is asked of it (1 -> 2, taken up by the same act).
  const rows = threadLanes([act(2, "task", { taken: 3 }), act(1, "coordinator", { to: 2, taken: 3 }), act(0, "you"), act(2, "task")], seats);
  expect(rows[1]!.through).toEqual([{ lane: 2, ink: "task" }]);
  expect(rows[1]!.out).toMatchObject({ kind: "hand", to: 2, end: "line", carries: false });
  expect(rows[2]!.through).toEqual([{ lane: 2, ink: "task" }]);
  expect(rows[3]!.into).toEqual([{ lane: 2, ink: "task" }]);
});

test("a taker that is not later in the list is no taker", () => {
  const rows = threadLanes([act(0, "you", { to: 1, taken: 0 }), act(1, "coordinator", { taken: 9 })], seats);
  expect(rows[0]!.out).toMatchObject({ end: "head", carries: false });
  expect(rows[1]!.out).toBeNull();
});

test("a band lies behind a lane from the request's dot to the report's dot", () => {
  const rows = threadLanes([act(0, "task", { to: 1, taken: 2 }), act(0, "task"), act(1, "task", { to: 0 })], seats, [{ lane: 1, from: 0, to: 2, tone: "var(--done)" }]);
  expect(rows.map(row => row.bands.map(band => band.part))).toEqual([["out"], ["all"], ["into"]]);
});

test("a row draws its own lines in its own box: every lane's faint line, what passes, what arrives, its arrow across and its dot", () => {
  const rows = threadLanes([act(0, "you", { to: 2, taken: 2 }), act(1, "coordinator", { to: 0, open: true }), act(2, "task", { to: 1 })], seats);
  const drawn = (at: number, flow: "up" | "down" = "up") => render(<div><LaneTrack row={rows[at]!} count={3} flow={flow} dotInk="you" /></div>).container;
  const first = drawn(0);
  const guide = first.querySelector<HTMLElement>("[data-lane-guide]")!;
  expect(guide.style.width).toBe("calc(var(--lane-pitch) * 2 + 1px)");
  expect(guide.style.backgroundSize).toBe("var(--lane-pitch) 100%");
  // Across, level with the dot, from the sender's lane to the head that touches the receiver's line.
  const across = first.querySelector<HTMLElement>("[data-lane-across]")!;
  expect(across.style.left).toBe("calc(var(--lane-inset, 0px) + var(--lane-pitch) * 0 + 0px)");
  expect(across.style.width).toBe(`calc(var(--lane-pitch) * 2 - ${LANE.head.length + LANE.line / 2}px)`);
  expect(across.style.top).toBe(`calc(var(--lane-dot) - ${LANE.line / 2}px)`);
  expect(first.querySelector("[data-lane-head] path")!.getAttribute("d")).toBe(headPath({ x: 0, y: 0 }, "right"));
  // Taken up later: the receiver's line runs on from the arrow, toward the row's later edge.
  expect(first.querySelector<HTMLElement>('[data-lane-line="carry"]')!.style.height).toBe("var(--lane-dot)");
  expect(drawn(0, "down").querySelector<HTMLElement>('[data-lane-line="carry"]')!.style.top).toBe("var(--lane-dot)");
  expect(first.querySelectorAll("[data-lane-dot]")).toHaveLength(1);
  // Still open: dashed, ending in a ring on the receiver's lane, with no head.
  const second = drawn(1);
  expect(second.querySelectorAll('[data-lane-line="through"]')).toHaveLength(1);
  expect(second.querySelectorAll("[data-lane-ring]")).toHaveLength(1);
  expect(second.querySelectorAll("[data-lane-head]")).toHaveLength(0);
  expect(second.querySelector<HTMLElement>("[data-lane-across]")!.style.background).toContain("repeating-linear-gradient");
  // The row that took it up: the line into its dot, and no head of its own on that line.
  const third = drawn(2);
  expect(third.querySelectorAll('[data-lane-line="into"]')).toHaveLength(1);
  // What it hands on, nobody took up: the arrow to the left, and no line on past it.
  expect(third.querySelector("[data-lane-head] path")!.getAttribute("d")).toBe(headPath({ x: 0, y: 0 }, "left"));
  expect(third.querySelectorAll('[data-lane-line="carry"]')).toHaveLength(0);
});
