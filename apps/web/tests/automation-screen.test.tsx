import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { ApiError } from "../src/data/client";
import { api } from "../src/data/resources";
import { queryClient } from "../src/data/query-client";
import { formatLogTime } from "../src/domain/time";
import { useDialogStore } from "../src/state/dialog-store";
import { NARROW_QUERY, useViewStore } from "../src/state/view-store";
import { TaskActionSlot } from "../src/features/coordinator/task-action-slot";
import { AutomationsFace } from "../src/features/automations/AutomationsFace";
import { AutomationWindow } from "../src/features/automations/AutomationWindow";
import { AutomationAttentionRows } from "../src/features/automations/AttentionRows";
import { automationRuntimeModule } from "../src/features/automations/runtime-lazy";
import { defineLazyModule } from "../src/lib/lazy-module";
import { automationsMoved, automationsValues, readAutomations } from "../src/features/automations/place";
import { dayCounts } from "../src/features/automations/words";
import { automation, listOf, run, seedAutomations, seedOne, serverPreview, serverRun, serverCandidate, version } from "./automation-fixture";
import { at, logEntry, project, screenData, taskFixture, TestWorkspace, tree, userBall } from "./fixtures";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); queryClient.clear(); useViewStore.setState(useViewStore.getInitialState()); useDialogStore.setState(useDialogStore.getInitialState()); });
const text = (selector: string) => document.querySelector(selector)?.textContent ?? null;
const rows = (group: string) => [...document.querySelectorAll(`[data-automation-group="${group}"] [data-automation-row]`)].map(row => row.getAttribute("data-automation-row"));

// It failed, and a run skipped for another reason came after: the failure is said by the run that failed.
const failing = automation({ id: "A7", name: "Weekly fixes",
  attention: [{ kind: "failed", at: "2026-11-27T00:33:00.000Z", run: 4, reasonKind: "ai_unavailable", reasonText: null }],
  lastRun: run(5, { automationId: "A7", state: "skipped", reasonKind: "daily_limit", summary: null, at: "2026-11-27T00:40:00.000Z" }) });
const fine = automation({ id: "A2", name: "Morning" });
const draft = automation({ id: "A9", name: "Findings", enabled: false, everEnabled: false, live: null,
  latest: version({ review: { state: "fix", findings: [{ level: "note", file: "main.ts", line: 4, text: "Cut long text" }], summary: "", model: "sonnet", at: "2026-11-27T05:01:00.000Z", acknowledged: null } }) });

test("the table puts those asking for a look first, shows the run that failed, and marks a draft by its name", () => {
  const data = screenData();
  seedAutomations(data, listOf([fine, failing, draft]));
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);
  expect([rows("attention"), rows("on"), rows("rest")]).toEqual([["A7"], ["A2"], ["A9"]]);
  expect(document.querySelector('[data-automation-row="A7"] [data-automation-last] [data-automation-attention="runs.state.failed"]')?.textContent)
    .toContain(formatLogTime("2026-11-27T00:33:00.000Z", "en"));
  expect(document.querySelector('[data-automation-row="A9"] [data-automation-mark="draft"]')).not.toBeNull();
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
  expect([useViewStore.getState().automation, useViewStore.getState().automations]).toEqual([{ id: "A7", pane: "about" }, null]);
});

const unread = { state: "fix" as const, findings: [{ level: "must" as const, file: "main.ts", line: 9, text: "Counts done tasks too" }], summary: "", model: "sonnet", at: "2026-11-27T05:01:00.000Z", acknowledged: null };

const opened = (id: string) => { useViewStore.setState({ automation: { id, pane: "about" } }); };
const windowOn = (data: ReturnType<typeof screenData>, id: string) =>
  render(<TestWorkspace data={data}><TaskActionSlot /><AutomationWindow id={id} mode="embedded" /></TestWorkspace>);

test("a failed run keeps its explanation in the overview and fetches its content once when expanded", async () => {
  const data = screenData();
  const failed = run(4, { automationId: failing.id, state: "failed", httpStatus: 503, reasonKind: "program_failed" });
  const one = { ...failing, attention: [{ kind: "failed" as const, at: failed.at, run: failed.number, reasonKind: "program_failed",
    reasonText: null, httpStatus: 503, destinationFailed: true }] };
  seedAutomations(data, listOf([one]), { [one.id]: [failed] });
  const read = vi.spyOn(api, "request").mockResolvedValue({ run: { ...serverRun(4, "live"), state: "failed", report: "Synthetic delivery report" }, event: null });
  opened(one.id);
  windowOn(data, one.id);
  expect(text("[data-automation-failure-reason]")).toContain("503");
  const reads = () => read.mock.calls.filter(([path]) => path.includes("automation/run/get"));
  expect(reads()).toHaveLength(0);
  fireEvent.click(document.querySelector('[data-automation-pane="log"]')!);
  expect(reads()).toHaveLength(0);
  const expand = document.querySelector("[data-automation-run-open]")!;
  fireEvent.click(expand);
  await waitFor(() => expect(text("[data-automation-run-detail]")).toContain("Synthetic delivery report"));
  fireEvent.click(expand);
  fireEvent.click(expand);
  expect(text("[data-automation-run-detail]")).toContain("Synthetic delivery report");
  expect(reads()).toHaveLength(1);
});

test("the description orders the relevant stages and opens input and output details on request", () => {
  const data = screenData();
  const base = version();
  const described = automation({ latest: version({ docs: {
    run: { ...base.docs.run, returns: "Task identifier" },
    condition: { summary: "Selects one event", body: "", params: [], returns: null, throws: [] },
  } }) });
  seedAutomations(data, listOf([described]));
  opened(described.id);
  windowOn(data, described.id);
  expect([...document.querySelectorAll<HTMLElement>("[data-automation-stage]")].map(node => node.dataset.automationStage))
    .toEqual(["start", "condition", "run"]);
  expect(text("[data-automation-about]")).not.toContain("Task identifier");
  fireEvent.click(document.querySelector("[data-automation-specs]")!);
  expect(text("[data-automation-about]")).toContain("Task identifier");
});

