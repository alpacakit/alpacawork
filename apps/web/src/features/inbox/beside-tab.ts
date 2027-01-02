import { ofProject, tabAddress, tabFromView, type InboxTab, type TabRef } from "./tab-kinds";

/** A tab over a face of what belongs to no task: a project's check or file, a deliverable, an automation or the list of them, the change history. */
export type BesideTab = Extract<InboxTab, { kind: "automation" | "deliverable" | "change-history" | "change-list" | "change" | "automation-list" }>
  | (ProjectTab & { owner: string });
type ProjectTab = Extract<InboxTab, { kind: "check-catalog" | "file" }>;

const projectTab = (tab: TabRef) => (tab.kind === "check-catalog" || tab.kind === "file") && ofProject(tab.owner);

/** The tab an address opens beside a face's own content (`Navigation.beside`); null for a task's own content. */
export function besideTab(address: string | null | undefined): BesideTab | null {
  // Only what belongs to no task reads the same whichever task it is addressed for.
  const tab = tabFromView("beside", "task", address ?? null, undefined, "beside");
  if (tab?.kind === "check-catalog" || tab?.kind === "file") return ofProject(tab.owner) ? { ...tab, owner: tab.owner } : null;
  return tab?.kind === "automation" || tab?.kind === "deliverable" || tab?.kind === "change-history" || tab?.kind === "change-list" || tab?.kind === "change" || tab?.kind === "automation-list" ? tab : null;
}

/** The address of a tab that stands beside a face's own content; null for any other tab. */
export function besideAddress(tab: TabRef): string | null {
  if ("owner" in tab && tab.owner && !projectTab(tab)) return null;
  const { view } = tabAddress("beside", tab);
  return besideTab(view) && view;
}

/** The address a URL names, where it can stand beside a face. */
export function readBeside(url: { get: (key: string) => string | null }): string | null {
  const address = url.get("beside");
  return address && address.length <= 4096 && besideTab(address) ? address : null;
}
