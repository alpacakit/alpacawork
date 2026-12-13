import { afterEach,beforeAll,beforeEach,expect,test,vi } from "vitest";
import { cleanup,fireEvent,render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { queryClient } from "../src/data/query-client";
import { foldsOpen,sectionDays } from "../src/features/tree/section-fold";
import { HomeTaskList } from "../src/features/inbox/HomeTaskList";
import { useViewStore } from "../src/state/view-store";
import { advanceNow } from "../src/state/clock";
import { TestWorkspace,homeFixture,screenData,taskFixture,tree,userBall } from "./fixtures";

beforeAll(() => startI18n());
// As a new device starts.
beforeEach(() => foldsOpen.remove());
afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); });

const on = (day: number, hour = 12) => new Date(2026, 10, day, hour).getTime();
const now = on(30, 13);

test("rows stand in today, yesterday and before, the days before told apart up to a week", () => {
  const split = sectionDays([now + 60_000, on(30, 0), on(29, 23), on(29, 0), on(28, 23), on(27), on(23), on(1)], (each) => each, now)!;
  // A time a little ahead of this device's clock is today's.
  expect(split.days.map(({ at, age, rows }) => [at, age, rows.length])).toEqual([[on(30, 0), 0, 2], [on(29, 0), 1, 2]]);
  expect([split.earlier!.count, split.earlier!.days.map(({ key, age }) => [key, age])]).toEqual([4, [["2026-11-28", 2], ["2026-11-27", 3], ["old", 7]]]);
  // Today and yesterday stand though they hold none; what came before does not.
  const before = sectionDays([on(1)], (each) => each, now)!;
  expect([before.days.map(({ rows }) => rows.length), before.earlier!.count]).toEqual([[0, 0], 1]);
  expect(sectionDays([on(30)], (each) => each, now)!.earlier).toBeNull();
  expect(sectionDays([], (each: number) => each, now)).toEqual({ days: [], earlier: null });
});

test("today and yesterday always stand open and what came before starts folded, kept on this device; a task opened in the detail opens it", () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  advanceNow();
  useViewStore.setState(useViewStore.getInitialState());
  const at = { T1: on(30, 9), T2: on(29), T3: on(26), T4: on(2) };
  const data = screenData(tree({ tasks: Object.entries(at).map(([id, time]) => taskFixture({ id, state: "waiting", userRequested: true,
    ball: userBall("review", `L${id}`, new Date(time).toISOString()) })),
    home: homeFixture(Object.keys(at).map((taskId) => ({ taskId, section: "review" as const }))) }));
  const draw = () => { cleanup(); render(<TestWorkspace data={data}><HomeTaskList mode="inbox" /></TestWorkspace>); };
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-row-section="review"]')].map((row) => row.dataset.row);
  const lines = () => [...document.querySelectorAll<HTMLElement>("[data-inbox-day-line]")].map((line) => line.textContent);
  const earlier = () => document.querySelector<HTMLButtonElement>('[data-inbox-day-line] button[aria-expanded]')!;
  draw();
  expect(rows()).toEqual(["T1", "T2"]);
  expect(lines()).toEqual(["Today1Mon 11/30", "Yesterday1Sun 11/29", "Earlier2"]);
  // Only the days before fold.
  expect(document.querySelectorAll("[data-inbox-day-line] button")).toHaveLength(1);
  fireEvent.click(earlier());
  expect(rows()).toEqual(["T1", "T2", "T3", "T4"]);
  expect(lines()).toEqual(["Today1Mon 11/30", "Yesterday1Sun 11/29", "Earlier2", "4 days agoThu 11/26", "7+ days ago"]);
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
  const lines = () => [...document.querySelectorAll<HTMLElement>("[data-inbox-day-line]")].map((line) => line.textContent);
  render(<TestWorkspace data={screenData(tree({ tasks: [old], home: homeFixture([{ taskId: "T1", section: "review" }]) }))}><HomeTaskList mode="inbox" /></TestWorkspace>);
  expect(lines()).toEqual(["TodayNo tasks awaiting reviewMon 11/30", "YesterdayNo tasks awaiting reviewSun 11/29", "Earlier1"]);
  // A day of none has nothing to open.
  expect(document.querySelectorAll("[data-inbox-day-line] button")).toHaveLength(1);
  cleanup();
  render(<TestWorkspace data={screenData(tree({ tasks: [taskFixture({ id: "T2", state: "todo" })], home: homeFixture([{ taskId: "T2", section: "todo" }]) }))}><HomeTaskList mode="inbox" /></TestWorkspace>);
  expect(document.querySelector('[data-inbox-section="review"]')?.textContent).toContain("No tasks awaiting review");
  fireEvent.click(document.querySelector('[data-section="review"] button')!);
  expect(document.querySelector('[data-inbox-section="review"]')?.textContent).not.toContain("No tasks awaiting review");
});
