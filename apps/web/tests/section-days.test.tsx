import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { queryClient } from "../src/data/query-client";
import { dayFoldOf, foldOf, foldsOpen, sectionDays, storedWith } from "../src/features/tree/section-fold";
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
  const days = sectionDays("review", [now + 60_000, on(30, 0), on(29, 23), on(29, 0), on(28, 23), on(27), on(23), on(1)], (each) => each, now)!;
  // A time a little ahead of this device's clock is today's.
  expect(days.map(({ name, count, at, days }) => [name, count, at, days.map(({ key, age }) => [key, age])])).toEqual([
    ["today", 2, on(30, 0), [["2026-11-30", 0]]], ["yesterday", 2, on(29, 0), [["2026-11-29", 1]]],
    ["earlier", 4, null, [["2026-11-28", 2], ["2026-11-27", 3], ["old", 7]]]]);
  // Today and yesterday stand though they hold none; what came before does not.
  expect(sectionDays("review", [on(1)], (each) => each, now)!.map(({ name, count }) => [name, count])).toEqual([["today", 0], ["yesterday", 0], ["earlier", 1]]);
  expect(sectionDays("review", [on(30)], (each) => each, now)!.map(({ name }) => name)).toEqual(["today", "yesterday"]);
  expect(sectionDays("review", [], (each: number) => each, now)).toEqual([]);
  expect(sectionDays("todo", [on(1)], (each) => each, now)).toBeNull();
});

test("a day fold and a section are opened by one rule, and only a choice other than the start is kept", () => {
  const earlier = dayFoldOf("review", "earlier"), yesterday = dayFoldOf("review", "yesterday");
  const stored = storedWith(storedWith(storedWith({}, earlier, true), yesterday, false), foldOf("review"), false);
  expect(stored).toEqual({ "review/earlier": true, "review/yesterday": false, review: false });
  expect(storedWith(storedWith(stored, earlier, false), yesterday, true)).toEqual({ review: false });
  foldsOpen.set({ ...stored });
  expect(foldsOpen.get()).toEqual(stored);
});

test("yesterday starts open and what came before starts folded, each kept on this device; a task opened in the detail opens its fold", () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  advanceNow();
  useViewStore.setState(useViewStore.getInitialState());
  const at = { T1: on(30, 9), T2: on(29), T3: on(26), T4: on(2) };
  const data = screenData(tree({ tasks: Object.entries(at).map(([id, time]) => taskFixture({ id, state: "waiting", userRequested: true,
    ball: userBall("review", `L${id}`, new Date(time).toISOString()) })),
    home: homeFixture(Object.keys(at).map((taskId) => ({ taskId, section: "review" as const }))) }));
  const draw = () => { cleanup(); render(<TestWorkspace data={data}><TimeTree /></TestWorkspace>); };
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-row-section="review"]')].map((row) => row.dataset.row);
  const lines = () => [...document.querySelectorAll<HTMLElement>("[data-fold-line], [data-day-line]")].map((line) => line.textContent);
  const fold = (name: string) => document.querySelector<HTMLButtonElement>(`[data-list-fold="review/${name}"]`)!;
  draw();
  expect(rows()).toEqual(["T1", "T2"]);
  expect(lines()).toEqual(["TodayMon 11/301", "YesterdaySun 11/291", "Earlier2"]);
  fireEvent.click(fold("earlier"));
  fireEvent.click(fold("yesterday"));
  expect(rows()).toEqual(["T1", "T3", "T4"]);
  expect(lines()).toEqual(["TodayMon 11/301", "YesterdaySun 11/291", "Earlier2", "4 days agoThu 11/26", "7+ days ago"]);
  draw();
  expect(rows()).toEqual(["T1", "T3", "T4"]);
  fireEvent.click(fold("earlier"));
  expect(rows()).toEqual(["T1"]);
  useViewStore.getState().openTask("T2", { reader: true, pane: "task" });
  draw();
  expect(rows()).toEqual(["T1", "T2"]);
  useViewStore.getState().openTask("T4", { reader: true, pane: "task" });
  draw();
  expect(rows()).toEqual(["T1", "T3", "T4"]);
});

test("a day with nothing waiting, and nothing waiting at all, is said in one line", () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  advanceNow();
  useViewStore.setState(useViewStore.getInitialState());
  const old = taskFixture({ id: "T1", state: "waiting", userRequested: true, ball: userBall("review", "L1", new Date(on(2)).toISOString()) });
  const lines = () => [...document.querySelectorAll<HTMLElement>("[data-fold-line], [data-none-line]")].map((line) => line.textContent);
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

test("opening and closing a day leaves the time beside the rows as it is: its axis has the rows of an open section's days", () => {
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
  fireEvent.click(document.querySelector('[data-list-fold="review/today"]')!);
  expect(axes()).toEqual([["T1", "T2", "T3"]]);
});
