import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { AutomationPassMark } from "@alpacawork/contract/automation";
import { i18n, startI18n } from "@alpacawork/i18n";
import { queryClient } from "../src/data/query-client";
import { api } from "../src/data/resources";
import { AutomationToggle } from "../src/features/automations/AutomationToggle";
import { HistoryPassMarks, PassMarks, RecordPassMarks, UnrecordedPassMarks } from "../src/features/automations/PassMarks";
import { TryDialog } from "../src/features/automations/TryDialog";
import { RunPages } from "../src/features/automations/RunPage";
import { changesTexts, whenText } from "../src/features/automations/words";
import type { Facts } from "../src/features/automations/shape";
import { historyWindow, replaceHistory, trimHistory, widenHistory } from "../src/data/history-window";
import { useViewStore } from "../src/state/view-store";
import { automation, result, run, runWhole, seedResults, seedRunWhole, serverCandidate, serverPreview, version } from "./automation-fixture";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); queryClient.clear(); useViewStore.setState(useViewStore.getInitialState()); });

const text = (selector: string) => document.querySelector(selector)?.textContent ?? null;
const PASS = "018f0000-0000-7000-8000-000000000001";
type Step = AutomationPassMark["steps"][number];
const step = (id: string, outcome: Step["outcome"], reasonKind: string | null = null): Step =>
  ({ automation: { id, name: `Name ${id}` }, run: 7, outcome, reasonKind });
const pass = (steps: Step[], extra: Partial<AutomationPassMark> = {}): AutomationPassMark => ({ id: PASS, kind: "request", record: "REQ1", title: null, passing: false,
  changed: steps.some(({ outcome }) => outcome === "changed"), at: "2026-12-13T00:00:00.000Z", steps, ...extra });
const shown = (passes: AutomationPassMark[]) => render(<TestWorkspace data={screenData(tree({ tasks: [dto()] }))}><PassMarks passes={passes} /></TestWorkspace>);

test("words that arrived untouched have no mark, whether an automation left them alone or passed them over by its own condition", () => {
  shown([pass([step("A1", "unchanged"), step("A2", "declined")])]);
  expect(text("[data-pass-marks]")).toBe("");
});

test("a changed text names who changed it and opens onto what changed, read on the press", async () => {
  const request = vi.spyOn(api, "request").mockResolvedValue({ written: "Fix the login page", arrived: "Fix the sign-in page" });
  shown([pass([step("A1", "changed"), step("A2", "unchanged"), step("A3", "changed")])]);
  const press = document.querySelector<HTMLButtonElement>("[data-pass-compare]")!;
  expect(press.textContent).toBe("Changed by A1 Name A1, A3 Name A3 on its way");
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(press);
  await waitFor(() => expect(document.querySelector("[data-pass-diff]")).not.toBeNull());
  expect(text("[data-pass-diff] del")).toBe("log");
  expect(text("[data-pass-diff] ins")).toBe("sign-");
  expect(request.mock.calls.map(([path]) => path)).toEqual([expect.stringContaining(`automation/pass/get?pass=${PASS}`)]);
});

test("each automation left out says why and opens its run", () => {
  shown([pass([step("A1", "failed", "value_timeout"), step("A2", "changed"), step("A3", "skipped", "a_reason_from_later")])]);
  const left = [...document.querySelectorAll<HTMLButtonElement>('[data-pass="skipped"] button')];
  expect(left.map(each => each.textContent)).toEqual(["A1 Name A1 could not change this (Timed out). It was skipped.", "A3 Name A3 could not change this (Could not run). It was skipped."]);
  fireEvent.click(left[0]!);
  expect(JSON.stringify(useViewStore.getState())).toContain('"run":7');
});

test("words let go as they were written say so once, not per automation", () => {
  shown([pass([step("A1", "skipped", "passed_as_written"), step("A2", "skipped", "passed_as_written")])]);
  expect(text("[data-pass-marks]")).toBe("Passed on as written, unchanged.");
});

test("a wait shows once it is long enough to notice, and can be cut short", async () => {
  vi.useFakeTimers();
  const request = vi.spyOn(api, "request").mockResolvedValue({ asWritten: true });
  shown([pass([step("A1", "unchanged"), step("A2", null)], { passing: true })]);
  expect(document.querySelector("[data-pass-marks]")).toBeNull();
  act(() => { vi.advanceTimersByTime(900); });
  expect(text('[data-pass="passing"] [role="status"]')).toBe("A2 Name A2 is changing this");
  const button = document.querySelector<HTMLButtonElement>("[data-pass-as-written]")!;
  await act(async () => { fireEvent.click(button); await vi.advanceTimersByTimeAsync(10); });
  expect(request.mock.calls[0]![0]).toContain("automation/pass/as-written");
  expect(request.mock.calls[0]![3]).toEqual({ pass: PASS });
  expect(button.disabled).toBe(true);
});

