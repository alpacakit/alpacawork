import { queryClient } from "@/data/query-client";
import { readIndex } from "@/data/read-model";
import { linkedTarget } from "@/features/change-history/linked-target";
import { openAutomationBeside, openChangesBeside, openViewBeside } from "@/features/inbox/state";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import type { SlipChange } from "./handoff";

/** Resolve the label and action together, from the same snapshot as the receipt. */
export function changeLink(change: SlipChange) {
  const past = "ui:coordinatorCard.handoff.openHistory";
  if (change.kind === "automation") {
    const { id, deleted } = change;
    return deleted ? { label: past, open: () => openChangesBeside({ kind: "automation", target: id }) } as const
      : { label: "detail.openAutomation", open: () => openAutomationBeside(id) } as const;
  }

  const settings = "ui:coordinatorCard.handoff.openSettings";
  if (change.kind === "setting") {
    const { area, project } = change;
    if (area === "exclusions") return { label: past, open: () => openChangesBeside({ settings: "exclusions" }) } as const;
    if (project && (area === "notifications" || area === "behavior")) {
      return { label: settings, open: () => useDialogStore.getState().openProject(project, area) } as const;
    }
    return { label: settings, open: () => openSettings(area === "behavior" ? "general" : area) } as const;
  }

  const { kind, id } = change.target;
  const project = kind === "check" ? useViewStore.getState().project ?? readIndex(queryClient)?.projects[0]?.id : null;
  const link = !change.gone && linkedTarget(change, openViewBeside, { project });
  if (!link) return { label: past, open: () => openChangesBeside({ kind, target: id, seq: change.seq }) } as const;
  return { label: kind === "check" || kind === "automation" ? link.label : settings, open: link.open } as const;
}
