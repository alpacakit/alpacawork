import { useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { automationAddress, viewerTarget } from "../src/domain/viewer-target";
import { automation, listOf, result, run, runWhole, seedAutomations, seedResults, seedRunWhole, seedRunWork, version } from "./automation-fixture";
import { dto, pointerCanHover, screenData, taskFixture, TestWorkspace, tree, userBall } from "./fixtures";
import { fakeNavigation, sessionHistory } from "./navigation-fake";
import { HeadScope } from "../src/components/ui/head-action";
import { queryClient } from "../src/data/query-client";
import { madeTasksKey } from "../src/features/automations/data";
import { openAutomation, showAutomationsFace } from "../src/features/automations/open";
import { AutomationWindow } from "../src/features/automations/AutomationWindow";
import type { AutomationView } from "../src/features/automations/place";
import { presentRunDetail } from "../src/features/automations/run-presentation";
import type { Operation } from "../src/features/automations/shape";
import { openInboxAutomationRun } from "../src/features/inbox/state";
import { Workbench } from "../src/features/shell/Workbench";
import { onPersonMove } from "../src/lib/history";
import { useViewStore } from "../src/state/view-store";
import type { ViewerPosition } from "../src/state/history-step";
import { ViewerReadingScope } from "../src/features/reader/viewer/reading";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => {
  cleanup();
  queryClient.clear();
  useViewStore.setState(useViewStore.getInitialState());
  vi.unstubAllGlobals();
});

test("automation addresses parse and round-trip", () => {
  expect(viewerTarget("automation:A1/42")).toEqual({ kind: "automation", automationId: "A1", run: 42 });
  expect(viewerTarget("automation:A12")).toEqual({ kind: "automation", automationId: "A12" });
  expect(viewerTarget("automation:A1?pane=about")).toEqual({ kind: "automation", automationId: "A1", pane: "about" });
  expect(viewerTarget("automation:A0")).toBeNull();
  expect(viewerTarget("automation:bad")).toBeNull();
  expect(automationAddress("A1", { run: 42 })).toBe("automation:A1/42");
  expect(automationAddress("A1")).toBe("automation:A1");
  expect(automationAddress("A1", { pane: "about" })).toBe("automation:A1?pane=about");
  expect(automationAddress("A1", { pane: "log", run: 42 })).toBe("automation:A1/42");
});

const taskEventVersion = () => {
  const base = version();
  return { ...base, docs: { ...base.docs, run: { ...base.docs.run, summary: "Registers reusable guidance as a task" } },
    facts: { ...base.facts, when: { on: [{ event: "request" as const, before: false, where: {} }], filter: null } } };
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
  seedRunWhole(data, runWhole(first, { runStartedAt: "2026-12-13T00:52:04.000Z", operations, report: "Continues T2", output: { stdout: "done", stderr: "" }, newer: 43, older: 41,
    event: { ...first.event, at: first.at, title: "T1 instruction", fields: [["task", "T1"], ["action", "sent"], ["by", "user"]], description: "Please register the reusable check." } }));
  seedRunWork(data, "A1", 42, []);
  queryClient.setQueryData(["automation", data.info.root, "A1", data.info.automationsVersion, madeTasksKey(data.tasks, "A1")], one);
}

function RunTab({ from = 42 }: { from?: number }) {
  const [view, show] = useState<AutomationView>({ pane: "log", run: from });
  return <AutomationWindow id="A1" mode="embedded" tab={{ view, show, headed: true }} />;
}
const runTab = (data: ReturnType<typeof screenData>) => render(<TestWorkspace data={data}><RunTab /></TestWorkspace>);

const pressed = (selector: string) => fireEvent.click(document.querySelector(selector)!);
const text = (selector: string) => document.querySelector(selector)?.textContent;

test("a skipped run's row says it was skipped, and which task was not over", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  seedResults(data, { automation: "A1" }, [result(run(44, { automationId: "A1", state: "skipped", reasonKind: "previous_task_active", reasonText: "T2", summary: null }))], "A1");
  render(<TestWorkspace data={data}><AutomationWindow id="A1" mode="embedded" tab={{ view: { pane: "log" }, show: () => {}, headed: true }} /></TestWorkspace>);
  expect(text("[data-result=skipped] [data-result-open]")).toBe("The previous task T2 was not over yet");
  expect(text("[data-result=skipped] [data-result-state]")).toBe("Skipped");
});

