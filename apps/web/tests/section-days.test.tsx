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

test("today's and yesterday's rows stand apart from the days before, which are told apart up to a week", () => {
  const days = sectionDays("review", [now + 60_000, on(30, 0), on(29, 23), on(29, 0), on(28, 23), on(27), on(23), on(1)], (each) => each, now)!;
  const told = (each: typeof days.recent) => each.map(({ key, age, rows }) => [key, age, rows.length]);
  // A time a little ahead of this device's clock is today's.
  expect(told(days.recent)).toEqual([["2026-11-30", 0, 2], ["2026-11-29", 1, 2]]);
  expect(told(days.earlier)).toEqual([["2026-11-28", 2, 1], ["2026-11-27", 3, 1], ["old", 7, 2]]);
  expect(sectionDays("review", [on(1)], (each) => each, now)).toMatchObject({ recent: [], earlier: [{ key: "old" }] });
  expect(sectionDays("todo", [on(1)], (each) => each, now)).toBeNull();
});

test("the earlier rows and a section are opened by one rule, and only a choice other than the start is kept", () => {
  const earlier = earlierFoldOf("review");
  const stored = storedWith(storedWith({}, earlier, true), foldOf("review"), false);
  expect(stored).toEqual({ "review/earlier": true, review: false });
  expect(storedWith(stored, earlier, false)).toEqual({ review: false });
  foldsOpen.set({ ...stored });
  expect(foldsOpen.get()).toEqual(stored);
});

test("what came before yesterday is one fold, kept open on this device; a task opened in the detail opens it", () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  advanceNow();
  useViewStore.setState(useViewStore.getInitialState());
  const at = { T1: on(30, 9), T2: on(29), T3: on(26), T4: on(2) };
  const data = screenData(tree({ tasks: Object.entries(at).map(([id, time]) => taskFixture({ id, state: "waiting", userRequested: true,
    ball: userBall("review", `L${id}`, new Date(time).toISOString()) })),
    home: homeFixture(Object.keys(at).map((taskId) => ({ taskId, section: "review" as const }))) }));
  const draw = () => { cleanup(); render(<TestWorkspace data={data}><TimeTree /></TestWorkspace>); };
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-row-section="review"]')].map((row) => row.dataset.row);
  const lines = () => [...document.querySelectorAll<HTMLElement>("[data-earlier-line], [data-day-line]")].map((line) => line.textContent);
  const fold = () => document.querySelector<HTMLButtonElement>('[data-list-earlier="review"]')!;
  draw();
  expect(rows()).toEqual(["T1", "T2"]);
  expect(lines()).toEqual(["YesterdaySun 11/29", "2+ days ago2"]);
  fireEvent.click(fold());
  expect(rows()).toEqual(["T1", "T2", "T3", "T4"]);
  expect(lines()).toEqual(["YesterdaySun 11/29", "2+ days ago2", "4 days agoThu 11/26", "7+ days ago"]);
  draw();
  expect(rows()).toEqual(["T1", "T2", "T3", "T4"]);
  fireEvent.click(fold());
  expect(rows()).toEqual(["T1", "T2"]);
  useViewStore.getState().openTask("T4", { reader: true, pane: "task" });
  draw();
  expect(rows()).toEqual(["T1", "T2", "T3", "T4"]);
});
