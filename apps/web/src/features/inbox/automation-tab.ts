import { useContext } from "react";
import { sameView, type AutomationView } from "@/features/automations/place";
import { automationAddress, automationViewOf } from "@/domain/viewer-target";
import { changeDeskTab, deskModel, DeskTabsContext } from "./desk-tabs";
import { changePhoneTab } from "./phone-tabs";
import { openAsTab } from "./state";
import { storedReaderTask, useViewStore } from "@/state/view-store";
import { tabFromView, type TabRef } from "./tab-kinds";

/** What an automation's tab shows of it, kept with the tab: Back, a reload and the other tabs find it so. */
export function useAutomationTab(task: string, tab: TabRef<"automation">, inPanel = false) {
  const desk = useContext(DeskTabsContext);
  const view = automationViewOf(tab);
  const show = (next: AutomationView) => {
    // A run and the automation that lists it are read in a tab each: the other one opens as from anywhere else.
    if ((next.run === undefined) !== (view.run === undefined)) return openAsTab(automationAddress(tab.automationId, next));
    const change = { pane: next.pane, run: next.run };
    // Another run is a step to go back from; another pane is not, as in the reader's window.
    const write = sameView({ ...view, pane: next.pane }, next) ? "over" : "step";
    if (inPanel) changePhoneTab(task, tab, change, write);
    else if (desk) changeDeskTab(desk, tab, change, write);
  };
  return { view, show };
}

/** Whether the automations' own tab stands open on the desk this is drawn in, in view or covered; never in a phone's panel. */
export function useAutomationListOpen(): boolean {
  const desk = useContext(DeskTabsContext);
  return deskModel(desk).store(state => !!desk && !!state.tasks[desk]?.open.some(tab => tab.ref.kind === "automation-list"));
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
