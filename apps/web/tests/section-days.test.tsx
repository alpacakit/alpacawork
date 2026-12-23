import { afterEach,beforeAll,expect,test,vi } from "vitest";
import { act,cleanup,fireEvent,render } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import { queryClient } from "../src/data/query-client";
import { sectionDays } from "../src/features/tree/section-fold";
import { HomeTaskList } from "../src/features/inbox/HomeTaskList";
import { useViewStore } from "../src/state/view-store";
import { TestWorkspace,homeFixture,screenData,taskFixture,tree,userBall } from "./fixtures";

beforeAll(() => startI18n());
afterEach(() => { cleanup(); queryClient.clear(); vi.useRealTimers(); });

const on = (day: number, hour = 12) => new Date(2026, 10, day, hour).getTime();
const now = on(30, 13);

test("rows stand by day, only the days that hold one, told apart up to a week", () => {
  const days = sectionDays([now + 60_000, on(30, 0), on(29, 23), on(29, 0), on(28, 23), on(27), on(23), on(1)], (each) => each, now);
  // A time a little ahead of this device's clock is today's.
  expect(days.map(({ key, at, age, rows }) => [key, at, age, rows.length])).toEqual([["2026-11-30", on(30, 0), 0, 2],
    ["2026-11-29", on(29, 0), 1, 2], ["2026-11-28", on(28, 0), 2, 1], ["2026-11-27", on(27, 0), 3, 1], ["old", null, 7, 2]]);
  expect(sectionDays([], (each: number) => each, now)).toEqual([]);
});

test("every day's rows stand from the start under a heading with its count and date, none of them folding", () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  useViewStore.setState(useViewStore.getInitialState());
  const at = { T1: on(30, 9), T2: on(29), T3: on(26), T4: on(2) };
  const data = screenData(tree({ tasks: Object.entries(at).map(([id, time]) => taskFixture({ id, state: "waiting", userRequested: true,
    ball: userBall("review", `L${id}`, new Date(time).toISOString()) })),
    home: homeFixture(Object.keys(at).map((taskId) => ({ taskId, section: "review" as const }))) }));
  render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  expect([...document.querySelectorAll<HTMLElement>('[data-row-section="review"]')].map((row) => row.dataset.row)).toEqual(["T1", "T2", "T3", "T4"]);
  expect([...document.querySelectorAll<HTMLElement>("[data-inbox-day-line]")].map((line) => line.textContent))
    .toEqual(["Today1Mon 11/30", "Yesterday1Sun 11/29", "4 days ago1Thu 11/26", "7+ days ago1"]);
  expect(document.querySelectorAll("[data-inbox-day-line] button")).toHaveLength(0);
});

test("a lone day says no count, and nothing waiting shows one quiet empty line", () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  useViewStore.setState(useViewStore.getInitialState());
  const old = taskFixture({ id: "T1", state: "waiting", userRequested: true, ball: userBall("review", "L1", new Date(on(2)).toISOString()) });
  const lines = () => [...document.querySelectorAll<HTMLElement>("[data-inbox-day-line]")].map((line) => line.textContent);
  render(<TestWorkspace data={screenData(tree({ tasks: [old], home: homeFixture([{ taskId: "T1", section: "review" }]) }))}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  expect(lines()).toEqual(["7+ days ago"]);
  cleanup();
  render(<TestWorkspace data={screenData(tree({ tasks: [taskFixture({ id: "T2", state: "todo" })], home: homeFixture([{ taskId: "T2", section: "todo" }]) }))}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  expect(document.querySelector('[data-inbox-section="review"]')?.textContent).toContain("No tasks awaiting review");
  expect(lines()).toHaveLength(0);
});

test("waiting tasks one automation made share a row where the newest stands, which opens when pressed or when one of them is read", () => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  useViewStore.setState(useViewStore.getInitialState());
  const at = { T1: on(30, 12), T2: on(30, 11), T3: on(30, 10), T4: on(29) }, made: Record<string, string> = { T1: "A4", T3: "A5", T4: "A4" };
  const data = screenData(tree({ tasks: Object.entries(at).map(([id, time]) => taskFixture({ id, state: "waiting", userRequested: true,
    ball: userBall(id === "T4" ? "question" : "review", `L${id}`, new Date(time).toISOString(), id === "T4" ? { questionId: "L1" } : {}) })),
    home: homeFixture(Object.keys(at).map((taskId) => ({ taskId, section: "review" as const }))) }));
  for (const task of data.tasks) if (made[task.id]) task.madeBy = { automationId: made[task.id]!, name: `Name ${made[task.id]}`, revision: 1, runNumber: 1 };
  render(<TestWorkspace data={data}><HomeTaskList mode="inbox" widthTier="wide" /></TestWorkspace>);
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-inbox-section="review"] [data-row]')].map((row) => row.dataset.row);
  const group = () => document.querySelector<HTMLElement>("[data-inbox-task-group] button")!;
  // A lone task an automation made (T3) keeps its own row.
  expect(rows()).toEqual(["auto:A4", "T2", "T3"]);
  expect(document.querySelector("[data-inbox-task-group] [data-inbox-row-meta]")?.textContent).toContain("1 question · 1 to review");
  fireEvent.click(group());
  expect(rows()).toEqual(["auto:A4", "T1", "T4", "T2", "T3"]);
  fireEvent.click(group());
  expect(group().getAttribute("aria-expanded")).toBe("false");
  act(() => useViewStore.getState().openTask("T4", { reader: true }));
  expect(group().getAttribute("aria-expanded")).toBe("true");
});
