import { useTask } from "@/data/queries";
import { useViewStore } from "@/state/view-store";
import { requestedScope, useChosenScope, type AppWideContent, type BesideScope } from "./beside-scope";

/** The scope a content stands on beside a task, and the task or project it is read for. Until one is chosen it follows the project in view. */
export function useBesideScope(task: string, content: AppWideContent): { scope: BesideScope; taskTree?: string; project?: string } {
  const chosen = useChosenScope((state) => state[content]), inView = useViewStore((state) => state.project);
  const opened = useTask(task), project = opened?.projectId ?? inView ?? undefined;
  const asked = requestedScope(chosen, inView);
  // A project opened as a task has all its tasks below it: its own scope is the project's.
  const scope = asked === "task" && opened?.kind === "project" ? "project" : asked;
  return scope === "task" ? { scope, taskTree: task } : scope === "project" && project ? { scope, project } : { scope: "all" };
}