test("a run says what it left, what started it and why it went on, and its automation's name leads to its results", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  runTab(data);
  const page = document.querySelector('[data-run-page="42"]')!;
  expect(page.querySelector('[data-run-task="T2"]')).toBeTruthy();
  // How it went waits folded, as there is something else to read.
  expect(page.textContent).not.toContain("reusable guidance found");
  pressed("[data-run-record] button");
  for (const said of ["Register the guidance", "Please register the reusable check.", "reusable guidance found", "haiku(low)"]) expect(page.textContent).toContain(said);
  expect(text("[data-run-number]")).toBe("Run #42");
  expect(text("[data-run-automation]")).toBe("Register reusable guidance");
  pressed("[data-run-automation]");
  expect(document.querySelector("[data-run-page]")).toBeNull();
  expect(document.querySelector('[data-automation-pane="log"]')?.getAttribute("aria-current")).toBe("page");
});

test("a run says once whose it is and which: on its page, or in the heading of the panel over it", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  const page = <AutomationWindow id="A1" mode="embedded" tab={{ view: { pane: "log", run: 42 }, show: () => {} }} />;
  const beside = render(<TestWorkspace data={data}>{page}</TestWorkspace>);
  expect(text("[data-run-automation]")).toBe("Register reusable guidance");
  expect(text("[data-run-number]")).toBe("Run #42");
  beside.unmount();
  render(<TestWorkspace data={data}><HeadScope>{page}</HeadScope></TestWorkspace>);
  expect(text("[data-run-automation]")).toBe("Register reusable guidance");
  expect(document.querySelector("[data-run-number]")).toBeNull();
});

test("the window steps to the run after or before, as the server names them", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  seedRunWhole(data, runWhole(run(43, { automationId: "A1", state: "failed", summary: null, reasonKind: "program_failed", reasonText: "boom" }), { older: 42 }));
  runTab(data);
  pressed('[data-run-step="up"]');
  expect(document.querySelector('[data-run-page="43"]')).toBeTruthy();
  expect(document.querySelector<HTMLButtonElement>('[data-run-step="up"]')!.disabled).toBe(true);
  // A failed run has nothing to read but how it went: that stands open.
  expect(document.querySelector("[data-run-failed]")).toBeTruthy();
  expect(text("[data-run-page]")).toContain("boom");
  pressed('[data-run-step="down"]');
  expect(document.querySelector('[data-run-page="42"]')).toBeTruthy();
});

test("a failed run names the next run still ahead, never one that has passed, and none while it is off", () => {
  const data = screenData(tree({ tasks: [] }));
  const day = 86_400_000, past = new Date(Date.now() - 3 * day).toISOString(), ahead = new Date(Date.now() + 5 * day).toISOString();
  const said = (next: string[], enabled = true) => {
    const one = automation({ id: "A1", name: "Morning report", project: null, enabled, next });
    seedAutomations(data, listOf([one]));
    const failed = run(43, { automationId: "A1", state: "failed", summary: null, reasonKind: "program_failed", reasonText: "boom" });
    seedResults(data, { automation: "A1" }, [result(failed)], "A1");
    seedRunWhole(data, runWhole(failed, {}));
    const { unmount } = render(<TestWorkspace data={data}><RunTab from={43} /></TestWorkspace>);
    const words = text("[data-run-failed]");
    unmount();
    return words;
  };
  const upcoming = said([ahead]);
  expect(upcoming).toContain("Next run");
  expect(said([past, ahead])).toBe(upcoming);
  expect(said([past])).not.toContain("Next run");
  expect(said([ahead], false)).not.toContain("Next run");
});

