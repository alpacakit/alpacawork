import { afterEach, beforeAll, expect, test } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { automationRunAddress, viewerTarget } from "../src/domain/viewer-target";
import { automation, listOf, run, seedAutomations, version } from "./automation-fixture";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";
import { queryClient } from "../src/data/query-client";
import { madeTasksKey } from "../src/features/automations/data";
import { openAutomations } from "../src/features/automations/open";
import { AutomationRunStage } from "../src/features/automations/AutomationRunStage";
import { presentRunDetail } from "../src/features/automations/run-presentation";
import type { Operation, RunDetail } from "../src/features/automations/shape";
import { openInboxAutomationRun } from "../src/features/inbox/state";
import { useViewStore } from "../src/state/view-store";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => {
  cleanup();
  queryClient.clear();
  useViewStore.setState(useViewStore.getInitialState());
});

test("automation addresses parse and round-trip", () => {
  expect(viewerTarget("automation:A1/42")).toEqual({ kind: "automation", automationId: "A1", runNumber: 42 });
  expect(viewerTarget("automation:A12")).toEqual({ kind: "automation", automationId: "A12" });
  expect(viewerTarget("automation:A0")).toBeNull();
  expect(viewerTarget("automation:bad")).toBeNull();
  expect(automationRunAddress("A1", 42)).toBe("automation:A1/42");
  expect(automationRunAddress("A1")).toBe("automation:A1");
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
    condition: { run: true, reason: "reusable guidance found" },
    tasks: [{ id: "T2", title: "Register the guidance", state: "waiting" }],
  });
  const second = run(43, { automationId: "A1", at: "2026-12-13T01:10:00.000Z", state: "failed", summary: null, reasonKind: "program_failed", reasonText: "boom" });
  queryClient.setQueryData(["automation-task-runs", data.info.root, "T1", data.info.automationsVersion], [second, first]);
  const operations: Operation[] = [
    { name: "agent.run", target: null, input: { ai: "judge" }, replaced: false, result: { found: true, durationMs: 3200 }, code: null, failed: false,
      usage: { model: "haiku(low)", costUsd: 0.0038 }, at: "2026-12-13T00:52:01.000Z" },
    { name: "tasks.create", target: "T2", input: { title: "Register the guidance" }, replaced: false, result: { taskId: "T2" }, code: null, failed: false,
      usage: null, at: "2026-12-13T00:52:05.000Z" },
  ];
  const detail: RunDetail = {
    ...first, runStartedAt: "2026-12-13T00:52:04.000Z", operations, report: "Detailed report", output: { stdout: "done", stderr: "" },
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
  expect(view.container.querySelector('[data-run-step="condition"]')?.textContent).toContain("reusable guidance found");
  expect(view.container.querySelector('[data-run-step="condition"]')?.textContent).toContain("haiku(low)");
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
    condition: { run: true, reason: "matched" },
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
  expect(view.container.querySelector("[data-run-sub]")?.textContent).toContain("T1");
  expect(view.container.querySelector("[data-run-sub]")?.textContent).not.toContain("T2");
});

test("on wide screens in the automations or analysis face, openInboxAutomationRun opens the automation window", () => {
  act(() => openAutomations());
  act(() => openInboxAutomationRun("T2", "A7", 1));
  expect(useViewStore.getState().automation).toEqual({ id: "A7", pane: "log" });
  expect(useViewStore.getState().view).toBeNull();
});

test("presentRunDetail separates condition and run agent.run by runStartedAt and avoids duplicating failed operation errors", () => {
  const base = run(5, {
    automationId: "A1", at: "2026-12-13T00:52:00.000Z", state: "failed", summary: null,
    reasonKind: "invalid", reasonText: null, error: { code: "invalid", message: null, file: null, line: null },
  });
  const detail: RunDetail = {
    ...base,
    runStartedAt: "2026-12-13T00:52:03.000Z",
    operations: [
      { name: "agent.run", target: null, input: null, replaced: false, result: { ok: true }, code: null, failed: false, usage: null, at: "2026-12-13T00:52:01.000Z" },
      { name: "agent.run", target: null, input: null, replaced: false, result: { note: "in run" }, code: null, failed: false, usage: null, at: "2026-12-13T00:52:04.000Z" },
      { name: "tasks.list", target: null, input: null, replaced: false, result: [], code: null, failed: false, usage: null, at: "2026-12-13T00:52:04.500Z" },
      { name: "coordinator.getContext", target: null, input: null, replaced: false, result: { hasMemo: true, messageCount: 1, truncated: false }, code: null, failed: false, usage: null, at: "2026-12-13T00:52:04.700Z" },
      { name: "destinations.get", target: "status (status.example.com)", input: null, replaced: false, result: { status: 200 }, code: null, failed: false, usage: null, at: "2026-12-13T00:52:04.800Z" },
      { name: "tasks.create", target: null, input: null, replaced: false, result: null, code: "invalid", failed: true, usage: null, at: "2026-12-13T00:52:05.000Z" },
    ],
    report: null,
    output: null,
    event: { ...base.event, fields: [["task", "T1"]] },
  };
  const presented = presentRunDetail(detail, "Invalid operation");
  expect(presented.eventTaskId).toBe("T1");
  expect(presented.conditionAsks).toHaveLength(1);
  expect(presented.runAsks).toHaveLength(1);
  expect(presented.runOperations.map((op) => op.name)).toEqual(["destinations.get", "tasks.create"]);
  expect(presented.errorBanner).toBeNull();
  expect(presented.showDidNothing).toBe(false);
});

