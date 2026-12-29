import { startI18n } from "@alpacawork/i18n";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { changeLink } from "@/features/coordinator/open-change";
import { useDialogStore } from "@/state/dialog-store";
import { openCheckSettings, openHarnessChanges } from "@/features/analysis/open";
import { openedFaceTab } from "@/features/inbox/desk-reader-address";
import { drawnDesk, emptyTabs, shownAt, slots } from "@/features/inbox/desk-layout";
import { activateDeskTab, closeDeskTabById, deskModel, useDeskPlacement } from "@/features/inbox/desk-tabs";
import { openAutomationBeside, openChangesBeside, openReaderFile, openViewBeside } from "@/features/inbox/state";
import { openView } from "@/features/reader/viewer/Viewer";
import { PhoneBesideSheet } from "@/features/inbox/PhoneBesideSheet";
import { useUrlBootstrap } from "@/state/bootstrap";
import { rememberNavigation } from "@/state/resume";
import { faceOf, screenNavigation, useViewStore, type FaceName } from "@/state/view-store";
import { dto, narrowScreen, PROJECT_TASK, screenData, TestWorkspace, tree } from "./fixtures";
import { usePhoneTabs } from "@/features/inbox/phone-tabs";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  for (const key of ["analysis", "automations", "changes", "T1"]) {
    const { store, preferences } = deskModel(key);
    store.setState(store.getInitialState(), true);
    preferences.remove();
  }
  useDialogStore.setState(useDialogStore.getInitialState());
  usePhoneTabs.setState(usePhoneTabs.getInitialState(), true);
  useViewStore.setState(useViewStore.getInitialState());
  history.replaceState(null, "", "/");
});

function stand(address: string, desk: string, oneColumn = false) {
  history.replaceState(null, "", address);
  function Host() {
    useUrlBootstrap();
    useDeskPlacement(desk, oneColumn);
    return null;
  }
  render(<TestWorkspace data={screenData(tree({ tasks: [dto({ id: "T1" })] }))}><Host /></TestWorkspace>);
}
/** The tabs on screen, one for each pane. */
function onScreen(desk: string) {
  const { store, preferences } = deskModel(desk), { tasks, oneColumn } = store.getState();
  const drawn = drawnDesk(preferences.get(), tasks[desk] ?? emptyTabs, oneColumn);
  return slots.flatMap(at => shownAt(drawn.layout, drawn.tabs, at)?.id ?? []);
}
const face = () => faceOf(screenNavigation());
const task = "/?task=T1", over = (name: FaceName) => `/?face=${name}`;

// The reader's own report: a mark on a chart of the analysis took the analysis off the screen.
test.each([
  ["a mark on the analysis's charts", over("analysis"), "analysis", () => openHarnessChanges("2026-12-22"), "change-list"],
  ["a check's settings from the analysis", over("analysis"), "analysis", () => openCheckSettings("P1", "K12"), "check-catalog:P1/K12"],
  ["what an automation's change points at", over("automations"), "automations", () => openViewBeside("check-catalog:P1/K12"), "check-catalog:P1/K12"],
  ["a check's history over the automations", over("automations"), "automations", () => openChangesBeside({ kind: "check", target: "K12" }), "change-list"],
  ["a check's history beside a task", task, "T1", () => openChangesBeside({ kind: "check", target: "K12" }), "change-list"],
  ["a file an automation keeps, over the automations", over("automations"), "automations", () => openReaderFile("P1", "automations/A1/memo.md"), "file-of:P1/automations/A1/memo.md"],
  ["a file an automation keeps, beside a task", task, "T1", () => openReaderFile("P1", "automations/A1/memo.md"), "file-of:P1/automations/A1/memo.md"],
  ["code a kept file names, over the automations", over("automations"), "automations", () => openView("P1", "/repo/src/a.ts"), "file-of:P1//repo/src/a.ts"],
  ["code a kept file names, beside a task", task, "T1", () => openView("P1", "/repo/src/a.ts"), "file-of:P1//repo/src/a.ts"],
  ["an automation the coordinator saved, beside a task", task, "T1", () => openAutomationBeside("A1"), "automation:A1"],
] as const)("%s opens in a tab beside what is read, which stays", (_, address, desk, open, tab) => {
  stand(address, desk);
  const before = onScreen(desk), was = face();
  act(open);
  expect(face()).toBe(was);
  expect(onScreen(desk)).toEqual(expect.arrayContaining([before[0], tab]));
  const step = JSON.stringify(screenNavigation());
  // The address alone brings back the same screen, as a reload or Back reads it.
  act(() => { dispatchEvent(new PopStateEvent("popstate")); });
  expect(JSON.stringify(screenNavigation())).toBe(step);
  act(() => { closeDeskTabById(desk, tab); });
  expect(onScreen(desk)).toEqual(before);
  expect(openedFaceTab(screenNavigation())?.kind ?? "task").toBe("task");
});

