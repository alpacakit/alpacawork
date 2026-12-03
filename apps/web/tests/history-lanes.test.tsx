import { afterEach, expect, test } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { LANE, LaneTrack, REACH, bendPath, headPath, threadLanes, unitBend, untaken, type LaneAct, type LaneInk } from "../src/features/reader/lanes";

afterEach(cleanup);

const numbers = (path: string) => path.match(/-?\d+(\.\d+)?/g)!.map(Number);

const points = (path: string) => { const all = numbers(path); return all.flatMap((value, at) => at % 2 ? [] : [{ x: value, y: all[at + 1]! }]); };

test("a bend runs on along the sender's lane until it is past the dot, then sways over and arrives upright, turning no corner", () => {
  const [start, stem, leave, arrive, end] = points(bendPath({ x: 10, y: 40 }, { x: 34, y: 24 }));
  expect([start, end]).toEqual([{ x: 10, y: 40 }, { x: 34, y: 24 }]);
  // Straight on from the dot, as the line that reached it goes, to beyond the dot's edge: the line is seen to pass the dot.
  expect(stem!.x).toBe(10);
  expect(40 - stem!.y).toBeGreaterThan(LANE.dot / 2);
  // The sway leaves the lane upright (its first handle is on the sender's lane) and arrives upright (its last is on the receiver's).
  expect(leave!.x).toBe(10);
  expect(leave!.y).toBeLessThan(stem!.y);
  expect(arrive!.x).toBe(34);
  expect(arrive!.y).toBeGreaterThan(24);
  // Most of the bend's length is the sway's: it crosses slanting, not level.
  expect(stem!.y - 24).toBeGreaterThan((40 - 24) * 0.7);
});

test("a bend across more lanes has longer handles, and never runs back along the time", () => {
  const bend = (lanes: number) => points(bendPath({ x: 0, y: 0 }, { x: 16 * lanes, y: LANE.bend }, lanes));
  const handles = (lanes: number) => { const [, stem, leave, arrive, end] = bend(lanes); return [leave!.y - stem!.y, end!.y - arrive!.y]; };
  expect(handles(3)[0]).toBeGreaterThan(handles(1)[0]!);
  expect(handles(3)[1]).toBeGreaterThan(handles(1)[1]!);
  for (const lanes of [1, 2, 5, 12]) bend(lanes).forEach((point, at, all) => { if (at) expect(point.y).toBeGreaterThanOrEqual(at === 3 ? all[1]!.y : all[at - 1]!.y); expect(point.y).toBeLessThanOrEqual(LANE.bend); });
});

test("a bend to the left is the mirror of one to the right", () => {
  const right = points(bendPath({ x: 0, y: 12 }, { x: 16, y: 0 })), left = points(bendPath({ x: 16, y: 12 }, { x: 0, y: 0 }));
  expect(left.map(point => ({ x: Math.round((16 - point.x) * 1000) / 1000, y: point.y }))).toEqual(right);
});

test("the unit bend starts at the earlier side of its box and ends at the later one, on the receiver's side", () => {
  const ends = (path: string) => { const all = numbers(path); return [all[0], all[1], all.at(-2), all.at(-1)]; };
  expect(ends(unitBend("up", true))).toEqual([0, 1, 1, 0]);
  expect(ends(unitBend("up", false))).toEqual([1, 1, 0, 0]);
  expect(ends(unitBend("down", true))).toEqual([0, 0, 1, 1]);
  expect(ends(unitBend("down", false))).toEqual([1, 0, 0, 1]);
  for (const path of [unitBend("up", true), unitBend("up", false), unitBend("down", true), unitBend("down", false), unitBend("up", true, 5)])
    for (const value of numbers(path)) { expect(value).toBeGreaterThanOrEqual(0); expect(value).toBeLessThanOrEqual(1); }
});

test("what nobody took up has a straight line of its own between its bend and its head, and room past the head's tip", () => {
  expect(REACH.last.base - REACH.bend).toBeGreaterThanOrEqual(4);
  expect(REACH.last.tip - REACH.last.base).toBe(LANE.head.length);
  expect(REACH.last.room - REACH.last.tip).toBeGreaterThanOrEqual(3);
});

test("the head points the way time runs, its base as wide as LANE.head", () => {
  expect(numbers(headPath({ x: 5, y: 10 }, "up"))).toEqual([5, 10, 5 + LANE.head.width / 2, 10 + LANE.head.length, 5 - LANE.head.width / 2]);
  expect(numbers(headPath({ x: 5, y: 10 }, "down"))).toEqual([5, 10, 5 + LANE.head.width / 2, 10 - LANE.head.length, 5 - LANE.head.width / 2]);
});

