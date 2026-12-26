import { afterEach, beforeAll, expect, test } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { automation, listOf, run, seedAllRuns, seedAutomations, version } from "./automation-fixture";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";
import { queryClient } from "../src/data/query-client";
import { openInboxAutomationRun } from "../src/features/inbox/state";
import { useViewStore } from "../src/state/view-store";
import { AutomationsCardBody } from "../src/features/automations/AutomationsCard";
import { groupRuns } from "../src/features/automations/BesideRows";
import { TaskAutomationsTab } from "../src/features/automations/TaskAutomationsTab";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); queryClient.clear(); useViewStore.setState(useViewStore.getInitialState()); });

const on = (event: "task" | "schedule") => {
  const base = version();
  return { ...base, facts: { ...base.facts, when: { on: [{ event, where: {} }], filter: null } } } as ReturnType<typeof version>;
};

test("the tab lists every automation in view and their runs, or this task's alone, each list with filters of its own", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  const project = data.tasks.find(task => task.id === "T1")!.projectId;
  const made = (id: string, event: Parameters<typeof on>[0], extra: Parameters<typeof automation>[0] = {}) =>
    automation({ id, name: id, project, latest: on(event), live: on(event), ...extra });
  seedAutomations(data, listOf([
    made("A1", "schedule"), made("A2", "schedule"), made("A3", "task", { project: null, enabled: false, disabledReason: "consecutive_failures", awaitingEnable: true,
      attention: [{ kind: "disabled", at: "2026-12-12T01:00:00.000Z", run: null, reasonKind: null, reasonText: null }] }), made("A4", "task"),
  ]));
  const at = (minute: number) => `2026-12-13T01:${String(minute).padStart(2, "0")}:00.000Z`;
  const own = [run(9, { automationId: "A1", at: at(9) }), run(2, { automationId: "A4", at: at(2), state: "failed" })];
  const all = [run(1, { automationId: "A2", at: at(30) }), ...own];
  for (const read of ["limit=50", "latest=50"]) {
    seedAllRuns(data, read, all);
    seedAllRuns(data, `${read}&taskTree=T1`, own);
  }
  render(<TestWorkspace data={data}><TaskAutomationsTab task="T1" /></TestWorkspace>);
  const listed = (attribute: string) => [...document.querySelectorAll(`[${attribute}]`)].map(row => row.getAttribute(attribute));
  const filters = () => listed("data-filter");
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  // The one failures turned off comes first, then the one that ran last.
  expect(listed("data-automation-row")).toEqual(["A3", "A2", "A1", "A4"]);
  // A version waiting to be turned on may mend it, so its tag stands beside the failure.
  const failed = document.querySelector('[data-automation-row="A3"]')!;
  expect(failed.textContent).toContain("Off after failures");
  expect([...failed.querySelectorAll("[data-automation-mark]")].map(mark => mark.getAttribute("data-automation-mark"))).toEqual(["awaiting"]);
  expect(filters()).toEqual(["state", "trigger"]);
  press("This task");
  // A2 runs by the clock and never ran here.
  expect(listed("data-automation-row")).toEqual(["A3", "A1", "A4"]);

  press("Run history");
  expect(filters()).toEqual(["result", "period"]);
  expect(listed("data-automation-run")).toEqual(["A1:9", "A4:2"]);
  press("This task");
  expect(listed("data-automation-run")).toEqual(["A2:1", "A1:9", "A4:2"]);
});

test("runs of one automation that end the same one after another stand as one", () => {
  const failed = (number: number, automationId = "A1") => run(number, { automationId, state: "failed", reasonText: "503" });
  const groups = groupRuns([failed(5), failed(4), failed(3, "A2"), failed(2), run(1, { automationId: "A1" })], each => each.reasonText ?? "");
  expect(groups.map(({ runs }) => runs.map(({ automationId, number }) => `${automationId}:${number}`))).toEqual([["A1:5", "A1:4"], ["A2:3"], ["A1:2"], ["A1:1"]]);
});

test("a row of several runs stays the same row as another joins, also when the oldest leave what is read", () => {
  const ok = (number: number, automationId = "A1") => run(number, { automationId }), first = (runs: ReturnType<typeof ok>[]) => groupRuns(runs, () => "")[0]!.key;
  expect(first([ok(4), ok(3), ok(1, "A2")])).toBe(first([ok(3), ok(1, "A2")]));
  expect(first([ok(4), ok(3)])).toBe(first([ok(3), ok(2)]));
});

test("the card lists three things that happened, each with every time it did", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedAutomations(data, listOf(["A1", "A2", "A3", "A4"].map(id => automation({ id, name: id }))));
  seedAllRuns(data, "latest=50", [...[5, 4, 3, 2].map(number => run(number, { automationId: "A1" })), run(1, { automationId: "A2" }), run(1, { automationId: "A3" }), run(1, { automationId: "A4" })]);
  render(<TestWorkspace data={data}><AutomationsCardBody task="T1" /></TestWorkspace>);
  const rows = [...document.querySelectorAll("[data-automation-run]")];
  expect(rows.map(row => row.getAttribute("data-automation-run"))).toEqual(["A1:5", "A2:1", "A3:1"]);
  expect(rows[0]!.textContent).toContain("4 runs");
  // The run a person opened keeps its row marked after later ones have joined it.
  act(() => { useViewStore.setState({ selected: "T1" }); openInboxAutomationRun("T1", "A1", 4); });
  expect(rows.map(row => !!row.querySelector("[aria-current]"))).toEqual([true, false, false]);
});
