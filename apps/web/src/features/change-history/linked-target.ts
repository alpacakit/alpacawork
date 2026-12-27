import type { HistoryDetail, HistoryEntry } from "@alpacawork/contract";
import { automationRunAddress, checkCatalogAddress, deliverableAddress } from "@/domain/viewer-target";
import { openSettings, useDialogStore, type ProjectTab } from "@/state/dialog-store";
import { isCheckFolder } from "./format";

const link = <K extends string>(label: K, open: () => void) => ({ label, open });
const projectLink = (project: string, at: ProjectTab | "policy") =>
  link("detail.openProjectSettings", () => useDialogStore.getState().openProject(project, at));

/** The same recorded target opens from a reply and from its history. A global check needs a project to host its list. */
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
      return id === shownAutomation ? null : link("detail.openAutomation", () => onOpenView(automationRunAddress(id)));
    case "policy":
      return project ? projectLink(project, "policy") : link("detail.openPolicySettings", () => openSettings("policy"));
    case "automation-approval":
      return project ? projectLink(project, "behavior") : link("detail.openGeneralSettings", () => openSettings("general"));
    case "model-rule":
      return project ? projectLink(project, "models") : link("detail.openModelSettings", () => openSettings("models"));
    case "git": {
      const deliverable = git?.deliverable;
      return deliverable ? link("detail.openDeliverable", () => onOpenView(deliverableAddress(deliverable, { version: git.version, part: git.part }))) : null;
    }
    case "skill": case "file": return null;
  }
}
