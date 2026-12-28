import { useContext } from "react";
import { automationResults, sameView, type AutomationView } from "@/features/automations/place";
import { automationAddress, automationViewOf } from "@/domain/viewer-target";
import { emptyTabs } from "./desk-layout";
import { changeDeskTab, deskModel, DeskTabsContext } from "./desk-tabs";
import { changePhoneTab } from "./phone-tabs";
import { storedReaderTask, useViewStore } from "@/state/view-store";
import { openInboxAutomationRun } from "./state";
import { isFaceDeskKind, itemId, tabFromView, tabId, type TabRef } from "./tab-kinds";

/**
 * What an automation's tab shows of it, kept with the tab: Back, a reload and the other tabs find it so. On a task's desk
 * (`parted`) the tab has the results, and each other part, listed in the Overview, opens as a tab of its own.
 */
export function useAutomationTab(task: string, tab: TabRef<"automation" | "automation-part">, inPanel = false) {
  const desk = useContext(DeskTabsContext);
  const parted = !!desk && !inPanel && !isFaceDeskKind(desk);
  const view = automationViewOf(tab);
  const opened = (id: string) => desk ? (deskModel(desk).store.getState().tasks[desk] ?? emptyTabs).open.find(each => each.id === id) : undefined;
  const show = (next: AutomationView) => {
    if (parted && next.pane !== view.pane) {
      // Where it stands open already, else in this tab's place: beside it would cover the task's own tab.
      const to = tabFromView(task, "task", automationAddress(tab.automationId, next));
      return openInboxAutomationRun(task, tab.automationId, next, { at: ((to && opened(tabId(to))) ?? opened(tabId(tab)))?.at });
    }
    const { runs, run, runChanges } = next, change = { pane: next.pane, runs, run, runChanges };
    // A page over the results is a step to go back from; another pane is not, as in the reader's window.
    const write = sameView({ ...view, pane: next.pane }, next) ? "over" : "step";
    if (inPanel) changePhoneTab(task, tab, change, write);
    else if (desk) changeDeskTab(desk, tab, change, write);
  };
  /** From a part back to the results, as they were left: at the list, or at the run read there. */
  const showResults = () => {
    const results = opened(itemId(tab))?.ref;
    show(results?.kind === "automation" ? automationViewOf(results) : automationResults);
  };
  return { view, show, showResults, parted };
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
