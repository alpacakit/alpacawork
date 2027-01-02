import { useState } from "react";
import { automationResults, type AutomationPane } from "../src/features/automations/place";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { guideStage } from "../src/features/guide/guide-state";
import { GUIDES } from "../src/features/guide/guides";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { SAMPLE_PROJECT_NAME } from "@alpacawork/contract";
import { ApiError } from "../src/data/client";
import { api, receiveFullIndex } from "../src/data/resources";
import { queryClient } from "../src/data/query-client";
import { formatLogTime } from "../src/domain/time";
import { useDialogStore } from "../src/state/dialog-store";
import { useViewStore } from "../src/state/view-store";
import { TaskActionSlot } from "../src/features/coordinator/task-action-slot";
import { AutomationList } from "../src/features/automations/AutomationList";
import { AutomationsFace } from "../src/features/automations/AutomationsFace";
import { AutomationWindow } from "../src/features/automations/AutomationWindow";
import { useFocusBeforeOn } from "../src/features/automations/open";
import { SurfaceShown } from "../src/features/inbox/desk-tabs";
import { HomeTaskList } from "../src/features/inbox/HomeTaskList";
import { AutomationAttentionRows } from "../src/features/automations/AttentionRows";
import { automationsMoved, automationsValues, readAutomations } from "../src/features/automations/place";
import { approvalChoices, shortenProjectName } from "../src/features/automations/approval-data";
import { whenText } from "../src/features/automations/words";
import { automation, listOf, run, result, seedAutomations, seedOne, seedResults, serverPreview, serverRun, serverCandidate, version } from "./automation-fixture";
import type { Version } from "../src/features/automations/shape";
import { dto, indexOf, logEntry, pointerCanHover, project, run as taskRun, screenData, TestWorkspace, tree } from "./fixtures";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
/** The window as a tab beside a task holds it. */
function TabbedWindow({ id }: { id: string }) {
  const [view, show] = useState(automationResults);
  return <AutomationWindow id={id} mode="embedded" tab={{ view, show }} />;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); queryClient.clear(); useViewStore.setState(useViewStore.getInitialState()); useDialogStore.setState(useDialogStore.getInitialState()); });
const text = (selector: string) => document.querySelector(selector)?.textContent ?? null;
const rows = (group: string) => [...document.querySelectorAll(`[data-automation-group="${group}"] [data-automation-row]`)].map(row => row.getAttribute("data-automation-row"));

// It failed, and a run skipped for another reason came after: the failure is said by the run that failed.
const failing = automation({ id: "A7", name: "Weekly fixes",
  attention: [{ kind: "failed", at: "2026-11-27T00:33:00.000Z", run: 4, reasonKind: "ai_unavailable", reasonText: null }],
  lastRun: run(5, { automationId: "A7", state: "skipped", reasonKind: "daily_limit", summary: null, at: "2026-11-27T00:40:00.000Z" }) });
const fine = automation({ id: "A2", name: "Morning" });
const draft = automation({ id: "A9", name: "Findings", enabled: false, everEnabled: false, needsBeforeEnable: true, live: null });
const switchedOff = automation({ id: "A10", name: "Paused", enabled: false, everEnabled: true });

test("the table puts those asking for a look first, shows the run that failed, and marks a draft by its name", () => {
  const data = screenData();
  seedAutomations(data, listOf([fine, failing, draft, switchedOff]));
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);
  expect([rows("attention"), rows("on"), rows("rest")]).toEqual([["A7"], ["A2"], ["A9", "A10"]]);
  expect(document.querySelector('[data-automation-row="A7"] [data-automation-last] [data-automation-attention="runs.state.failed"]')?.textContent)
    .toContain(formatLogTime("2026-11-27T00:33:00.000Z", "en"));
  expect(document.querySelector('[data-automation-row="A9"] [data-automation-mark="draft"]')).not.toBeNull();
  // Its switch and group heading already say a row is off.
  expect(document.querySelector('[data-automation-row="A10"] [data-automation-mark]')).toBeNull();
  const attention = document.querySelector('[data-automation-group="attention"] button[aria-expanded]')!;
  fireEvent.click(attention);
  expect(rows("attention")).toEqual([]);
  fireEvent.click(attention);
  expect(rows("attention")).toEqual(["A7"]);
});

test("one pressed on the home opens in the reader's window over the home, never moving to the automations face", () => {
  const data = screenData();
  seedAutomations(data, listOf([fine, failing]));
  render(<TestWorkspace data={data}><AutomationAttentionRows /></TestWorkspace>);
  expect([...document.querySelectorAll("[data-home-automation]")].map(row => row.getAttribute("data-home-automation"))).toEqual(["A7"]);
  act(() => fireEvent.click(document.querySelector('[data-home-automation="A7"] button')!));
  expect([useViewStore.getState().automation, useViewStore.getState().automations]).toEqual([{ id: "A7", pane: "log" }, null]);
});

const opened = (id: string, pane: AutomationPane = "about") => { useViewStore.setState({ automation: { id, pane } }); };
const windowOn = (data: ReturnType<typeof screenData>, id: string) =>
  render(<TestWorkspace data={data}><TaskActionSlot /><AutomationWindow id={id} mode="embedded" /></TestWorkspace>);

test("going on to an automation not read yet moves the head at once and keeps what was read until it is", async () => {
  const data = screenData();
  seedAutomations(data, listOf([fine, switchedOff]));
  opened("A2");
  queryClient.removeQueries({ queryKey: ["automation", data.info.root, "A10"] });
  vi.spyOn(api, "request").mockImplementation(() => new Promise(() => {}));
  const at = (id: string) => <TestWorkspace data={data}><TaskActionSlot /><AutomationWindow id={id} mode="embedded" /></TestWorkspace>;
  const { rerender } = render(at("A2"));
  rerender(at("A10"));
  expect(text("[data-automation-id]")).toContain("A10");
  expect([...document.querySelectorAll("[data-automation-content] [data-reader-title]")].map(title => title.textContent)).toEqual(["Morning"]);
  act(() => seedOne(data, switchedOff));
  await waitFor(() => expect([...document.querySelectorAll("[data-automation-content] [data-reader-title]")].map(title => title.textContent)).toEqual(["Paused"]));
});

test("a failure is explained in the settings and by its run, which reads its record only once opened", async () => {
  const data = screenData();
  const failed = run(4, { automationId: failing.id, state: "failed", httpStatus: 503, reasonKind: "program_failed" });
  const one = { ...failing, attention: [{ kind: "failed" as const, at: failed.at, run: failed.number, reasonKind: "program_failed",
    reasonText: null, httpStatus: 503, destinationFailed: true }] };
  seedAutomations(data, listOf([one]), { [one.id]: [failed] });
  // What it is asked for beside the run's record is still on its way.
  const read = vi.spyOn(api, "request").mockImplementation(async path => path.includes("automation/run/results") ? new Promise(() => {}) : { run: { ...serverRun(4, "live"), state: "failed", report: "Synthetic delivery report" }, tasks: [], event: null });
  opened(one.id);
  windowOn(data, one.id);
  expect(text("[data-automation-failure-reason]")).toContain("503");
  fireEvent.click(document.querySelector('[data-automation-pane="log"]')!);
  expect(read.mock.calls.filter(([path]) => path.includes("automation/run/get"))).toHaveLength(0);
  fireEvent.click(document.querySelector("[data-result-open]")!);
  await waitFor(() => expect(text('[data-run-page="4"]')).toContain("Synthetic delivery report"));
  expect(useViewStore.getState().automation).toEqual({ id: one.id, pane: "log", run: 4 });
});

test("a draft is turned on from its before-on band, and the switch in the head leads there without turning it on", async () => {
  const data = screenData();
  seedAutomations(data, listOf([draft]));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });

    return new Promise(() => {});
  });
  opened("A9");
  windowOn(data, "A9");
  fireEvent.click(document.querySelector("[data-automation-toggle]")!);
  await waitFor(() => expect(document.activeElement).toBe(document.querySelector("[data-automation-band-act]")));
  expect(document.querySelector("[data-automation-toggle-confirm]")).toBeNull();
  expect(sent.some(call => call.path.includes("automation/enable"))).toBe(false);
  expect(document.querySelector('[data-automation-band="before-on"] [data-automation-try]')).not.toBeNull();
  fireEvent.click(document.querySelector("[data-automation-band-act]")!);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/enable"))?.body).toEqual({ automation: "A9", expectedHash: draft.hash, reason: "" }));
});

test("a new version waits beside the one running, what differs marked; dropping it puts back the one running", async () => {
  const live = version({ digest: "sha256:" + "1".repeat(64), docs: { run: { summary: "Asks when 1 or more wait", body: "", params: [], returns: null, throws: [] }, condition: null } });
  const latest = version({ digest: "sha256:" + "2".repeat(64), docs: { run: { summary: "Asks when 3 or more wait", body: "", params: [], returns: null, throws: [] }, condition: null } });
  const waiting = automation({ id: "A3", latest, live, awaitingEnable: true, attention: [{ kind: "awaiting_enable", at: "2026-11-27T07:10:00.000Z", run: null, reasonKind: null, reasonText: null }] });
  const data = screenData();
  seedAutomations(data, listOf([waiting]));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });

    if (path.includes("automation/pull")) return { files: [{ path: "main.ts", source: path.includes(encodeURIComponent(live.digest)) ? "old()\n" : "new()\n" }] };
    return new Promise(() => {});
  });
  opened("A3");
  windowOn(data, "A3");
  expect([...document.querySelectorAll('[data-automation-band="awaiting"] [data-diff-piece]')].map(mark => mark.textContent)).toEqual(["1", "3"]);
  fireEvent.click(document.querySelector("[data-automation-diff]")!);
  await waitFor(() => expect(text('[data-automation-source-diff] [data-line="del"]')).toContain("old()"));
  expect(text('[data-automation-source-diff] [data-line="add"]')).toContain("new()");
  expect(useViewStore.getState().automation?.pane).toBe("about");
  fireEvent.click(document.querySelector('[data-automation-band="awaiting"] [data-automation-reason]')!);
  expect(document.querySelector<HTMLInputElement>('[data-automation-band="awaiting"] [data-change-reason-input]')).not.toBeNull();
  // Asked once before it goes: nothing is sent until the dialog is confirmed.
  fireEvent.click(document.querySelector("[data-automation-discard]")!);
  expect(sent.some(call => call.path.includes("automation/restore"))).toBe(false);
  const discardYes = document.querySelector<HTMLButtonElement>("[data-automation-discard-yes]")!;
  expect(discardYes.disabled).toBe(false);
  fireEvent.click(discardYes);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/restore"))?.body).toEqual({ automation: "A3", expectedHash: waiting.hash, version: live.digest, reason: "" }));
});