test("a head stands where its line is straight, inside its row's own room, clear of the dot and of a mark in its place", () => {
  // A row has 19px over its dot at the least, and as much under it.
  // Nobody took it up: the head stands past that, in the room its row is given for it (REACH.last.room).
  expect(REACH.ring + LANE.ring / 2).toBeLessThanOrEqual(19);
  expect(REACH.bend).toBeLessThanOrEqual(19);
  // Taken up: before the taker's dot, its tip off the widest mark, its base off the row's edge.
  expect(REACH.arrive.tip).toBeGreaterThan(LANE.badge / 2 + 2);
  expect(REACH.arrive.base - REACH.arrive.tip).toBe(LANE.head.length);
  expect(REACH.arrive.base).toBeLessThanOrEqual(19 - 2);
});

const act = (lane: number | null, ink: LaneInk, rest: Partial<LaneAct<LaneInk>> = {}): LaneAct<LaneInk> => ({ lane, ink, ...rest });

test("what was handed over bends into the receiver's lane and runs on to the row that took it up", () => {
  // You ask the Coordinator (0 -> 1), it answers you, then passes the request to the Task (1 -> 2), which works.
  const rows = threadLanes([
    act(0, "you", { to: 1, taken: 1 }),
    act(1, "coordinator", { to: 0 }),
    act(1, "coordinator", { to: 2, taken: 4 }),
    act(null, "task"),
    act(2, "task"),
  ]);
  // Taken up: no head where it bends; the line runs on, and the head stands at the row that took it up, in the line's colour.
  expect(rows[0]!.out).toEqual({ kind: "bend", from: 0, to: 1, ink: "you", end: "line", carries: true });
  expect(rows[0]!.arrives).toBeNull();
  expect(rows[1]!.into).toEqual([{ lane: 1, ink: "you" }]);
  expect(rows[1]!.arrives).toEqual({ lane: 1, ink: "you" });
  // Handed over with nobody to take it up after: its head, and no line past it.
  expect(rows[1]!.out).toEqual({ kind: "bend", from: 1, to: 0, ink: "coordinator", end: "head", carries: false });
  expect(rows[2]!.out).toMatchObject({ kind: "bend", from: 1, to: 2, end: "line", carries: true });
  // What has no dot only lets the line pass.
  expect(rows[3]).toMatchObject({ dot: null, through: [{ lane: 2, ink: "coordinator" }], into: [], arrives: null, out: null });
  expect(rows[4]!.into).toEqual([{ lane: 2, ink: "coordinator" }]);
  expect(rows[4]!.arrives).toEqual({ lane: 2, ink: "coordinator" });
});

test("a party that goes on holding the work stays on its lane to its next act", () => {
  const rows = threadLanes([act(2, "task", { taken: 2 }), act(1, "coordinator", { to: 0 }), act(2, "task")]);
  expect(rows[0]!.out).toEqual({ kind: "stay", lane: 2, ink: "task" });
  expect(rows[1]!.through).toEqual([{ lane: 2, ink: "task" }]);
  expect(rows[2]!.into).toEqual([{ lane: 2, ink: "task" }]);
  // Nothing was handed over: no head.
  expect(rows[2]!.arrives).toBeNull();
});

test("a hand-over nobody took up ends in a ring", () => {
  const [row] = threadLanes([act(2, "task", { to: 0, open: true })]);
  expect(row!.out).toEqual({ kind: "bend", from: 2, to: 0, ink: "task", end: "ring", carries: false });
});

test("a hand-over into a lane that already carries a line joins it", () => {
  // The Task is at work (2 stays to 3) when more is asked of it (1 -> 2, taken up by the same act).
  const rows = threadLanes([act(2, "task", { taken: 3 }), act(1, "coordinator", { to: 2, taken: 3 }), act(0, "you"), act(2, "task")]);
  expect(rows[1]!.through).toEqual([{ lane: 2, ink: "task" }]);
  expect(rows[1]!.out).toMatchObject({ kind: "bend", to: 2, end: "line", carries: false });
  expect(rows[2]!.through).toEqual([{ lane: 2, ink: "task" }]);
  expect(rows[3]!.into).toEqual([{ lane: 2, ink: "task" }]);
  // The head at the taker is on the line that reaches it: the one the lane carried already.
  expect(rows[3]!.arrives).toEqual({ lane: 2, ink: "task" });
});

test("a taker that is not later in the list is no taker", () => {
  const rows = threadLanes([act(0, "you", { to: 1, taken: 0 }), act(1, "coordinator", { taken: 9 })]);
  expect(rows[0]!.out).toMatchObject({ end: "head", carries: false });
  expect(rows[1]!.out).toBeNull();
  expect(rows.map(row => row.arrives)).toEqual([null, null]);
});

