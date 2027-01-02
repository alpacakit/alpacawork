import { isItemTab, ofProject, tabAddress, tabFromView, type InboxTab, type ItemKind, type TabRef } from "./tab-kinds";

/**
 * Whether a tab can stand over a face by its own address (`Navigation.beside`), with no task read. `always`: it reads
 * the same whichever task it is opened for. `ofProject`: only when a project owns what it shows. `never`: not by its
 * address alone; what is read of a task comes over a face with that task (`openedFaceTab`).
 */
const OVER_FACE = {
  automation: "always",
  "automation-list": "always",
  change: "always",
  "change-history": "always",
  "change-list": "always",
  deliverable: "always",
  "check-catalog": "ofProject",
  file: "ofProject",
  "app-automation-calendar": "never",
  "app-automations": "never",
  "app-changes": "never",
  "app-group": "never",
  checklist: "never",
  context: "never",
  "deliverable-diff": "never",
  "deliverable-html": "never",
  files: "never",
  stats: "never",
  turns: "never",
} as const satisfies Record<ItemKind, "always" | "ofProject" | "never">;
type KindsOver<When> = { [K in ItemKind]: (typeof OVER_FACE)[K] extends When ? K : never }[ItemKind];
type ProjectTab = Extract<InboxTab, { kind: KindsOver<"ofProject"> }> & { owner: string };

/** A tab that can stand over a face (`OVER_FACE`). */
export type BesideTab = Extract<InboxTab, { kind: KindsOver<"always"> }> | ProjectTab;

const isProjectTab = (tab: TabRef) => isItemTab(tab) && OVER_FACE[tab.kind] === "ofProject" && "owner" in tab && ofProject(tab.owner);
const standsOverFace = (tab: InboxTab): tab is BesideTab => OVER_FACE[tab.kind] === "always" || isProjectTab(tab);

/** The tab an address opens beside a face's own content (`Navigation.beside`); null for a tab that cannot stand there. */
export function besideTab(address: string | null | undefined): BesideTab | null {
  // The task given here does not matter: a tab that can stand over a face reads the same for any.
  const tab = tabFromView("beside", "task", address ?? null, undefined, "beside");
  return tab && standsOverFace(tab) ? tab : null;
}

/** The address of a tab that stands beside a face's own content; null for any other tab. */
export function besideAddress(tab: TabRef): string | null {
  if ("owner" in tab && tab.owner && !isProjectTab(tab)) return null;
  const { view } = tabAddress("beside", tab);
  return besideTab(view) && view;
}

/** The address a URL names, where it can stand beside a face. */
export function readBeside(url: { get: (key: string) => string | null }): string | null {
  const address = url.get("beside");
  return address && address.length <= 4096 && besideTab(address) ? address : null;
}
