import { afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { automation, listOf, run, seedAutomations, version } from "./automation-fixture";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";
import { queryClient } from "../src/data/query-client";
import { madeTasksKey } from "../src/features/automations/data";
import { ViewerReadingScope } from "../src/features/reader/viewer/reading";
import type { ViewerPosition } from "../src/state/history-step";
import { TaskAutomationsTab } from "../src/features/automations/TaskAutomationsTab";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); queryClient.clear(); });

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
  const cache = (selection: string, runs: typeof latest) =>
    queryClient.setQueryData(["automation-runs", data.info.root, "latest", selection, data.info.automationsVersion, madeTasksKey(data.tasks, null)], runs);
  cache("taskTree=T1&perAutomation=5", latest);
  cache("taskTree=T1&automation=A1&perAutomation=50", [9, 8, 7, 6, 5, 4].map(number => run(number, { automationId: "A1", at: at(number) })));
  let reading: ViewerPosition = {};
  const scope = { read: () => reading, note: (change: Partial<ViewerPosition>) => { reading = { ...reading, ...change }; } };
  const show = () => render(<TestWorkspace data={data}><ViewerReadingScope value={scope}><TaskAutomationsTab task="T1" all={false} /></ViewerReadingScope></TestWorkspace>);
  const runsOf = (id: string) => [...document.querySelectorAll(`[data-automation-group="${id}"] [data-automation-run]`)].map(row => row.getAttribute("data-automation-run"));
  show();
  await waitFor(() => expect(document.querySelector("[data-automation-group]")).toBeTruthy());
  // A2 runs by the clock and never ran here; A5 watches another project's tasks.
  expect([...document.querySelectorAll("[data-automation-group]")].map(group => group.getAttribute("data-automation-group"))).toEqual(["A1", "A4", "A3"]);
  expect([runsOf("A1"), runsOf("A4"), runsOf("A3")]).toEqual([["A1:9", "A1:8", "A1:7"], ["A4:2"], []]);

  const older = document.querySelectorAll<HTMLElement>("[data-automation-older]");
  expect(older).toHaveLength(1);
  older[0]!.focus();
  fireEvent.click(older[0]!);
  const all = ["A1:9", "A1:8", "A1:7", "A1:6", "A1:5", "A1:4"];
  await waitFor(() => expect(runsOf("A1")).toEqual(all));
  // The keyboard goes on from the first run the press brought.
  expect(document.activeElement).toBe(document.querySelector('[data-automation-run="A1:6"] button'));

  // Left for one of those runs and come back to, the tab still shows them.
  cleanup();
  show();
  await waitFor(() => expect(runsOf("A1")).toEqual(all));
});