test("a draft whose AI review found something is turned on from its band, saying the person read it", async () => {
  const data = screenData();
  seedAutomations(data, listOf([draft]));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });

    return new Promise(() => {});
  });
  opened("A9");
  windowOn(data, "A9");
  expect(document.querySelector('[data-automation-finding="note"]')).toBeNull();
  fireEvent.click(document.querySelector("[data-automation-review-open]")!);
  expect(text('[data-automation-finding="note"]')).toContain("Cut long text");
  expect(document.querySelector("[data-automation-toggle]")).toBeNull();
  const reason = document.querySelector<HTMLInputElement>('[data-automation-band="before-on"] [data-change-reason-input]')!;
  expect(document.querySelector<HTMLButtonElement>("[data-automation-band-act]")!.disabled).toBe(true);
  fireEvent.change(reason, { target: { value: "Reviewed the instruction" } });
  fireEvent.click(document.querySelector("[data-automation-band-act]")!);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/enable"))?.body).toEqual({ automation: "A9", expectedHash: draft.hash, acknowledgeReview: true, reason: "Reviewed the instruction" }));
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
  expect([...document.querySelectorAll("[data-automation-differs]")].map(mark => mark.textContent)).toEqual(["1", "3"]);
  fireEvent.click(document.querySelector("[data-automation-diff]")!);
  await waitFor(() => expect(text('[data-automation-source-diff] [data-line="del"]')).toContain("old()"));
  expect(text('[data-automation-source-diff] [data-line="add"]')).toContain("new()");
  expect(useViewStore.getState().automation?.pane).toBe("about");
  expect(document.querySelector<HTMLButtonElement>("[data-automation-band-act]")?.disabled).toBe(true);
  expect(document.querySelector<HTMLInputElement>('[data-automation-band="awaiting"] [data-change-reason-input]')).not.toBeNull();
  // Asked once before it goes: nothing is sent until the dialog says so, with the reason.
  fireEvent.click(document.querySelector("[data-automation-discard]")!);
  expect(sent.some(call => call.path.includes("automation/restore"))).toBe(false);
  const discardYes = document.querySelector<HTMLButtonElement>("[data-automation-discard-yes]")!;
  expect(discardYes.disabled).toBe(true);
  fireEvent.change(document.querySelector('[data-automation-discard-confirm] [data-change-reason-input]')!, { target: { value: "Keep the running version" } });
  expect(discardYes.disabled).toBe(false);
  fireEvent.click(discardYes);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/restore"))?.body).toEqual({ automation: "A3", expectedHash: waiting.hash, version: live.digest, reason: "Keep the running version" }));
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
  opened("A2");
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
  expect(execute.textContent).toContain("write to the automation folder (automations/A2)");
  const writes = () => sent.filter(call => call.path.endsWith("automation/try"));
  const reads = () => sent.filter(call => /automation\/(list|get|run\/list)\?/.test(call.path));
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
  expect(reads().some(call => call.path.includes("automation/run/list"))).toBe(true);
});

test("a new version whose review is unread is turned on only after its findings are shown, saying they were read", async () => {
  const live = version({ digest: "sha256:" + "1".repeat(64) });
  const latest = version({ digest: "sha256:" + "2".repeat(64), review: unread });
  const waiting = automation({ id: "A3", latest, live, awaitingEnable: true, attention: [{ kind: "awaiting_enable", at: "2026-11-27T07:10:00.000Z", run: null, reasonKind: null, reasonText: null }] });
  const data = screenData();
  seedAutomations(data, listOf([waiting]));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });

    return new Promise(() => {});
  });
  opened("A3");
  windowOn(data, "A3");
  // Pressed twice, nothing is sent: the findings come first, and where the press was stands Cancel.
  fireEvent.click(document.querySelector('[data-automation-band="awaiting"] [data-automation-band-act]')!);
  expect(document.querySelector('[data-automation-band="before-on"] h3 + [data-automation-band-back]')).not.toBeNull();
  expect(sent.some(call => call.path.includes("automation/enable"))).toBe(false);
  expect(text('[data-automation-band="before-on"] [data-automation-finding="must"]')).toContain("Counts done tasks too");
  // Having read them, the person may go back to the band they came from (to drop the new version instead).
  fireEvent.click(document.querySelector("[data-automation-band-back]")!);
  expect(document.querySelector('[data-automation-band="awaiting"]')).not.toBeNull();
  fireEvent.click(document.querySelector('[data-automation-band="awaiting"] [data-automation-band-act]')!);
  fireEvent.change(document.querySelector('[data-automation-band="before-on"] [data-change-reason-input]')!, { target: { value: "Acknowledged the findings" } });
  fireEvent.click(document.querySelector('[data-automation-band="before-on"] [data-automation-band-act]')!);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/enable"))?.body).toEqual({ automation: "A3", expectedHash: waiting.hash, acknowledgeReview: true, reason: "Acknowledged the findings" }));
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
  opened("A2");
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