test("the code tab can show a saved version and compare it with the running version", async () => {
  const saved = (digit: string) => version({ digest: digit.repeat(64), savedAt: `2026-11-2${digit}T05:00:00.000Z` });
  const old = saved("1"), live = saved("2"), latest = saved("3");
  const waiting = automation({ id: "A3", latest, live, awaitingEnable: true });
  const data = screenData();
  seedAutomations(data, listOf([waiting]));
  const sources = new Map([[old.digest, "first()\n"], [live.digest, "running()\n"], [latest.digest, "latest()\n"]]);
  vi.spyOn(api, "request").mockImplementation(async (path: string) => {
    const route = new URL(path, "http://localhost");
    if (route.pathname.endsWith("automation/versions")) return { versions: [latest, live, old].map(({ digest, savedAt, savedBy, facts }, index) =>
      ({ digest, savedAt, savedBy, number: 3 - index, timeoutMinutes: facts.limits.timeoutMinutes })) };
    if (route.pathname.endsWith("automation/pull")) return { files: [{ path: "main.ts", source: sources.get(route.searchParams.get("version")!) }] };
    return new Promise(() => {});
  });
  opened(waiting.id);
  windowOn(data, waiting.id);
  fireEvent.click(document.querySelector('[data-automation-pane="code"]')!);
  await waitFor(() => expect(text("[data-automation-source]")).toContain("latest()"));
  const select = document.querySelector<HTMLSelectElement>("[data-automation-versions]")!;
  expect([...select.options].map(option => [option.value, option.dataset.versionStatus]))
    .toEqual([[latest.digest, "pending"], [live.digest, "live"], [old.digest, undefined]]);
  expect(select.value).toBe(latest.digest);
  fireEvent.change(select, { target: { value: old.digest } });
  await waitFor(() => expect(text("[data-automation-source]")).toContain("first()"));
  fireEvent.click(document.querySelector("[data-automation-compare]")!);
  await waitFor(() => expect(text('[data-automation-source-diff] [data-line="del"]')).toContain("running()"));
  expect(text('[data-automation-source-diff] [data-line="add"]')).toContain("first()");
});

test("switching to a saved version makes it the latest and turns it on, unless a destination is missing", async () => {
  const live = version({ digest: "2".repeat(64) }), mine = version({ digest: "1".repeat(64) });
  const unready = version({ digest: "3".repeat(64), missingDestinations: ["team"] });
  const running = automation({ id: "A3", latest: live, live });
  const server = (latest: typeof live, on: typeof live, hash: string) => {
    const { schedule: _schedule, next: _next, ...rest } = running as typeof running & { schedule?: unknown; next?: unknown };
    const side = (item: typeof live) => ({ ...item, savedBy: { kind: "human" }, sourceRequest: null, outsideEffects: [], preview: null });
    return { automation: { ...rest, hash, latest: side(latest), live: side(on), lastEnabled: { digest: on.digest, docs: on.docs },
      hook: { exists: false }, pendingSignal: null, lastRun: null, nextAt: null, failureDetails: null } };
  };
  const data = screenData();
  seedAutomations(data, listOf([running]));
  const sent: { act: string; body: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    const { pathname } = new URL(path, "http://localhost");
    if (pathname.endsWith("automation/versions")) return { versions: [live, mine, unready].map(({ digest, savedAt }, index) =>
      ({ digest, savedAt, savedBy: { kind: index ? "human" : "system" }, number: 3 - index, timeoutMinutes: 10 })) };
    if (pathname.endsWith("automation/pull")) return { files: [{ path: "main.ts", source: "run()\n" }] };
    const act = pathname.split("/").at(-1)!;
    if (act !== "restore" && act !== "enable") return new Promise(() => {});
    sent.push({ act, body });
    if (act === "enable") return server(mine, mine, "e".repeat(64));
    return (body as { version: string }).version === mine.digest ? server(mine, live, "d".repeat(64)) : server(unready, mine, "f".repeat(64));
  });
  opened(running.id);
  windowOn(data, running.id);
  fireEvent.click(document.querySelector('[data-automation-pane="code"]')!);
  await waitFor(() => expect(document.querySelector<HTMLSelectElement>("[data-automation-versions]")?.options).toHaveLength(3));
  expect(document.querySelector("[data-automation-switch]")).toBeNull();
  const switchTo = async (digest: string) => {
    fireEvent.change(document.querySelector("[data-automation-versions]")!, { target: { value: digest } });
    fireEvent.click(document.querySelector("[data-automation-switch]")!);
    fireEvent.click(document.querySelector("[data-automation-switch-yes]")!);
    await waitFor(() => expect(document.querySelector("[data-automation-switch-yes]")).toBeNull());
  };
  await switchTo(mine.digest);
  expect(sent).toEqual([
    { act: "restore", body: { automation: "A3", expectedHash: running.hash, version: mine.digest, reason: "" } },
    { act: "enable", body: { automation: "A3", expectedHash: "d".repeat(64), reason: "" } },
  ]);
  sent.length = 0;
  await waitFor(() => expect(document.querySelector("[data-automation-versions]")).not.toBeNull());
  await switchTo(unready.digest);
  expect(sent.map(call => call.act)).toEqual(["restore"]);
});

test("selecting a trial event shows what will happen and confirms the exact preview", async () => {
  const data = screenData(tree());
  seedAutomations(data, listOf([fine]), { A2: [] });
  const sent: { path: string; body?: unknown; operationId?: string }[] = [];
  let attempts = 0, previews = 0;
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown, operationId?: string) => {
    sent.push({ path, body, operationId });
    if (path.includes("automation/trial-candidates")) return { candidates: [serverCandidate("s1")], example: { service: "api" }, trial: { directEffects: false } };
    if (path.includes("automation/preview")) return { trial: { directEffects: false }, preview: { ...serverPreview(++previews === 1 ? "s1" : "s1-fresh", previews === 1 ? "service is api" : "checked again", [{ name: "tasks.create", target: null, input: { title: "Check the API", instruction: "Verify the API response.", ai: null },
        request: false, httpStatus: null, code: null, outcome: "done" },
      { name: "folder.edit", target: null, input: { path: "memory.md" }, request: null, httpStatus: null, code: null, outcome: "done" }], "created"),
      judgments: [{ result: "API needs review", usage: { model: "haiku", costUsd: 0.01 }, durationMs: 51 }] } };
    if (path.endsWith("automation/try")) {
      if (++attempts === 1) throw new ApiError("Preview changed", "conflict", "reread", { kind: "automation_preview_expired" });
      if (attempts === 2) throw new ApiError("The server did not answer");
      return { number: 9 };
    }
    return new Promise(() => {});
  });
  opened("A2", "log");
  windowOn(data, "A2");
  fireEvent.click(document.querySelector("[data-automation-try]")!);
  const event = await waitFor(() => {
    const input = document.querySelector('[data-automation-try-event="s1"] input');
    expect(input).not.toBeNull();
    return input!;
  });
  expect(document.querySelector("[data-automation-try-result]")).toBeNull();
  fireEvent.click(event);
  await waitFor(() => expect(text('[data-automation-try-result] [data-automation-intent="tasks.create"]')).toContain("Check the API"));
  expect(text('[data-automation-try-result] [data-automation-intent="tasks.create"]')).toContain("Verify the API response.");
  expect(text("[data-automation-try-result]")).toContain("API needs review");
  expect(sent.filter(call => call.path.includes("automation/preview")).map(call => call.body)).toEqual([
    { automation: "A2", trial: true, version: fine.latest.digest, event: "s1" },
  ]);
  const execute = document.querySelector<HTMLButtonElement>("[data-automation-try-do]")!;
  expect(text('[data-automation-try-result] [data-automation-intent="folder.edit"]')).toBe("Write to the automation folder");
  expect(document.querySelector("[data-automation-try-real]")).not.toBeNull();
  const writes = () => sent.filter(call => call.path.endsWith("automation/try"));
  const reads = () => sent.filter(call => /automation\/(list|get|run\/results)\?/.test(call.path));
  const before = reads().length;
  fireEvent.click(execute);
  await waitFor(() => expect(document.querySelector("[data-automation-try-retry]")).not.toBeNull());
  expect(execute.disabled).toBe(true);
  expect(document.querySelector("[data-automation-try-result]")).toBeNull();
  fireEvent.click(execute);
  expect(writes()).toHaveLength(1);
  expect(reads()).toHaveLength(before);
  expect(writes()[0]?.body).toEqual({ automation: "A2", previewHash: "p-s1-run", receipt: "start" });
  fireEvent.click(document.querySelector("[data-automation-try-retry]")!);
  await waitFor(() => expect(text("[data-automation-try-result]")).toContain("checked again"));
  expect(sent.filter(call => call.path.includes("automation/trial-candidates"))).toHaveLength(1);
  expect(sent.filter(call => call.path.includes("automation/preview")).map(call => call.body)).toEqual(
    Array(2).fill({ automation: "A2", trial: true, version: fine.latest.digest, event: "s1" }));
  fireEvent.click(execute);
  await waitFor(() => expect(execute.textContent).toBe("Check"));
  expect(reads()).toHaveLength(before);
  fireEvent.click(execute);
  await waitFor(() => expect(useViewStore.getState().automation?.pane).toBe("log"));
  expect(writes()).toHaveLength(3);
  expect(writes()[1]?.body).toEqual({ automation: "A2", previewHash: "p-s1-fresh-run", receipt: "start" });
  expect(writes()[1]?.operationId).toBeTruthy();
  expect(writes()[2]).toEqual(writes()[1]);
  expect(reads().some(call => call.path.includes("automation/run/results"))).toBe(true);
});


