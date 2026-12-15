import { afterEach, beforeAll, expect, test } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { automationRunAddress, viewerTarget } from "../src/domain/viewer-target";
import { automation, listOf, run, seedAutomations, version } from "./automation-fixture";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";
import { queryClient } from "../src/data/query-client";
import { madeTasksKey } from "../src/features/automations/data";
import { AutomationRunStage } from "../src/features/automations/AutomationRunStage";
import type { Operation, RunDetail } from "../src/features/automations/shape";
import { openInboxAutomationRun, tabFromView, useInboxStore } from "../src/features/inbox/state";
import { showsInlineItemBody } from "../src/features/inbox/TaskTabs";
import { useViewStore } from "../src/state/view-store";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => {
  cleanup();
  queryClient.clear();
  useViewStore.setState(useViewStore.getInitialState());
  useInboxStore.setState(useInboxStore.getInitialState());
});

test("automation addresses parse and round-trip", () => {
  expect(viewerTarget("automation:A1/42")).toEqual({ kind: "automation", automationId: "A1", runNumber: 42 });
  expect(viewerTarget("automation:A12")).toEqual({ kind: "automation", automationId: "A12" });
  expect(viewerTarget("automation:A0")).toBeNull();
  expect(viewerTarget("automation:bad")).toBeNull();
  expect(automationRunAddress("A1", 42)).toBe("automation:A1/42");
  expect(automationRunAddress("A1")).toBe("automation:A1");
});

test("an automation run opens as one item tab per automation in the task's context", () => {
  const tab = tabFromView("T1", "task", "automation:A1/42");
  expect(tab).toEqual({ id: "automation:A1", kind: "automation", automationId: "A1", runNumber: 42, lastUsed: 0 });
  expect(showsInlineItemBody(tab)).toBe(true);

  act(() => openInboxAutomationRun("T1", "A1", 42));
  expect(useViewStore.getState().view).toBe("automation:A1/42");
  expect(useViewStore.getState().reader.pane).toBe("task");
  expect(useInboxStore.getState().tabsByTask.T1).toMatchObject([
    { id: "automation:A1", kind: "automation", automationId: "A1", runNumber: 42 },
  ]);

  act(() => openInboxAutomationRun("T1", "A1", 43));
  expect(useViewStore.getState().view).toBe("automation:A1/43");
  expect(useInboxStore.getState().tabsByTask.T1).toHaveLength(1);
  expect(useInboxStore.getState().tabsByTask.T1?.[0]).toMatchObject({ id: "automation:A1", runNumber: 43 });
});

const taskEventVersion = () => {
  const base = version();
  return { ...base, docs: { ...base.docs, run: { ...base.docs.run, summary: "Registers reusable guidance as a task" } },
    facts: { ...base.facts, when: { event: "task.message" as const, where: {}, textKey: "trigger.message", filter: null } } };
};

function seedRun(data: ReturnType<typeof screenData>) {
  const one = automation({ id: "A1", name: "Register reusable guidance", project: null, latest: taskEventVersion(), live: taskEventVersion() });
  seedAutomations(data, listOf([one]));
  const first = run(42, {
    automationId: "A1", at: "2026-12-13T00:52:00.000Z", state: "done", summary: "Created a check task",
    trigger: { run: true, reason: "reusable guidance found" },
    tasks: [{ id: "T2", title: "Register the guidance", state: "waiting" }],
  });
  const second = run(43, { automationId: "A1", at: "2026-12-13T01:10:00.000Z", state: "failed", summary: null, reasonKind: "program_failed", reasonText: "boom" });
  queryClient.setQueryData(["automation-task-runs", data.info.root, "T1", data.info.automationsVersion], [second, first]);
  const operations: Operation[] = [
    { name: "ai.ask", target: null, input: { ai: "judge" }, replaced: false, result: { found: true }, code: null, failed: false,
      usage: { model: "haiku(low)", costUsd: 0.0038 }, durationMs: 3200 },
    { name: "tasks.create", target: "T2", input: { title: "Register the guidance" }, replaced: false, result: { id: "T2" }, code: null, failed: false,
      usage: null, durationMs: 120 },
  ];
  const detail: RunDetail = {
    ...first, operations, report: "Detailed report", output: { stdout: "done", stderr: "" },
    event: { ...first.event, at: first.at, title: "T1 instruction", fields: [["task", "T1"], ["by", "human"], ["type", "instruction"]], description: "Please register the reusable check." },
  };
  queryClient.setQueryData(["automation-run", data.info.root, "A1", 42, first.version], detail);
  queryClient.setQueryData(["automation", data.info.root, "A1", data.info.automationsVersion, madeTasksKey(data.tasks, "A1")], one);
}