test("presentRunDetail avoids repeating headline failure text in window drawer while preserving source location", () => {  const errMsg = "Cannot read properties of undefined";
  const base = run(2, {
    automationId: "A8",
    at: "2026-12-15T01:00:00Z",
    state: "failed",
    summary: null,
    reasonKind: "program_failed",
    reasonText: errMsg,
    error: { code: null, message: errMsg, file: "main.ts", line: 11 },
  });
  const exceptionRun: RunDetail = {
    ...base,
    operations: [],
    report: null,
    output: null,
    event: { ...base.event, fields: [["task", "T15"]] },
  };
  expect(presentRunDetail(exceptionRun, errMsg, { headline: errMsg }).errorBanner).toEqual({
    message: null,
    file: "main.ts",
    line: 11,
  });
  expect(presentRunDetail(exceptionRun, errMsg).errorBanner).toEqual({
    message: errMsg,
    file: "main.ts",
    line: 11,
  });

  const timeoutBase = run(3, {
    automationId: "A8",
    at: "2026-12-15T01:00:00Z",
    state: "failed",
    summary: null,
    reasonKind: "timed_out",
    reasonText: null,
    error: null,
  });
  const timeoutRun: RunDetail = {
    ...timeoutBase,
    operations: [],
    report: null,
    output: null,
    event: { ...timeoutBase.event, fields: [["task", "T15"]] },
  };
  expect(presentRunDetail(timeoutRun, "Stopped because the time limit was reached", {
    headline: "Stopped because the time limit was reached",
  }).errorBanner).toBeNull();
  expect(presentRunDetail(timeoutRun, "Stopped because the time limit was reached").errorBanner).toEqual({
    message: "Stopped because the time limit was reached",
  });
});

test("the run stage renders a report with only the fixed Issue link clickable and untrusted titles literal", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  const reportLink = "https://github.com/alpacakit/alpacawork/issues/749";
  const title = 'a `b` <img src="https://evil.invalid/p.png"> [evil](https://evil.invalid/x) https://evil.invalid/y /abs/path **bold**';
  const report = ["新着 Issue 1 件", `- [#749](${reportLink}) \`\`${title}\`\``].join("\n");
  const current = queryClient.getQueryData<RunDetail>(["automation-run", data.info.root, "A1", 42, 1])!;
  queryClient.setQueryData(["automation-run", data.info.root, "A1", 42, 1], { ...current, report });
  const view = render(
    <TestWorkspace data={data}>
      <AutomationRunStage taskId="T1" automationId="A1" runNumber={42} />
    </TestWorkspace>,
  );
  await waitFor(() => expect(view.container.querySelector("[data-run-report-toggle]")).toBeTruthy());
  fireEvent.click(view.container.querySelector("[data-run-report-toggle]")!);
  const body = view.container.querySelector<HTMLElement>("[data-run-report] [data-run-report-body]")!;
  const links = [...body.querySelectorAll("a")];
  expect(links).toHaveLength(1);
  expect(links[0]!.getAttribute("href")).toBe(reportLink);
  expect(links[0]!.getAttribute("target")).toBe("_blank");
  expect(links[0]!.getAttribute("rel")).toContain("noopener");
  expect(body.querySelector("code")?.textContent).toBe(title);
  expect(body.querySelector("strong")).toBeNull();
  expect(body.querySelector("img")).toBeNull();
  expect(body.querySelector("button")).toBeNull();
  expect(body.textContent).toContain(title);
  expect(links.some(link => link.getAttribute("href")?.includes("evil.invalid"))).toBe(false);
});

test("the run stage renders a zero-issue report without links, images, or path controls", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  const current = queryClient.getQueryData<RunDetail>(["automation-run", data.info.root, "A1", 42, 1])!;
  queryClient.setQueryData(["automation-run", data.info.root, "A1", 42, 1], { ...current, report: "新着 Issue 0 件" });
  const view = render(
    <TestWorkspace data={data}>
      <AutomationRunStage taskId="T1" automationId="A1" runNumber={42} />
    </TestWorkspace>,
  );
  await waitFor(() => expect(view.container.querySelector("[data-run-report-toggle]")).toBeTruthy());
  fireEvent.click(view.container.querySelector("[data-run-report-toggle]")!);
  const body = view.container.querySelector<HTMLElement>("[data-run-report] [data-run-report-body]")!;
  expect(body.textContent).toContain("新着 Issue 0 件");
  expect(body.querySelector("a, img, button, code")).toBeNull();
});
