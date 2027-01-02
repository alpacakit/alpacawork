import { openAutomationBeside, openChange, openChanges } from "@/features/inbox/state";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import type { SlipChange } from "./handoff";

/** Resolve the label and action together, from the same snapshot as the receipt. */
export function changeLink(change: SlipChange) {
  const past = "ui:coordinatorCard.handoff.openHistory";
  if (change.kind !== "setting") {
    const { kind, id } = change.kind === "history" ? change.target : change;
    if (change.kind === "automation" && change.seq === null && !change.deleted) {
      return { label: "detail.openAutomation", open: () => openAutomationBeside(id) } as const;
    }
    return { label: past, open: () => change.seq === null ? openChanges({ kind, target: id }) : openChange({ seq: change.seq, changes: { kind, target: id } }) } as const;
  }

  const settings = "ui:coordinatorCard.handoff.openSettings";
  const { area, project } = change;
  if (area === "exclusions") return { label: past, open: () => openChanges({ settings: "exclusions" }) } as const;
  if (project && (area === "notifications" || area === "behavior")) {
    return { label: settings, open: () => useDialogStore.getState().openProject(project, area) } as const;
  }
  return { label: settings, open: () => openSettings(area === "behavior" ? "general" : area) } as const;
}
