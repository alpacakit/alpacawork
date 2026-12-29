import { useContext } from "react";
import { viewStepped, type AutomationView } from "@/features/automations/place";
import { automationViewOf } from "@/domain/viewer-target";
import { changeDeskTab, DeskTabsContext } from "./desk-tabs";
import { changePhoneTab } from "./phone-tabs";
import { storedReaderTask, useViewStore } from "@/state/view-store";
import { tabFromView, type TabRef } from "./tab-kinds";

/** What an automation's tab shows of it, kept with the tab: Back, a reload and the other tabs find it so. */
export function useAutomationTab(task: string, tab: TabRef<"automation">, inPanel = false) {
  const desk = useContext(DeskTabsContext);
  const view = automationViewOf(tab);
  const show = (next: AutomationView) => {
    const { runs, run, runChanges, change } = next, changes = { pane: next.pane, runs, run, runChanges, change };
    // A page over the results is a step to go back from; another pane is not, as in the reader's window.
    const write = viewStepped({ ...view, pane: next.pane }, next) ? "step" : "over";
    if (inPanel) changePhoneTab(task, tab, changes, write);
    else if (desk) changeDeskTab(desk, tab, changes, write);
  };
  return { view, show };
}

/** The automation being read, in the reader's window or in the tab in front beside a task: the lists mark its row. */
export function useReadAutomation(): string | null {
  // Only the ID leaves the store, so a list of rows stays as drawn while tasks are switched.
  return useViewStore(state => {
    if (state.automation) return state.automation.id;
    const task = storedReaderTask(state), tab = task && tabFromView(task, state.reader.pane, state.view);
    return tab && tab.kind === "automation" ? tab.automationId : null;
  });
}
