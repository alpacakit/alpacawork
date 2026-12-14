import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { ReportFeed } from "../src/features/reader/ReportFeed";
import { queryClient } from "../src/data/query-client";
import { indexKey, resources } from "../src/data/resources";
import * as historyRows from "../src/domain/history-rows";
import * as historyTurns from "../src/domain/history-turns";
import { eventKey } from "../src/domain/history";
import { useViewStore } from "../src/state/view-store";
import { dto, historyFixture, indexOf, screenData, TestWorkspace, tree } from "./fixtures";

// A deferred render that never ends, as under a stream of live updates that each begin it again: a value deferred from
// an initial one stays at that initial one.
vi.mock("react", async (actual) => {
  const react = await actual<typeof import("react")>();
  return { ...react, useDeferredValue: <T,>(value: T, initial?: T) => (initial === undefined ? value : initial) };
});

beforeAll(() => startI18n());
afterEach(() => { cleanup(); queryClient.clear(); useViewStore.setState({ event: null, image: null }); vi.useRealTimers(); vi.restoreAllMocks(); });

test("opening a held History shows its content without a loading placeholder even when deferred rendering is busy", () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events: [], nextBefore: null, live: null }], pageParams: [null] } as never);
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector("[data-report-feed][data-history-exhausted]")).not.toBeNull();
  expect(document.querySelector('[data-skeleton="reports"]')).toBeNull();
});

test("a long single turn shows its newest records before drawing the rest", async () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  const events = historyFixture(Array.from({ length: 50 }, (_, index) => ({
    id: `L${index}`,
    kind: "comment",
    at: new Date(Date.UTC(2026, 8, 24, 10, 0, 50 - index)).toISOString(),
    title: `Record ${index}`,
    turn: { key: "long-turn", part: "notice" },
  })));
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);

  const row = (id: string) => document.querySelector(`[data-report-key="log:T1:${id}"]`);
  // Advance in small increments so the first draw and the frame that yields to it stay separate.
  for (let elapsed = 0; !row("L0") && elapsed < 1000; elapsed += 5) {
    await act(() => vi.advanceTimersByTimeAsync(5));
  }
  expect(row("L0")).not.toBeNull();
  expect(row("L49")).toBeNull();
  for (let step = 0; step < 4; step++) await act(() => vi.advanceTimersByTimeAsync(25));
  expect(row("L49")).not.toBeNull();
});

test("a long History mounts remaining rows in chunks without re-rendering mounted rows across chunks or unrelated refetches", async () => {
  vi.useFakeTimers();
  const renders = new Map<string, number>();
  const actualClosedSaysAll = historyRows.closedSaysAll;
  vi.spyOn(historyRows, "closedSaysAll").mockImplementation((row, ...rest) => {
    renders.set(row.key, (renders.get(row.key) ?? 0) + 1);
    return actualClosedSaysAll(row, ...rest);
  });

  const value = tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2" })] });
  const data = screenData(value);
  const events = historyFixture(Array.from({ length: 60 }, (_, index) => ({
    id: `L${index}`,
    kind: "comment",
    at: new Date(Date.UTC(2026, 8, 24, 10, 0, 60 - index)).toISOString(),
    title: `Record ${index}`,
    summary: `Detailed body for record ${index}`,
    turn: { key: `turn-${Math.floor(index / 10)}`, part: "notice" },
  })));
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  const onFollow = () => {};
  const workspaceData = { ...data, seed: () => {} };
  const view = render(<TestWorkspace data={workspaceData}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={onFollow} /></TestWorkspace>);
  const row = (index: number) => document.querySelector(`[data-report-key="log:T1:L${index}"]`);
  const mountedCount = () => document.querySelectorAll("li[data-report-key]").length;

  for (let elapsed = 0; !row(0) && elapsed < 1000; elapsed += 5) {
    await act(() => vi.advanceTimersByTimeAsync(5));
  }
  expect(mountedCount()).toBe(18);
  expect(row(17)).not.toBeNull();
  expect(row(18)).toBeNull();
  expect(row(59)).toBeNull();

  // First chunk after initial paint advances by one chunk instead of mounting all remaining rows in a single commit.
  await act(() => vi.advanceTimersByTimeAsync(20));
  expect(mountedCount()).toBe(34);
  expect(row(33)).not.toBeNull();
  expect(row(34)).toBeNull();
  expect(row(59)).toBeNull();

  // Remaining chunks finish mounting all 60 rows across subsequent frames.
  for (let step = 0; step < 4; step++) await act(() => vi.advanceTimersByTimeAsync(25));
  expect(mountedCount()).toBe(60);
  expect(row(59)).not.toBeNull();

  // Every row mounted exactly once across all staging commits.
  for (let i = 0; i < 60; i++) {
    expect(renders.get(`log:T1:L${i}`)).toBe(1);
  }

  // Task refetch with fresh array references for unchanged files/questions and unrelated metadata must not re-render rows.
  const refetchedTask = { ...data.tasks[0]!, hash: "next-hash", files: [], questions: [] };
  view.rerender(<TestWorkspace data={workspaceData}><ReportFeed task={refetchedTask} people={data.people} onFollow={onFollow} /></TestWorkspace>);
  for (let i = 0; i < 60; i++) {
    expect(renders.get(`log:T1:L${i}`)).toBe(1);
  }

  // Opening one row re-renders only that row, leaving the other 59 untouched.
  const button = row(0)!.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  fireEvent.click(button);
  expect(renders.get("log:T1:L0")).toBe(2);
  for (let i = 1; i < 60; i++) {
    expect(renders.get(`log:T1:L${i}`)).toBe(1);
  }
});

