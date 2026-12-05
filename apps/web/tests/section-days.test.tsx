import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { queryClient } from "../src/data/query-client";
import { earlierFoldOf, foldOf, foldsOpen, sectionDays, storedWith } from "../src/features/tree/section-fold";
import { TimeTree } from "../src/features/tree/TimeTree";
import { useViewStore } from "../src/state/view-store";
import { advanceNow } from "../src/state/clock";
import { TestWorkspace, homeFixture, screenData, taskFixture, tree, userBall } from "./fixtures";

beforeAll(() => startI18n());
// As a new device starts.
beforeEach(() => foldsOpen.remove());
afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); });

const on = (day: number, hour = 12) => new Date(2026, 10, day, hour).getTime();
const now = on(30, 13);

test("rows stand in today, yesterday and before, the days before told apart up to a week", () => {
  const split = sectionDays("review", [now + 60_000, on(30, 0), on(29, 23), on(29, 0), on(28, 23), on(27), on(23), on(1)], (each) => each, now)!;
  // A time a little ahead of this device's clock is today's.
  expect(split.days.map(({ at, age, rows }) => [at, age, rows.length])).toEqual([[on(30, 0), 0, 2], [on(29, 0), 1, 2]]);
  expect([split.earlier!.count, split.earlier!.days.map(({ key, age }) => [key, age])]).toEqual([4, [["2026-11-28", 2], ["2026-11-27", 3], ["old", 7]]]);
  // Today and yesterday stand though they hold none; what came before does not.
  const before = sectionDays("review", [on(1)], (each) => each, now)!;
  expect([before.days.map(({ rows }) => rows.length), before.earlier!.count]).toEqual([[0, 0], 1]);
  expect(sectionDays("review", [on(30)], (each) => each, now)!.earlier).toBeNull();
  expect(sectionDays("review", [], (each: number) => each, now)).toEqual({ days: [], earlier: null });
  expect(sectionDays("todo", [on(1)], (each) => each, now)).toBeNull();
});

test("the days before and a section are opened by one rule, and only a choice other than the start is kept", () => {
  const earlier = earlierFoldOf("review");
  const stored = storedWith(storedWith({}, earlier, true), foldOf("review"), false);
  expect(stored).toEqual({ "review/earlier": true, review: false });
  expect(storedWith(stored, earlier, false)).toEqual({ review: false });
  foldsOpen.set({ ...stored });
  expect(foldsOpen.get()).toEqual(stored);
});

test("today and yesterday always stand open and what came before starts folded, kept on this device; a task opened in the detail opens it", () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  advanceNow();
  useViewStore.setState(useViewStore.getInitialState());
  const at = { T1: on(30, 9), T2: on(29), T3: on(26), T4: on(2) };
  const data = screenData(tree({ tasks: Object.entries(at).map(([id, time]) => taskFixture({ id, state: "waiting", userRequested: true,
    ball: userBall("review", `L${id}`, new Date(time).toISOString()) })),
    home: homeFixture(Object.keys(at).map((taskId) => ({ taskId, section: "review" as const }))) }));
  const draw = () => { cleanup(); render(<TestWorkspace data={data}><TimeTree /></TestWorkspace>); };
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-row-section="review"]')].map((row) => row.dataset.row);
  const lines = () => [...document.querySelectorAll<HTMLElement>("[data-list-day], [data-day-line]")].map((line) => line.textContent);
  const earlier = () => document.querySelector<HTMLButtonElement>('[data-list-fold="review/earlier"]')!;
  draw();
  expect(rows()).toEqual(["T1", "T2"]);
  expect(lines()).toEqual(["TodayMon 11/301", "YesterdaySun 11/291", "Earlier2"]);
  // Only the days before fold.
  expect(document.querySelectorAll("[data-list-fold]")).toHaveLength(1);
  fireEvent.click(earlier());
  expect(rows()).toEqual(["T1", "T2", "T3", "T4"]);
  expect(lines()).toEqual(["TodayMon 11/301", "YesterdaySun 11/291", "Earlier2", "4 days agoThu 11/26", "7+ days ago"]);
  draw();
  expect(rows()).toEqual(["T1", "T2", "T3", "T4"]);
  fireEvent.click(earlier());
  expect(rows()).toEqual(["T1", "T2"]);
  useViewStore.getState().openTask("T4", { reader: true, pane: "task" });
  draw();
  expect(rows()).toEqual(["T1", "T2", "T3", "T4"]);
});

test("a day with nothing waiting, and nothing waiting at all, is said in one line", () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  advanceNow();
  useViewStore.setState(useViewStore.getInitialState());
  const old = taskFixture({ id: "T1", state: "waiting", userRequested: true, ball: userBall("review", "L1", new Date(on(2)).toISOString()) });
  const lines = () => [...document.querySelectorAll<HTMLElement>("[data-list-day], [data-none-line]")].map((line) => line.textContent);
  render(<TestWorkspace data={screenData(tree({ tasks: [old], home: homeFixture([{ taskId: "T1", section: "review" }]) }))}><TimeTree /></TestWorkspace>);
  expect(lines()).toEqual(["TodayMon 11/30No tasks awaiting review", "YesterdaySun 11/29No tasks awaiting review", "Earlier1"]);
  // A day of none has nothing to open.
  expect(document.querySelectorAll("[data-list-fold]")).toHaveLength(1);
  cleanup();
  render(<TestWorkspace data={screenData(tree({ tasks: [taskFixture({ id: "T2", state: "todo" })], home: homeFixture([{ taskId: "T2", section: "todo" }]) }))}><TimeTree /></TestWorkspace>);
  expect(lines()).toEqual(["No tasks awaiting review"]);
  fireEvent.click(document.querySelector('[data-section="review"] button')!);
  expect(lines()).toEqual([]);
});

test("opening and closing the days before leaves the time beside the rows as it is: its axis has the rows of an open section's days", () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  advanceNow();
  useViewStore.setState(useViewStore.getInitialState());
  const at = { T1: on(30, 9), T2: on(29), T3: on(26) };
  const held = taskFixture({ id: "T4", state: "held", hold: true });
  const data = screenData(tree({ tasks: [...Object.entries(at).map(([id, time]) => taskFixture({ id, state: "waiting", userRequested: true,
    ball: userBall("review", `L${id}`, new Date(time).toISOString()) })), held],
    home: homeFixture([...Object.keys(at).map((taskId) => ({ taskId, section: "review" as const })), { taskId: "T4", section: "held" as const }]) }));
  render(<TestWorkspace data={data}><TimeTree /></TestWorkspace>);
  const axes = () => queryClient.getQueryCache().findAll({ queryKey: ["task-timeline"] })
    .filter(({ queryKey }) => queryKey[2] === "axis").map(({ queryKey }) => String(queryKey[3]).split(",").sort());
  // Earlier starts folded, and its row is in the axis all the same; On hold starts closed, and its row is not.
  expect(document.querySelector('[data-section="held"]')).not.toBeNull();
  expect(axes()).toEqual([["T1", "T2", "T3"]]);
  fireEvent.click(document.querySelector('[data-list-fold="review/earlier"]')!);
  expect(axes()).toEqual([["T1", "T2", "T3"]]);
});