test("trial choices reuse the opening candidates and each successful preview", async () => {
  const data = screenData(tree());
  seedAutomations(data, listOf([fine]), { A2: [] });
  const candidates = [
    { ...serverCandidate("s1"), title: "Request received", hasMore: true },
    { ...serverCandidate("s2"), title: "Request received", hasMore: true },
    serverCandidate("short"),
  ], example = { service: "api" };
  const trial = { directEffects: false };
  const result = (ref: string, reason: string) => ({ trial, preview: serverPreview(ref, reason, [], null, true) });
  const reads: string[] = [], expansions: string[] = [];
  let fail!: (error: Error) => void;
  let pending = true;
  const request = vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    if (path.includes("automation/trial-candidates")) return { candidates, example, trial };
    if (path.includes("automation/trial-candidate-detail")) {
      const ref = new URL(path, "http://localhost").searchParams.get("event")!;
      expansions.push(ref);
      return { title: candidates.find(candidate => candidate.ref === ref)!.title,
        fields: [["title", "Request received"], ["task", ref === "s1" ? "Assign to East" : "Assign to West"]] };
    }
    if (path.includes("automation/preview")) {
      const input = body as { event?: string };
      const ref = input.event ?? "written";
      reads.push(ref);
      if (ref === "s2" && pending) { pending = false; return new Promise((_, reject) => { fail = reject; }); }
      return result(ref, "passes " + ref);
    }
    return new Promise(() => {});
  });
  const candidateReads = () => request.mock.calls.filter(([path]) => path.includes("automation/trial-candidates")).length;
  const select = (ref: string) => fireEvent.click(document.querySelector(`[data-automation-try-event="${ref}"] input`)!);
  opened("A2", "log");
  windowOn(data, "A2");
  fireEvent.click(document.querySelector("[data-automation-try]")!);
  await waitFor(() => expect(document.querySelectorAll("[data-automation-try-event]")).toHaveLength(3));
  expect(reads).toEqual([]);
  expect(text('[data-automation-try-event="s1"]')).toContain("Request received");
  expect(text('[data-automation-try-event="s2"]')).toContain("Request received");
  const short = document.querySelector('[data-automation-try-candidate-expand="short"]');
  if (short) fireEvent.click(short);
  expect(expansions).toEqual([]);
  for (const [ref, assignment] of [["s1", "Assign to East"], ["s2", "Assign to West"]]) {
    const expand = document.querySelector(`[data-automation-try-candidate-expand="${ref}"]`)!;
    fireEvent.click(expand);
    await waitFor(() => expect(text(`[data-automation-try-event="${ref}"]`)).toContain(assignment));
    fireEvent.click(expand);
    fireEvent.click(expand);
    await waitFor(() => expect(text(`[data-automation-try-event="${ref}"]`)).toContain(assignment));
  }
  expect(expansions).toEqual(["s1", "s2"]);
  expect(reads).toEqual([]);
  expect(candidateReads()).toBe(1);
  select("s1");
  await waitFor(() => expect(text("[data-automation-try-result]")).toContain("passes s1"));
  select("s2");
  await waitFor(() => expect(reads).toEqual(["s1", "s2"]));
  expect(document.querySelector("[data-automation-try-result]")).toBeNull();
  expect(document.querySelector<HTMLButtonElement>("[data-automation-try-do]")!.disabled).toBe(true);
  act(() => fail(new ApiError("Preview failed", "not_found")));
  const retry = await waitFor(() => {
    const button = document.querySelector("[data-automation-try-retry]");
    expect(button).not.toBeNull();
    return button!;
  });
  expect(document.querySelectorAll("[data-automation-try-event]")).toHaveLength(3);
  expect(candidateReads()).toBe(1);
  fireEvent.click(retry);
  await waitFor(() => expect(text("[data-automation-try-result]")).toContain("passes s2"));
  select("s1");
  await waitFor(() => expect(text("[data-automation-try-result]")).toContain("passes s1"));
  select("s2");
  await waitFor(() => expect(text("[data-automation-try-result]")).toContain("passes s2"));
  fireEvent.click(document.querySelector("[data-automation-try-write]")!);
  expect(document.querySelector("[data-automation-try-result]")).toBeNull();
  const editor = document.querySelector<HTMLTextAreaElement>("[data-automation-try-json]")!;
  expect(JSON.parse(editor.value)).toEqual(example);
  fireEvent.change(editor, { target: { value: "{" } });
  await waitFor(() => expect(document.querySelector("[data-automation-try-input-error]")).not.toBeNull());
  expect(reads).toEqual(["s1", "s2", "s2"]);
  fireEvent.change(editor, { target: { value: '{"service":"staging"}' } });
  await waitFor(() => expect(text("[data-automation-try-result]")).toContain("passes written"));
  expect(reads).toEqual(["s1", "s2", "s2", "written"]);
  expect(candidateReads()).toBe(1);
  fireEvent.keyDown(editor, { key: "Escape" });
  await waitFor(() => expect(document.querySelector("[data-automation-try-dialog]")).toBeNull());
  fireEvent.click(document.querySelector("[data-automation-try]")!);
  await waitFor(() => expect(document.querySelectorAll("[data-automation-try-event]")).toHaveLength(3));
  expect(candidateReads()).toBe(2);
  expect(document.querySelector<HTMLButtonElement>("[data-automation-try-do]")!.disabled).toBe(true);
});

test("a draft that sends to a destination not entered yet says so and is turned on only once it is entered here", async () => {
  const sending = automation({ id: "A8", name: "To chat", enabled: false, everEnabled: false, live: null,
    latest: version({ facts: { ...version().facts, outside: [{ name: "chat", host: null, ready: false }] } }) });
  const data = screenData();
  seedAutomations(data, listOf([sending]));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });
    if (path.includes("automation/destination/list")) return { destinations: [] };
    return new Promise(() => {});
  });
  opened("A8");
  windowOn(data, "A8");
  const band = '[data-automation-band="before-on"]';
  expect(document.querySelector(`${band} [data-automation-destination="chat"] [data-automation-destination-missing]`)).not.toBeNull();
  expect(document.querySelector<HTMLButtonElement>(`${band} [data-automation-band-act]`)!.disabled).toBe(true);
  fireEvent.click(document.querySelector(`${band} [data-automation-destination-edit]`)!);
  const field = document.querySelector<HTMLInputElement>(`${band} [data-automation-destination-url]`)!;
  expect([field.type, field.value]).toEqual(["password", ""]);
  fireEvent.keyDown(document.querySelector(`${band} [data-automation-destination-url]`)!, { key: "Escape" });
  expect(document.querySelector(`${band} [data-automation-destination-url]`)).toBeNull();
  expect(document.querySelector(band)).not.toBeNull();
  fireEvent.click(document.querySelector(`${band} [data-automation-destination-edit]`)!);
  fireEvent.change(document.querySelector(`${band} [data-automation-destination-url]`)!, { target: { value: "https://hooks.example.com/x" } });
  fireEvent.click(document.querySelector(`${band} [data-automation-destination-save]`)!);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/destination/set"))?.body).toEqual({ under: "P1", name: "chat", url: "https://hooks.example.com/x" }));
});

test("a scheduled automation previews a run now without asking for an event", async () => {
  const clocked = automation({ id: "A4", latest: version({ facts: { ...version().facts, when: { on: [{ event: "schedule", before: false, where: { cron: "0 9 * * *" } }], filter: null } },
    docs: { run: { summary: "Sums up", body: "", params: [], returns: null, throws: [] }, condition: { summary: "Only on weekdays", body: "", params: [], returns: null, throws: [] } } }) });
  const data = screenData(tree());
  seedAutomations(data, listOf([clocked]), { A4: [] });
  const sent: unknown[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    if (path.includes("automation/preview")) { sent.push(body); return { trial: { directEffects: false, dailyLimit: false }, preview: null }; }
    if (path.includes("automation/trial-candidates")) sent.push(path);
    return new Promise(() => {});
  });
  opened("A4", "log");
  windowOn(data, "A4");
  fireEvent.click(document.querySelector("[data-automation-try]")!);
  await waitFor(() => expect(sent).toEqual([{ automation: "A4", trial: true, version: clocked.latest.digest }]));
  expect(document.querySelector("[data-automation-try-event], [data-automation-try-write]")).toBeNull();
});

test.each([
  ["a draft", draft],
  ["one turned off, then given a new version", automation({ id: "A5", enabled: false, live: null, awaitingEnable: true })],
])("%s opened as a tab offers its trial, which leaves it off", (_state, off) => {
  const data = screenData();
  seedAutomations(data, listOf([off]));
  render(<TestWorkspace data={data}><TabbedWindow id={off.id} /></TestWorkspace>);
  fireEvent.click(document.querySelector("[data-automation-try]")!);
  expect(document.querySelector("[data-automation-try-dialog] [data-automation-try-stays-off]")).not.toBeNull();
});

test("direct outside effects are listed in the before-on band", () => {
  const sweep = automation({ id: "A13", enabled: false, everEnabled: false, live: null,
    latest: version({ direct: [{ kind: "file", text: "node:fs/promises" }, { kind: "network", text: "fetch" }] }) });
  const data = screenData();
  seedAutomations(data, listOf([sweep]));
  opened("A13");
  windowOn(data, "A13");
  const band = text('[data-automation-band="before-on"]')!;
  expect(band).toContain("node:fs/promises");
  expect(band).toContain("fetch");
});