test("a run on words on their way says what it did with them, above how it went", () => {
  const data = screenData(tree({ tasks: [] })), passing = (number: number, extra: Parameters<typeof runWhole>[1]) => seedRunWhole(data, runWhole(run(number, { automationId: "A1", ...extra }), extra));
  const one = automation({ id: "A1", name: "Tidy words", project: null });
  seedAutomations(data, listOf([one]));
  const words = { text: "Hello  there" };
  const runs = [run(3, { automationId: "A1", passed: "rejected" }), run(2, { automationId: "A1", passed: "unchanged" }), run(1, { automationId: "A1", passed: "changed" })];
  seedResults(data, { automation: "A1" }, runs.map(each => result(each)), "A1");
  passing(3, { passed: "rejected", received: words, returned: { rejected: "No names, please" }, older: 2 });
  passing(2, { passed: "unchanged", received: words, newer: 3, older: 1 });
  passing(1, { passed: "changed", received: words, returned: { text: "Hello there" }, newer: 2 });
  render(<TestWorkspace data={data}><RunTab from={3} /></TestWorkspace>);
  expect(text("[data-run-state]")).toContain("Sent back to the AI");
  expect(text('[data-run-pass="rejected"]')).toContain("No names, please");
  pressed('[data-run-step="down"]');
  expect(text("[data-run-state]")).toContain("No change");
  expect(text('[data-run-pass="unchanged"]')).toContain("Hello  there");
  pressed('[data-run-step="down"]');
  expect(text("[data-run-state]")).toContain("Changed and passed on");
  expect(document.querySelector('[data-run-pass="changed"]')).toBeTruthy();
});

test("what a task of the run asks stands over the page, and leads to the task", () => {
  pointerCanHover();
  const data = screenData(tree({ tasks: [dto({ id: "T1" }), taskFixture({ id: "T2", state: "waiting", ball: userBall("question", "L1", "2026-12-13T01:00:00.000Z", { questionId: "L1" }) })] }));
  seedRun(data);
  runTab(data);
  expect(text('[data-run-turn="T2"]')).toContain("Waiting for your answer");
  // The band is the one way to the task: the head of its words is no second one.
  expect(document.querySelector('[data-run-task="T2"]')).toBeTruthy();
  expect(document.querySelector('[data-run-task="T2"] button')).toBeNull();
  pressed("[data-run-answer]");
  expect(useViewStore.getState()).toMatchObject({ selected: "T2" });
});

test("what came of a run's work stands there once all of it is read", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2" })] }));
  seedRun(data);
  queryClient.removeQueries({ queryKey: ["automation-run-work"] });
  let answer!: (response: Response) => void;
  const asked = vi.spyOn(globalThis, "fetch").mockImplementation(url => new Promise(done => { if (String(url).includes("automation/run/work")) answer = done; }));
  runTab(data);
  for (const part of ["[data-run-changed]", "[data-run-report]", "[data-run-record]"]) expect(document.querySelector(part)).toBeNull();
  answer(Response.json({ tasks: [{ id: "T2", words: { as: "result", title: "Registered", text: "It is in the list now." }, made: [] }] }));
  await vi.waitFor(() => expect(text('[data-run-report="T2"]')).toContain("It is in the list now."));
  for (const part of ["[data-run-changed]", "[data-run-record]"]) expect(document.querySelector(part)).toBeTruthy();
  asked.mockRestore();
});

test("a run says what its task reported and lists what it made, and says so where neither could be read", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2" })] }));
  seedRun(data);
  seedRunWork(data, "A1", 42, [{ id: "T2", words: { as: "result", title: "Registered", text: "It is in the list now." }, made: [{ id: "D7", name: "The list", versioned: true }] }]);
  runTab(data);
  expect(text('[data-run-report="T2"]')).toContain("It is in the list now.");
  expect(text("[data-run-made]")).toContain("The list");
  cleanup();
  queryClient.removeQueries({ queryKey: ["automation-run-work"] });
  const asked = vi.spyOn(globalThis, "fetch").mockImplementation(url =>
    String(url).includes("automation/run/work") ? Promise.resolve(new Response("{}", { status: 500 })) : new Promise(() => {}));
  runTab(data);
  await vi.waitFor(() => expect(text("[data-run-page]")).toContain("Could not load details for this run"));
  asked.mockRestore();
});