test.each([
  ["a file it keeps", "automations", () => openReaderFile("P1", "automations/A1/memo.md"), "file-of:P1/automations/A1/memo.md"],
  ["a check it names", "changes", () => openViewBeside("check-catalog:P1/K12"), "check-catalog:P1/K12"],
] as const)("an automation read over the tasks stays beside %s, and Back returns to it", async (_, desk, open, tab) => {
  history.replaceState(null, "", "/?automation=A1&automationTab=files");
  function Host() { useUrlBootstrap(); return null; }
  render(<TestWorkspace data={screenData()}><Host /></TestWorkspace>);
  await waitFor(() => expect(screenNavigation().automation?.id).toBe("A1"));
  const read = screenNavigation().automation;
  act(open);
  expect(onScreen(desk)).toEqual(expect.arrayContaining(["automation-preview", tab]));
  act(() => history.back());
  await waitFor(() => expect(face()).toBe("use"));
  expect(screenNavigation().automation).toEqual(read);
  act(open);
  act(() => { closeDeskTabById(desk, tab); });
  expect(onScreen(desk)).toContain("automation-preview");
});

test("a tab covered in a window of one column comes forward when the same mark is pressed again", () => {
  stand(over("analysis"), "analysis", true);
  act(() => openHarnessChanges("2026-12-22"));
  expect(onScreen("analysis")).toEqual(["change-list"]);
  act(() => activateDeskTab("analysis", deskModel("analysis").store.getState().tasks.analysis!.open.find(({ id }) => id === "analysis")!));
  expect(onScreen("analysis")).toEqual(["analysis"]);
  act(() => openHarnessChanges("2026-12-22"));
  expect(onScreen("analysis")).toEqual(["change-list"]);
});

test("another mark moves the one change history beside the analysis", () => {
  stand(over("analysis"), "analysis");
  act(() => openHarnessChanges("2026-12-22"));
  act(() => openHarnessChanges("2026-12-24"));
  const open = deskModel("analysis").store.getState().tasks.analysis!.open.filter(tab => tab.ref.kind === "change-list");
  expect(open.map(tab => tab.ref)).toMatchObject([{ changes: { group: 1, day: "2026-12-24" } }]);
});

test("successive changes from the task list update the same history tab", () => {
  stand("/", "changes");
  act(() => openChangesBeside({ kind: "policy", target: "P1", seq: 1 }));
  act(() => openChangesBeside({ kind: "automation", target: "A1", seq: 2 }));
  expect(openedFaceTab(screenNavigation())).toMatchObject({ kind: "change-list", changes: { seq: 2 } });
  expect(screenNavigation().changes?.seq).toBeUndefined();
});

test("on the change history itself an item's history is that list, brought forward", () => {
  stand(over("changes"), "changes");
  act(() => openViewBeside("check-catalog:P1/K12"));
  act(() => openChangesBeside({ kind: "check", target: "K12" }));
  expect(screenNavigation()).toMatchObject({ changes: { kind: "check", target: "K12" }, beside: null });
  expect(onScreen("changes")).toContain("changes");
});

// A second visit from the same browser first waits to confirm where the last one stood.
test.each([
  ["as the app writes it", "/?beside=check-catalog%3AP1%2FK2&face=analysis"],
  ["spelled another way", "/?face=analysis&beside=check-catalog:P1/K2"],
])("an address opened on a later visit shows its tab, %s", async (_, address) => {
  rememberNavigation("/fixture", new URL("http://localhost/?face=analysis"), false);
  stand(address, "analysis");
  await waitFor(() => expect(onScreen("analysis")).toEqual(["analysis", "check-catalog:P1/K2"]));
});