test("list stages intersect with search and read the running version", () => {
  const schedule = version({ facts: { ...version().facts,
    when: { on: [{ event: "schedule", before: false, where: { cron: "0 9 * * *" } }], filter: null } } });
  const state = version({ facts: { ...version().facts,
    when: { on: [{ event: "task", before: false, where: { action: ["doing", "done"], userRequestedOnly: true } }], filter: "Checks page changes" } } });
  const signal = version();
  const data = screenData();
  seedAutomations(data, listOf([
    automation({ id: "A2", latest: schedule }),
    automation({ id: "A4", name: "Watch send-back", live: state, latest: signal }),
    automation({ id: "A8", name: "CI check", latest: signal }),
  ]));
  useViewStore.getState().showAutomations({ tab: "list" });
  function Directory() {
    const place = useViewStore(state => state.automations);
    return place && <AutomationsFace place={place} />;
  }
  render(<TestWorkspace data={data}><Directory /></TestWorkspace>);
  expect(rows("on")).toEqual(["A2", "A4", "A8"]);
  const choose = (stage: string, value: string) => {
    fireEvent.click(document.querySelector(`[data-filter="${stage}"]`)!);
    fireEvent.click(document.querySelector(`[data-filter-menu="${stage}"] [data-filter-choice="${value}"]`)!);
  };
  choose("trigger", "task");
  expect(document.querySelector('[data-filter="trigger"]')?.getAttribute("aria-label")).toBe("Trigger: Task changes");
  fireEvent.click(document.querySelector('[data-filter="trigger"]')!);
  expect(document.querySelector('[role="menu"] [role="menuitemradio"][data-filter-choice="task"]')?.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(document.querySelector('[data-filter="trigger"]')!);
  choose("to", "done");
  choose("condition", "with");
  choose("action", "tasks");
  expect(rows("on")).toEqual(["A4"]);
  act(() => useViewStore.getState().setQuery("page changes"));
  expect(rows("on")).toEqual(["A4"]);
  act(() => useViewStore.getState().setQuery("CI"));
  expect(rows("on")).toEqual([]);
  expect(document.querySelector("[data-automation-clear-filters]")).toBeNull();
  fireEvent.click(document.querySelector("[data-automation-table] [data-message] button")!);
  expect(rows("on")).toEqual(["A2", "A4", "A8"]);
});

test("automation tab changes make a history step while filters replace it", () => {
  const parse = (query: string) => readAutomations(new URLSearchParams(`face=automations&${query}`));
  const states = parse("trigger=task&to=done&from=invalid&action=tasks&hook=http&by=human&result=failed");
  const calendar = parse("automations=calendar&trigger=signal&hook=http&action=tasks");
  const history = parse("automations=runs&trigger=signal&hook=http&result=failed");
  expect(new URLSearchParams(automationsValues(states)).toString()).toBe("face=automations&trigger=task&to=done&action=tasks");
  expect(new URLSearchParams(automationsValues(calendar)).toString()).toBe("face=automations&automations=calendar&trigger=signal&hook=http&action=tasks");
  expect(new URLSearchParams(automationsValues(history)).toString()).toBe("face=automations&automations=runs&trigger=signal&hook=http&result=failed");
  const scheduled = parse("trigger=schedule&action=tasks");
  expect(automationsMoved(scheduled, calendar)).toBe(true);
  expect(automationsMoved(calendar, scheduled)).toBe(true);
  expect(automationsMoved(calendar, states)).toBe(true);
  expect(automationsMoved(scheduled, states)).toBe(false);
  expect(automationsMoved(calendar, history)).toBe(true);
});

test("two or more automations needing attention collapse into one summary row on the home screen", () => {
  const awaiting = automation({ id: "A2", name: "Morning", awaitingEnable: true,
    attention: [{ kind: "awaiting_enable", at: "2026-11-27T01:00:00.000Z", run: null, reasonKind: null, reasonText: null }] });
  const data = screenData();
  seedAutomations(data, listOf([failing, awaiting]));
  render(<TestWorkspace data={data}><AutomationAttentionRows /></TestWorkspace>);
  expect(document.querySelectorAll("[data-home-automation]")).toHaveLength(0);
  const summary = document.querySelector("[data-home-automation-summary] button")!;
  expect(summary).not.toBeNull();
  act(() => fireEvent.click(summary));
  expect(useViewStore.getState().list).toBe("automations");
});

test("the AI limit holding up every automation is said on the home and explained on the list, until its day turns", () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-27T12:00:00.000Z") });
  const said = (now: string) => {
    vi.setSystemTime(new Date(now));
    const data = screenData();
    seedAutomations(data, listOf([fine], { calls: 200, until: "2026-11-28T00:00:00.000Z" }));
    render(<TestWorkspace data={data}><AutomationAttentionRows /><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);
    const shown = [text("[data-home-automation-summary] [data-home-ai-limit]"), text("[data-automation-ai-limit]")];
    cleanup();
    queryClient.clear();
    return shown;
  };
  const [home, list] = said("2026-11-27T12:00:00.000Z");
  expect(home).toContain("AI daily limit reached");
  expect(list).toContain("200");
  expect(said("2026-11-28T00:00:00.000Z")).toEqual([null, null]);
  vi.useRealTimers();
});

test("going from one view to another opens it at its top, its views first and the notice under them", () => {
  const data = screenData();
  seedAutomations(data, listOf([fine], { calls: 200, until: "2999-01-01T00:00:00.000Z" }));
  const face = (tab: "list" | "runs") => <TestWorkspace data={data}><AutomationsFace place={{ tab }} /></TestWorkspace>;
  const { rerender } = render(face("list"));
  const pane = document.querySelector("[data-automations]")!;
  for (const tab of ["runs", "list"] as const) {
    pane.scrollTop = 300;
    rerender(face(tab));
    expect(pane.scrollTop).toBe(0);
    const views = document.querySelector("[data-automation-filters]")!, notice = document.querySelector("[data-automation-ai-limit]")!;
    expect(views.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
});

test("overview places judge AI under condition, worker AI under run, and lists all config limits", () => {
  const data = screenData();
  const base = version();
  const item = automation({
    id: "A1",
    latest: version({
      facts: {
        ...base.facts,
        limits: { ...base.facts.limits, perDay: 40, aiCallsPerDay: 25, tasksPerRun: 1, timeoutMinutes: 10, valueWithinSeconds: null, waitForPrevious: false },
        ai: [
          { name: "judge", agent: "claude", model: "haiku", effort: "low", purpose: null, use: "agent", stage: "condition", costHint: null },
          { name: "worker", agent: "claude", model: "opus", effort: "low", purpose: null, use: "task", stage: "run", costHint: null },
        ],
      },
      docs: {
        ...base.docs,
        run: { ...base.docs.run, body: "Skips the ones already saved." },
        condition: { summary: "Checks whether the instruction is reusable", body: "", params: [], returns: null, throws: [] },
      },
    }),
  });
  seedAutomations(data, listOf([item]));
  opened("A1");
  windowOn(data, "A1");

  expect(text('[data-automation-stage="run"]')).toContain("Skips the ones already saved.");
  expect(text('[data-automation-stage="condition"]')).toContain("haiku(low)");
  expect(text('[data-automation-stage="condition"]')).not.toContain("opus(low)");
  expect(text('[data-automation-stage="run"]')).toContain("opus(low)");
  expect(text('[data-automation-stage="run"]')).not.toContain("haiku(low)");

  const limits = text("[data-automation-limits]");
  expect(limits).toContain("Up to 40 a day");
  expect(limits).toContain("Up to 25 a day");
  expect(limits).toContain("Up to 1 per run");
  expect(limits).toContain("10 minutes");
  expect(limits).toContain("UTC");
});

test("a task named in the overview's words opens when pressed", () => {
  pointerCanHover();
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  const base = version();
  seedAutomations(data, listOf([automation({ id: "A1", latest: version({ docs: { ...base.docs, run: { ...base.docs.run, summary: "Continues T1" } } }) })]));
  opened("A1");
  windowOn(data, "A1");
  fireEvent.click(document.querySelector('[data-automation-stage="run"] [data-task-reference="T1"]')!);
  expect(useViewStore.getState()).toMatchObject({ selected: "T1", reader: { open: true } });
});

test("approvalChoices includes the inherited source and effective value for global, project, and fallback cases", () => {
  const t = i18n.getFixedT("en", "automations");
  const projects = [{ id: "P1", title: "Accounting" }, { id: "P2", title: "Quarterly Reports and Budgets" }];
  const manual = t("approval.manual");
  const auto = t("approval.auto");

  const globalDefault = approvalChoices(t, null, projects);
  expect(globalDefault.map(([value]) => value)).toEqual(["inherit", "manual", "auto"]);
  expect(globalDefault[0]![1]).toMatch(/global/i);
  expect(globalDefault[0]![1]).toContain(auto);

  const globalManual = approvalChoices(t, { value: "manual", source: { kind: "global" } }, projects);
  expect(globalManual[0]![1]).toMatch(/global/i);
  expect(globalManual[0]![1]).toContain(manual);

  const projectManual = approvalChoices(t, { value: "manual", source: { kind: "project", project: "P2" } }, projects);
  expect(projectManual[0]![1]).toContain(shortenProjectName(projects[1]!.title));
  expect(projectManual[0]![1]).toContain(manual);

  const fallback = approvalChoices(t, { value: "auto", source: { kind: "project", project: "P999" } }, projects);
  expect(fallback[0]![1]).toContain("P999");
  expect(fallback[0]![1]).toContain(auto);
});

/** Chooses in the menu of the row "Switching to new versions". */
function pickApproval(value: string) {
  fireEvent.click(document.querySelector("[data-automation-approval] [data-setting-choice]")!);
  fireEvent.click(document.querySelector(`[data-setting-pick="${value}"]`)!);
}

test("the edit approval row is one menu that names its inherited source, asks for a reason, and locks controls while saving", async () => {
  const live = version({ digest: "sha256:" + "1".repeat(64) });
  const latest = version({ digest: "sha256:" + "2".repeat(64) });
  const waiting = automation({ id: "A30", name: "Edits", enabled: true, live, latest, awaitingEnable: true,
    editApproval: {
      setting: null,
      effective: "manual",
      source: { kind: "global" },
      inherited: { value: "manual", source: { kind: "global" } },
    },
    editStatus: { state: "awaiting", reason: "manual" } });
  const data = screenData();
  seedAutomations(data, listOf([waiting]));
  opened("A30");
  windowOn(data, "A30");
  const section = () => document.querySelector<HTMLElement>("[data-automation-approval]")!;
  expect(section().getAttribute("data-edit-approval")).toBe("manual");
  expect(section().getAttribute("data-edit-approval-setting")).toBe("inherit");
  expect(section().querySelectorAll("button")).toHaveLength(1);
  const choice = section().querySelector<HTMLButtonElement>("[data-setting-choice]")!;
  expect(choice.dataset.settingChoice).toBe("inherit");
  expect(choice.textContent).toMatch(/global/i);
  expect(choice.textContent).toContain(i18n.getFixedT("en", "automations")("approval.manual"));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });
    return new Promise(() => {});
  });
  pickApproval("auto");
  const dialog = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-automation-approval-confirm="auto"]');
    expect(el).not.toBeNull();
    return el!;
  });
  expect(sent).toHaveLength(0);
  const confirm = dialog.querySelector<HTMLButtonElement>("[data-automation-approval-confirm-yes]")!;
  expect(confirm.disabled).toBe(false);
  fireEvent.change(dialog.querySelector<HTMLInputElement>("input[data-change-reason-input]")!, { target: { value: "  Skip routine edits  " } });
  fireEvent.click(confirm);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/approval/set"))?.body)
    .toEqual({ automation: "A30", expectedHash: waiting.hash, approval: "auto", reason: "Skip routine edits" }));
  await waitFor(() => {
    expect(section().querySelector<HTMLButtonElement>("[data-setting-choice]")!.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('[data-automation-band="awaiting"] [data-automation-band-act]')!.disabled).toBe(true);
    expect(document.querySelector<HTMLInputElement>("[data-automation-always] input[type='checkbox']")!.disabled).toBe(true);
  });
});

