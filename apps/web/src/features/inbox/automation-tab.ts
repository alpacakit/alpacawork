import { useContext } from "react";
import { sameView, type AutomationView } from "@/features/automations/place";
import { automationAddress, automationViewOf } from "@/domain/viewer-target";
import { emptyTabs } from "./desk-layout";
import { changeDeskTab, deskModel, DeskTabsContext } from "./desk-tabs";
import { changePhoneTab } from "./phone-tabs";
import { storedReaderTask, useViewStore } from "@/state/view-store";
import { openInboxAutomationRun } from "./state";
import { isFaceDeskKind, tabFromView, tabId, type TabRef } from "./tab-kinds";

/**
 * What an automation's tab shows of it, kept with the tab: Back, a reload and the other tabs find it so. On a task's desk
 * (`parted`) the tab has the results, and each other part, listed in the Overview, opens as a tab of its own.
 */
export function useAutomationTab(task: string, tab: TabRef<"automation" | "automation-part">, inPanel = false) {
  const desk = useContext(DeskTabsContext);
  const parted = !!desk && !inPanel && !isFaceDeskKind(desk);
  const view = automationViewOf(tab);
  const show = (next: AutomationView) => {
    if (parted && next.pane !== view.pane) {
      // Where it stands open already, else in this tab's place: beside it would cover the task's own tab.
      const { open } = deskModel(desk).store.getState().tasks[desk] ?? emptyTabs;
      const to = tabFromView(task, "task", automationAddress(tab.automationId, next));
      const place = open.find(each => each.id === to?.id) ?? open.find(each => each.id === tabId(tab));
      return openInboxAutomationRun(task, tab.automationId, next, { at: place?.at });
    }
    const { runs, run, runChanges } = next, change = { pane: next.pane, runs, run, runChanges };
    // A page over the results is a step to go back from; another pane is not, as in the reader's window.
    const write = sameView({ ...view, pane: next.pane }, next) ? "over" : "step";
    if (inPanel) changePhoneTab(task, tab, change, write);
    else if (desk) changeDeskTab(desk, tab, change, write);
  };
  return { view, show, parted };
}

/** The automation being read, in the reader's window or in the tab in front beside a task: the lists mark its row. */
export function useReadAutomation(): string | null {
  // Only the ID leaves the store, so a list of rows stays as drawn while tasks are switched.
  return useViewStore(state => {
    if (state.automation) return state.automation.id;
    const task = storedReaderTask(state), tab = task && tabFromView(task, state.reader.pane, state.view);
    return tab && (tab.kind === "automation" || tab.kind === "automation-part") ? tab.automationId : null;
  });
}