test("a review shows the full required finding before enabling and discloses notes on request", () => {
  const review = { state: "fix" as const, summary: "A long summary of everything the review saw. ".repeat(10), model: "sonnet", at: "2026-11-27T05:01:00.000Z", acknowledged: null,
    findings: [{ level: "note" as const, file: "main.ts", line: 2, title: "A note", text: "A note in full" },
      { level: "must" as const, file: "main.ts", line: 9, title: "Counts done tasks too", text: "It counts done tasks too, in full" },
      { level: "note" as const, file: "main.ts", line: 12, title: "Another note", text: "Another note in full" }] };
  const reviewed = automation({ id: "A9", enabled: false, everEnabled: false, live: null, latest: version({ review }) });
  const data = screenData();
  seedAutomations(data, listOf([reviewed]));
  opened("A9");
  windowOn(data, "A9");
  const must = document.querySelector('[data-automation-finding="must"]')!;
  expect(must.textContent).toContain("It counts done tasks too, in full");
  expect(must.compareDocumentPosition(document.querySelector("[data-automation-band-act]")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.querySelector('[data-automation-finding="note"]')).toBeNull();
  fireEvent.click(document.querySelector("[data-automation-review-open]")!);
  expect(document.querySelectorAll('[data-automation-finding="note"]')).toHaveLength(2);
});

test("a scheduled automation previews a run now without asking for an event", async () => {
  const clocked = automation({ id: "A4", latest: version({ facts: { ...version().facts, when: { event: "schedule", where: { cron: "0 9 * * *" }, textKey: "trigger.schedule", filter: null } },
    docs: { run: { summary: "Sums up", body: "", params: [], returns: null, throws: [] }, condition: { summary: "Only on weekdays", body: "", params: [], returns: null, throws: [] } } }) });
  const data = screenData(tree());
  seedAutomations(data, listOf([clocked]), { A4: [] });
  const sent: unknown[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    if (path.includes("automation/preview")) { sent.push(body); return { trial: { directEffects: false, dailyLimit: false }, preview: null }; }
    if (path.includes("automation/trial-candidates")) sent.push(path);
    return new Promise(() => {});
  });
  opened("A4");
  windowOn(data, "A4");
  fireEvent.click(document.querySelector("[data-automation-try]")!);
  await waitFor(() => expect(sent).toEqual([{ automation: "A4", trial: true, version: clocked.latest.digest }]));
  expect(document.querySelector("[data-automation-try-event], [data-automation-try-write]")).toBeNull();
});

test("an outside effect the review also names is said once, with its finding, never as none found", () => {
  const review = { state: "fix" as const, summary: "", model: "sonnet", at: "2026-11-27T05:01:00.000Z", acknowledged: null,
    findings: [{ level: "must" as const, file: "main.ts", line: 4, title: "Deletes files it does not describe", text: "It deletes files", outsideEffect: "file" as const, outsidePart: "node:fs/promises" },
      { level: "note" as const, file: "main.ts", line: 9, title: "Sends out what it does not describe", text: "It sends out", outsideEffect: "network" as const, outsidePart: "fetch" }] };
  const sweep = automation({ id: "A13", enabled: false, everEnabled: false, live: null,
    latest: version({ review, direct: [{ kind: "file", text: "node:fs/promises" }, { kind: "network", text: "fetch" }] }) });
  const data = screenData();
  seedAutomations(data, listOf([sweep]));
  opened("A13");
  windowOn(data, "A13");
  const band = text('[data-automation-band="before-on"]')!;
  expect(band).toContain("node:fs/promises");
  expect(band).toContain("Deletes files it does not describe");
  expect(band).not.toContain("None found");
});

test("list stages intersect with search and read the running version", () => {
  const schedule = version({ facts: { ...version().facts,
    when: { event: "schedule", where: { cron: "0 9 * * *" }, textKey: "trigger.schedule", filter: null } } });
  const state = version({ facts: { ...version().facts,
    when: { event: "task.state_changed", where: { to: ["doing", "done"], userRequestedOnly: true }, textKey: "trigger.state", filter: "Checks page changes" } } });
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
    fireEvent.click(document.querySelector(`[data-automation-filter="${stage}"]`)!);
    fireEvent.click(document.querySelector(`[data-automation-filter-menu="${stage}"] [data-automation-filter-choice="${value}"]`)!);
  };
  choose("trigger", "state");
  expect(document.querySelector('[data-automation-filter="trigger"]')?.getAttribute("aria-label")).toBe("Trigger: State change");
  fireEvent.click(document.querySelector('[data-automation-filter="trigger"]')!);
  expect(document.querySelector('[role="menu"] [role="menuitemradio"][data-automation-filter-choice="state"]')?.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(document.querySelector('[data-automation-filter="trigger"]')!);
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

test("automation tab changes make a history step while filters, including leaving the calendar by trigger, replace it", () => {
  const parse = (query: string) => readAutomations(new URLSearchParams(`face=automations&${query}`));
  const states = parse("trigger=state&to=done&from=invalid&action=tasks&hook=http&by=human&result=failed");
  const calendar = parse("automations=calendar&trigger=signal&hook=http&action=tasks");
  const history = parse("automations=runs&trigger=signal&hook=http&result=failed");
  expect(new URLSearchParams(automationsValues(states)).toString()).toBe("face=automations&trigger=state&to=done&action=tasks");
  expect(new URLSearchParams(automationsValues(calendar)).toString()).toBe("face=automations&automations=calendar&trigger=schedule&action=tasks");
  expect(new URLSearchParams(automationsValues(history)).toString()).toBe("face=automations&automations=runs&trigger=signal&hook=http&result=failed");
  const scheduled = parse("trigger=schedule&action=tasks");
  expect(automationsMoved(scheduled, calendar)).toBe(true);
  expect(automationsMoved(calendar, scheduled)).toBe(true);
  expect(automationsMoved(calendar, states)).toBe(false);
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
  expect(useViewStore.getState().automations).toEqual({ tab: "list" });
});

test("dayCounts separates outcomes into mutually exclusive buckets including folded runs", () => {
  const counts = dayCounts([
    run(1, { state: "done" }),
    run(2, { state: "failed" }),
    run(3, { state: "waiting" }),
    run(4, { kind: "trial", state: "done" }),
    run(5, { state: "skipped", folded: 3 }),
  ]);
  expect(counts).toEqual({ done: 1, failed: 1, running: 0, waiting: 1, stopped: 0, trial: 1, skipped: 4 });
});

test("empty or builtin-only automation list offers natural-language examples without a create badge button", () => {
  const data = screenData();
  seedAutomations(data, listOf([]));
  useViewStore.getState().showAutomations({ tab: "list" });
  const { unmount } = render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);
  expect(document.querySelector("[data-automation-filters]")).toBeNull();
  expect(text("[data-automation-empty]")).toContain("No automations yet");
  expect(document.querySelector("[data-automation-empty-create]")).toBeNull();
  expect(document.querySelectorAll("[data-warm-example]")).toHaveLength(3);
  unmount();

  const builtinData = screenData();
  seedAutomations(builtinData, listOf([automation({ id: "A1", builtin: "instruction-lessons" })]));
  render(<TestWorkspace data={builtinData}><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);
  expect(document.querySelector("[data-automation-row='A1']")).not.toBeNull();
  expect(text("[data-automation-empty]")).toContain("No custom automations yet");
  expect(text("[data-automation-empty]")).not.toContain("No automations yet");
  expect(document.querySelector("[data-automation-empty-create]")).toBeNull();
  expect(document.querySelectorAll("[data-warm-example]")).toHaveLength(3);
});

test("both scope tiles remain visible after selecting a project, including in its automation window", () => {
  const data = screenData(tree({ tasks: [project({ id: "P1", title: "Operations" }), project({ id: "P2", title: "Planning" })] }));
  const globalAuto = automation({ id: "A1", project: null, builtin: "instruction-lessons", name: "Pick up reusable guidance" });
  const projAuto = automation({ id: "A2", project: "P1", builtin: null, name: "Nightly check" });
  seedAutomations(data, listOf([globalAuto, projAuto]));
  useViewStore.getState().showAutomations({ tab: "list" });
  const { unmount } = render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);
  expect(text("[data-automation-row='A1']")).toContain("Built-in");
  expect(document.querySelector("[data-automation-row='A1'] [aria-label='Global']")).not.toBeNull();
  const projectTile = () => document.querySelector("[data-automation-row='A2'] [aria-label='Operations']");
  expect(projectTile()).not.toBeNull();
  act(() => useViewStore.getState().setProject("P1"));
  expect(projectTile()).not.toBeNull();
  expect(document.querySelector("[data-automation-row='A1'] [aria-label='Global']")).not.toBeNull();
  unmount();
  opened(projAuto.id);
  windowOn(data, projAuto.id);
  expect(document.querySelector("[data-project-tile][aria-label='Operations']")).not.toBeNull();
});