test("changing the approval row clears a checked always-skip box after confirming with a reason", async () => {
  const live = version({ digest: "sha256:" + "1".repeat(64) });
  const latest = version({ digest: "sha256:" + "2".repeat(64) });
  const waiting = automation({ id: "A33", name: "Edits", enabled: true, live, latest, awaitingEnable: true,
    editApproval: {
      setting: null,
      effective: "manual",
      source: { kind: "global" },
      inherited: { value: "manual", source: { kind: "global" } },
    },
    editStatus: { state: "awaiting", reason: "manual" } });
  const toServerVersion = (item: typeof live) => ({
    ...item,
    savedBy: { kind: "coordinator" as const, name: null },
    sourceRequest: item.savedBy.request,
    outsideEffects: [],
    preview: null,
  });
  const afterApproval = {
    id: waiting.id, project: waiting.project, name: waiting.name,
    editApproval: {
      setting: "manual" as const,
      effective: "manual" as const,
      source: { kind: "automation" as const },
      inherited: { value: "manual" as const, source: { kind: "global" as const } },
    },
    editStatus: { state: "awaiting" as const, reason: "manual" as const },
    enabled: true, disabledReason: null, hash: "c".repeat(64),
    latest: toServerVersion(latest), live: toServerVersion(live), lastEnabled: { digest: live.digest, docs: live.docs },
    awaitingEnable: true, everEnabled: true, needsBeforeEnable: false,
    hook: { exists: false }, pendingSignal: null, lastRun: null, nextAt: null,
    attention: [], results: waiting.results, day: waiting.day, week: waiting.week, stats: waiting.stats, failureDetails: null,
  };
  const data = screenData();
  seedAutomations(data, listOf([waiting]));
  vi.spyOn(api, "request").mockImplementation(async (path: string) => {
    if (path.includes("automation/approval/set")) {
      return { project: null, editApproval: afterApproval.editApproval, automation: afterApproval };
    }
    throw new Error(`Unexpected call: ${path}`);
  });
  opened("A33");
  windowOn(data, "A33");
  const checkbox = () => document.querySelector<HTMLInputElement>("[data-automation-always] input[type='checkbox']")!;
  fireEvent.click(checkbox());
  expect(checkbox().checked).toBe(true);
  pickApproval("manual");
  const dialog = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-automation-approval-confirm="manual"]');
    expect(el).not.toBeNull();
    return el!;
  });
  fireEvent.change(dialog.querySelector<HTMLInputElement>("input[data-change-reason-input]")!, { target: { value: "Keep reviewing this automation" } });
  fireEvent.click(dialog.querySelector<HTMLButtonElement>("[data-automation-approval-confirm-yes]")!);
  await waitFor(() => {
    expect(document.querySelector("[data-automation-approval]")?.getAttribute("data-edit-approval-setting")).toBe("manual");
    expect(checkbox().checked).toBe(false);
  });
});

test("awaiting band checkbox sends the same reason to approval save and enable, and keeps state consistent if switching fails", async () => {
  const live = version({ digest: "sha256:" + "1".repeat(64) });
  const latest = version({ digest: "sha256:" + "2".repeat(64) });
  const waiting = automation({ id: "A31", name: "Edits", enabled: true, live, latest, awaitingEnable: true,
    editApproval: {
      setting: null,
      effective: "manual",
      source: { kind: "global" },
      inherited: { value: "manual", source: { kind: "global" } },
    },
    editStatus: { state: "awaiting", reason: "manual" } });
  const toServerVersion = (item: typeof live) => ({
    ...item,
    savedBy: { kind: "coordinator" as const, name: null },
    sourceRequest: item.savedBy.request,
    outsideEffects: [],
    preview: null,
  });
  const afterApproval = {
    id: waiting.id, project: waiting.project, name: waiting.name,
    editApproval: {
      setting: "auto" as const,
      effective: "auto" as const,
      source: { kind: "automation" as const },
      inherited: { value: "manual" as const, source: { kind: "global" as const } },
    },
    editStatus: { state: "awaiting" as const, reason: "unapplied" as const },
    enabled: true, disabledReason: null, hash: "b".repeat(64),
    latest: toServerVersion(latest), live: toServerVersion(live), lastEnabled: { digest: live.digest, docs: live.docs },
    awaitingEnable: true, everEnabled: true, needsBeforeEnable: false,
    hook: { exists: false }, pendingSignal: null, lastRun: null, nextAt: null,
    attention: [], results: waiting.results, day: waiting.day, week: waiting.week, stats: waiting.stats, failureDetails: null,
  };
  const data = screenData();
  seedAutomations(data, listOf([waiting]));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });
    if (path.includes("automation/approval/set")) {
      return { project: null, editApproval: afterApproval.editApproval, automation: afterApproval };
    }
    if (path.includes("automation/enable")) {
      throw new ApiError("Switch failed", "internal", "later");
    }
    throw new Error(`Unexpected call: ${path}`);
  });
  opened("A31");
  windowOn(data, "A31");
  const switchButton = document.querySelector<HTMLButtonElement>('[data-automation-band="awaiting"] [data-automation-band-act]')!;
  expect(switchButton.disabled).toBe(false);
  fireEvent.click(document.querySelector("[data-automation-reason]")!);
  fireEvent.change(document.getElementById("automation-switch-reason-A31")!, { target: { value: "  Routine copy update  " } });
  const checkbox = document.querySelector<HTMLInputElement>("[data-automation-always] input[type='checkbox']")!;
  expect(checkbox).not.toBeNull();
  fireEvent.click(checkbox);
  fireEvent.click(switchButton);
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0]!.path).toContain("automation/approval/set");
  expect(sent[0]!.body).toEqual({ automation: "A31", expectedHash: waiting.hash, approval: "auto", reason: "Routine copy update" });
  expect(sent[1]!.path).toContain("automation/enable");
  expect(sent[1]!.body).toEqual({ automation: "A31", expectedHash: afterApproval.hash, reason: "Routine copy update" });
  await waitFor(() => {
    expect(document.querySelector("[data-automation-approval]")?.getAttribute("data-edit-approval-setting")).toBe("auto");
    expect(document.querySelector('[data-automation-band="awaiting"]')).not.toBeNull();
    expect(document.querySelector("[data-automation-always]")).toBeNull();
  });
});

test("checking always-skip and switching completes enable with the fresh hash and reason even if the band unmounts during save", async () => {
  const live = version({ digest: "sha256:" + "1".repeat(64) });
  const latest = version({ digest: "sha256:" + "2".repeat(64) });
  const waiting = automation({ id: "A34", name: "Edits", enabled: true, live, latest, awaitingEnable: true,
    editApproval: {
      setting: null,
      effective: "manual",
      source: { kind: "global" },
      inherited: { value: "manual", source: { kind: "global" } },
    },
    editStatus: { state: "awaiting", reason: "manual" } });
  const toServerVersion = (item: typeof live) => ({
    ...item,
    savedBy: { kind: "coordinator" as const, name: null },
    sourceRequest: item.savedBy.request,
    outsideEffects: [],
    preview: null,
  });
  const afterApproval = {
    id: waiting.id, project: waiting.project, name: waiting.name,
    editApproval: {
      setting: "auto" as const,
      effective: "auto" as const,
      source: { kind: "automation" as const },
      inherited: { value: "manual" as const, source: { kind: "global" as const } },
    },
    editStatus: { state: "awaiting" as const, reason: "unapplied" as const },
    enabled: true, disabledReason: null, hash: "d".repeat(64),
    latest: toServerVersion(latest), live: toServerVersion(live), lastEnabled: { digest: live.digest, docs: live.docs },
    awaitingEnable: true, everEnabled: true, needsBeforeEnable: false,
    hook: { exists: false }, pendingSignal: null, lastRun: null, nextAt: null,
    attention: [], results: waiting.results, day: waiting.day, week: waiting.week, stats: waiting.stats, failureDetails: null,
  };
  const afterEnable = { ...afterApproval, editStatus: { state: "applied" as const }, live: toServerVersion(latest), awaitingEnable: false, hash: "e".repeat(64) };
  let finishApproval!: (value: unknown) => void;
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation((path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });
    if (path.includes("automation/approval/set")) {
      return new Promise(resolve => { finishApproval = resolve; });
    }
    if (path.includes("automation/enable")) {
      return Promise.resolve({ automation: afterEnable });
    }
    return Promise.reject(new Error(`Unexpected call: ${path}`));
  });
  const data = screenData();
  seedAutomations(data, listOf([waiting]));
  opened("A34");
  const { unmount } = windowOn(data, "A34");
  fireEvent.click(document.querySelector("[data-automation-reason]")!);
  fireEvent.change(document.getElementById("automation-switch-reason-A34")!, { target: { value: "Allow auto switching" } });
  fireEvent.click(document.querySelector<HTMLInputElement>("[data-automation-always] input[type='checkbox']")!);
  fireEvent.click(document.querySelector('[data-automation-band="awaiting"] [data-automation-band-act]')!);
  await waitFor(() => expect(sent).toHaveLength(1));
  unmount();
  await act(async () => {
    finishApproval({ project: null, editApproval: afterApproval.editApproval, automation: afterApproval });
  });
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]!.path).toContain("automation/enable");
  expect(sent[1]!.body).toEqual({ automation: "A34", expectedHash: afterApproval.hash, reason: "Allow auto switching" });
});

test("awaiting band offers to skip later reviews only where review is what holds the version, also when it adds access", () => {
  const withoutCoord = version({ digest: "sha256:" + "1".repeat(64), facts: { ...version().facts, coordinator: false } });
  const withCoord = version({ digest: "sha256:" + "2".repeat(64), facts: { ...version().facts, coordinator: true } });
  const manualAddingAccess = automation({ id: "A35", name: "Edits", enabled: true, live: withoutCoord, latest: withCoord, awaitingEnable: true,
    editApproval: {
      setting: null,
      effective: "manual",
      source: { kind: "global" },
      inherited: { value: "manual", source: { kind: "global" } },
    },
    editStatus: { state: "awaiting", reason: "manual" } });
  const autoUnapplied = automation({ id: "A32", name: "Edits", enabled: true, live: withoutCoord, latest: withCoord, awaitingEnable: true,
    editApproval: {
      setting: "auto",
      effective: "auto",
      source: { kind: "automation" },
      inherited: { value: "manual", source: { kind: "global" } },
    },
    editStatus: { state: "awaiting", reason: "unapplied" } });
  const data = screenData();
  seedAutomations(data, listOf([manualAddingAccess, autoUnapplied]));

  opened("A35");
  const first = windowOn(data, "A35");
  expect(document.querySelector("[data-automation-always]")).not.toBeNull();
  first.unmount();

  opened("A32");
  windowOn(data, "A32");
  expect(document.querySelector("[data-automation-always]")).toBeNull();
});

