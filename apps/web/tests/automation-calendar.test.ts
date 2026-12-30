import type { TFunction } from "i18next";
import { expect, test } from "vitest";
import { listRowFromAutomation } from "../src/features/automations/adapt";
import { daysOf, isOpened, laidOut, monthWeek, stepped, type Entry, type Opened } from "../src/features/automations/calendar";
import { describeAutomation, matchesAutomation } from "../src/features/automations/filters";
import { stageRows } from "../src/features/automations/lifecycle";
import { automationsMoved, automationsStepped, automationsValues, readAutomations } from "../src/features/automations/place";
import { leaveCalendarAt, showAutomationsFace, useCalendarAsked } from "../src/features/automations/open";
import { useViewStore } from "../src/state/view-store";
import { automation, version } from "./automation-fixture";

const entry = (id: string, day: string, outcome: Entry["outcome"] = "quiet", hour = 9): Entry => ({
  automationId: id, name: id, at: new Date(`${day}T${String(hour).padStart(2, "0")}:00:00`).toISOString(), until: null, count: 1, outcome, followed: [], received: null, text: null,
  run: outcome === "scheduled" ? null : { number: 1, state: outcome === "failed" ? "failed" : "done", tasks: [], recoveredAt: null, phase: null, passed: null },
});
const week = ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"];
const laid = (entries: Entry[], off: string[] = []) => monthWeek(week, laidOut({ entries, busyDays: [] }, week).byDay, new Set(off));

test("a month is read in whole weeks from the day the language starts one on, and steps to a day the next month has", () => {
  const month = (locale: string) => { const days = daysOf("month", "2026-08-31", "2026-12-28", locale); return [days[0], days.at(-1), days.length]; };
  expect(month("en-US")).toEqual(["2026-07-26", "2026-09-05", 42]);
  expect(month("es-ES")).toEqual(["2026-07-27", "2026-09-06", 42]);
  expect(stepped("month", "2026-08-31", 1)).toBe("2026-09-30");
  expect(stepped("month", "2026-01-31", -1)).toBe("2025-12-31");
  // The seven days stand around today, or around the day whole weeks from it.
  expect(daysOf("week", "2026-12-31", "2026-12-28", "en")).toEqual(daysOf("day", "2026-12-25", "2026-12-28", "en"));
  expect(daysOf("week", "2027-01-01", "2026-12-28", "en")[0]).toBe("2027-01-01");
});

test("what runs on days in a row is one bar of a month's week, filled as far as it ran, and its open failure stands on its day too", () => {
  const { bars, cells } = laid([entry("A1", week[0]!), entry("A1", week[1]!, "failed"), entry("A1", week[2]!, "scheduled"), entry("A2", week[0]!), entry("A2", week[4]!, "scheduled")]);
  expect(bars.map(({ rows, from, to, ran }) => [rows[0]!.id, from, to, ran])).toEqual([["A1", 0, 2, 2]]);
  expect(cells.map(({ rows }) => rows.map(row => row.id))).toEqual([["A2"], ["A1"], [], [], ["A2"], [], []]);
});

test("a full day of a month says how many it leaves out, never of one that would have fitted, and shows the failure first", () => {
  const daily = ["A1", "A2", "A3", "A4", "A5"].flatMap(id => [entry(id, week[1]!), entry(id, week[2]!)]);
  const { bars, cells } = laid([...daily, entry("A6", week[1]!), entry("A7", week[1]!, "failed")]);
  expect(bars).toHaveLength(3);
  expect([cells[1]!.rows.map(row => row.id), cells[1]!.more.length]).toEqual([["A7"], 3]);
  expect([cells[2]!.rows.map(row => row.id), cells[2]!.more.length]).toEqual([["A4", "A5"], 0]);
});

test("automations that are off take no place in a month from those that are on", () => {
  const ahead = (id: string, ...days: number[]) => days.map(day => entry(id, week[day]!, "scheduled"));
  const on = [...["A1", "A2", "A3"].flatMap(id => ahead(id, 1, 2, 3)), ...ahead("A4", 1), ...ahead("A5", 1)];
  const { bars, cells } = laid([...ahead("B1", 0, 1, 2, 3, 4), ...ahead("B2", 1), ...on], ["B1", "B2"]);
  expect(bars.map(({ rows, lane }) => [rows[0]!.id, lane])).toEqual([["A1", 0], ["A2", 1], ["A3", 2], ["B1", 3]]);
  expect([cells[1]!.rows.map(row => row.id), cells[1]!.more.map(row => row.id)]).toEqual([["A4", "A5"], ["B2"]]);
});

test("a day is read by its open failure over later runs, and a day of many runs by how many", () => {
  const busyDays = [{ automationId: "A2", name: "A2", day: week[0]!, count: 12, failed: 0, unresolved: 0 }];
  const { byDay, often } = laidOut({ entries: [entry("A1", week[0]!, "failed", 8), entry("A1", week[0]!, "quiet", 9), entry("A2", week[3]!)], busyDays }, week);
  expect(byDay.get(week[0]!)!.map(row => [row.id, row.lead?.outcome, row.entries.length, row.busy?.count])).toEqual([["A1", "failed", 2, undefined], ["A2", undefined, 0, 12]]);
  expect([byDay.get(week[3]!)!.map(row => row.id), often]).toEqual([["A2"], []]);
});