test("overview places judge AI under condition, worker AI under run, and lists all config limits", () => {
  const data = screenData();
  const base = version();
  const item = automation({
    id: "A1",
    builtin: "instruction-lessons",
    latest: version({
      facts: {
        ...base.facts,
        limits: { ...base.facts.limits, perDay: 40, aiCallsPerDay: 25, tasksPerRun: 1, timeoutMinutes: 10, waitForPrevious: false },
        ai: [
          { name: "judge", agent: "claude", model: "haiku", effort: "low", purpose: null, use: "agent", stage: "condition", costHint: null },
          { name: "worker", agent: "claude", model: "opus", effort: "low", purpose: null, use: "task", stage: "run", costHint: null },
        ],
      },
      docs: {
        ...base.docs,
        condition: { summary: "Checks whether the instruction is reusable", body: "", params: [], returns: null, throws: [] },
      },
    }),
  });
  seedAutomations(data, listOf([item]));
  opened("A1");
  windowOn(data, "A1");

  expect(text("[data-automation-about]")).toContain("identifies recurring rules in instructions");
  expect(text('[data-automation-stage="condition"]')).toContain("haiku(low)");
  expect(text('[data-automation-stage="condition"]')).not.toContain("opus(low)");
  expect(text('[data-automation-stage="run"]')).toContain("opus(low)");
  expect(text('[data-automation-stage="run"]')).not.toContain("haiku(low)");

  const limits = text("[data-automation-limits]");
  expect(limits).toContain("Up to 40 a day");
  expect(limits).toContain("Up to 25 a day");
  expect(limits).toContain("Up to 1 per run");
  expect(limits).toContain("10 minutes");
  expect(limits).toContain("Continue without waiting");
  expect(limits).toContain("UTC");
});

test("overview places run-only agent.run under run and shows tasksPerRun=0 and local timezone", () => {
  const data = screenData();
  const base = version();
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const item = automation({
    id: "A2",
    builtin: null,
    latest: version({
      facts: {
        ...base.facts,
        limits: { ...base.facts.limits, perDay: 10, aiCallsPerDay: 5, tasksPerRun: 0, timeoutMinutes: 5, waitForPrevious: true, timezone: localZone },
        ai: [{ name: "summarizer", agent: "claude", model: "haiku", effort: "low", purpose: null, use: "agent", stage: "run", costHint: null }],
      },
      docs: { ...base.docs, condition: null },
    }),
  });
  seedAutomations(data, listOf([item]));
  opened("A2");
  windowOn(data, "A2");

  expect(document.querySelector('[data-automation-stage="condition"]')).toBeNull();
  expect(text('[data-automation-stage="run"]')).toContain("haiku(low)");
  const limits = text("[data-automation-limits]");
  expect(limits).toContain("None (0)");
  expect(limits).toContain("Wait until it finishes");
  expect(limits).toContain(localZone);
});

test("a message trigger names the senders the configuration allows, not only the person", () => {
  const t = i18n.getFixedT("en", "automations");
  const role = (name: string) => t(`trigger.role.${name}`);
  const cases: { name: string; where: Record<string, unknown>; is: string | null; has: string[] }[] = [
    { name: "every sender", where: { by: "human", type: "instruction" }, is: null, has: [role("user"), role("coordinator")] },
    { name: "the person only", where: { by: "human", type: "instruction", role: "user" }, is: t("trigger.message.human.instruction"), has: [] },
    { name: "the coordinator only", where: { by: "human", type: "instruction", role: "coordinator" }, is: t("trigger.coordinatorInstruction"), has: [] },
    { name: "both named", where: { by: "human", type: "instruction", role: ["user", "coordinator"] }, is: null, has: [role("user"), role("coordinator")] },
    { name: "several kinds from every sender", where: { by: "human", type: ["instruction", "answer"] }, is: null, has: [role("user"), role("coordinator")] },
    { name: "every AI sender", where: { by: "ai", type: "instruction" }, is: t("trigger.message.ai.instruction"), has: [] },
    { name: "a named AI sender", where: { by: "ai", type: "report", role: "owner" }, is: null, has: [role("owner")] },
    { name: "both AI senders", where: { by: "ai", type: "report", role: ["owner", "member"] }, is: null, has: [role("owner"), role("member")] },
  ];
  for (const [index, one] of cases.entries()) {
    const data = screenData();
    const base = version();
    const id = `M${index}`;
    const item = automation({ id, builtin: null, latest: version({
      facts: { ...base.facts, when: { event: "task.message", where: one.where, textKey: "trigger.message", filter: null } },
      docs: { ...base.docs, condition: null },
    }) });
    seedAutomations(data, listOf([item]));
    useViewStore.setState({ automation: { id, pane: "about" } });
    const { unmount } = render(<TestWorkspace data={data}><TaskActionSlot /><AutomationWindow id={id} mode="embedded" /></TestWorkspace>);
    const line = document.querySelector('[data-automation-stage="start"] p')?.textContent ?? "";
    // One named sender keeps that sender's own words; every other case must name each sender it takes.
    if (one.is === null) for (const word of one.has) expect(line, one.name).toContain(word);
    else expect(line, one.name).toBe(one.is);
    unmount();
  }
});