test("BeforeOnBand shows coordinator access when uses.coordinator is declared", () => {
  const withoutCoord = version({ digest: "sha256:" + "1".repeat(64), facts: { ...version().facts, coordinator: false } });
  const withCoord = version({ digest: "sha256:" + "2".repeat(64), facts: { ...version().facts, coordinator: true } });

  const draftWithCoord = automation({ id: "A20", enabled: false, everEnabled: false, live: null, latest: withCoord });
  const draftWithoutCoord = automation({ id: "A21", enabled: false, everEnabled: false, live: null, latest: withoutCoord });

  const data = screenData();
  seedAutomations(data, listOf([draftWithCoord, draftWithoutCoord]));

  opened("A20");
  const { unmount } = windowOn(data, "A20");
  expect(text('[data-automation-band="before-on"] [data-automation-coordinator-access]'))
    .toBe("Reads the coordinator's memo and messages, and creates and requests tasks as the coordinator (choosing from enabled AI agents).");
  unmount();

  opened("A21");
  windowOn(data, "A21");
  expect(document.querySelector('[data-automation-band="before-on"] [data-automation-coordinator-access]')).toBeNull();
});

test("every list row has the switch: it toggles without opening detail, or leads to what turning on needs first", async () => {
  const paused = automation({ id: "A4", name: "Paused job", enabled: false, everEnabled: true, live: null });
  const data = screenData();
  seedAutomations(data, listOf([fine, paused, draft]));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });
    return new Promise(() => {});
  });
  useViewStore.getState().showAutomations({ tab: "list" });
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);

  expect(document.querySelectorAll("[data-automation-row]")).toHaveLength(document.querySelectorAll("[data-automation-row-toggle]").length);
  fireEvent.click(document.querySelector('[data-automation-row-toggle="A9"]')!);
  await waitFor(() => expect(useViewStore.getState().automation).toEqual({ id: "A9", pane: "about" }));
  act(() => useViewStore.setState({ automation: null }));
  expect(document.querySelector("[data-automation-toggle-confirm]")).toBeNull();
  expect(sent.some(call => call.path.includes("automation/enable"))).toBe(false);

  const onSwitch = document.querySelector<HTMLButtonElement>('[data-automation-row-toggle="A2"]')!;
  expect(onSwitch.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(onSwitch);
  expect(sent.some(call => call.path.includes("automation/disable"))).toBe(false);
  expect(onSwitch.getAttribute("aria-checked")).toBe("true");
  const disableDialog = document.querySelector<HTMLElement>('[data-automation-toggle-confirm="disable"]')!;
  const disableYes = disableDialog.querySelector<HTMLButtonElement>("[data-automation-toggle-confirm-yes]")!;
  expect(disableYes.disabled).toBe(false);
  fireEvent.change(disableDialog.querySelector("[data-change-reason-input]")!, { target: { value: "Pause while editing" } });
  fireEvent.click(Array.from(disableDialog.querySelectorAll("button")).find(button => button.textContent === "Cancel")!);
  expect(document.querySelector('[data-automation-toggle-confirm="disable"]')).toBeNull();
  expect(onSwitch.getAttribute("aria-checked")).toBe("true");
  expect(sent.some(call => call.path.includes("automation/disable"))).toBe(false);
  fireEvent.click(onSwitch);
  const reopened = document.querySelector<HTMLElement>('[data-automation-toggle-confirm="disable"]')!;
  expect(reopened.querySelector<HTMLInputElement>("[data-change-reason-input]")!.value).toBe("");
  fireEvent.click(reopened.querySelector("[data-automation-toggle-confirm-yes]")!);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/disable"))?.body).toEqual({ automation: "A2", reason: "" }));
  expect(useViewStore.getState().automation).toBeNull();

  const offSwitch = document.querySelector<HTMLButtonElement>('[data-automation-row-toggle="A4"]')!;
  expect(offSwitch.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(offSwitch);
  const enableDialog = document.querySelector<HTMLElement>('[data-automation-toggle-confirm="enable"]')!;
  fireEvent.change(enableDialog.querySelector("[data-change-reason-input]")!, { target: { value: "Run it again" } });
  fireEvent.click(enableDialog.querySelector("[data-automation-toggle-confirm-yes]")!);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/enable"))?.body).toEqual({ automation: "A4", expectedHash: paused.hash, reason: "Run it again" }));
  expect(useViewStore.getState().automation).toBeNull();
});

test("enabling from a list row opens the before-on band from server needsBeforeEnable or typed refusal", async () => {
  const needsSetup = automation({
    id: "A6", name: "Needs setup", enabled: false, everEnabled: true, live: null, needsBeforeEnable: true,
    latest: version({ missingDestinations: ["slack"], facts: { ...version().facts, outside: [{ name: "slack", host: null, ready: false }] } }),
  });
  const staleFlag = automation({
    id: "A8", name: "Stale list", enabled: false, everEnabled: true, live: null, needsBeforeEnable: false,
    latest: version(),
  });
  const data = screenData();
  seedAutomations(data, listOf([needsSetup, staleFlag]));
  const sent: string[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string) => {
    sent.push(path);
    if (path.includes("automation/enable")) {
      throw new ApiError("Destination missing", "conflict", "fix", undefined, [], { kind: "automation_destination_missing" } as never);
    }
    return new Promise(() => {});
  });
  useViewStore.getState().showAutomations({ tab: "list" });
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);

  // Server needsBeforeEnable routes straight to the before-on band without calling automation/enable.
  fireEvent.click(document.querySelector('[data-automation-row-toggle="A6"]')!);
  await waitFor(() => expect(useViewStore.getState().automation).toEqual({ id: "A6", pane: "about" }));
  expect(sent.filter(path => path.includes("automation/enable"))).toHaveLength(0);

  seedOne(data, needsSetup);
  windowOn(data, "A6");
  await waitFor(() => expect(document.querySelector('[data-automation-band="before-on"]')).not.toBeNull());

  // If state changed concurrently after list load, a typed review refusal also routes to the before-on band.
  useViewStore.getState().showAutomations({ tab: "list" });
  fireEvent.click(document.querySelector('[data-automation-row-toggle="A8"]')!);
  const enableDialog = document.querySelector<HTMLElement>('[data-automation-toggle-confirm="enable"]')!;
  fireEvent.change(enableDialog.querySelector("[data-change-reason-input]")!, { target: { value: "Enable the reviewed version" } });
  fireEvent.click(enableDialog.querySelector("[data-automation-toggle-confirm-yes]")!);
  await waitFor(() => expect(useViewStore.getState().automation).toEqual({ id: "A8", pane: "about" }));
  expect(sent.filter(path => path.includes("automation/enable"))).toHaveLength(1);
});

test("detail meta row integrates the toggle switch alongside awaiting tag and removes the duplicate bottom toggle button", async () => {
  const live = version({ digest: "sha256:" + "1".repeat(64) });
  const latest = version({ digest: "sha256:" + "2".repeat(64) });
  const awaiting = automation({ id: "A3", name: "Waiting update", latest, live, enabled: true, awaitingEnable: true, project: null });
  const data = screenData();
  seedAutomations(data, listOf([awaiting]));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });
    return new Promise(() => {});
  });

  opened("A3", "log");
  windowOn(data, "A3");
  const meta = document.querySelector("[data-head-title] [data-automation-meta]")!;
  const toggle = meta.querySelector<HTMLButtonElement>("[data-automation-toggle]")!;
  expect(toggle).not.toBeNull();
  expect(toggle.getAttribute("role")).toBe("switch");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  // The band says a new version waits, so no tag repeats it.
  expect(document.querySelector('[data-automation-band="awaiting"]')).not.toBeNull();
  expect(meta.querySelector('[data-automation-mark="awaiting"]')).toBeNull();
  // Beside the number only the globe says it, so the globe carries the word itself.
  expect(document.querySelector('header [role="img"][aria-label="Global"]')?.getAttribute("title")).toBe("Global");
  expect(document.querySelectorAll("[data-automation-toggle]")).toHaveLength(1);
  expect(document.querySelector("[data-automation-try]")).not.toBeNull();

  fireEvent.click(toggle);
  const disableDialog = document.querySelector<HTMLElement>('[data-automation-toggle-confirm="disable"]')!;
  fireEvent.change(disableDialog.querySelector("[data-change-reason-input]")!, { target: { value: "Stop during maintenance" } });
  fireEvent.click(disableDialog.querySelector("[data-automation-toggle-confirm-yes]")!);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/disable"))?.body).toEqual({ automation: "A3", reason: "Stop during maintenance" }));
});

test("the results of every automation are named by theirs, under one heading a day", () => {
  const data = screenData();
  seedAutomations(data, listOf([fine]));
  seedResults(data, {}, [result(run(1, { summary: "Completed morning digest" }))]);
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "runs" }} /></TestWorkspace>);
  expect(document.querySelectorAll("[data-automation-run-day]")).toHaveLength(1);
  const row = document.querySelector('[data-automation-run="A2:1"]')!;
  expect([row.textContent?.includes("Morning"), row.textContent?.includes("Completed morning digest")]).toEqual([true, true]);
});

test("what calls from outside start is counted in calls, on its row and in its window alike", () => {
  const data = screenData();
  const called = version({ facts: { ...version().facts, when: { on: [{ event: "signal", before: false, where: {} }], filter: null } } });
  const hook = automation({ id: "A4", latest: called, live: called, stats: { calls: 1428, durationMs: 55_000, tokens: 0 } });
  seedAutomations(data, listOf([hook]));
  seedOne(data, hook);
  opened("A4");
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "list" }} /><AutomationWindow id="A4" mode="embedded" /></TestWorkspace>);
  const counted = i18n.t("automations:runs.received", { count: 1428 });
  expect([text("[data-automation-row-stats]") ?? text('[data-automation-row="A4"]'), text("[data-automation-stats]")]).toEqual([expect.stringContaining(counted), expect.stringContaining(counted)]);
});

