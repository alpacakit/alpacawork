import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { automation, listOf, run, seedAllRuns, seedAutomations, version } from "./automation-fixture";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";
import { queryClient } from "../src/data/query-client";
import { TaskAutomationsTab } from "../src/features/automations/TaskAutomationsTab";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); queryClient.clear(); });

const on = (event: "task.state_changed" | "schedule") => {
  const base = version();
  return { ...base, facts: { ...base.facts, when: { event, where: {}, textKey: "trigger.message", filter: null } } } as ReturnType<typeof version>;
};

test("the tab lists every automation in view and their runs, or this task's alone, each list with filters of its own", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  const project = data.tasks.find(task => task.id === "T1")!.projectId;
  const made = (id: string, event: Parameters<typeof on>[0], extra: Parameters<typeof automation>[0] = {}) =>
    automation({ id, name: id, project, latest: on(event), live: on(event), ...extra });
  seedAutomations(data, listOf([
    made("A1", "schedule"), made("A2", "schedule"), made("A3", "task.state_changed", { project: null, enabled: false }), made("A4", "task.state_changed"),
  ]));
  const at = (minute: number) => `2026-12-13T01:${String(minute).padStart(2, "0")}:00.000Z`;
  const own = [run(9, { automationId: "A1", at: at(9) }), run(2, { automationId: "A4", at: at(2), state: "failed" })];
  const all = [run(1, { automationId: "A2", at: at(30) }), ...own];
  for (const read of ["limit=50", "perAutomation=3"]) {
    seedAllRuns(data, read, all);
    seedAllRuns(data, `${read}&taskTree=T1`, own);
  }
  render(<TestWorkspace data={data}><TaskAutomationsTab task="T1" /></TestWorkspace>);
  const listed = (attribute: string) => [...document.querySelectorAll(`[${attribute}]`)].map(row => row.getAttribute(attribute));
  const filters = () => listed("data-automation-filter");
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  // The one that ran last comes first.
  expect(listed("data-automation-row")).toEqual(["A2", "A1", "A4", "A3"]);
  expect(filters()).toEqual(["state", "trigger"]);
  press("This task");
  // A2 runs by the clock and never ran here.
  expect(listed("data-automation-row")).toEqual(["A1", "A4", "A3"]);

  press("Run history");
  expect(filters()).toEqual(["result", "period"]);
  expect(listed("data-automation-run")).toEqual(["A1:9", "A4:2"]);
  press("This task");
  expect(listed("data-automation-run")).toEqual(["A2:1", "A1:9", "A4:2"]);
});
