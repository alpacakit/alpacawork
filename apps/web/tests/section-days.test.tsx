import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { queryClient } from "../src/data/query-client";
import { foldOf, sectionDays, storedWith, type FoldsOpen } from "../src/features/tree/section-fold";
import { TimeTree } from "../src/features/tree/TimeTree";
import { useViewStore } from "../src/state/view-store";
import { advanceNow } from "../src/state/clock";
import { TestWorkspace, homeFixture, screenData, taskFixture, tree, userBall } from "./fixtures";

beforeAll(() => startI18n());
afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); });

const on = (day: number, hour = 12) => new Date(2026, 10, day, hour).getTime();
const now = on(30, 13);
const days = (at: number[], stored: FoldsOpen = {}, opened = new Set<string>()) =>
  sectionDays("review", at, (each) => each, now, { stored, opened })!.map(({ key, age, open, rows }) => [key, age, open, rows.length]);

test("rows stand under their calendar day: today and yesterday open, days before folded, a week and more together", () => {
  expect(days([on(30, 9), on(29, 23), on(29, 0), on(27), on(23), on(1)])).toEqual([
    ["review/2026-11-30", 0, true, 1], ["review/2026-11-29", 1, true, 2], ["review/2026-11-27", 3, false, 1], ["review/old", 7, false, 2]]);
  // The newest day is open whichever it is; a time a little ahead of this device's clock is today's.
  expect(days([on(26), on(24)]).map(([, , open]) => open)).toEqual([true, false]);
  expect(days([now + 60_000]).map(([key, age]) => [key, age])).toEqual([["review/2026-11-30", 0]]);
  expect(sectionDays("todo", [on(1)], (each) => each, now, { stored: {}, opened: new Set() })).toBeNull();
});

test("a day and a section are opened by one rule, and only a choice other than the start is kept", () => {
  const day = { key: "review/2026-11-27", start: false };
  const stored = storedWith(storedWith({}, day, true), foldOf("review"), false);
  expect(stored).toEqual({ "review/2026-11-27": true, review: false });
  expect(days([on(29), on(27)], stored).map(([, , open]) => open)).toEqual([true, true]);
  expect(storedWith(stored, day, false)).toEqual({ review: false });
  expect(days([on(29), on(27)], {}, new Set([day.key])).map(([, , open]) => open)).toEqual([true, true]);
});

test("a folded day opens in its place, its focus kept, and stays open on this device; a task opened in the detail opens its day", () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  advanceNow();
  useViewStore.setState(useViewStore.getInitialState());
  const at = { T1: on(29), T2: on(27), T3: on(26), T4: on(2) };
  const data = screenData(tree({ tasks: Object.entries(at).map(([id, time]) => taskFixture({ id, state: "waiting", userRequested: true,
    ball: userBall("review", `L${id}`, new Date(time).toISOString()) })),
    home: homeFixture(Object.keys(at).map((taskId) => ({ taskId, section: "review" as const }))) }));
  const draw = () => { cleanup(); render(<TestWorkspace data={data}><TimeTree /></TestWorkspace>); };
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-row-section="review"]')].map((row) => row.dataset.row);
  const lines = () => [...document.querySelectorAll<HTMLElement>("[data-day-line]")].map((line) => line.textContent);
  const day = (key: string) => document.querySelector<HTMLButtonElement>(`[data-list-day="review/${key}"]`)!;
  draw();
  expect(rows()).toEqual(["T1"]);
  expect(lines()).toEqual(["YesterdaySun 11/291 task", "3 days ago14 days ago17+ days ago1"]);
  fireEvent.click(day("2026-11-26"));
  expect(rows()).toEqual(["T1", "T3"]);
  expect(lines()).toEqual(["YesterdaySun 11/291 task", "3 days ago1", "4 days agoThu 11/261 task", "7+ days ago1"]);
  expect(document.activeElement).toBe(day("2026-11-26"));
  draw();
  expect(rows()).toEqual(["T1", "T3"]);
  fireEvent.click(day("2026-11-26"));
  useViewStore.getState().openTask("T4", { reader: true, pane: "task" });
  draw();
  expect(rows()).toEqual(["T1", "T4"]);
});