test("automation list and detail window display cumulative calls, execution time, and tokens", () => {
  const active = automation({ id: "A1", name: "Daily digest", stats: { calls: 12, durationMs: 185_000, tokens: 124_500 } });
  const unused = automation({ id: "A2", name: "Unused", stats: { calls: 0, durationMs: 0, tokens: 0 } });
  const data = screenData();
  seedAutomations(data, listOf([active, unused]));
  useViewStore.getState().showAutomations({ tab: "list" });
  const { unmount } = render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);
  expect(text("[data-automation-row='A1'] [data-automation-row-stats]")).toContain("12 runs");
  expect(text("[data-automation-row='A1'] [data-automation-row-stats]")).toContain("3 min");
  expect(text("[data-automation-row='A1'] [data-automation-row-stats]")).toContain("125k");
  expect(document.querySelector("[data-automation-row='A2'] [data-automation-row-stats]")).toBeNull();
  unmount();

  render(<TestWorkspace data={data}><AutomationWindow id="A1" mode="embedded" /></TestWorkspace>);
  expect(text("[data-automation-stat='calls']")).toBe("12 runs");
  expect(text("[data-automation-stat='duration']")).toBe("3 min");
  expect(text("[data-automation-stat='tokens']")).toBe("125k");
});

test("home attention row surfaces deferred automation chunk failures with Retry then Reload page", async () => {
  const data = screenData();
  let attempts = 0;
  const failingRuntime = defineLazyModule(async () => {
    attempts += 1;
    throw new TypeError(`Failed to fetch dynamically imported module (${attempts})`);
  });
  vi.spyOn(automationRuntimeModule, "load").mockImplementation(() => failingRuntime.load());
  vi.spyOn(api, "request").mockImplementation(async (_path, schema) => {
    if ("then" in schema) await schema;
    throw new Error("unreachable");
  });

  render(<TestWorkspace data={data}><AutomationAttentionRows /></TestWorkspace>);

  const firstAlert = await waitFor(() => {
    const el = document.querySelector('[data-home-automations-error] [role="alert"]');
    expect(el).not.toBeNull();
    return el!;
  });
  expect(firstAlert.getAttribute("data-lazy-recovery")).toBe("retry");
  const retryButton = firstAlert.querySelector<HTMLButtonElement>("button")!;
  expect(retryButton.textContent).toContain("Retry");

  fireEvent.click(retryButton);
  await waitFor(() => {
    const el = document.querySelector('[data-home-automations-error] [role="alert"]');
    expect(el?.getAttribute("data-lazy-recovery")).toBe("reload");
    expect(el?.querySelector("button")?.textContent).toContain("Reload page");
  });
  expect(attempts).toBe(2);
});

test("trial dialog counts distinct created tasks and distinguishes existing-task requests and stops", async () => {
  const scenarios = [
    {
      intents: [
        { name: "tasks.create", target: null, input: { title: "New work", instruction: null, ai: null }, request: false, httpStatus: null, code: null, outcome: "done" },
        { name: "tasks.request", target: { task: "preview-1", name: null, host: null }, input: { title: null, instruction: "Run it", ai: null }, request: true, httpStatus: null, code: null, outcome: "done" },
      ],
      expectInclude: ["create tasks and assign to AI · 1"],
      expectExclude: ["create tasks and assign to AI · 2", "request on existing tasks", "stop tasks"],
    },
    {
      intents: [
        { name: "tasks.request", target: { task: "T12", name: null, host: null }, input: { title: null, instruction: "Continue", ai: null }, request: true, httpStatus: null, code: null, outcome: "done" },
        { name: "tasks.stop", target: { task: "T13", name: null, host: null }, input: { title: null, instruction: null, ai: null }, request: null, httpStatus: null, code: null, outcome: "done" },
      ],
      expectInclude: ["request on existing tasks · 1", "stop tasks · 1"],
      expectExclude: ["create tasks"],
    },
  ];
  for (const scenario of scenarios) {
    const data = screenData(tree());
    seedAutomations(data, listOf([fine]), { A2: [] });
    vi.spyOn(api, "request").mockImplementation(async (path: string) => {
      if (path.includes("automation/trial-candidates")) return { candidates: [serverCandidate("s1")], example: { service: "api" }, trial: { directEffects: false } };
      if (path.includes("automation/preview")) return { trial: { directEffects: false }, preview: serverPreview("s1", "passes", scenario.intents, "done") };
      return new Promise(() => {});
    });
    opened("A2");
    windowOn(data, "A2");
    fireEvent.click(document.querySelector("[data-automation-try]")!);
    const radio = await waitFor(() => {
      const input = document.querySelector('[data-automation-try-event="s1"] input');
      expect(input).not.toBeNull();
      return input!;
    });
    fireEvent.click(radio);
    const execute = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>("[data-automation-try-do]")!;
      expect(button.disabled).toBe(false);
      return button;
    });
    for (const part of scenario.expectInclude) expect(execute.textContent).toContain(part);
    for (const part of scenario.expectExclude) expect(execute.textContent).not.toContain(part);
    cleanup();
    vi.restoreAllMocks();
    queryClient.clear();
  }
});

