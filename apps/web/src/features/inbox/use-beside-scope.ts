import { useTask } from "@/data/queries";
import { useViewStore } from "@/state/view-store";
import { useDeviceValue } from "@/lib/device-storage";
import { CHANGES_TAB, groupTabPlace } from "@/features/change-history/tab-places";
import { chosenScopes, requestedScope, type AppWideContent, type BesideScope } from "./beside-scope";
import type { TabRef } from "./tab-kinds";

/** The scope a content stands on beside a task, and the task or project it is read for. */
export function useBesideScope(task: string, content: AppWideContent): { scope: BesideScope; taskTree?: string; project?: string } {
  const chosen = useDeviceValue(chosenScopes), inView = useViewStore((state) => state.project);
  const opened = useTask(task), project = opened?.projectId ?? inView ?? undefined;
  const asked = requestedScope(chosen, content);
  // A project opened as a task has all its tasks below it: its own scope is the project's.
  const scope = asked === "task" && opened?.kind === "project" ? "project" : asked;
  return scope === "task" ? { scope, taskTree: task } : scope === "project" && project ? { scope, project } : { scope: "all" };
}

/** Whether a tab shows what is the open task's: an app-wide one does while it stands on that task. */
export function useIsOfTask(tab: TabRef): boolean {
  const chosen = useDeviceValue(chosenScopes);
  switch (tab.kind) {
    case "app-changes": return requestedScope(chosen, CHANGES_TAB) === "task";
    case "app-group": return requestedScope(chosen, groupTabPlace(tab.group)) === "task";
    case "app-automations": return requestedScope(chosen, "automations") === "task";
    case "change": return !!tab.ofTask && requestedScope(chosen, tab.changes.group === undefined ? CHANGES_TAB : groupTabPlace(tab.changes.group)) === "task";
    case "app-automation-calendar":
    case "automation-list":
    case "change-history":
    case "change-list": return false;
    default: return true;
  }
}