test("a task that waits on the reader says so over what the run did with a value, and that it goes on over that it is done", () => {
  const data = screenData(tree({ tasks: [taskFixture({ id: "T2", state: "waiting", ball: userBall("question", "L1", "2026-12-13T01:00:00.000Z", { questionId: "L1" }) })] }));
  seedAutomations(data, listOf([automation({ id: "A1", name: "Tidy words", project: null })]));
  const tasks = [{ id: "T2", title: "Ask about it", state: "waiting" }];
  const runs = [run(2, { automationId: "A1", passed: "changed", phase: "background" }), run(1, { automationId: "A1", passed: "changed", phase: "background", tasks })];
  seedResults(data, { automation: "A1" }, runs.map(each => result(each)), "A1");
  for (const each of runs) seedRunWhole(data, runWhole(each, { newer: each.number === 1 ? 2 : null, older: each.number === 2 ? 1 : null }));
  render(<TestWorkspace data={data}><RunTab from={1} /></TestWorkspace>);
  expect(document.querySelector("[data-run-state] [data-result-mark]")!.getAttribute("data-result-mark")).toBe("question");
  pressed('[data-run-step="up"]');
  expect(document.querySelector("[data-run-state] [data-result-mark]")!.getAttribute("data-result-mark")).toBe("underway");
});

test("runs that came to the same are a page each, reached from any of them", () => {
  const data = screenData(tree({ tasks: [] }));
  seedAutomations(data, listOf([automation({ id: "A1", name: "Watch", project: null })]));
  const at = (minute: number) => `2026-12-13T00:${minute}:00.000Z`, each = (number: number, minute: number) => run(number, { automationId: "A1", at: at(minute) });
  seedResults(data, { automation: "A1" }, [result(each(3, 30), { runs: [[3, at(30)], [2, at(20)], [1, at(10)]], count: 3 })], "A1");
  for (const [number, minute] of [[3, 30], [2, 20], [1, 10]] as const) seedRunWhole(data, runWhole(each(number, minute)));
  render(<TestWorkspace data={data}><RunTab from={3} /></TestWorkspace>);
  pressed("[data-run-times] button");
  expect(document.querySelectorAll("[data-run-time]")).toHaveLength(3);
  pressed('[data-run-time="1"]');
  expect(document.querySelector('[data-run-page="1"]')).toBeTruthy();
  expect(text("[data-run-number]")).toBe("Run #1");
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
  act(() => showAutomationsFace());
  act(() => openInboxAutomationRun("T2", "A7", { pane: "log", run: 1 }));
  expect(useViewStore.getState().automation).toEqual({ id: "A7", pane: "log", run: 1 });
  expect(useViewStore.getState().view).toBeNull();
});

test("presentRunDetail separates condition and run agent.run by runStartedAt and avoids duplicating failed operation errors", () => {
  const base = run(5, {
    automationId: "A1", at: "2026-12-13T00:52:00.000Z", state: "failed", summary: null,
    reasonKind: "invalid", reasonText: null, error: { code: "invalid", message: null, file: null, line: null },
  });
  const detail = runWhole(base, {
    runStartedAt: "2026-12-13T00:52:03.000Z",
    operations: [
      { name: "agent.run", target: null, input: null, replaced: false, result: { ok: true }, code: null, failed: false, usage: null, at: "2026-12-13T00:52:01.000Z" },
      { name: "agent.run", target: null, input: null, replaced: false, result: { note: "in run" }, code: null, failed: false, usage: null, at: "2026-12-13T00:52:04.000Z" },
      { name: "tasks.list", target: null, input: null, replaced: false, result: [], code: null, failed: false, usage: null, at: "2026-12-13T00:52:04.500Z" },
      { name: "coordinator.getContext", target: null, input: null, replaced: false, result: { hasMemo: true, messageCount: 1, truncated: false }, code: null, failed: false, usage: null, at: "2026-12-13T00:52:04.700Z" },
      { name: "destinations.get", target: "status (status.example.com)", input: null, replaced: false, result: { status: 200 }, code: null, failed: false, usage: null, at: "2026-12-13T00:52:04.800Z" },
      { name: "tasks.create", target: null, input: null, replaced: false, result: null, code: "invalid", failed: true, usage: null, at: "2026-12-13T00:52:05.000Z" },
    ],
    event: { ...base.event, fields: [["task", "T1"]] },
  });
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
  const exceptionRun = runWhole(base, { event: { ...base.event, fields: [["task", "T15"]] } });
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
  const timeoutRun = runWhole(timeoutBase, { event: { ...timeoutBase.event, fields: [["task", "T15"]] } });
  expect(presentRunDetail(timeoutRun, "Stopped because the time limit was reached", {
    headline: "Stopped because the time limit was reached",
  }).errorBanner).toBeNull();
  expect(presentRunDetail(timeoutRun, "Stopped because the time limit was reached").errorBanner).toEqual({
    message: "Stopped because the time limit was reached",
  });
});

