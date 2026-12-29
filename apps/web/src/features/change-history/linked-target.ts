import type { HistoryDetail, HistoryEntry } from "@alpacawork/contract";
import { automationAddress, checkCatalogAddress, deliverableAddress } from "@/domain/viewer-target";
import { openSettings, useDialogStore, type ProjectTab } from "@/state/dialog-store";
import { isCheckFolder } from "./format";

const link = <K extends string>(label: K, open: () => void) => ({ label, open });
const projectLink = (project: string, at: ProjectTab | "policy") =>
  link("detail.openProjectSettings", () => useDialogStore.getState().openProject(project, at));

function settingTab({ target, project }: Pick<HistoryEntry, "target" | "project">) {
  switch (target.kind) {
    case "policy": return { project, tab: "policy" } as const;
    case "automation-approval": return project ? { project, tab: "behavior" } as const : { project: null, tab: "general" } as const;
    case "model-rule": return { project, tab: "models" } as const;
    default: return null;
  }
}

/** A global check needs a project to host its list. */
export function linkedTarget({ target, project }: Pick<HistoryEntry, "target" | "project">, onOpenView: (view: string) => void,
  { project: viewed, shownAutomation, git }: { project?: string | null; shownAutomation?: string; git?: HistoryDetail["git"] }) {
  const { kind, id } = target;
  switch (kind) {
    case "check": {
      const owner = project ?? viewed;
      if (!owner) return null;
      const scope = project ? "project" : "global";
      return isCheckFolder(target)
        ? link("detail.openFolder", () => onOpenView(checkCatalogAddress(owner, { path: id.slice(1), scope })))
        : link("detail.openCheck", () => onOpenView(checkCatalogAddress(owner, { check: id, scope })));
    }
    case "automation":
      return id === shownAutomation ? null : link("detail.openAutomation", () => onOpenView(automationAddress(id)));
    case "git": {
      const deliverable = git?.deliverable;
      return deliverable ? link("detail.openDeliverable", () => onOpenView(deliverableAddress(deliverable, { version: git.version, part: git.part }))) : null;
    }
    case "skill": case "file": return null;
  }
  const settings = settingTab({ target, project });
  if (!settings) return null;
  if (settings.project !== null) return projectLink(settings.project, settings.tab);
  const { tab } = settings;
  const label = { general: "detail.openGeneralSettings", models: "detail.openModelSettings", policy: "detail.openPolicySettings" } as const;
  return link(label[tab], () => openSettings(tab));
}