test("opening a long History with a target event mounts all rows immediately without staging", () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  const events = historyFixture(Array.from({ length: 60 }, (_, index) => ({
    id: `L${index}`,
    kind: "comment",
    at: new Date(Date.UTC(2026, 8, 24, 10, 0, 60 - index)).toISOString(),
    title: `Record ${index}`,
    turn: { key: "long-turn", part: "notice" },
  })));
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
  useViewStore.setState({ event: "log:T1:L59" });

  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  expect(document.querySelector('[data-report-key="log:T1:L59"]')).not.toBeNull();
  expect(document.querySelectorAll("li[data-report-key]").length).toBe(60);
});

test("opening an already-mounted row (including a question interleaved with notices in the same turn) during staged mounting does not flush all remaining rows", async () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  // Mix a visible question (Q1, newest) with 59 notices in the same turn so `turnRail` interleaves asks and above by time.
  const events = historyFixture([
    {
      id: "Q1",
      kind: "question",
      at: new Date(Date.UTC(2026, 8, 24, 10, 1, 5)).toISOString(),
      title: "Proceed with staging?",
      summary: "Extra question details",
      askedTo: "user",
      turn: { key: "mixed-turn", part: "ask" },
    },
    ...Array.from({ length: 59 }, (_, index) => ({
      id: `L${index}`,
      kind: "comment" as const,
      at: new Date(Date.UTC(2026, 8, 24, 10, 0, 59 - index)).toISOString(),
      title: `Record ${index}`,
      summary: `Detailed body for record ${index}`,
      turn: { key: "mixed-turn", part: "notice" as const },
    })),
  ]);
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  const qKey = eventKey(events[0]!);
  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  for (let elapsed = 0; !document.querySelector(`[data-report-key="${qKey}"]`) && elapsed < 1000; elapsed += 5) {
    await act(() => vi.advanceTimersByTimeAsync(5));
  }
  expect(document.querySelectorAll("li[data-report-key]").length).toBe(18);

  // Toggling the already-mounted question writes `event` in view-store when reopened, and must keep staged mounting intact.
  const button = document.querySelector<HTMLButtonElement>(`[data-report-key="${qKey}"] button[aria-expanded]`)!;
  if (button.getAttribute("aria-expanded") === "true") fireEvent.click(button);
  fireEvent.click(button);
  expect(useViewStore.getState().event).toBe(qKey);
  expect(document.querySelectorAll("li[data-report-key]").length).toBe(18);
});