test("only what starts from outside is said to near its daily limit: a clock's runs are the ones it was set to", () => {
  const data = screenData();
  const of = (id: string, on: Version["facts"]["when"]["on"]) => {
    const each = version({ facts: { ...version().facts, when: { on, filter: null }, limits: { ...version().facts.limits, perDay: 1 } } });
    return automation({ id, enabled: true, latest: each, live: each, week: { ...fine.week, busiestDay: 1 } });
  };
  const items = [of("A40", [{ event: "schedule", before: false, where: { cron: "0 6 * * *" } }]), of("A41", [{ event: "signal", before: false, where: {} }])];
  seedAutomations(data, listOf(items));
  const nears = items.map(({ id }) => {
    opened(id);
    const { unmount } = windowOn(data, id);
    const near = document.querySelector("[data-automation-near-limit]") !== null;
    unmount();
    return near;
  });
  expect(nears).toEqual([false, true]);
});

test("how the results reach the person is chosen in the settings", async () => {
  const data = screenData();
  seedAutomations(data, listOf([fine]));
  const sent: unknown[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    if (path.includes("automation/result/set")) sent.push(body);
    return new Promise(() => {});
  });
  opened(fine.id);
  windowOn(data, fine.id);
  fireEvent.click(document.querySelector("[data-automation-result-choice] [data-setting-choice]")!);
  fireEvent.click(document.querySelector('[data-setting-pick="history"]')!);
  await waitFor(() => expect(sent).toEqual([{ automation: fine.id, choice: "history" }]));
  // Still being saved, it can hold the focus its menu gives back.
  expect(document.querySelector<HTMLButtonElement>("[data-automation-result-choice] [data-setting-choice]")!.disabled).toBe(false);
});

test("a paused automation says when its new version came and what it changes; each press on the switch leads to turning it on", async () => {
  const says = (digit: string, summary: string) => version({ digest: "sha256:" + digit.repeat(64),
    docs: { run: { summary, body: "", params: [], returns: null, throws: [] }, condition: null } });
  const pausedNewer = automation({
    id: "A9", name: "Paused update", enabled: false, everEnabled: true, live: null,
    latest: says("2", "Asks when 3 or more wait"), lastEnabled: says("1", "Asks when 1 or more wait"),
    awaitingEnable: true, needsBeforeEnable: true,
  });
  const data = screenData();
  seedAutomations(data, listOf([pausedNewer]));
  opened("A9");
  windowOn(data, "A9");

  // It stands from the start: nothing has to be pressed to learn that a new version waits, or closed again.
  const band = document.querySelector<HTMLElement>('[data-automation-band="before-on"]')!;
  expect(document.querySelector("[data-automation-band-back]")).toBeNull();
  expect(band.textContent).toContain("New version available");
  expect([...band.querySelectorAll("[data-diff-piece]")].map(mark => mark.textContent)).toEqual(["1", "3"]);

  const toggle = document.querySelector<HTMLElement>("[data-automation-toggle]")!;
  for (const _press of [1, 2]) {
    toggle.focus();
    fireEvent.click(toggle);
    await waitFor(() => expect(document.activeElement).toBe(band.querySelector("[data-automation-band-act]")));
    expect(band.dataset.asked).toBe("");
    delete band.dataset.asked;
  }
  // Coming back from another tab is no press.
  fireEvent.click(document.querySelector('[data-automation-pane="code"]')!);
  fireEvent.click(document.querySelector('[data-automation-pane="about"]')!);
  await act(() => new Promise(resolve => requestAnimationFrame(resolve)));
  expect(document.querySelector<HTMLElement>('[data-automation-band="before-on"]')!.dataset.asked).toBeUndefined();
  // Its row's switch, pressed while the window is on another tab, leads to the band as well.
  fireEvent.click(document.querySelector('[data-automation-pane="code"]')!);
  act(() => useFocusBeforeOn.setState("A9", true));
  await waitFor(() => expect(document.querySelector<HTMLElement>('[data-automation-band="before-on"]')?.dataset.asked).toBe(""));
});

test("a view with no automation of its kind offers requests that make one it shows", () => {
  const offered = (place: Parameters<typeof AutomationsFace>[0]["place"], automations: ReturnType<typeof automation>[]) => {
    cleanup();
    const data = screenData();
    seedAutomations(data, listOf(automations));
    render(<TestWorkspace data={data}><AutomationsFace place={place} /></TestWorkspace>);
    return document.querySelector("[data-automation-examples]")?.getAttribute("data-automation-examples") ?? null;
  };
  const { facts, ...rest } = version();
  const timed = automation({ latest: { ...rest, facts: { ...facts, when: { on: [{ event: "schedule", before: false, where: { cron: "0 9 * * *" } }], filter: null } } } });
  expect(offered({ tab: "list" }, [])).toBe("any");
  expect(offered({ tab: "lifecycle" }, [])).toBe("any");
  expect(offered({ tab: "lifecycle" }, [timed])).toBe("event");
  expect(offered({ tab: "lifecycle", trigger: "task" }, [timed])).toBe("event");
  expect(offered({ tab: "list" }, [timed])).toBeNull();
  // One that is there but off, or narrowed out, is not asked for again.
  expect(offered({ tab: "lifecycle" }, [{ ...fine, enabled: false }])).toBeNull();
  expect(offered({ tab: "lifecycle", trigger: "task" }, [fine])).toBeNull();
  cleanup();
  render(<TestWorkspace data={screenData()}><AutomationList groups={[]} failed={null} retry={() => {}} /></TestWorkspace>);
  expect(document.querySelector("[data-automation-examples]")?.getAttribute("data-automation-examples")).toBe("any");
});

test("the task list's column leaves the requests to a view beside it that shows them", () => {
  const data = screenData();
  seedAutomations(data, listOf([]));
  const column = <AutomationList groups={[]} failed={null} retry={() => {}} />;
  const shown = () => [...document.querySelectorAll("[data-automation-examples]")].map(each => !!each.closest("[data-inbox-section]"));
  const { rerender } = render(<TestWorkspace data={data}>{column}</TestWorkspace>);
  expect(shown()).toEqual([true]);
  const beside = (surface: boolean) => <TestWorkspace data={data}>{column}<SurfaceShown value={surface}><AutomationsFace place={{ tab: "list" }} /></SurfaceShown></TestWorkspace>;
  rerender(beside(true));
  expect(shown()).toEqual([false]);
  // Behind another tab it stays mounted, unseen.
  rerender(beside(false));
  expect(shown()).toEqual([true, false]);
  rerender(beside(true));
  expect(shown()).toEqual([false]);
  rerender(<TestWorkspace data={data}>{column}</TestWorkspace>);
  expect(shown()).toEqual([true]);
});

test("top-bar help menu starts the walkthrough (switching from history to list) and links to overview and tutorial docs", () => {
  // Gone through in the practice project, which is there already.
  const projects = tree({ tasks: [project({ id: "P100", title: SAMPLE_PROJECT_NAME })] }), data = screenData(projects);
  receiveFullIndex(queryClient, indexOf(projects));
  seedAutomations(data, listOf([fine]));
  vi.spyOn(api, "request").mockResolvedValue({ runs: [] });
  useViewStore.setState({ automations: { tab: "runs" } });
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "runs" }} /></TestWorkspace>);

  fireEvent.click(document.querySelector("[data-automation-help]")!);
  expect(document.querySelector<HTMLAnchorElement>("[data-automation-help-menu] [data-automation-docs-entry]")?.href)
    .toContain("/docs/ja/automation/README.md");
  expect(document.querySelector<HTMLAnchorElement>("[data-automation-help-menu] [data-automation-docs-tutorial]")?.href)
    .toContain("/docs/ja/automation/tutorial.md");
  expect(document.querySelector("[data-automation-docs-lang-note]")).not.toBeNull();

  fireEvent.click(document.querySelector("[data-automation-help-menu] [data-automation-guide-start]")!);
  expect(useViewStore.getState()).toMatchObject({ automations: { tab: "list" }, project: "P100" });
  const guide = guideStage(GUIDES.find(each => each.id === "automation")!);
  expect(guide.get()?.stage).toBe("started");
  guide.set(null);
  useViewStore.getState().setProject(null);
});

test("deleting an automation can be confirmed with a blank reason", async () => {
  const retiring = automation({ id: "A30", name: "Retire me", enabled: false, everEnabled: true, live: null });
  const data = screenData();
  seedAutomations(data, listOf([retiring]));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });
    return new Promise(() => {});
  });
  opened("A30");
  windowOn(data, "A30");
  fireEvent.click(document.querySelector("[data-automation-delete]")!);
  const dialog = document.querySelector<HTMLElement>("[data-automation-delete-confirm]")!;
  const yes = dialog.querySelector<HTMLButtonElement>("[data-automation-delete-yes]")!;
  expect(yes.disabled).toBe(false);
  fireEvent.click(yes);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/delete"))?.body).toEqual({
    automation: "A30", expectedHash: retiring.hash, reason: "",
  }));
});

test("the task list's column says when an automation moves next, turns while what it made is at work, and reads its results once opened", async () => {
  const byDigest = { automationId: "A3", revision: 1, runNumber: 1 };
  const data = screenData(tree({ tasks: [dto({ id: "T1", state: "doing",
    log: [logEntry({ actor: { kind: "automation", ...byDigest }, origin: { ...byDigest, name: "Digest" } })] })], runs: [taskRun("R1", { state: "running" })] }));
  const news = automation({ id: "A2", name: "Morning", results: { choice: "urgent", unread: 2,
    latest: { run: 5, at: "2026-11-27T00:00:00.000Z", summary: "3 new items", tasks: [] } } });
  const recent = { A2: { by: "run" as const, marks: ["failed" as const, "result" as const], running: false, asked: [] }, A3: { by: "run" as const, marks: ["quiet" as const, "result" as const], running: false, asked: [] } };
  const waiting = automation({ id: "A4", name: "Orders", pendingSignal: { count: 37, firstAt: "2026-11-27T00:00:00.000Z", lastAt: "2026-11-27T00:00:00.000Z" } });
  const listed = (...automations: ReturnType<typeof automation>[]) => listOf([...automations, automation({ id: "A3", name: "Digest" }), waiting]);
  seedAutomations(data, listed(news), { A2: [run(5, { summary: "3 new items" })] }, recent);
  const request = vi.spyOn(api, "request").mockRejectedValue(new ApiError("Synthetic"));
  const list = render(<TestWorkspace data={data}><HomeTaskList mode="automations" widthTier="wide" /></TestWorkspace>);
  const marks = (id: string) => document.querySelector(`[data-row="${id}"] [data-automation-recent]`)?.getAttribute("aria-label");
  expect(marks("A2")).toMatch(/Failed, With result$/);
  expect(marks("A3")).toMatch(/No result, In progress$/);
  expect(document.querySelector('[data-row="A4"]')?.textContent).toContain("Calls waiting: 37");
  expect([...document.querySelectorAll('[data-unread="true"]')].map(title => title.textContent)).toEqual(["Morning"]);
  fireEvent.click(document.querySelector('[data-row="A2"] button')!);
  expect(useViewStore.getState().automation).toEqual({ id: "A2", pane: "log" });
  list.unmount();
  windowOn(data, "A2");
  const reads = () => request.mock.calls.filter(([path]) => path.includes("automation/result/read")).map(call => (call[3] as { number: number }).number);
  await waitFor(() => expect(reads()).toEqual([5]));
  const later = { ...news, results: { ...news.results, latest: { ...news.results.latest!, run: 6 } } };
  await act(async () => { seedAutomations(data, listed(later), { A2: [run(6), run(5)] }, recent); await new Promise(done => setTimeout(done)); });
  expect(reads()).toEqual([5]);
  fireEvent.pointerDown(document.body);
  await waitFor(() => expect(reads()).toEqual([5, 6]));
});