test("a band lies behind a lane from the request's bend to the report's dot", () => {
  const rows = threadLanes([act(0, "task", { to: 1, taken: 2 }), act(0, "task"), act(1, "task", { to: 0 })], [{ lane: 1, from: 0, to: 2, tone: "var(--done)" }]);
  expect(rows.map(row => row.bands.map(band => band.part))).toEqual([["out"], ["all"], ["into"]]);
});

test("a row draws its own lines in its own box: every lane's faint line, what passes, what arrives, its bend and its dot", () => {
  const rows = threadLanes([act(0, "you", { to: 2, taken: 2 }), act(1, "coordinator", { to: 0, open: true }), act(2, "task", { to: 1 })]);
  const drawn = (at: number, flow: "up" | "down" = "up") => render(<div><LaneTrack row={rows[at]!} count={3} flow={flow} dotInk="you" /></div>).container;
  const first = drawn(0);
  const guide = first.querySelector<HTMLElement>("[data-lane-guide]")!;
  expect(guide.style.width).toBe("calc(var(--lane-pitch) * 2 + 1px)");
  expect(guide.style.backgroundSize).toBe("var(--lane-pitch) 100%");
  expect(first.querySelector("[data-lane-bend] path")!.getAttribute("d")).toBe(unitBend("up", true, 2));
  expect(first.querySelector("[data-lane-bend] path")!.getAttribute("vector-effect")).toBe("non-scaling-stroke");
  expect(first.querySelector<HTMLElement>("[data-lane-bend]")!.style.width).toBe("calc(var(--lane-pitch) * 2)");
  // Taken up later: the bend and the line on from its end, and no head here.
  expect(first.querySelector<HTMLElement>("[data-lane-bend]")!.style.height).toBe(`${REACH.bend}px`);
  expect(first.querySelectorAll("[data-lane-head]")).toHaveLength(0);
  expect(first.querySelectorAll('[data-lane-line="carry"]')).toHaveLength(1);
  expect(first.querySelectorAll("[data-lane-dot]")).toHaveLength(1);
  const second = drawn(1);
  expect(second.querySelectorAll('[data-lane-line="through"]')).toHaveLength(1);
  expect(second.querySelectorAll("[data-lane-ring]")).toHaveLength(1);
  expect(second.querySelectorAll("[data-lane-head]")).toHaveLength(0);
  expect(second.querySelector("[data-lane-bend] path")!.getAttribute("stroke-dasharray")).toBe("2 3");
  // The row that took it up: the line into its dot, with the head before the dot, on the side the line comes from.
  const third = drawn(2);
  expect(third.querySelectorAll('[data-lane-line="into"]')).toHaveLength(1);
  expect(third.querySelector<HTMLElement>('[data-lane-head="arrives"]')!.style.top).toBe(`calc(var(--lane-dot) + ${REACH.arrive.tip - 0.5}px)`);
  expect(drawn(2, "down").querySelector<HTMLElement>('[data-lane-head="arrives"]')!.style.top).toBe(`calc(var(--lane-dot) - ${REACH.arrive.base + 0.5}px)`);
  // What it hands on, nobody took up: the bend of any hand-over, a straight line on from its end, and the head on that.
  expect(third.querySelector<HTMLElement>("[data-lane-bend]")!.style.height).toBe(`${REACH.bend}px`);
  expect(third.querySelector("[data-lane-bend] path")!.getAttribute("d")).toBe(unitBend("up", false));
  const straight = third.querySelector<HTMLElement>('[data-lane-line="last"]')!;
  expect(straight.style.top).toBe(`calc(var(--lane-dot) - ${REACH.last.base + 1}px)`);
  expect(straight.style.height).toBe(`${REACH.last.base - REACH.bend + 2}px`);
  expect(third.querySelector<HTMLElement>('[data-lane-head="last"]')!.style.top).toBe(`calc(var(--lane-dot) - ${REACH.last.tip + 0.5}px)`);
  expect(drawn(2, "down").querySelector<HTMLElement>('[data-lane-line="last"]')!.style.top).toBe(`calc(var(--lane-dot) + ${REACH.bend - 1}px)`);
  // Only that row is one that has to have the room for it.
  expect(rows.map(untaken)).toEqual([false, false, true]);
  // Oldest on top, the bend falls from the dot.
  expect(drawn(0, "down").querySelector("[data-lane-bend] path")!.getAttribute("d")).toBe(unitBend("down", true, 2));
});
