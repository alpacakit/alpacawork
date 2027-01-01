import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { drawnDesk, emptyTabs, shownAt, slots, tabsAt } from "@/features/inbox/desk-layout";
import { activateDeskTab, closeDeskTab, closeDeskTabsBeside, deskModel, useDeskPlacement } from "@/features/inbox/desk-tabs";
import { faceDesk } from "@/features/inbox/resource-desk-address";
import { openAsTab, openAutomationBeside, openChanges, openInboxFiles, openInboxPage, pickInboxTarget } from "@/features/inbox/state";
import { openView } from "@/features/reader/viewer/Viewer";
import { useUrlBootstrap } from "@/state/bootstrap";
import { guardSettingsLeave, openSettings, openSettingsAddress, useDialogStore } from "@/state/dialog-store";
import { backInSettings, settingsBehind } from "@/state/history-step";
import { faceOf, useViewStore } from "@/state/view-store";
import { dto, narrowScreen, screenData, TestWorkspace, tree } from "./fixtures";
import { fakeNavigation, sessionHistory } from "./navigation-fake";

const DESKS = ["analysis", "automations", "changes", "settings-alone", "T1", "T2"];
beforeEach(() => { sessionHistory(); fakeNavigation(); });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  for (const key of DESKS) {
    const { store, preferences } = deskModel(key);
    store.setState(store.getInitialState(), true);
    preferences.remove();
  }
  useDialogStore.setState(useDialogStore.getInitialState(), true);
  useViewStore.setState(useViewStore.getInitialState());
  history.replaceState(null, "", "/");
});