test("a report not recorded yet is named, since nothing on the screen shows it", () => {
  vi.useFakeTimers();
  shown([pass([step("A1", null)], { passing: true, kind: "report", record: null, title: "Fixed the login" })]);
  act(() => { vi.advanceTimersByTime(900); });
  expect(text('[data-pass="passing"] [role="status"]')).toBe("Report “Fixed the login”: A1 Name A1 is changing it");
});

test("a reply and a record that share an ID each keep their own mark", () => {
  const passes = [pass([step("A1", "changed")], { kind: "comment", record: "R2" }), pass([step("A2", "changed")], { id: PASS.replace(/1$/, "2"), kind: "reply", record: "R2" })];
  render(<TestWorkspace data={screenData(tree({ tasks: [dto()] }))}><HistoryPassMarks passes={passes}>
    <div id="comment"><RecordPassMarks record="R2" /></div><div id="reply"><RecordPassMarks record="R2" reply /></div>
  </HistoryPassMarks></TestWorkspace>);
  expect(text("#comment")).toBe("Changed by A1 Name A1 on its way");
  expect(text("#reply")).toBe("Changed by A2 Name A2 on its way");
});

test("the marks that came with a history stand under the record each belongs to", () => {
  const passes = [pass([step("A1", "changed")]), pass([step("A2", "failed", "value_invalid")], { id: PASS.replace(/1$/, "2"), record: "R2" })];
  render(<TestWorkspace data={screenData(tree({ tasks: [dto()] }))}><HistoryPassMarks passes={passes}>
    <div id="one"><RecordPassMarks record="REQ1" /></div><div id="two"><RecordPassMarks record="R2" /></div><div id="none"><RecordPassMarks record={undefined} /></div><div id="waiting"><UnrecordedPassMarks /></div>
  </HistoryPassMarks></TestWorkspace>);
  expect(text("#one")).toContain("Changed by A1");
  expect(text("#two")).toContain("A2 Name A2 could not change this");
  expect(text("#none")).toBe("");
  expect(text("#waiting")).toBe("");
});

test("a page's marks come and go with its records: a new read replaces them, an older page adds its own", () => {
  const events = [{ id: "REQ1", kind: "request", taskId: "T1", at: "2026-12-13T00:00:00.000Z" }], [first, second] = ["REQ1", "REQ0"].map((record, index) => pass([], { id: PASS.replace(/1$/, String(index)), record }));
  const read = (passes?: AutomationPassMark[]) => ({ events, oldestKey: null, hasOlder: false, live: null, ...passes && { passes } }) as unknown as Parameters<typeof replaceHistory>[0];
  const held = historyWindow(replaceHistory(read([{ ...first!, passing: true }])))!;
  const wide = historyWindow(widenHistory(held, read([first!, second!])))!;
  expect(wide.passes).toEqual([first, second]);
  expect(historyWindow(widenHistory(held, read()))!.passes).toEqual(held.passes);
  expect(historyWindow(replaceHistory(read()))!.passes).toBeUndefined();
});

test("a history no one reads lets go of the marks of the records it drops, and keeps the ones without a record", () => {
  const events = Array.from({ length: 200 }, (_, index) => ({ id: `REQ${index}`, kind: "request", taskId: "T1", at: new Date(Date.UTC(2026, 11, 13) - index * 1000).toISOString() }));
  const passes = ["REQ0", "REQ199", null].map((record, index) => pass([], { id: PASS.replace(/1$/, String(index)), record }));
  const read = { events, oldestKey: null, hasOlder: false, live: null, passes } as unknown as Parameters<typeof replaceHistory>[0];
  expect(historyWindow(trimHistory(replaceHistory(read)))!.passes!.map(({ record }) => record)).toEqual(["REQ0", null]);
});

const when = (on: Partial<Facts["when"]["on"][number]>[]): Facts["when"] => ({ on: on.map(each => ({ event: "request", before: true, where: {}, ...each })), filter: null });

