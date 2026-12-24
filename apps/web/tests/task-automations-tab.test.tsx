import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { automation, listOf, run, seedAutomations, version } from "./automation-fixture";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";
import { api } from "../src/data/resources";
import { queryClient } from "../src/data/query-client";
import { madeTasksKey } from "../src/features/automations/data";
import { TaskAutomationsTab } from "../src/features/automations/TaskAutomationsTab";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); });

const on = (event: "task.state_changed" | "schedule") => {
  const base = version();
  return { ...base, facts: { ...base.facts, when: { event, where: {}, textKey: "trigger.message", filter: null } } } as ReturnType<typeof version>;
};

test("the tab lists what belongs with the task, off or on, each with its own latest runs", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  const project = data.tasks.find(task => task.id === "T1")!.projectId;
  const made = (id: string, event: Parameters<typeof on>[0], extra: Parameters<typeof automation>[0] = {}) =>
    automation({ id, name: id, project, latest: on(event), live: on(event), ...extra });
  seedAutomations(data, listOf([
    made("A1", "schedule"), made("A2", "schedule"), made("A3", "task.state_changed", { project: null, enabled: false }),
    made("A4", "task.state_changed"), made("A5", "task.state_changed", { project: "P999" }),
  ]));
  const at = (minute: number) => `2026-12-13T01:${String(minute).padStart(2, "0")}:00.000Z`;
  const latest = [
    ...[9, 8, 7, 6, 5].map(number => run(number, { automationId: "A1", at: at(number) })),
    run(3, { automationId: "A4", at: at(30), state: "skipped" }), run(2, { automationId: "A4", at: at(2), state: "failed" }),
  ];
  queryClient.setQueryData(["automation-runs", data.info.root, "latest", "taskTree=T1&perAutomation=5", data.info.automationsVersion, madeTasksKey(data.tasks, null)], latest);
  const read = vi.spyOn(api, "request").mockResolvedValue({ runs: [], nextCursor: null });
  const view = render(<TestWorkspace data={data}><TaskAutomationsTab task="T1" all={false} /></TestWorkspace>);
  await waitFor(() => expect(view.container.querySelector("[data-automation-group]")).toBeTruthy());
  const groups = Object.fromEntries([...view.container.querySelectorAll("[data-automation-group]")].map(group =>
    [group.getAttribute("data-automation-group"), [...group.querySelectorAll("[data-automation-run]")].map(row => row.getAttribute("data-automation-run"))]));
  // A2 runs by the clock and never ran here; A5 watches another project's tasks.
  expect(groups).toEqual({ A1: ["A1:9", "A1:8", "A1:7"], A4: ["A4:2"], A3: [] });
  expect(view.container.querySelectorAll("[data-automation-older]")).toHaveLength(1);
  fireEvent.click(view.container.querySelector("[data-automation-older]")!);
  await waitFor(() => expect(read.mock.calls.some(([path]) => String(path).includes("taskTree=T1&automation=A1&perAutomation=50"))).toBe(true));
});
