import { useState } from "react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { automationAddress, viewerTarget } from "../src/domain/viewer-target";
import { automation, listOf, result, run, seedAutomations, seedResults, version } from "./automation-fixture";
import { dto, pointerCanHover, screenData, TestWorkspace, tree } from "./fixtures";
import { queryClient } from "../src/data/query-client";
import { madeTasksKey } from "../src/features/automations/data";
import { openAutomations } from "../src/features/automations/open";
import { AutomationWindow } from "../src/features/automations/AutomationWindow";
import { openAutomationValues, readOpenAutomation, underPage, viewStepped, type AutomationView } from "../src/features/automations/place";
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
  expect(viewerTarget("automation:A1/42")).toEqual({ kind: "automation", automationId: "A1", run: 42 });
  expect(viewerTarget("automation:A1/runs/44/42")).toEqual({ kind: "automation", automationId: "A1", runs: 44, run: 42 });
  expect(viewerTarget("automation:A12")).toEqual({ kind: "automation", automationId: "A12" });
  expect(viewerTarget("automation:A1?pane=about")).toEqual({ kind: "automation", automationId: "A1", pane: "about" });
  expect(viewerTarget("automation:A1/42?changes=1")).toEqual({ kind: "automation", automationId: "A1", run: 42, runChanges: true });
  expect(viewerTarget("automation:A1/42?changes=1&automationChange=7")).toEqual({ kind: "automation", automationId: "A1", run: 42, runChanges: true, change: 7 });
  expect(viewerTarget("automation:A1?pane=changes&automationChange=7")).toEqual({ kind: "automation", automationId: "A1", pane: "changes", change: 7 });
  expect(viewerTarget("automation:A1/42?automationChange=7")).toEqual({ kind: "automation", automationId: "A1", run: 42 });
  expect(viewerTarget("automation:A0")).toBeNull();
  expect(viewerTarget("automation:bad")).toBeNull();
  expect(automationAddress("A1", { run: 42 })).toBe("automation:A1/42");
  expect(automationAddress("A1", { runs: 44, run: 42 })).toBe("automation:A1/runs/44/42");
  expect(automationAddress("A1")).toBe("automation:A1");
  expect(automationAddress("A1", { pane: "about" })).toBe("automation:A1?pane=about");
  expect(automationAddress("A1", { pane: "log", run: 42, runChanges: true })).toBe("automation:A1/42?changes=1");
  expect(automationAddress("A1", { pane: "log", run: 42, runChanges: true, change: 7 })).toBe("automation:A1/42?changes=1&automationChange=7");
  expect(automationAddress("A1", { pane: "changes", change: 7 })).toBe("automation:A1?pane=changes&automationChange=7");
});

test("an opened change is a step over its list; going on along the list, or back to it, is not", () => {
  const list: AutomationView = { pane: "log", run: 42, runChanges: true }, one = { ...list, change: 7 };
  expect(viewStepped(list, one)).toBe(true);
  expect(viewStepped(one, list)).toBe(false);
  expect(viewStepped(one, { ...list, change: 8 })).toBe(false);
  expect(viewStepped(one, { pane: "log", run: 41, runChanges: true, change: 8 })).toBe(true);
  expect(viewStepped(one, { pane: "log" })).toBe(true);
  expect(underPage(one)).toEqual(list);
  expect(underPage(list)).toEqual({ pane: "log", run: 42 });
  const open = { id: "A1", ...one };
  expect(readOpenAutomation(new URLSearchParams(openAutomationValues(open)))).toEqual(open);
});

const taskEventVersion = () => {
  const base = version();
  return { ...base, docs: { ...base.docs, run: { ...base.docs.run, summary: "Registers reusable guidance as a task" } },
    facts: { ...base.facts, when: { on: [{ event: "request" as const, where: {} }], filter: null } } };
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
  seedResults(data, { automation: "A1" }, [second, first].map(one => result(one)), "A1");
  const operations: Operation[] = [
    { name: "agent.run", target: null, input: { ai: "judge" }, replaced: false, result: { found: true, durationMs: 3200 }, code: null, failed: false,
      usage: { model: "haiku(low)", costUsd: 0.0038 }, at: "2026-12-13T00:52:01.000Z" },
    { name: "tasks.create", target: "T2", input: { title: "Register the guidance" }, replaced: false, result: { taskId: "T2" }, code: null, failed: false,
      usage: null, at: "2026-12-13T00:52:05.000Z" },
  ];
  const detail: RunDetail = {
    ...first, runStartedAt: "2026-12-13T00:52:04.000Z", operations, report: "Continues T2", output: { stdout: "done", stderr: "" },
    event: { ...first.event, at: first.at, title: "T1 instruction", fields: [["task", "T1"], ["action", "sent"], ["by", "user"]], description: "Please register the reusable check." },
  };
  queryClient.setQueryData(["automation-run", data.info.root, "A1", 42, `${data.info.automationsVersion} ${madeTasksKey(data.tasks, "A1")}`], detail);
  queryClient.setQueryData(["automation", data.info.root, "A1", data.info.automationsVersion, madeTasksKey(data.tasks, "A1")], one);
}

function RunTab() {
  const [view, show] = useState<AutomationView>({ pane: "log", run: 42 });
  return <AutomationWindow id="A1" mode="embedded" tab={{ view, show }} />;
}
const runTab = (data: ReturnType<typeof screenData>) => render(<TestWorkspace data={data}><RunTab /></TestWorkspace>);

test("the run tab says what the run left, what started it and why it went on, and leads to its automation", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  runTab(data);
  const page = document.querySelector('[data-run-page="42"]')!;
  for (const said of ["Register the guidance", "Please register the reusable check.", "reusable guidance found", "haiku(low)"]) expect(page.textContent).toContain(said);
  expect(page.querySelector('[data-run-task="T2"]')).toBeTruthy();
  fireEvent.click(page.querySelector("[data-run-automation]")!);
  expect(document.querySelector("[data-run-page]")).toBeNull();
  expect(document.querySelector('[data-automation-pane="log"]')?.getAttribute("aria-current")).toBe("page");
});

test("a task named in the run's report opens when pressed", () => {
  pointerCanHover();
  const data = screenData(tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2" })] }));
  seedRun(data);
  runTab(data);
  fireEvent.click(document.querySelector('[data-run-report-body] [data-task-reference="T2"]')!);
  expect(useViewStore.getState()).toMatchObject({ selected: "T2" });
});

test("on wide screens in the automations or analysis face, openInboxAutomationRun opens the automation window", () => {
  act(() => openAutomations());
  act(() => openInboxAutomationRun("T2", "A7", { pane: "log", run: 1 }));
  expect(useViewStore.getState().automation).toEqual({ id: "A7", pane: "log", run: 1 });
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

test("presentRunDetail avoids repeating headline failure text in window drawer while preserving source location", () => {
  const errMsg = "Cannot read properties of undefined";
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