test("the run tab shows the task's run in three steps and opens the automation face on demand", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  const view = render(
    <TestWorkspace data={data}>
      <AutomationRunStage taskId="T1" automationId="A1" runNumber={42} />
    </TestWorkspace>,
  );
  await waitFor(() => expect(view.container.querySelector('[data-run-step="event"]')).toBeTruthy());
  expect(view.container.querySelector('[data-run-step="event"]')?.textContent).toContain("Please register the reusable check.");
  expect(view.container.querySelector('[data-run-step="trigger"]')?.textContent).toContain("reusable guidance found");
  expect(view.container.querySelector('[data-run-step="trigger"]')?.textContent).toContain("haiku(low)");
  expect(view.container.querySelector('[data-run-step="run"]')?.textContent).toContain("Register the guidance");
  expect(view.container.querySelector('[data-run-task="T2"]')).toBeTruthy();
  expect(view.container.querySelectorAll("[data-run-other]")).toHaveLength(2);
  expect(view.container.querySelector('[data-run-other="42"]')?.getAttribute("aria-current")).toBe("true");

  act(() => fireEvent.click(view.container.querySelector("[data-run-open-details]")!));
  expect(useViewStore.getState().automations).not.toBeNull();
  expect(useViewStore.getState().automation).toEqual({ id: "A1", pane: "log" });
  expect(useViewStore.getState().selected).toBeNull();
});

test("without a run on the task the tab shows the automation summary", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  const one = automation({ id: "A1", name: "Register reusable guidance", project: null, latest: taskEventVersion(), live: taskEventVersion() });
  seedAutomations(data, listOf([one]));
  queryClient.setQueryData(["automation-task-runs", data.info.root, "T1", data.info.automationsVersion], []);
  const view = render(
    <TestWorkspace data={data}>
      <AutomationRunStage taskId="T1" automationId="A1" />
    </TestWorkspace>,
  );
  await waitFor(() => expect(view.container.querySelector("[data-run-overview]")).toBeTruthy());
  expect(view.container.querySelector("[data-run-overview]")?.textContent).toContain("Registers reusable guidance as a task");
  expect(view.container.querySelector("[data-run-open-details]")).toBeTruthy();
});

test("an explicit runNumber outside the task's triggered runs (such as madeBy) still loads its detail", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T2" })] }));
  const one = automation({ id: "A1", name: "Register reusable guidance", project: null, latest: taskEventVersion(), live: taskEventVersion() });
  seedAutomations(data, listOf([one]));
  queryClient.setQueryData(["automation-task-runs", data.info.root, "T2", data.info.automationsVersion], []);
  const creatingRun = run(42, {
    automationId: "A1", at: "2026-12-13T00:52:00.000Z", state: "done", summary: "Created T2",
    trigger: { run: true, reason: "matched" },
    tasks: [{ id: "T2", title: "Created task", state: "waiting" }],
  });
  const detail: RunDetail = {
    ...creatingRun, operations: [], report: null, output: null,
    event: { ...creatingRun.event, at: creatingRun.at, title: "Origin event", fields: [["task", "T1"]] },
  };
  queryClient.setQueryData(["automation-run", data.info.root, "A1", 42, data.info.automationsVersion], detail);
  const view = render(
    <TestWorkspace data={data}>
      <AutomationRunStage taskId="T2" automationId="A1" runNumber={42} />
    </TestWorkspace>,
  );
  await waitFor(() => expect(view.container.querySelector('[data-run-step="event"]')).toBeTruthy());
  expect(view.container.querySelector('[data-run-task="T2"]')).toBeTruthy();
});