function stand(address = "/") {
  history.replaceState(null, "", address);
  function Host() { useUrlBootstrap(); useDeskPlacement(desk(), false); return null; }
  render(<TestWorkspace data={screenData(tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2" })] }))}><Host /></TestWorkspace>);
}
/** The desk in view. */
function desk() {
  const view = useViewStore.getState();
  return faceDesk(faceOf(view), view.reader.open ? view.selected : null, useDialogStore.getState().settings !== null);
}
const tabs = () => deskModel(desk()).store.getState().tasks[desk() ?? ""] ?? emptyTabs;
/** Every tab of the desk in view, its own among them. */
const all = () => slots.flatMap(at => tabsAt(deskModel(desk()).preferences.get(), tabs(), at));
const tab = (id: string) => all().find(entry => entry.id === id)!;
const pick = (id: string) => act(() => activateDeskTab(desk()!, tab(id)));
function onScreen() {
  const { store, preferences } = deskModel(desk());
  const drawn = drawnDesk(preferences.get(), tabs(), store.getState().oneColumn);
  return slots.flatMap(at => shownAt(drawn.layout, drawn.tabs, at)?.id ?? []);
}
const inUrl = () => new URLSearchParams(location.search).get("settings");
/** The settings hold a draft that is not let go until the answer it gives back is called. */
function holdDraft() {
  let leave: (() => void) | undefined;
  onTestFinished(guardSettingsLeave("settings", next => { leave = next; }));
  return () => leave;
}

test.each([
  ["nothing read", "/", "changes"],
  ["a task read", "/?task=T1", "change-history"],
  ["the analysis", "/?face=analysis", "change-history"],
])("the settings stay a tab beside their change history, with %s", async (_, address, changes) => {
  stand(address);
  act(() => openSettings("models"));
  expect(onScreen()).toContain("settings");
  const opening = useDialogStore.getState().settings, asked = holdDraft();

  act(() => openChanges({ kind: "model-rule" }));
  expect(all().map(({ id }) => id)).toEqual(expect.arrayContaining([changes, "settings"]));
  expect(onScreen()).toContain(changes);
  // The settings are drawn on, as they were: the same opening, with what is typed in it.
  expect(useDialogStore.getState().settings).toBe(opening);

  pick("settings");
  expect(onScreen()).toContain("settings");
  await waitFor(() => expect(inUrl()).toBe("models"));
  pick(changes);
  expect(asked()).toBeUndefined();
});

test("the settings go along to another task and another face, one tab of them each time", () => {
  stand("/?task=T1");
  act(() => openSettings("policy"));
  act(() => useViewStore.getState().openTask("T2", { reader: true }));
  expect([desk(), tabs().open.filter(({ id }) => id === "settings").length, openSettingsAddress()]).toEqual(["T2", 1, null]);
  act(() => pickInboxTarget("changes"));
  expect([desk(), tabs().open.filter(({ id }) => id === "settings").length]).toEqual(["changes", 1]);
  pick("settings");
  expect(openSettingsAddress()).toBe("policy");
});

test("a desk come back to has the settings on the page they went on to on another face, and none once they are closed there", () => {
  stand("/?task=T1");
  act(() => openSettings("policy"));
  act(() => pickInboxTarget("changes"));
  act(() => openSettings("models"));
  act(() => useViewStore.getState().openTask("T1", { reader: true, leaveFace: true }));
  expect(tab("settings").ref).toEqual({ kind: "settings", page: "models" });

  act(() => pickInboxTarget("changes"));
  act(() => closeDeskTab("changes", tab("settings")));
  act(() => useViewStore.getState().openTask("T1", { reader: true, leaveFace: true }));
  expect(tab("settings")).toBeUndefined();
});

test("closing the tab asks about unsaved changes: kept, it stays; let go, it is gone from every desk", async () => {
  stand("/?task=T1");
  act(() => openSettings("policy"));
  act(() => useViewStore.getState().openTask("T2", { reader: true }));
  pick("settings");
  const asked = holdDraft();
  act(() => closeDeskTab("T2", tab("settings")));
  expect(tab("settings")).toBeTruthy();
  act(() => asked()!());
  expect(tab("settings")).toBeUndefined();
  expect(useDialogStore.getState().settings).toBeNull();
  await waitFor(() => expect(inUrl()).toBeNull());
  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  expect(tab("settings")).toBeUndefined();
});

test("closing the tabs beside one asks for the settings among them too", () => {
  stand("/?task=T1");
  act(() => openAsTab("check-catalog:P1/K12"));
  act(() => openSettings("policy"));
  const asked = holdDraft(), kept = tabs().open.find(({ id }) => id.startsWith("check-catalog"))!;
  act(() => closeDeskTabsBeside("T1", kept, [tab("settings")]));
  expect(tab("settings")).toBeTruthy();
  act(() => asked()!());
  expect(tab("settings")).toBeUndefined();
});

test("with nothing read, the settings are the one tab; left with nothing beside them, they come back in front", async () => {
  stand();
  act(() => openSettings("host"));
  expect([desk(), onScreen()]).toEqual(["settings-alone", ["settings"]]);
  act(() => pickInboxTarget("changes"));
  expect(onScreen()).toEqual(["changes"]);
  act(() => pickInboxTarget("inbox"));
  expect(onScreen()).toEqual(["settings"]);
  await waitFor(() => expect(inUrl()).toBe("host"));
  act(() => closeDeskTab("settings-alone", tab("settings")));
  expect(desk()).toBeNull();
  await waitFor(() => expect(inUrl()).toBeNull());
});

const TASK_DESK = "/?task=T1", RUN = { pane: "log", run: 1 } as const;
test.each([
  ["the settings", TASK_DESK, () => openSettings("update")],
  ["the History", TASK_DESK, () => activateDeskTab("T1", tab("history"))],
  ["one of its runs", TASK_DESK, () => openAutomationBeside("A1", { view: RUN })],
  ["the settings over the automations", "/?face=automations", () => openSettings("update")],
  ["the settings over the analysis", "/?face=analysis", () => openSettings("update")],
])("an automation pressed in the list comes forward over %s, also pressed again", async (_, address, cover) => {
  stand(address);
  const press = (id: string) => act(() => openAutomationBeside(id));
  const inFront = () => onScreen().map(id => tab(id).ref).flatMap(ref => ref.kind === "automation" ? ref.automationId : ref.kind === "automation-preview" ? ref.id : []);
  act(cover);
  const stood = all().map(({ id }) => id);
  press("A1");
  expect(inFront()).toEqual(["A1"]);
  expect(all().map(({ id }) => id)).toEqual(expect.arrayContaining(stood));
  press("A2");
  expect(inFront()).toEqual(["A2"]);
  // The tab stands already, and its row is the one picked.
  act(cover);
  press("A2");
  expect(inFront()).toEqual(["A2"]);
  expect(openSettingsAddress()).toBeNull();
  await waitFor(() => expect(inUrl()).toBeNull());
});

test.each([
  ["a file", () => openView("T1", "notes.md"), "file:notes.md"],
  ["the files", () => openInboxFiles("T1"), "files"],
  ["the usage", () => openInboxPage("T1", "stats"), "stats"],
])("%s opened beside the settings comes forward, and the settings stay a tab", (_, open, id) => {
  stand(TASK_DESK);
  act(() => openSettings("update"));
  act(open);
  expect(onScreen()).toContain(id);
  expect(openSettingsAddress()).toBeNull();
  expect(tab("settings")).toBeTruthy();
});

test("the list changing beside the settings leaves them in front", () => {
  stand("/?task=T1");
  act(() => openSettings("policy"));
  act(() => pickInboxTarget("inbox"));
  expect(openSettingsAddress()).toBe("policy");
});

test("Back and a reload show the settings on the desk they stood on", async () => {
  stand("/?task=T1");
  act(() => openSettings("policy"));
  act(() => useViewStore.getState().openTask("T2", { reader: true }));
  act(() => { history.back(); });
  await waitFor(() => expect([desk(), openSettingsAddress()]).toEqual(["T1", "policy"]));
  expect(onScreen()).toContain("settings");
  const address = location.search;
  cleanup();
  useDialogStore.setState(useDialogStore.getInitialState(), true);
  useViewStore.setState(useViewStore.getInitialState());
  stand(address);
  await waitFor(() => expect(onScreen()).toContain("settings"));
  expect(openSettingsAddress()).toBe("policy");
});

test("the way back to the page the settings were opened from stays through another tab in front, for that page alone", async () => {
  stand("/?task=T1");
  act(() => openSettings("projects"));
  act(() => useDialogStore.getState().openProject("P100"));
  await waitFor(() => expect(inUrl()).toBe("P100"));
  const other = all().find(({ id }) => id !== "settings")!.id;
  pick(other);
  await waitFor(() => expect(inUrl()).toBeNull());
  pick("settings");
  await waitFor(() => expect(inUrl()).toBe("P100"));
  expect(settingsBehind()).toBe("projects");
  // Another page asked for by name was not opened from there.
  pick(other);
  await waitFor(() => expect(inUrl()).toBeNull());
  act(() => openSettings("host"));
  await waitFor(() => expect(inUrl()).toBe("host"));
  expect(settingsBehind()).toBeNull();
});

const away = async () => {
  pick(all().find(({ id }) => id !== "settings")!.id);
  await waitFor(() => expect(inUrl()).toBeNull());
  pick("settings");
  await waitFor(() => expect(inUrl()).not.toBeNull());
};
test.each([
  ["a page come back to", ["projects", "P100"], away, "projects"],
  ["the settings asked for from the project they opened", ["projects", "P100", "general"], async () => {}, null],
  ["the settings asked for from a project come back to", ["projects", "P100", null, "general"], async () => {}, null],
  ["a project the settings were opened from", ["P100", "general"], away, "P100"],
])("Back in the settings ends: %s", async (_, pages, before, landing) => {
  stand("/?task=T1");
  for (const page of pages) {
    if (page === null) { await away(); continue; }
    act(() => useDialogStore.getState().openSettingsPage(page));
    await waitFor(() => expect(inUrl()).toBe(page));
  }
  await before();
  if (landing) {
    act(backInSettings);
    await waitFor(() => expect(inUrl()).toBe(landing));
  }
  // The page gone back to has none behind it, so the next Back closes the settings.
  expect(settingsBehind()).toBeNull();
  act(backInSettings);
  await waitFor(() => expect(useDialogStore.getState().settings).toBeNull());
});

test("on a phone they are a sheet: a place opened from them closes it", async () => {
  const screen = narrowScreen(true);
  onTestFinished(() => screen.restore());
  stand();
  act(() => openSettings("models"));
  act(() => openChanges({ kind: "model-rule" }));
  await waitFor(() => expect(faceOf(useViewStore.getState())).toBe("changes"));
  expect(useDialogStore.getState().settings).toBeNull();
});
