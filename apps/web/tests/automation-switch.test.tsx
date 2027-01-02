import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { automationAddress, automationViewOf } from "@/domain/viewer-target";
import { runView } from "@/features/automations/place";
import { emptyTabs } from "@/features/inbox/desk-layout";
import { deskModel, useDeskPlacement } from "@/features/inbox/desk-tabs";
import { usePhonePanel, usePhoneTabs } from "@/features/inbox/phone-tabs";
import { faceDesk } from "@/features/inbox/resource-desk-address";
import { openAsTab, openAutomationBeside, openInboxFiles, openListedAutomation } from "@/features/inbox/state";
import type { TabRef } from "@/features/inbox/tab-kinds";
import { useUrlBootstrap } from "@/state/bootstrap";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { faceOf, isNarrow, useViewStore } from "@/state/view-store";
import { dto, narrowScreen, screenData, TestWorkspace, tree } from "./fixtures";
import { fakeNavigation, sessionHistory } from "./navigation-fake";

const DESKS = ["analysis", "automations", "changes", "settings-alone", "T1"];
function forget() {
  cleanup();
  for (const key of DESKS) {
    const { store, preferences } = deskModel(key);
    store.setState(store.getInitialState(), true);
    preferences.remove();
  }
  useDialogStore.setState(useDialogStore.getInitialState(), true);
  useViewStore.setState(useViewStore.getInitialState());
}
beforeEach(() => { sessionHistory(); fakeNavigation(); });
afterEach(() => {
  forget();
  usePhoneTabs.setState(usePhoneTabs.getInitialState(), true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState(null, "", "/");
});

function stand(address: string) {
  history.replaceState(null, "", address);
  function Host() {
    useUrlBootstrap();
    useDeskPlacement(desk(), false);
    const panel = usePhonePanel(), { show } = usePhoneTabs.getState();
    useEffect(() => { if (panel && isNarrow()) show("T1", panel); }, [panel, show]);
    return null;
  }
  render(<TestWorkspace data={screenData(tree({ tasks: [dto({ id: "T1" })] }))}><Host /></TestWorkspace>);
}
function desk() {
  const view = useViewStore.getState();
  return faceDesk(faceOf(view), view.reader.open ? view.selected : null, useDialogStore.getState().settings !== null);
}
const open = () => (deskModel(desk()).store.getState().tasks[desk() ?? ""] ?? emptyTabs).open;
const read = (ref: TabRef) => ref.kind === "automation" ? [[ref.automationId, automationViewOf(ref)]]
  : ref.kind === "automation-preview" ? [[ref.id, automationViewOf(ref)]] : [];
/** Every automation that stands open, and what is read of it. */
const standing = () => open().flatMap(({ ref }) => read(ref));
const press = (id: string) => act(() => openListedAutomation(id));

const places = [["beside a task", "/?task=T1"], ["over the automations", "/?face=automations"], ["over the analysis", "/?face=analysis"]] as const;

test.each(places)("the automations of a list take turns in one tab, at the pane being read: %s", (_, address) => {
  stand(address);
  act(() => openSettings("update"));
  press("A1");
  expect(standing()).toEqual([["A1", { pane: "log" }]]);
  const tabs = open().map(({ id }) => id);
  expect(tabs).toContain("settings");

  act(() => openAutomationBeside("A1", { view: { pane: "about" } }));
  press("A2");
  expect(standing()).toEqual([["A2", { pane: "about" }]]);
  // Covered, it is still the pane it was read at.
  act(() => openSettings("update"));
  press("A3");
  expect(standing()).toEqual([["A3", { pane: "about" }]]);

  // A run is read in a tab of its own, which the next automation leaves as it is.
  act(() => openAutomationBeside("A3", { view: runView(4) }));
  press("A2");
  expect(standing()).toEqual([["A2", { pane: "about" }], ["A3", runView(4)]]);
  expect(open().map(({ id }) => id)).toEqual([...tabs, "automation-run"]);
});

test.each(places)("a link to an automation opens its results in the tab open already: %s", (_, address) => {
  stand(address);
  act(() => openAutomationBeside("A1", { view: { pane: "code" } }));
  act(() => openAutomationBeside("A2"));
  expect(standing()).toEqual([["A2", { pane: "log" }]]);
  act(() => openAsTab(automationAddress("A3", { pane: "about" })));
  expect(standing()).toEqual([["A3", { pane: "about" }]]);
  press("A1");
  expect(standing()).toEqual([["A1", { pane: "about" }]]);
});

test.each(places)("Back, Forward and a reload show the automation that was read then: %s", async (_, address) => {
  stand(address);
  act(() => openAutomationBeside("A1", { view: { pane: "about" } }));
  press("A2");
  const [first, second] = [[["A1", { pane: "about" }]], [["A2", { pane: "about" }]]];
  act(() => history.back());
  await waitFor(() => expect(standing()).toEqual(first));
  act(() => history.forward());
  await waitFor(() => expect(standing()).toEqual(second));
  const shown = location.search;
  forget();
  stand(shown);
  await waitFor(() => expect(standing()).toEqual(second));
});

test("on a phone they take turns in one tab too, and the task's other tabs stay", () => {
  onTestFinished(narrowScreen(true).restore);
  stand("/?task=T1");
  act(() => openInboxFiles("T1"));
  act(() => openAutomationBeside("A1", { view: { pane: "about" } }));
  press("A2");
  const tabs = usePhoneTabs.getState().tasks.T1!.tabs;
  expect(tabs.flatMap(read)).toEqual([["A2", { pane: "about" }]]);
  expect(tabs.map(({ kind }) => kind)).toContain("files");
});