test("an automation's changes open what they are about, never the automation already shown, and are read again as it moves", async () => {
  const data = screenData();
  seedAutomations(data, listOf([fine, draft]));
  const entry = (seq: number, id: string) => ({ seq, at: Date.parse("2026-11-27T00:00:00.000Z"), target: { kind: "automation", id }, project: "P1",
    title: id, action: "updated", actor: "user", task: null, taskTitle: null, madeBy: null, writers: [], minor: false, workCopy: null, git: null, files: null, fileNames: [], changes: null, unread: null, check: null, reason: null });
  const lists: string[] = [];
  vi.spyOn(api, "request").mockImplementation(async path => {
    if (path.startsWith("change-history/summary")) return { lines: 2, git: 0, latest: [] };
    if (path.startsWith("change-history?")) { lists.push(path); return { entries: [entry(2, draft.id), entry(1, fine.id)], nextBefore: null, through: null }; }
    const seq = Number(path.split("/")[1]);
    return { entry: entry(seq, seq === 2 ? draft.id : fine.id), changes: [], exists: true, relatedEntries: seq === 1 ? [entry(9, draft.id)] : [] };
  });
  const shown = (on: typeof data) => <TestWorkspace data={on}><TabbedWindow id={fine.id} /></TestWorkspace>;
  const view = render(shown(data));
  fireEvent.click(document.querySelector('[data-automation-pane="changes"]')!);
  await waitFor(() => expect(document.querySelector('[data-change-line="1"]')).not.toBeNull());
  fireEvent.click(document.querySelector('[data-change-line="1"]')!);
  await waitFor(() => expect(document.querySelector('[data-change-detail="1"]')).not.toBeNull());
  expect(document.querySelector('[data-change-open-target="1"]')).toBeNull();
  // A change saved with it that is not one of this automation's opens in a tab beside it.
  fireEvent.click(document.querySelector('[data-change-related-entry="9"]')!);
  expect(useViewStore.getState().beside).toBe("change?chSeq=9");
  fireEvent.click(document.querySelector('[data-change-line="2"]')!);
  await waitFor(() => expect(document.querySelector('[data-change-open-target="2"]')).not.toBeNull());
  fireEvent.click(document.querySelector('[data-change-open-target="2"]')!);
  expect(useViewStore.getState().beside).toContain(draft.id);
  const read = lists.length;
  view.rerender(shown({ ...data, info: { ...data.info, automationsVersion: "1" } }));
  await waitFor(() => expect(lists.length).toBeGreaterThan(read));
});

test("a change unfolds once, when all it shows is read, and again at once from what its line kept", async () => {
  const data = screenData();
  seedAutomations(data, listOf([fine]));
  const entry = (seq: number, kind: string, id: string) => ({ seq, at: Date.parse("2026-11-27T00:00:00.000Z"), target: { kind, id }, project: "P1",
    title: id, action: "updated", actor: "user", task: null, taskTitle: null, madeBy: null, writers: [], minor: false, workCopy: null, git: null, files: null, fileNames: [], changes: null, unread: null, check: null, reason: null });
  const entries = [entry(2, "skill", "/skills/one"), entry(1, "automation", fine.id)];
  let asked: { path: string; answer: (value: unknown) => void; fail: (error: Error) => void }[] = [];
  vi.spyOn(api, "request").mockImplementation(async path => {
    if (path.startsWith("change-history/summary")) return { lines: 2, git: 0, latest: [] };
    if (path.startsWith("change-history?")) return { entries, nextBefore: null, through: null };
    return new Promise((answer, fail) => { asked.push({ path, answer, fail }); });
  });
  render(<TestWorkspace data={data}><TabbedWindow id={fine.id} /></TestWorkspace>);
  fireEvent.click(document.querySelector('[data-automation-pane="changes"]')!);
  await waitFor(() => expect(document.querySelector('[data-change-line="1"]')).not.toBeNull());
  const row = (seq: number) => document.querySelector<HTMLElement>(`[data-change-line="${seq}"]`)!;
  const unfolded = (seq: number) => row(seq).nextElementSibling!.getAttribute("data-open") === "true";
  const settle = async (path: string, how: (read: typeof asked[number]) => void) => {
    const reads = asked.filter(read => read.path === path);
    expect(reads).not.toHaveLength(0);
    asked = asked.filter(read => read.path !== path);
    await act(async () => { reads.forEach(how); await new Promise(done => setTimeout(done)); });
  };
  const detail = (index: number) => ({ entry: entries[index], changes: [], exists: true, relatedEntries: [] });
  // The press is taken at once, and nothing unfolds to a placeholder.
  fireEvent.click(row(1));
  expect(row(1).getAttribute("aria-expanded")).toBe("true");
  expect(row(1).getAttribute("aria-busy")).toBe("true");
  expect(unfolded(1)).toBe(false);
  await settle("change-history/1", ({ fail }) => fail(new ApiError("Synthetic")));
  // What could not be read opens on that, and stays open while it is asked again.
  await waitFor(() => expect(unfolded(1)).toBe(true));
  const retry = row(1).nextElementSibling!.querySelector<HTMLElement>("[data-message-actions] button")!;
  fireEvent.click(retry);
  expect(unfolded(1)).toBe(true);
  await settle("change-history/1", ({ answer }) => answer(detail(1)));
  expect(unfolded(1)).toBe(true);
  expect(document.querySelector('[data-change-detail="1"]')).not.toBeNull();
  // Closed and pressed again, it opens on what its line kept.
  fireEvent.click(row(1));
  expect(unfolded(1)).toBe(false);
  fireEvent.click(row(1));
  expect(unfolded(1)).toBe(true);
  expect(document.querySelector("[data-change-detail-loading]")).toBeNull();
  // One that shows its files waits for them too.
  fireEvent.click(row(2));
  await settle("change-history/2", ({ answer }) => answer(detail(0)));
  expect(unfolded(2)).toBe(false);
  await settle("change-history/2/files", ({ answer }) => answer({ files: [], more: 0, excluded: 0, times: [], unread: null }));
  await waitFor(() => expect(unfolded(2)).toBe(true));
});

test("when it runs is said from the events, actions and actors the configuration names", async () => {
  const t = i18n.getFixedT("en", "automations");
  const said = (...on: [string, Record<string, unknown>?][]) =>
    whenText(t, { on: on.map(([event, where = {}]) => ({ event, where })), filter: null } as Parameters<typeof whenText>[1], "UTC");
  expect(said(["request"])).toBe("When an AI is asked to work");
  expect(said(["request", { by: ["user", "coordinator"] }])).toBe("When an AI is asked to work (by you or the coordinator)");
  expect(said(["request", { by: "ai", to: "member" }])).toContain("by an AI");
  expect(said(["comment", { by: "ai", role: "owner" }])).toBe("When a note is added (the owner only)");
  expect(said(["question", { action: "asked", askedTo: "user" }])).toBe("When an AI asks a question (to you)");
  expect(said(["report", { action: ["accepted", "sent_back"] }])).toBe("When one of these happens: result accepted or result sent back");
  expect(said(["task", { action: "archived" }])).toBe("When a task is archived");
  expect(said(["task", { action: "done", from: "waiting" }])).toBe("When a task moves from Awaiting review to Done");
  // A state and another change of a task are two ways to start.
  expect(said(["task", { action: ["created", "done"] }])).toBe("When a task becomes Done, or when a task is created");
  // What narrows it holds for both.
  expect(said(["task", { action: ["created", "done"], by: "user" }], ["comment"]))
    .toBe("When a task becomes Done (by you), or when a task is created (by you), or when a note is added");
  // With several events, a condition belongs to its own event.
  expect(said(["question", { action: "asked" }], ["task", { action: "waiting", userRequestedOnly: true }]))
    .toBe("When an AI asks a question, or when a task becomes Awaiting review (only tasks you requested)");
  // A skill's name keeps its letters also where it leads the words.
  await i18n.loadLanguages("ja");
  expect(whenText(i18n.getFixedT("ja", "automations"), { on: [{ event: "task", before: false, where: { action: "done", skills: ["Hallmark"] } }], filter: null }, "UTC"))
    .toBe("タスクが完了になったとき（Hallmark を使用したタスク）");
});

test("an automation's files tab lists its own files of the project's folder, narrows to a folder and opens one", () => {
  const file = (name: string, day: number) => ({ name, at: `2026-11-0${day}T00:00:00.000Z`, size: 10, revision: "r" });
  const data = screenData(tree({ tasks: [dto({ id: "P1", kind: "project", files: [
    file("plan.md", 1), file("automations/A1/memo.md", 2), file("automations/A1/days/0103.json", 3), file("automations/A10/memo.md", 4)] })] }));
  const one = automation({ id: "A1", folderProjects: ["P1"] });
  seedAutomations(data, listOf([one]));
  opened(one.id);
  windowOn(data, one.id);
  fireEvent.click(document.querySelector('[data-automation-pane="files"]')!);
  const listed = () => [...document.querySelectorAll("[data-file-row]")].map(row => row.getAttribute("data-file-row"));
  expect(listed()).toEqual(["automations/A1/days/0103.json", "automations/A1/memo.md"]);
  fireEvent.click([...document.querySelectorAll("[data-automation-files] button")].find(button => button.textContent?.startsWith("days"))!);
  expect(listed()).toEqual(["automations/A1/days/0103.json"]);
  fireEvent.click(document.querySelector("[data-file-row]")!);
  expect(useViewStore.getState().beside).toBe("P1/automations/A1/days/0103.json");
});
