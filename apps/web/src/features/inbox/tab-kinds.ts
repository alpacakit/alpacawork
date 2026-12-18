import { automationRunAddress, checkCatalogAddress, checklistAddress, deliverableAddress, deliverableViewOf, turnsAddress, viewerAddress, viewerTarget, type CheckCatalogView, type DeliverableView } from "@/domain/viewer-target";
import type { ReaderPane } from "@/state/view-store";

export type InboxPage = "stats" | "context";
export type Column = "center" | "right";
export type Slot = `${Column}.${"top" | "bottom"}`;

type TabFields = {
  history: object;
  overview: object;
  file: { path: string; owner?: string };
  deliverable: { deliverableId: string } & DeliverableView;
  automation: { automationId: string; runNumber?: number };
  "check-catalog": CheckCatalogView & { owner?: string };
  checklist: { itemId: string; seq?: number; owner?: string };
  turns: { turnKey?: string };
  stats: object;
  context: object;
  files: { path?: string };
};
export type Kind = keyof TabFields;
export type TabRef<K extends Kind = Kind> = { [P in K]: { kind: P } & TabFields[P] }[K];
export type ItemKind = Exclude<Kind, "history" | "overview">;
export type InboxTab = TabRef<ItemKind> & { id: string; lastUsed: number };
/** The task a tab draws its content from: another task's item when the tab names an owner, else the reader's task. */
export const tabOwner = (task: string, tab: TabRef<ItemKind>) => "owner" in tab && tab.owner ? tab.owner : task;
type Target = ReturnType<typeof viewerTarget>;
type Address = { pane: ReaderPane; view: string | null; path?: string };
type Destination = "desk" | "phone";

interface TabKind<K extends Kind> {
  defaultHome: Slot;
  scope: "task" | "item";
  fixed?: true;
  idOf?: (tab: TabRef<K>) => string;
  fromView?: (task: string, pane: ReaderPane, target: Target, destination: Destination) => TabRef<K> | null;
  address: (task: string, tab: TabRef<K>) => Address;
}
const historyAddress = () => ({ pane: "task", view: null } as const);
const itemAddress = (view: string): Address => ({ pane: "task", view });
const onRight = { defaultHome: "right.top" } as const;

export const kinds: { [K in Kind]: TabKind<K> } = {
  history: { defaultHome: "center.top", scope: "task", fixed: true, address: historyAddress },
  overview: { ...onRight, scope: "task", fixed: true, address: historyAddress },
  files: {
    ...onRight, scope: "task",
    fromView: (_, pane) => pane === "files" ? { kind: "files" } : null,
    address: (_, tab) => ({ pane: "files", view: null, path: tab.path }),
  },
  file: {
    ...onRight, scope: "item",
    idOf: (tab) => tab.owner ? `file-of:${viewerAddress(tab.owner, tab.path)}` : `file:${tab.path}`,
    fromView: (task, _, target, destination) => {
      if (target?.kind !== "file") return null;
      if (target.owner === task && target.reads === "file" && target.where === "task") return { kind: "file", path: target.path };
      return destination === "phone" ? { kind: "file", owner: target.owner, path: target.path } : null;
    },
    address: (task, tab) => itemAddress(viewerAddress(tabOwner(task, tab), tab.path)),
  },
  deliverable: {
    ...onRight, scope: "item",
    idOf: (tab) => `deliverable:${tab.deliverableId}`,
    fromView: (_, __, target) => target?.kind === "deliverable" ? { kind: "deliverable", deliverableId: target.id, ...deliverableViewOf(target) } : null,
    address: (_, tab) => itemAddress(deliverableAddress(tab.deliverableId, deliverableViewOf(tab))),
  },
  automation: {
    ...onRight, scope: "item",
    idOf: (tab) => `automation:${tab.automationId}`,
    fromView: (_, __, target) => target?.kind === "automation" ? { kind: "automation", automationId: target.automationId, runNumber: target.runNumber } : null,
    address: (_, tab) => itemAddress(automationRunAddress(tab.automationId, tab.runNumber)),
  },
  "check-catalog": {
    ...onRight, scope: "item",
    idOf: (tab) => tab.owner ? checkCatalogAddress(tab.owner) : "check-catalog",
    fromView: (task, _, target) => {
      if (target?.kind !== "check-catalog") return null;
      const { task: owner, check, path, scope } = target;
      return { kind: "check-catalog", ...(task !== owner && { owner }), check, path, scope };
    },
    address: (task, tab) => itemAddress(checkCatalogAddress(tabOwner(task, tab), tab)),
  },
  checklist: {
    ...onRight, scope: "item",
    idOf: (tab) => tab.owner ? checklistAddress(tab.owner) : "checklist",
    fromView: (task, _, target, destination) => target?.kind === "checklist" && (target.task === task || destination === "phone")
      ? { kind: "checklist", itemId: target.item ?? "", seq: target.seq, ...(target.task === task ? {} : { owner: target.task }) }
      : null,
    address: (task, tab) => itemAddress(checklistAddress(tabOwner(task, tab), tab.itemId || undefined, tab.seq)),
  },
  turns: {
    ...onRight, scope: "item",
    fromView: (task, _, target) => target?.kind === "turns" && target.task === task
      ? { kind: "turns", turnKey: target.turnKey } : null,
    address: (task, tab) => itemAddress(turnsAddress(task, tab.turnKey)),
  },
  stats: {
    ...onRight, scope: "task",
    fromView: (_, pane, target) => !target && pane === "stats" ? { kind: "stats" } : null,
    address: () => ({ pane: "stats", view: null }),
  },
  context: {
    ...onRight, scope: "task",
    fromView: (_, pane, target) => !target && pane === "about" ? { kind: "context" } : null,
    address: () => ({ pane: "about", view: null }),
  },
};

export const kindNames = Object.keys(kinds) as Kind[];
export const fixedKinds = kindNames.filter((kind): kind is "history" | "overview" => kinds[kind].fixed === true);

export function tabId<K extends Kind>(tab: TabRef<K>): string {
  return kinds[tab.kind as K].idOf?.(tab) ?? tab.kind;
}

export function tabAddress<K extends Kind>(task: string, tab: TabRef<K>): Address {
  return kinds[tab.kind as K].address(task, tab);
}

export function tabFromView(task: string | undefined, pane: ReaderPane, view: string | null, path?: string, destination: Destination = "desk"): InboxTab | null {
  if (!task) return null;
  const target = view ? viewerTarget(view) : null;
  // On the phone a linked document takes the place of a pane such as the files list.
  const addressedPane = target && destination === "phone" ? "task" : pane;
  for (const kind of kindNames) {
    if (kind === "history" || kind === "overview") continue;
    const tab = kinds[kind].fromView?.(task, addressedPane, target, destination);
    if (tab) return { ...tab, ...(tab.kind === "files" && path !== undefined ? { path } : {}), id: tabId(tab), lastUsed: 0 };
  }
  return null;
}