test("turning one on that changes words says whose words it changes; one that runs afterwards says nothing", () => {
  const t = i18n.getFixedT("en", "automations");
  expect(changesTexts(t, when([{ before: false }]), "en")).toEqual([]);
  expect(changesTexts(t, when([{ where: { to: "owner" } }]), "en")).toEqual(["Rewrites your requests and messages and AI requests before they are passed on."]);
  expect(changesTexts(t, when([{ where: { to: "member" } }]), "en")).toEqual(["Rewrites AI requests before they are passed on."]);
  expect(changesTexts(t, when([{ where: { to: "coordinator" } }]), "en")).toEqual(["Rewrites your requests and messages before they are passed on."]);
  expect(changesTexts(t, when([{ event: "comment", where: { by: ["user"] } }]), "en")).toEqual(["Rewrites your notes before they are passed on."]);
  expect(changesTexts(t, when([{ event: "comment", where: { role: "owner" } }]), "en")[0]).toBe("Rewrites AI notes before they are passed on.");
  expect(changesTexts(t, when([{ event: "comment", where: { by: "automation", includeAutomated: true } }]), "en")).toEqual(["Rewrites automations’ notes before they are passed on."]);
  expect(changesTexts(t, when([{ event: "question", where: { action: "answered", by: "user" } }]), "en")).toEqual(["Rewrites your answers before they are passed on."]);
  expect(changesTexts(t, when([{ where: { to: "coordinator", by: "ai" } }]), "en")).toEqual([]);
  expect(changesTexts(t, when([{ event: "reply", where: { by: "coordinator" } }]), "en")).toEqual(["Rewrites the coordinator’s replies before they are passed on."]);
  expect(changesTexts(t, when([{ event: "reply", where: { by: "ai" } }]), "en")[0]).not.toContain("coordinator");
  expect(changesTexts(t, when([{ event: "reply", where: { role: "coordinator" } }, { event: "report", where: { action: ["done"] } }]), "en")).toEqual([
    "Rewrites the coordinator’s replies and AI reports before they are passed on.",
    "It may also have the AI write them again."]);
  expect(whenText(t, when([{ event: "report", where: { action: "done" } }]), "UTC")).toContain("Before an AI’s completion report is recorded");
  const one = automation({ enabled: false, latest: version({ facts: { ...version().facts, when: when([{}]) } }) });
  render(<TestWorkspace data={screenData(tree())}><AutomationToggle automation={one} variant="detail" /></TestWorkspace>);
  fireEvent.click(document.querySelector("[data-automation-toggle]")!);
  expect(text("[data-automation-changes]")).toBe("Rewrites your requests and messages and AI requests before they are passed on.");
});

test.each(["failed", "skipped", "stopped"] as const)("a run that was %s says the words went on without it", state => {
  vi.spyOn(api, "request").mockReturnValue(new Promise(() => {}));
  const page = (before: boolean) => {
    const data = screenData(tree());
    const one = run(7, { state });
    seedResults(data, { automation: "A2" }, [result(one)], "A2");
    seedRunWhole(data, runWhole(one));
    render(<TestWorkspace data={data}><RunPages number={7} show={() => {}} numbered={false} onResults={() => {}}
      automation={automation({ latest: version({ facts: { ...version().facts, when: when([{ before }]) } }) })} /></TestWorkspace>);
    expect(document.querySelector('[data-run-page="7"]')).not.toBeNull();
  };
  page(false);
  expect(text("[data-run-passed-on]")).toBeNull();
  cleanup();
  page(true);
  expect(text("[data-run-passed-on]")).toBe(i18n.t("automations:runs.passedOn"));
});

test.each([
  ["Fix the sign-in page", "[data-pass-diff]", "sign-"],
  ["Fix the login page", "[data-automation-try-result]", "No change (passed on as written)"],
  [{ rejected: "Write the PR number" }, "[data-automation-try-result]", "Sent back to the AI (Write the PR number)"],
] as const)("a test shows what it makes of a real text: %j", async (returned, place, words) => {
  vi.spyOn(api, "request").mockImplementation(async (path: string) => {
    if (path.includes("trial-candidates")) return { candidates: [serverCandidate("s1")], example: null, trial: { directEffects: false } };
    if (path.includes("automation/preview")) {
      const preview = serverPreview("s1", "yes", [], "");
      return { trial: { directEffects: false }, preview: { ...preview, condition: null, received: "Fix the login page", outcome: { ...preview.outcome, summary: null, returned } } };
    }
    return new Promise(() => {});
  });
  const one = automation({ latest: version({ facts: { ...version().facts, when: when([{}]) } }) });
  render(<TestWorkspace data={screenData(tree())}><TryDialog automation={one} onClose={() => {}} onSettings={() => {}} onTried={() => {}} /></TestWorkspace>);
  fireEvent.click(await waitFor(() => { const input = document.querySelector('[data-automation-try-event="s1"] input'); expect(input).not.toBeNull(); return input!; }));
  await waitFor(() => expect(text(place)).toContain(words));
  expect(text("[data-automation-try-value-stays]")).toBe("In a trial, the changed text isn't passed on to anyone.");
});