test("a run read again as its automation moves stays on the page until the answer is here", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  const { rerender } = runTab(data), shown = document.querySelector("[data-run-page]")!, before = shown.textContent;
  expect(before).toContain("Continues T2");
  const asked = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  rerender(<TestWorkspace data={{ ...data, info: { ...data.info, automationsVersion: "moved" } }}><RunTab /></TestWorkspace>);
  expect(asked.mock.calls.some(([url]) => String(url).includes("automation/run/get"))).toBe(true);
  expect(document.querySelector("[data-run-page]")).toBe(shown);
  expect(shown.textContent).toBe(before);
  asked.mockRestore();
});

test("a run stands as it was left, whether the tab comes back to it or it is pressed again", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  let kept: ViewerPosition | undefined;
  const tab = { read: () => kept, note: (change: Partial<ViewerPosition>) => { kept = { ...kept, ...change }; } };
  const shown = () => render(<TestWorkspace data={data}><ViewerReadingScope value={tab}><RunTab /></ViewerReadingScope></TestWorkspace>);
  const area = () => document.querySelector<HTMLElement>("[data-automation-content]")!;
  const unfolded = () => document.querySelector("[data-run-record] button")!.getAttribute("aria-expanded");
  const left = shown();
  expect(unfolded()).toBe("false");
  pressed("[data-run-record] button");
  area().scrollTop = 120;
  fireEvent.scroll(area());
  left.unmount();
  shown();
  expect(unfolded()).toBe("true");
  expect(area().scrollTop).toBe(120);
  // From its automation's results, the same run stands there too.
  pressed("[data-run-automation]");
  pressed('[data-automation-run="A1:42"] [data-result-open]');
  expect(unfolded()).toBe("true");
  expect(area().scrollTop).toBe(120);
});

test("a run in the window over the page stands as it was left after Back", async () => {
  history.replaceState(null, "", "/");
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  const asked = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  const unfolded = () => document.querySelector("[data-run-record] button")?.getAttribute("aria-expanded");
  act(() => openAutomation("A1", { pane: "log", run: 42 }));
  await waitFor(() => expect(unfolded()).toBe("false"));
  pressed("[data-run-record] button");
  expect(unfolded()).toBe("true");
  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  await waitFor(() => expect(unfolded()).toBeUndefined());
  act(() => history.back());
  await waitFor(() => expect(unfolded()).toBe("true"));
  asked.mockRestore();
});

test("the results stand where they were read, by Back and by the automation's name", async () => {
  sessionHistory();
  fakeNavigation();
  // As a browser does between two listeners of one event, what the first changed is drawn before the next runs.
  onPersonMove(() => {})();
  const drawn = () => flushSync(() => {});
  addEventListener("popstate", drawn);
  onTestFinished(() => removeEventListener("popstate", drawn));
  history.replaceState(null, "", "/?automation=A1");
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  const asked = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  const area = () => document.querySelector<HTMLElement>("[data-automation-content]")!, onRun = () => !!document.querySelector("[data-run-record]");
  for (const back of [() => history.back(), () => pressed("[data-run-automation]")]) {
    await waitFor(() => expect(document.querySelector('[data-automation-run="A1:42"] [data-result-open]')).toBeTruthy());
    area().scrollTop = 120;
    fireEvent.scroll(area());
    pressed('[data-automation-run="A1:42"] [data-result-open]');
    await waitFor(() => expect(onRun()).toBe(true));
    expect(area().scrollTop).toBe(0);
    await act(async () => { back(); await new Promise(resolve => setTimeout(resolve, 20)); });
    await waitFor(() => expect(onRun()).toBe(false));
    expect(area().scrollTop).toBe(120);
  }
  asked.mockRestore();
});

test("a run on its way names its automation and holds the shape it will stand in", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedRun(data);
  queryClient.removeQueries({ predicate: query => JSON.stringify(query.queryKey).includes("automation-run") });
  const asked = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  runTab(data);
  const waiting = document.querySelector("[data-run-waiting]")!;
  expect(waiting.textContent).toContain("Register reusable guidance");
  expect(waiting.textContent).toContain("Run #42");
  for (const shape of ["runTitle", "runParts"]) expect(waiting.querySelector(`[data-skeleton="${shape}"]`)).toBeTruthy();
  asked.mockRestore();
});