test("BeforeOnBand shows coordinator access when uses.coordinator is declared and gates switching to a version that adds it", () => {
  const withoutCoord = version({ digest: "sha256:" + "1".repeat(64), facts: { ...version().facts, coordinator: false } });
  const withCoord = version({ digest: "sha256:" + "2".repeat(64), facts: { ...version().facts, coordinator: true } });

  const draftWithCoord = automation({ id: "A20", enabled: false, everEnabled: false, live: null, latest: withCoord });
  const draftWithoutCoord = automation({ id: "A21", enabled: false, everEnabled: false, live: null, latest: withoutCoord });
  const upgrading = automation({ id: "A22", enabled: true, everEnabled: true, live: withoutCoord, latest: withCoord, awaitingEnable: true });

  const data = screenData();
  seedAutomations(data, listOf([draftWithCoord, draftWithoutCoord, upgrading]));

  opened("A20");
  const { unmount } = windowOn(data, "A20");
  expect(text('[data-automation-band="before-on"] [data-automation-coordinator-access]'))
    .toBe("Reads the coordinator’s memo and messages, and creates and requests tasks as the coordinator (choosing from enabled AI agents).");
  unmount();

  opened("A21");
  const second = windowOn(data, "A21");
  expect(document.querySelector('[data-automation-band="before-on"] [data-automation-coordinator-access]')).toBeNull();
  second.unmount();

  opened("A22");
  windowOn(data, "A22");
  expect(document.querySelector('[data-automation-band="awaiting"]')).not.toBeNull();
  fireEvent.click(document.querySelector('[data-automation-band="awaiting"] [data-automation-band-act]')!);
  expect(document.querySelector('[data-automation-band="before-on"] [data-automation-coordinator-access]')).not.toBeNull();
});

test("AutomationWindow keeps status, scope, and builtin tags under the title so the header stays uncrowded", () => {
  const globalBuiltin = automation({ id: "A1", name: "Extract rules", project: null, builtin: "extract-rules", enabled: true });
  const data = screenData();
  seedAutomations(data, listOf([globalBuiltin]));

  opened("A1");
  windowOn(data, "A1");
  const headerId = document.querySelector("[data-automation-id]")!;
  expect(headerId.querySelector("[data-insert]")).not.toBeNull();
  expect(headerId.querySelector("[data-automation-mark], [data-automation-status]")).toBeNull();

  const meta = document.querySelector("[data-head-title] [data-automation-meta]")!;
  expect(meta.querySelector('[data-automation-status="on"]')).not.toBeNull();
  expect(meta.querySelector('[data-automation-mark="global"]')).not.toBeNull();
  expect(meta.querySelector('[data-automation-mark="builtin"]')).not.toBeNull();
});

test("home attention row follows the list's stacked width tier and compact list links detail to aria-describedby", () => {
  const data = screenData();
  seedAutomations(data, listOf([fine, failing]));
  const first = render(<TestWorkspace data={data}><AutomationAttentionRows stacked /></TestWorkspace>);
  expect(document.querySelector('[data-home-automation="A7"] [data-row-lines]')).not.toBeNull();
  first.unmount();

  const second = render(<TestWorkspace data={data}><AutomationAttentionRows stacked={false} /></TestWorkspace>);
  expect(document.querySelector('[data-home-automation="A7"] [data-row-lines]')).toBeNull();
  second.unmount();

  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === NARROW_QUERY }));
  useViewStore.getState().showAutomations({ tab: "list" });
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);
  const button = document.querySelector<HTMLButtonElement>('[data-automation-row="A7"] [data-automation-open="A7"]')!;
  const detail = document.querySelector<HTMLElement>('[data-automation-row="A7"] [data-row-detail]')!;
  expect(detail.id).toBeTruthy();
  expect(button.getAttribute("aria-describedby")?.split(" ")).toContain(detail.id);
});

test("list rows toggle on/off without opening detail, omit switches for drafts, and disable when AI is unavailable", async () => {
  const paused = automation({ id: "A4", name: "Paused job", enabled: false, everEnabled: true, live: null });
  const unavailable = automation({ id: "A5", name: "Builtin off", enabled: false, everEnabled: false, live: null, builtin: "extract-rules", disabledReason: "ai_unavailable" });
  const data = screenData();
  seedAutomations(data, listOf([fine, paused, draft, unavailable]));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });
    return new Promise(() => {});
  });
  useViewStore.getState().showAutomations({ tab: "list" });
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);

  expect(document.querySelector('[data-automation-row-toggle="A9"]')).toBeNull();
  const unavailableSwitch = document.querySelector<HTMLButtonElement>('[data-automation-row-toggle="A5"]')!;
  expect(unavailableSwitch.disabled).toBe(true);
  expect(unavailableSwitch.title).not.toBe(document.querySelector<HTMLButtonElement>('[data-automation-row-toggle="A4"]')!.title);

  const onSwitch = document.querySelector<HTMLButtonElement>('[data-automation-row-toggle="A2"]')!;
  expect(onSwitch.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(onSwitch);
  expect(sent.some(call => call.path.includes("automation/disable"))).toBe(false);
  expect(onSwitch.getAttribute("aria-checked")).toBe("true");
  const disableDialog = document.querySelector<HTMLElement>('[data-automation-toggle-confirm="disable"]')!;
  const disableYes = disableDialog.querySelector<HTMLButtonElement>("[data-automation-toggle-confirm-yes]")!;
  expect(disableYes.disabled).toBe(true);
  fireEvent.change(disableDialog.querySelector("[data-change-reason-input]")!, { target: { value: "Pause while editing" } });
  expect(disableYes.disabled).toBe(false);
  fireEvent.click(Array.from(disableDialog.querySelectorAll("button")).find(button => button.textContent === "Cancel")!);
  expect(document.querySelector('[data-automation-toggle-confirm="disable"]')).toBeNull();
  expect(onSwitch.getAttribute("aria-checked")).toBe("true");
  expect(sent.some(call => call.path.includes("automation/disable"))).toBe(false);
  fireEvent.click(onSwitch);
  const reopened = document.querySelector<HTMLElement>('[data-automation-toggle-confirm="disable"]')!;
  expect(reopened.querySelector<HTMLInputElement>("[data-change-reason-input]")!.value).toBe("");
  fireEvent.change(reopened.querySelector("[data-change-reason-input]")!, { target: { value: "Pause while editing" } });
  fireEvent.click(reopened.querySelector("[data-automation-toggle-confirm-yes]")!);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/disable"))?.body).toEqual({ automation: "A2", reason: "Pause while editing" }));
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
    latest: version({ review: { state: "fix", findings: [], summary: "Check", model: "sonnet", at: "2026-11-27T05:01:00.000Z", acknowledged: null } }),
  });
  const data = screenData();
  seedAutomations(data, listOf([needsSetup, staleFlag]));
  const sent: string[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string) => {
    sent.push(path);
    if (path.includes("automation/enable")) {
      throw new ApiError("Acknowledge the review", "conflict", "fix", undefined, [], { kind: "automation_review_unacknowledged" } as never);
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

  opened("A3");
  windowOn(data, "A3");
  const meta = document.querySelector("[data-head-title] [data-automation-meta]")!;
  const toggle = meta.querySelector<HTMLButtonElement>("[data-automation-toggle]")!;
  expect(toggle).not.toBeNull();
  expect(toggle.getAttribute("role")).toBe("switch");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(meta.querySelector('[data-automation-mark="awaiting"]')).not.toBeNull();
  expect(meta.querySelector('[data-automation-mark="global"]')).not.toBeNull();
  expect(document.querySelectorAll("[data-automation-toggle]")).toHaveLength(1);
  expect(document.querySelector("[data-automation-try]")).not.toBeNull();

  fireEvent.click(toggle);
  const disableDialog = document.querySelector<HTMLElement>('[data-automation-toggle-confirm="disable"]')!;
  fireEvent.change(disableDialog.querySelector("[data-change-reason-input]")!, { target: { value: "Stop during maintenance" } });
  fireEvent.click(disableDialog.querySelector("[data-automation-toggle-confirm-yes]")!);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/disable"))?.body).toEqual({ automation: "A3", reason: "Stop during maintenance" }));
});

