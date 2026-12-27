import type { CoordinatorChange } from "@alpacawork/contract/coordinator";
import { queryClient } from "@/data/query-client";
import { readIndex } from "@/data/read-model";
import { linkedTarget } from "@/features/change-history/linked-target";
import { openChangesBeside, openViewBeside } from "@/features/inbox/state";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";

/** Follow the recorded change without fetching a detail for each slip. */
export function openChange(change: CoordinatorChange): void {
  const { project } = change;
  if (change.kind === "setting") {
    const { area } = change;
    if (area === "exclusions") return openChangesBeside({ settings: "exclusions" });
    if (project && (area === "notifications" || area === "behavior")) return useDialogStore.getState().openProject(project, area);
    return openSettings(area === "behavior" ? "general" : area);
  }

  const { kind, id } = change.target;
  // Project settings already handle archived projects. A catalog requires a live project.
  const projects = kind === "check" ? readIndex(queryClient)?.projects : undefined;
  const gone = project && projects && !projects.some(({ id }) => id === project);
  const removed = change.action === "removed" && (kind === "check" || kind === "automation");
  const link = !gone && !removed && linkedTarget(change, openViewBeside, { project: useViewStore.getState().project ?? projects?.[0]?.id });
  if (link) link.open();
  else openChangesBeside({ kind, target: id, seq: change.seq });
}