test("on a phone it is a sheet over the analysis, kept for coming back to", async ({ onTestFinished }) => {
  await startI18n();
  onTestFinished(narrowScreen(true).restore);
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    if (String(input).includes("/exclusions")) return Response.json({ revision: 1, rules: "" });
    if (String(input).includes("change-groups")) return Response.json({ groups: [] });
    return Response.json({ entries: [], nextBefore: null, through: null });
  });
  stand(over("analysis"), "analysis");
  render(<TestWorkspace data={screenData()}><PhoneBesideSheet face="analysis" /></TestWorkspace>);
  act(() => openChangesBeside({ day: "2026-12-22" }));
  expect(face()).toBe("analysis");
  await waitFor(() => expect(document.querySelector('[data-phone-panel="change-list"]')).toBeTruthy());
  const before = screenNavigation().beside;
  act(() => changeLink({ kind: "setting", area: "exclusions", project: null }).open());
  expect(openedFaceTab(screenNavigation())).toMatchObject({ changes: { day: "2026-12-22", settings: "exclusions" } });
  await waitFor(() => expect(document.querySelector("[data-change-group-dialog]")).toBeTruthy());
  act(() => history.back());
  await waitFor(() => expect(screenNavigation().beside).toBe(before));
  expect(document.querySelector("[data-change-group-dialog]")).toBeNull();
  act(() => document.querySelector<HTMLElement>("[data-phone-panel-close]")!.click());
  await waitFor(() => expect(screenNavigation().beside).toBeNull());
  expect(face()).toBe("analysis");
  expect(usePhoneTabs.getState().tasks.analysis?.tabs.map(tab => tab.id)).toEqual(["change-list"]);
});

test("reply links open the recorded settings page, including after Back", async () => {
  stand(task, "T1");
  const open = () => changeLink({ kind: "setting", area: "notifications", project: PROJECT_TASK }).open();
  act(open);
  expect(screenNavigation().settings).toBe(`${PROJECT_TASK}.notifications`);
  act(() => history.back());
  await waitFor(() => expect(screenNavigation().settings).toBeNull());
  act(open);
  expect(screenNavigation().settings).toBe(`${PROJECT_TASK}.notifications`);
  act(() => changeLink({ kind: "setting", area: "notifications", project: null }).open());
  expect(screenNavigation().settings).toBe("notifications");
});

test("reply links select the exact recorded change even when the target still exists", () => {
  stand(over("analysis"), "analysis");
  for (const [kind, id, seq] of [["policy", PROJECT_TASK, 3], ["automation-approval", PROJECT_TASK, 4],
    ["check", "K12", 7], ["check", "/review", 8], ["policy", PROJECT_TASK, 9]] as const) {
    act(() => changeLink({ kind: "history", target: { kind, id }, project: PROJECT_TASK, seq, action: "updated" }).open());
    expect(openedFaceTab(screenNavigation())).toMatchObject({ kind: "change-list", changes: { kind, target: id, seq } });
  }
  const automation = { kind: "automation", id: "A2", revision: 2, deleted: false } as const;
  act(() => changeLink({ ...automation, action: "edited", seq: 12 }).open());
  expect(openedFaceTab(screenNavigation())).toMatchObject({ changes: { kind: "automation", target: "A2", seq: 12 } });
  act(() => changeLink({ ...automation, action: "hook_created", seq: null }).open());
  expect(openedFaceTab(screenNavigation())).toMatchObject({ kind: "automation-preview", id: "A2" });
});

test("opening exclusion rules from a reply retains the history tab's filters across Back and reopening", async () => {
  stand(over("analysis"), "analysis");
  act(() => openHarnessChanges("2026-12-22"));
  const before = screenNavigation().beside;
  const open = () => changeLink({ kind: "setting", area: "exclusions", project: null }).open();
  act(open);
  expect(openedFaceTab(screenNavigation())).toMatchObject({ kind: "change-list", changes: { day: "2026-12-22", settings: "exclusions" } });
  act(() => history.back());
  await waitFor(() => expect(screenNavigation().beside).toBe(before));
  act(open);
  expect(onScreen("analysis")).toEqual(["analysis", "change-list"]);
  expect(openedFaceTab(screenNavigation())).toMatchObject({ changes: { settings: "exclusions" } });
});