test("all-runs desktop view renders each run with automation metadata, summary, and single-line day heading", () => {
  const data = screenData();
  const sampleRun = run(1, { automationId: fine.id, state: "done", summary: "Completed morning digest" });
  seedAutomations(data, listOf([fine]), { [fine.id]: [sampleRun] });
  queryClient.setQueryData(["automation-runs", data.info.root, "all", null, null, data.info.automationsVersion, ""], [sampleRun]);
  useViewStore.getState().showAutomations({ tab: "runs" });
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "runs" }} /></TestWorkspace>);

  const dayHeading = document.querySelector("[data-automation-run-day]")!;
  expect(dayHeading).not.toBeNull();
  const row = document.querySelector('[data-automation-run="A2:1"]')!;
  expect(row).not.toBeNull();
  expect(row.textContent).toContain("A2");
  expect(row.textContent).toContain("Morning");
  expect(row.textContent).toContain("Completed morning digest");
  expect(document.querySelector("[data-automation-runs-all] table")).toBeNull();
});

test("paused automation with a newer unenabled version shows the new-version before-on title and diff button", async () => {
  const prevDigest = "sha256:" + "1".repeat(64);
  const nextDigest = "sha256:" + "2".repeat(64);
  const pausedNewer = automation({
    id: "A9", name: "Paused update", enabled: false, everEnabled: true, live: null,
    latest: version({ digest: nextDigest }), lastEnabledDigest: prevDigest,
    awaitingEnable: true, needsBeforeEnable: true,
  });
  const data = screenData();
  seedAutomations(data, listOf([pausedNewer]));
  opened("A9");
  windowOn(data, "A9");

  expect(document.querySelector('[data-automation-meta] [data-automation-mark="awaiting"]')).not.toBeNull();
  fireEvent.click(document.querySelector("[data-automation-toggle]")!);
  await waitFor(() => expect(document.querySelector('[data-automation-band="before-on"]')).not.toBeNull());
  expect(text('[data-automation-band="before-on"]')).toContain("Before turning on the new version");
  expect(document.querySelector('[data-automation-band="before-on"] [data-automation-diff]')).not.toBeNull();
});

test("created tasks in overview and run history use the shared task status look (question, review, awaited) and fall back when unindexed", () => {
  const madeByLog = (runNumber: number) => [logEntry({
    actor: { kind: "automation", automationId: fine.id, revision: 1, runNumber },
    origin: { automationId: fine.id, revision: 1, runNumber, name: fine.name },
  })];
  const asking = taskFixture({
    id: "T10", title: "Rule proposal with question", state: "doing",
    ball: userBall("question", "q1", at, { questionId: "q1" }),
    log: madeByLog(1),
  });
  const reviewing = taskFixture({
    id: "T11", title: "Rule proposal awaiting review", state: "waiting",
    ball: userBall("review", "r1", at),
    log: madeByLog(2),
  });
  // `state: "doing"` with no active run projects to home position "awaited" ("Waiting"), never raw "In progress".
  const awaited = taskFixture({
    id: "T12", title: "Rule proposal paused", state: "doing",
    log: madeByLog(3),
  });
  const data = screenData(tree({ tasks: [asking, reviewing, awaited] }));
  const sampleRun = run(1, {
    automationId: fine.id, state: "done",
    tasks: [
      { id: "T10", title: "Rule proposal with question", state: "doing" },
      { id: "T99", title: "Removed task", state: "done" },
    ],
  });
  seedAutomations(data, listOf([fine]), { [fine.id]: [sampleRun] });

  opened(fine.id);
  windowOn(data, fine.id);
  expect(text('[data-automation-made-task="T10"] [data-automation-made-task-state]')).toBe("Question");
  expect(document.querySelector('[data-automation-made-task="T10"] [data-automation-made-task-state]')?.className).toContain("text-turn");
  expect(text('[data-automation-made-task="T11"] [data-automation-made-task-state]')).toBe("Awaiting review");
  expect(document.querySelector('[data-automation-made-task="T11"] [data-automation-made-task-state]')?.className).toContain("text-turn");
  expect(text('[data-automation-made-task="T12"] [data-automation-made-task-state]')).toBe("Waiting");
  expect(document.querySelector('[data-automation-made-task="T12"] [data-automation-made-task-state]')?.className).toContain("text-muted");

  fireEvent.click(document.querySelector('[data-automation-pane="log"]')!);
  const runStates = [...document.querySelectorAll("[data-automation-task-state]")].map(el => el.textContent);
  expect(runStates).toEqual(["Question", "Done"]);
});

