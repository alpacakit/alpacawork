import { create } from "zustand";
import { navigate } from "@/lib/history";
import { leaveSettingsFace, useViewStore } from "@/state/view-store";
import { automationPlace, automationsHome, type AutomationPane, type AutomationsPane } from "./place";

/** Where the automations face was last left: coming back finds it so. */
let left = automationsHome;
useViewStore.subscribe(state => { if (state.automations) left = state.automations; });

/** Run number requested to expand when opening an automation's history directly (e.g. from a task). */
export const useFocusedRun = create<{ id: string; number: number } | null>(() => null);
export const clearFocusedRun = () => useFocusedRun.setState(null, true);
export const focusRun = (id: string, number: number) => useFocusedRun.setState({ id, number }, true);

type OpenedRun = { id: string; run: { number: number; at: string } };
/** The runs standing open in an automation's history, the last opened first: what the person is reading. */
const useOpenedRuns = create<readonly OpenedRun[]>(() => []);
/** Notes a run as open in the history; returns how it is closed. */
export const noteOpenedRun = (id: string, number: number, at: string) => {
  const opened: OpenedRun = { id, run: { number, at } };
  useOpenedRuns.setState(runs => [opened, ...runs], true);
  return () => useOpenedRuns.setState(runs => runs.filter(each => each !== opened), true);
};
/** The run of automation `id` the person is reading, or null: what they ask of the input is about its result. */
export const useOpenedResult = (id: string | null) => useOpenedRuns(runs => runs.find(each => each.id === id)?.run ?? null);

/** Automation ID requested to open directly onto its before-enable confirmation band. */
export const useFocusBeforeOn = create<string | null>(() => null);
export const clearFocusBeforeOn = () => useFocusBeforeOn.setState(null, true);

/** Opens the automations face where it was last left. */
export const openAutomations = () => useViewStore.getState().showAutomations(left);

/** Opens the automations list view explicitly (e.g. from the Use tab's attention summary). */
export const openAutomationsList = () => useViewStore.getState().showAutomations(automationsHome);

/** Switches tabs on the automations face. */
export const showAutomationsTab = (tab: AutomationsPane) => useViewStore.getState().showAutomations(automationPlace({ ...left, tab }));

export function clearAutomationFilters() {
  const view = useViewStore.getState();
  if (!view.automations) return;
  view.showAutomations({ tab: view.automations.tab === "runs" ? "runs" : "list" });
  view.clearSearch();
}

/**
 * Opens one automation in the reader's window over the face shown (the home's list stays under it, as under a task),
 * on what it does unless a pane is named. When a run number is given, opens directly to that run in history.
 */
export const openAutomation = (id: string, pane?: AutomationPane, runNumber?: number) => {
  useFocusBeforeOn.setState(null, true);
  if (runNumber !== undefined) focusRun(id, runNumber);
  else clearFocusedRun();
  useViewStore.getState().openAutomation(id, pane);
};

/** Opens an automation's About pane straight onto the before-enable setup/review band. */
export const openAutomationForEnable = (id: string) => {
  openAutomation(id, "about");
  useFocusBeforeOn.setState(id, true);
};

/** Switches to the automations face and opens one automation there in a single move. */
export const openAutomationInFace = (id: string, pane?: AutomationPane, runNumber?: number) => {
  leaveSettingsFace(() => navigate(() => {
    if (!useViewStore.getState().automations) useViewStore.getState().showAutomations(left);
    openAutomation(id, pane, runNumber);
  }));
};
