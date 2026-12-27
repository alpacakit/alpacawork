import type { HistoryEntry } from "@alpacawork/contract";

/** The settings tab shared by a history entry and all receipts that lead to it. */
export function settingTab({ target, project }: Pick<HistoryEntry, "target" | "project">) {
  switch (target.kind) {
    case "policy": return { project, tab: "policy" } as const;
    case "automation-approval": return project ? { project, tab: "behavior" } as const : { project: null, tab: "general" } as const;
    case "model-rule": return { project, tab: "models" } as const;
    default: return null;
  }
}