test("automation onboarding guide never auto-starts, runs 3 opt-in steps from the empty screen, and links to Japanese docs", () => {
  const data = screenData();
  seedAutomations(data, listOf([]));
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "list" }} /></TestWorkspace>);

  expect(document.querySelector("[data-automation-guide-balloon]")).toBeNull();
  const emptyDoc = document.querySelector<HTMLAnchorElement>("[data-automation-empty] [data-automation-docs-entry]");
  expect(emptyDoc?.href).toContain("/docs/ja/automation/README.md");
  expect(emptyDoc?.textContent).toContain("(Japanese)");

  fireEvent.click(document.querySelector("[data-automation-empty] [data-automation-guide-start]")!);
  expect(document.querySelector("[data-automation-guide-balloon]")?.getAttribute("data-automation-guide-balloon")).toBe("create");
  expect(text("[data-automation-guide-progress]")).toBe("Guide 1 / 3");
  expect(document.querySelector<HTMLAnchorElement>("[data-automation-guide-doc]")?.href).toContain("/docs/ja/automation/README.md");

  fireEvent.click(document.querySelector("[data-automation-guide-next]")!);
  expect(document.querySelector("[data-automation-guide-balloon]")?.getAttribute("data-automation-guide-balloon")).toBe("examples");
  expect(text("[data-automation-guide-progress]")).toBe("Guide 2 / 3");

  fireEvent.click(document.querySelector("[data-automation-guide-next]")!);
  expect(document.querySelector("[data-automation-guide-balloon]")?.getAttribute("data-automation-guide-balloon")).toBe("safeStart");
  expect(text("[data-automation-guide-progress]")).toBe("Guide 3 / 3");
  expect(document.querySelector<HTMLAnchorElement>("[data-automation-guide-doc]")?.href).toContain("/docs/ja/automation/tutorial.md");

  fireEvent.click(document.querySelector("[data-automation-guide-next]")!);
  expect(document.querySelector("[data-automation-guide-balloon]")).toBeNull();
});

test("top-bar help menu starts the opt-in guide (switching from history to list) and links to overview and tutorial docs", () => {
  const data = screenData();
  seedAutomations(data, listOf([fine]));
  vi.spyOn(api, "request").mockResolvedValue({ runs: [] });
  useViewStore.setState({ automations: { tab: "runs" } });
  render(<TestWorkspace data={data}><AutomationsFace place={{ tab: "runs" }} /></TestWorkspace>);

  expect(document.querySelector("[data-automation-guide-balloon]")).toBeNull();
  fireEvent.click(document.querySelector("[data-automation-help]")!);
  expect(document.querySelector<HTMLAnchorElement>("[data-automation-help-menu] [data-automation-docs-entry]")?.href)
    .toContain("/docs/ja/automation/README.md");
  expect(document.querySelector<HTMLAnchorElement>("[data-automation-help-menu] [data-automation-docs-tutorial]")?.href)
    .toContain("/docs/ja/automation/tutorial.md");
  expect(document.querySelector("[data-automation-docs-lang-note]")).not.toBeNull();

  fireEvent.click(document.querySelector("[data-automation-help-menu] [data-automation-guide-start]")!);
  expect(useViewStore.getState().automations?.tab).toBe("list");
  expect(document.querySelector("[data-automation-guide-balloon]")?.getAttribute("data-automation-guide-balloon")).toBe("create");

  // While a modal dialog covers the view, Escape closes only the dialog, not the paused guide underneath.
  act(() => useDialogStore.getState().open("settings"));
  expect(document.querySelector("[data-automation-guide-balloon]")).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  act(() => useDialogStore.getState().close());
  expect(document.querySelector("[data-automation-guide-balloon]")?.getAttribute("data-automation-guide-balloon")).toBe("create");

  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.querySelector("[data-automation-guide-balloon]")).toBeNull();
});

test("switching to a new version asks for its reason inline", async () => {
  const live = version({ digest: "sha256:" + "1".repeat(64) });
  const latest = version({ digest: "sha256:" + "2".repeat(64) });
  const waiting = automation({ id: "A31", name: "Next version", latest, live, awaitingEnable: true });
  const data = screenData();
  seedAutomations(data, listOf([waiting]));
  const sent: { path: string; body?: unknown }[] = [];
  vi.spyOn(api, "request").mockImplementation(async (path: string, _schema: unknown, _signal: unknown, body?: unknown) => {
    sent.push({ path, body });
    return new Promise(() => {});
  });
  opened("A31");
  windowOn(data, "A31");
  const band = '[data-automation-band="awaiting"]';
  const button = document.querySelector<HTMLButtonElement>(`${band} [data-automation-band-act]`)!;
  expect(button.disabled).toBe(true);
  fireEvent.change(document.querySelector(`${band} [data-change-reason-input]`)!, { target: { value: "Use the improved version" } });
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/enable"))?.body).toEqual({
    automation: "A31", expectedHash: waiting.hash, reason: "Use the improved version",
  }));
});

test("deleting an automation asks for a reason before it sends", async () => {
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
  expect(yes.disabled).toBe(true);
  fireEvent.change(dialog.querySelector("[data-change-reason-input]")!, { target: { value: "No longer needed" } });
  expect(yes.disabled).toBe(false);
  fireEvent.click(yes);
  await waitFor(() => expect(sent.find(call => call.path.includes("automation/delete"))?.body).toEqual({
    automation: "A30", expectedHash: retiring.hash, reason: "No longer needed",
  }));
});
