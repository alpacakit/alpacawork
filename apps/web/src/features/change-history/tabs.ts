import { tabAddress, tabFromView, type InboxTab, type TabRef } from "@/features/inbox/tab-kinds";
import { validChangeHistoryView } from "./place";

export type HistoryLinkTab = Extract<InboxTab, { kind: "automation" | "deliverable" }>
  | (Extract<InboxTab, { kind: "check-catalog" }> & { owner: string });

export function historyLinkFromView(view: string | null | undefined): HistoryLinkTab | null {
  const valid = validChangeHistoryView(view);
  if (!valid) return null;
  const tab = tabFromView("changes", "task", valid, undefined, "changes");
  if (tab?.kind === "check-catalog" && tab.owner) return { ...tab, owner: tab.owner };
  if (tab?.kind === "automation" || tab?.kind === "deliverable") return tab;
  return null;
}

/** A link that can be read on the timeline itself, without opening a task. */
export function historyLinkView(tab: TabRef): string | undefined {
  const catalog = tab.kind === "check-catalog" && tab.owner?.startsWith("P");
  const standalone = (tab.kind === "deliverable" || tab.kind === "automation") && !tab.owner;
  if (catalog || standalone) {
    return tabAddress("changes", tab).view ?? undefined;
  }
}