test("opening the 18th visible row in an idle live turn (no working runs) does not flush all remaining staged rows", async () => {
  vi.useFakeTimers();
  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  // Include a question so the idle live turn is selected as `liveTurn` (and therefore `placed`) even with no working runs.
  const events = historyFixture([
    {
      id: "Q0",
      kind: "question" as const,
      at: new Date(Date.UTC(2026, 8, 24, 10, 1, 5)).toISOString(),
      title: "Idle live turn question?",
      summary: "Question body",
      askedTo: "user",
      turn: { key: "idle-live-turn", part: "ask" as const },
    },
    ...Array.from({ length: 59 }, (_, index) => ({
      id: `L${index}`,
      kind: "comment" as const,
      at: new Date(Date.UTC(2026, 8, 24, 10, 0, 59 - index)).toISOString(),
      title: `Record ${index}`,
      summary: `Detailed body for record ${index}`,
      turn: { key: "idle-live-turn", part: "notice" as const },
    })),
  ]);
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, {
    pages: [{
      events,
      nextBefore: null, live: null,
      turns: {
        "idle-live-turn": {
          from: new Date(Date.UTC(2026, 8, 24, 9, 59, 0)).toISOString(),
          to: null,
          seats: 0,
          version: "v1",
          live: true,
          reasons: [],
        },
      },
    }],
    pageParams: [null],
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  for (let elapsed = 0; !document.querySelector('[data-report-key="log:T1:L16"]') && elapsed < 1000; elapsed += 5) {
    await act(() => vi.advanceTimersByTimeAsync(5));
  }
  expect(document.querySelectorAll("li[data-report-key]").length).toBe(18);

  // Opening the 18th (last visible) row in the first staged slice must not flush the remaining 42 rows.
  const button = document.querySelector<HTMLButtonElement>('[data-report-key="log:T1:L16"] button[aria-expanded]')!;
  fireEvent.click(button);
  expect(useViewStore.getState().event).toBe("log:T1:L16");
  expect(document.querySelectorAll("li[data-report-key]").length).toBe(18);
});

test("toggling a History row updates only that row without re-rendering day or turn sections", () => {
  const rowRenders = new Map<string, number>();
  const actualClosedSaysAll = historyRows.closedSaysAll;
  vi.spyOn(historyRows, "closedSaysAll").mockImplementation((row, ...rest) => {
    rowRenders.set(row.key, (rowRenders.get(row.key) ?? 0) + 1);
    return actualClosedSaysAll(row, ...rest);
  });
  let turnSectionRenders = 0;
  const actualTurnEnd = historyTurns.turnEnd;
  vi.spyOn(historyTurns, "turnEnd").mockImplementation(turn => {
    turnSectionRenders++;
    return actualTurnEnd(turn);
  });

  const value = tree({ tasks: [dto()] });
  const data = screenData(value);
  const events = historyFixture([
    { id: "L0", kind: "comment", at: "2026-09-25T10:00:00.000Z", title: "Day 2 turn A", summary: "Body A", turn: { key: "turn-a", part: "notice" } },
    { id: "L1", kind: "comment", at: "2026-09-25T09:00:00.000Z", title: "Day 2 turn B", summary: "Body B", turn: { key: "turn-b", part: "notice" } },
    { id: "L2", kind: "comment", at: "2026-09-24T10:00:00.000Z", title: "Day 1 turn C", summary: "Body C", turn: { key: "turn-c", part: "notice" } },
    { id: "L3", kind: "comment", at: "2026-09-24T09:00:00.000Z", title: "Day 1 turn D", summary: "Body D", turn: { key: "turn-d", part: "notice" } },
  ]);
  queryClient.setQueryData(indexKey, indexOf(value));
  queryClient.setQueryData(resources.history(value.root, "T1").queryKey, { pages: [{ events, nextBefore: null, live: null }], pageParams: [null] });
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));

  render(<TestWorkspace data={{ ...data, seed: () => {} }}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const buttonOf = (id: string) => document.querySelector<HTMLButtonElement>(`[data-report-key="log:T1:${id}"] button[aria-expanded]`)!;
  expect(turnSectionRenders).toBe(4);

  const turnsBefore = turnSectionRenders;
  rowRenders.clear();

  // Open L1, then open L3, then close L1: user-visible state changes while all 4 turn sections and untouched rows skip re-rendering.
  fireEvent.click(buttonOf("L1"));
  expect(buttonOf("L1").getAttribute("aria-expanded")).toBe("true");
  expect(useViewStore.getState().event).toBe("log:T1:L1");

  fireEvent.click(buttonOf("L3"));
  expect(buttonOf("L3").getAttribute("aria-expanded")).toBe("true");
  expect(useViewStore.getState().event).toBe("log:T1:L3");

  fireEvent.click(buttonOf("L1"));
  expect(buttonOf("L1").getAttribute("aria-expanded")).toBe("false");
  expect(buttonOf("L3").getAttribute("aria-expanded")).toBe("true");

  expect(turnSectionRenders - turnsBefore).toBe(0);
  expect(rowRenders.get("log:T1:L0")).toBeUndefined();
  expect(rowRenders.get("log:T1:L1")).toBeGreaterThan(0);
  expect(rowRenders.get("log:T1:L2")).toBeUndefined();
  expect(rowRenders.get("log:T1:L3")).toBeGreaterThan(0);
});