test("what runs many times on most days has one row over them, which counts the days looked at alone", () => {
  const busyDays = week.slice(0, 5).map(day => ({ automationId: "A2", name: "A2", day, count: 30, failed: 1, unresolved: 0 }));
  const { byDay, often } = laidOut({ entries: [entry("A2", week[5]!, "failed"), entry("A2", week[6]!, "scheduled")], busyDays }, week.slice(1));
  expect(often).toEqual([{ id: "A2", name: "A2", count: 121, failed: 5, unresolved: 1 }]);
  expect([...byDay.values()].flat()).toEqual([]);
});

test("a run that is open marks what holds it alone; the automation open as a whole marks all of it", () => {
  const run = (hour: number, number: number) => ({ ...entry("A1", week[0]!, "quiet", hour), run: { number, state: "done" as const, tasks: [], recoveredAt: null, phase: null, passed: null } });
  const marked = (open: Opened) => [[run(8, 1), run(9, 2)], [run(8, 3)], [entry("A1", week[2]!, "scheduled")]].map(entries => isOpened("A1", entries, open));
  expect(marked({ id: "A1", run: 2 })).toEqual([true, false, false]);
  expect(marked({ id: "A1", run: 3 })).toEqual([false, true, false]);
  expect(marked({ id: "A1" })).toEqual([true, true, true]);
  expect(marked({ id: "A2" })).toEqual([false, false, false]);
});

test("the address keeps where the calendar stands; moving it is a step that leaves what is open beside it", () => {
  const parse = (query: string) => readAutomations(new URLSearchParams(`face=automations&${query}`));
  const address = (query: string) => new URLSearchParams(automationsValues(parse(query))).toString();
  expect(address("automations=calendar&period=month&day=2026-11-28&scope=P2")).toBe("face=automations&automations=calendar&period=month&day=2026-11-28&scope=P2");
  // A day of the month beside it is chosen in the month shown.
  expect(address("automations=calendar&period=month&day=2027-01-01&month=2026-12")).toBe("face=automations&automations=calendar&period=month&day=2027-01-01&month=2026-12");
  expect(address("automations=calendar&day=2027-01-01&month=2026-12")).toBe("face=automations&automations=calendar&day=2027-01-01");
  expect(address("automations=calendar&period=year&day=2026-02-30")).toBe("face=automations&automations=calendar");
  expect(address("automations=calendar&off=shown")).toBe("face=automations&automations=calendar&off=shown");
  expect(address("period=week&off=shown&day=2026-11-28&scope=global")).toBe("face=automations&scope=global");
  const [today, later, narrowed] = [parse("automations=calendar"), parse("automations=calendar&day=2026-12-31"), parse("automations=calendar&scope=P2")];
  expect([automationsStepped(today, later), automationsMoved(today, later)]).toEqual([true, false]);
  expect(automationsStepped(today, narrowed)).toBe(false);
  // Who is behind it is asked of every trigger: choosing one leaves it.
  expect(address("trigger=task&by=user")).toBe("face=automations&trigger=task&by=user");
});

const t = ((key: string) => key) as unknown as TFunction<"automations">;
const facts = (id: string, project: string | null, on: { event: string; where: Record<string, unknown> }[]) => {
  const latest = version();
  latest.facts.when = { on: on as typeof latest.facts.when.on, filter: null };
  return describeAutomation(t, listRowFromAutomation(automation({ id, project, latest }), { recent: { by: "run", marks: [], running: false, asked: [] } }));
};

test("an automation stands at each stage something starts it at, and whose action it is narrows both", () => {
  const all = [
    facts("A1", "P1", [{ event: "request", where: {} }]), facts("A2", null, [{ event: "task", where: { action: ["held", "done"] } }]),
    facts("A3", "P1", [{ event: "schedule", where: { cron: "0 9 * * *" } }, { event: "run", where: { action: "failed", role: "member" } }]),
    facts("A4", "P1", [{ event: "request", where: { by: "coordinator" } }]),
  ];
  const at = (by?: "user" | "ai") => {
    const place = { tab: "lifecycle" as const, by };
    return [...stageRows(all.filter(each => matchesAutomation(each, place, "")), place)].map(([stage, rows]) => [stage, rows.map(row => row.facts.automation.id)]);
  };
  expect(at()).toEqual([["request", ["A1", "A4"]], ["held", ["A2"]], ["end", ["A2"]], ["work", ["A3"]]]);
  expect(at("user")).toEqual([["request", ["A1"]], ["held", ["A2"]], ["end", ["A2"]]]);
  expect(at("ai")).toEqual([["request", ["A1"]], ["end", ["A2"]], ["work", ["A3"]]]);
  expect(all.filter(each => matchesAutomation(each, { tab: "list", scope: "global" }, "")).map(each => each.automation.id)).toEqual(["A2"]);
});

test("leaving the calendar at an automation's next time keeps what the face is narrowed by, unless that leaves the automation out", () => {
  const { showAutomations } = useViewStore.getState(), left = () => useViewStore.getState().automations;
  for (const [holds, scope, query] of [[true, "P1", "a"], [false, undefined, ""]] as const) {
    showAutomations({ tab: "list", scope: "P1" });
    useViewStore.setState({ query: "a" });
    leaveCalendarAt({ id: "A1", day: "2027-01-05", holds: () => holds }, "a");
    showAutomationsFace();
    expect(useCalendarAsked.getState()).toEqual({ id: "A1" });
    expect([left()?.tab, left()?.day, left()?.scope, useViewStore.getState().query]).toEqual(["calendar", "2027-01-05", scope, query]);
  }
});
