import { startI18n } from "@alpacawork/i18n";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { changeLink } from "@/features/coordinator/open-change";
import { useDialogStore } from "@/state/dialog-store";
import { openCheckSettings, openHarnessChanges } from "@/features/analysis/open";
import { openedFaceTab } from "@/features/inbox/desk-reader-address";
import { drawnDesk, emptyTabs, shownAt, slots } from "@/features/inbox/desk-layout";
import { activateDeskTab, changeDeskTab, closeDeskTabById, deskModel, useDeskPlacement } from "@/features/inbox/desk-tabs";
import { ChangeListTab } from "@/features/change-history/TaskChangesTab";
import { openAutomationBeside, openAutomations, openChange, openChanges, openListedAutomation, openReaderFile, openAsTab } from "@/features/inbox/state";
import { openView } from "@/features/reader/viewer/Viewer";
import { PhoneBesideSheet } from "@/features/inbox/PhoneBesideSheet";
import { useUrlBootstrap } from "@/state/bootstrap";
import { rememberNavigation } from "@/state/resume";
import { faceOf, screenNavigation, useViewStore, type FaceName } from "@/state/view-store";
import { dto, narrowScreen, PROJECT_TASK, screenData, TestWorkspace, tree } from "./fixtures";
import { usePhoneTabs } from "@/features/inbox/phone-tabs";
import type { TabRef } from "@/features/inbox/tab-kinds";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  for (const key of ["analysis", "automations", "changes", "T1", "T2"]) {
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
  render(<TestWorkspace data={screenData(tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2" })] }))}><Host /></TestWorkspace>);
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
  ["what an automation's change points at", over("automations"), "automations", () => openAsTab("check-catalog:P1/K12"), "check-catalog:P1/K12"],
  ["a check's history over the automations", over("automations"), "automations", () => openChanges({ kind: "check", target: "K12" }), "change-list"],
  ["a check's history beside a task", task, "T1", () => openChanges({ kind: "check", target: "K12" }), "change-list"],
  ["a file an automation keeps, over the automations", over("automations"), "automations", () => openReaderFile("P1", "automations/A1/memo.md"), "file-of:P1/automations/A1/memo.md"],
  ["a file an automation keeps, beside a task", task, "T1", () => openReaderFile("P1", "automations/A1/memo.md"), "file-of:P1/automations/A1/memo.md"],
  ["code a kept file names, over the automations", over("automations"), "automations", () => openView("P1", "/repo/src/a.ts"), "file-of:P1//repo/src/a.ts"],
  ["code a kept file names, beside a task", task, "T1", () => openView("P1", "/repo/src/a.ts"), "file-of:P1//repo/src/a.ts"],
  ["an automation the coordinator saved, beside a task", task, "T1", () => openAutomationBeside("A1"), "automation"],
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

test("the automations take the analysis's own pane, and closing them gives it back", () => {
  stand(over("analysis"), "analysis");
  act(() => openAutomations());
  expect(face()).toBe("analysis");
  expect(onScreen("analysis")).toEqual(["automation-list"]);
  act(() => { closeDeskTabById("analysis", "automation-list"); });
  expect(onScreen("analysis")).toEqual(["analysis"]);
});

test("the automations open in the pane that is read, stay as one of them opens beside, and come forward as they were left", () => {
  stand(task, "T1");
  act(() => openAutomations());
  expect(onScreen("T1")).toEqual(["automation-list"]);
  const listed = () => deskModel("T1").store.getState().tasks.T1!.open.filter(tab => tab.ref.kind === "automation-list");
  act(() => changeDeskTab("T1", listed()[0]!.ref as TabRef<"automation-list">, { automations: { tab: "runs", result: "failed" }, q: "a b" }, "step"));
  for (const id of ["A1", "A2", "A3", "A4", "A5"]) act(() => openAutomationBeside(id));
  expect(onScreen("T1")).toEqual(["automation-list", "automation"]);
  act(() => activateDeskTab("T1", { ...listed()[0]!, id: "history", ref: { kind: "history" } }));
  expect(onScreen("T1")).toEqual(["history", "automation"]);
  act(() => openAutomations());
  expect(onScreen("T1")).toEqual(["automation-list", "automation"]);
  expect(listed().map(tab => tab.ref)).toMatchObject([{ automations: { tab: "runs", result: "failed" }, q: "a b" }]);
  expect(face()).toBe("use");
});

test("the automation picked in the list at the left is read in History's pane, also when it already shows at the right", () => {
  stand(task, "T1");
  act(() => openAutomationBeside("A1"));
  expect(onScreen("T1")).toEqual(["history", "automation"]);
  pressInList();
  act(() => openListedAutomation("A1"));
  expect(onScreen("T1")).toEqual(["automation"]);
  act(() => openAutomationBeside("A1", { view: { pane: "log", run: 1 }, fromSlot: "center.top" }));
  expect(onScreen("T1")).toEqual(["automation", "automation-run"]);
});

/** The last press was in the list at the left. */
function pressInList() {
  const list = document.createElement("div");
  list.dataset.inboxLeft = "";
  list.innerHTML = "<div data-inbox-task-list><button></button></div>";
  document.body.append(list);
  onTestFinished(() => list.remove());
  list.querySelector("button")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
}

test.each(["automations", "changes", "analysis"] as const)("over the %s, the automation at the right comes to the face's pane as it is picked in the list at the left", name => {
  stand(over(name), name);
  act(() => openAutomationBeside("A1"));
  expect(onScreen(name)).toHaveLength(2);
  pressInList();
  act(() => openListedAutomation("A1"));
  expect(onScreen(name)).toEqual(["automation"]);
  act(() => openAutomationBeside("A1", { view: { pane: "log", run: 1 }, fromSlot: "center.top" }));
  expect(onScreen(name)).toEqual(["automation", "automation-run"]);
  expect(face()).toBe(name);
});

test.each(["automations", "changes", "analysis"] as const)("over the %s, going on to the next automation from the tab at the right stays in that tab", name => {
  stand(over(name), name);
  const pane = document.createElement("div");
  pane.dataset.deskSlot = "right.top";
  document.body.append(pane);
  onTestFinished(() => pane.remove());
  act(() => openAutomationBeside("A1"));
  const [own] = onScreen(name);
  pane.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  act(() => openListedAutomation("A2"));
  expect(onScreen(name)).toEqual([own, "automation"]);
});

test.each([["T1", task], ["automations", over("automations")]])("a tab at the right stays there as the one before it is closed or chosen after a press in the list at the left: %s", (desk, address) => {
  stand(address, desk);
  const places = () => Object.fromEntries((deskModel(desk).store.getState().tasks[desk]?.open ?? []).map(({ id, at }) => [id, at]));
  act(() => openAutomationBeside("A1", { view: { pane: "log", run: 1 } }));
  act(() => openAutomationBeside("A1", { fromSlot: "right.top" }));
  expect(places()).toMatchObject({ "automation-run": "right.top", automation: "right.top" });
  pressInList();
  const run = deskModel(desk).store.getState().tasks[desk]!.open.find(tab => tab.id === "automation-run")!;
  act(() => activateDeskTab(desk, run));
  expect(places()).toMatchObject({ "automation-run": "right.top", automation: "right.top" });
  act(() => { closeDeskTabById(desk, "automation-run"); });
  expect(places()).toMatchObject({ automation: "right.top" });
});

test("what shows all of the change history is its one tab, wherever it is asked for", () => {
  stand(task, "T1");
  const kinds = () => deskModel("T1").store.getState().tasks.T1!.open.map(tab => tab.ref.kind).filter(kind => kind.startsWith("change-"));
  act(() => openChanges({ kind: "check" }));
  act(() => changeLink({ kind: "setting", area: "exclusions", project: null }).open());
  expect(kinds()).toEqual(["change-history"]);
  expect(deskModel("T1").store.getState().tasks.T1!.open.find(tab => tab.id === "change-history")!.ref)
    .toMatchObject({ changes: { kind: "check", settings: "exclusions" } });
  act(() => openChanges({ day: "2026-12-22" }));
  expect(kinds()).toEqual(["change-history", "change-list"]);
});

test("what narrows an item's changes is chosen in their own tab, and the change history stays as it was", async () => {
  await startI18n();
  vi.spyOn(globalThis, "fetch").mockImplementation(async input => String(input).includes("change-groups")
    ? Response.json({ groups: [] }) : Response.json({ entries: [], nextBefore: null, through: null }));
  stand(task, "T1");
  act(() => openChanges({ kind: "policy" }));
  act(() => openChanges({ kind: "check", target: "K12" }));
  const tab = (kind: string) => deskModel("T1").store.getState().tasks.T1!.open.find(({ ref }) => ref.kind === kind)!.ref as TabRef<"change-list">;
  render(<TestWorkspace data={screenData()}><ChangeListTab whole={false} place={tab("change-list").changes} onChange={changes => changeDeskTab("T1", tab("change-list"), { changes })} current /></TestWorkspace>);
  act(() => document.querySelector<HTMLElement>("[data-change-clear-target]")!.click());
  expect(tab("change-list").changes).toEqual({});
  expect(tab("change-history").changes).toEqual({ kind: "policy" });
});

test("the automations opened beside one task stand as they were left beside the next", () => {
  stand(task, "T1");
  act(() => openAutomations());
  act(() => changeDeskTab("T1", { kind: "automation-list", automations: { tab: "list" } }, { automations: { tab: "list", scope: "P1" } }));
  act(() => useViewStore.getState().openTask("T2", { reader: true }));
  expect(deskModel("T2").store.getState().tasks.T2!.open.map(tab => tab.ref)).toContainEqual(expect.objectContaining({ kind: "automation-list", automations: expect.objectContaining({ scope: "P1" }) }));
});

test("the change history stays on the left, from task to task too, as an item's history opens over the right column", () => {
  stand(task, "T1");
  act(() => openChanges({ kind: "check" }));
  expect(onScreen("T1")).toEqual(["change-history"]);
  const history = () => deskModel("T1").store.getState().tasks.T1!.open.find(tab => tab.id === "history")!;
  act(() => activateDeskTab("T1", history()));
  act(() => openAsTab("deliverable:D1"));
  expect(onScreen("T1")).toEqual(["history", "deliverable:D1"]);
  act(() => openChanges({ kind: "check", target: "K12" }));
  expect(onScreen("T1")).toEqual(["history", "change-list"]);
  act(() => openChanges({}));
  expect(onScreen("T1")).toEqual(["change-history", "change-list"]);
  act(() => useViewStore.getState().openTask("T2", { reader: true }));
  expect(deskModel("T2").store.getState().tasks.T2!.open.map(tab => tab.id)).toContain("change-history");
  expect(face()).toBe("use");
});

test.each([
  ["the automations", "automations", () => openAutomations()],
  ["the change history", "changes", () => openChanges({})],
] as const)("%s have their own face with nothing read, and on a phone", async (_, own, open) => {
  stand("/", "T1");
  act(open);
  await waitFor(() => expect(face()).toBe(own));
  cleanup();
  onTestFinished(narrowScreen(true).restore);
  stand(task, "T1");
  act(open);
  await waitFor(() => expect(face()).toBe(own));
});

test.each([
  ["a file it keeps", "automations", () => openReaderFile("P1", "automations/A1/memo.md"), "file-of:P1/automations/A1/memo.md"],
  ["a check it names", "changes", () => openAsTab("check-catalog:P1/K12"), "check-catalog:P1/K12"],
] as const)("an automation read over the tasks stays beside %s, and Back returns to it", async (_, desk, open, tab) => {
  history.replaceState(null, "", "/?automation=A1&automationTab=files");
  function Host() { useUrlBootstrap(); return null; }
  render(<TestWorkspace data={screenData()}><Host /></TestWorkspace>);
  await waitFor(() => expect(screenNavigation().automation?.id).toBe("A1"));
  const read = screenNavigation().automation;
  act(open);
  expect(onScreen(desk)).toEqual(["automation", tab]);
  act(() => history.back());
  await waitFor(() => expect(face()).toBe("use"));
  expect(screenNavigation().automation).toEqual(read);
  act(open);
  act(() => { closeDeskTabById(desk, tab); });
  expect(onScreen(desk)).toContain("automation");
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

test.each([
  ["over the change history", over("changes"), "changes", () => {}, "changes"],
  ["beside a task", task, "T1", () => openChanges({}), "change-history"],
] as const)("the changes of a list take turns in one tab beside it, which stays: %s", (_, address, desk, list, listTab) => {
  stand(address, desk);
  act(list);
  expect(onScreen(desk)).toEqual([listTab]);
  for (const seq of [7, 9]) {
    act(() => openChange({ seq, changes: { kind: "check" } }));
    expect(onScreen(desk)).toEqual([listTab, "change"]);
    expect(deskModel(desk).store.getState().tasks[desk]!.open.filter(tab => tab.ref.kind === "change").map(tab => tab.ref)).toMatchObject([{ seq, changes: { kind: "check" } }]);
  }
});

test("another mark moves the one change history beside the analysis", () => {
  stand(over("analysis"), "analysis");
  act(() => openHarnessChanges("2026-12-22"));
  act(() => openHarnessChanges("2026-12-24"));
  const open = deskModel("analysis").store.getState().tasks.analysis!.open.filter(tab => tab.ref.kind === "change-list");
  expect(open.map(tab => tab.ref)).toMatchObject([{ changes: { group: 1, day: "2026-12-24" } }]);
});

test("successive items from the task list update the same history view", () => {
  stand("/", "changes");
  act(() => openChanges({ kind: "policy", target: "P1" }));
  act(() => openChanges({ kind: "automation", target: "A1" }));
  expect(screenNavigation().changes).toMatchObject({ kind: "automation", target: "A1" });
  expect(openedFaceTab(screenNavigation())).toBeFalsy();
});

test("on the change history itself an item's history is that list, brought forward", () => {
  stand(over("changes"), "changes");
  act(() => openAsTab("check-catalog:P1/K12"));
  act(() => openChanges({ kind: "check", target: "K12" }));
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
  act(() => openChanges({ day: "2026-12-22" }));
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
    expect(openedFaceTab(screenNavigation())).toMatchObject({ kind: "change", seq, changes: { kind, target: id } });
  }
  const automation = { kind: "automation", id: "A2", deleted: false } as const;
  act(() => changeLink({ ...automation, action: "edited", seq: 12 }).open());
  expect(openedFaceTab(screenNavigation())).toMatchObject({ kind: "change", seq: 12, changes: { kind: "automation", target: "A2" } });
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
