import type { OpenAutomation } from "@/features/automations/place";
import { analysisHome, analysisValues, type AnalysisPlace } from "@/features/analysis/place";
import { automationRunAddress, checkCatalogAddress, checklistAddress, deliverableAddress, deliverableViewOf, turnsAddress, viewerAddress, viewerTarget, type CheckCatalogView, type DeliverableView } from "@/domain/viewer-target";
import type { ReaderPane } from "@/state/view-store";

export type InboxPage = "stats" | "context";
export type Column = "center" | "right";
export type Slot = `${Column}.${"top" | "bottom"}`;

type TabFields = {
  history: object;
  overview: object;
  analysis: object;
  automations: object;
  changes: object;
  "automation-preview": OpenAutomation;
  "analysis-check": { place: AnalysisPlace };
  "analysis-drill": { place: AnalysisPlace };
  "analysis-list": { place: AnalysisPlace };
  "analysis-card": { place: AnalysisPlace };
  task: { owner: string; event?: string; pane?: ReaderPane; path?: string };
  file: { path: string; owner?: string };
  deliverable: { deliverableId: string; owner?: string } & DeliverableView;
  automation: { automationId: string; runNumber?: number; owner?: string };
  "check-catalog": CheckCatalogView & { owner?: string; specificCheck?: true };
  checklist: { itemId: string; seq?: number; owner?: string };
  turns: { turnKey?: string; owner?: string };
  stats: object;
  context: object;
  files: { path?: string };
};
export type Kind = keyof TabFields;
export type TabRef<K extends Kind = Kind> = { [P in K]: { kind: P } & TabFields[P] }[K];
export type FaceDeskKind = "analysis" | "automations" | "changes";
export type FixedKind = "history" | "overview" | FaceDeskKind;
export type AnalysisKind = "analysis-check" | "analysis-drill" | "analysis-list" | "analysis-card";
export type ItemKind = Exclude<Kind, FixedKind | AnalysisKind | "task" | "automation-preview">;
export const isItemTab = (ref: TabRef): ref is TabRef<ItemKind> =>
  !isFixedKind(ref.kind) && ref.kind !== "task" && ref.kind !== "automation-preview" && !("place" in ref);
export type InboxTab = TabRef<ItemKind> & { id: string; lastUsed: number };
/** The task a tab draws its content from: another task's item when the tab names an owner, else the reader's task. */
export const tabOwner = (task: string, tab: TabRef) => "owner" in tab && tab.owner ? tab.owner : task;
type Target = ReturnType<typeof viewerTarget>;
type Address = { pane: ReaderPane; view: string | null; path?: string };
type Destination = "desk" | "phone" | "analysis" | "changes";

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

const layerId = (kind: AnalysisKind, place: AnalysisPlace) =>
  `${kind}:${new URLSearchParams(analysisValues(place)).toString()}`;

export const kinds: { [K in Kind]: TabKind<K> } = {
  history: { defaultHome: "center.top", scope: "task", fixed: true, address: historyAddress },
  overview: { ...onRight, scope: "task", fixed: true, address: historyAddress },
  analysis: { defaultHome: "center.top", scope: "task", fixed: true, address: historyAddress },
  automations: { defaultHome: "center.top", scope: "task", fixed: true, address: historyAddress },
  changes: { defaultHome: "center.top", scope: "task", fixed: true, address: historyAddress },
  "automation-preview": { ...onRight, scope: "item", address: historyAddress },
  "analysis-check": { ...onRight, scope: "item", address: historyAddress,
    idOf: ({ place }) => layerId("analysis-check", { ...analysisHome(place.span), check: place.check }) },
  "analysis-drill": { ...onRight, scope: "item", address: historyAddress,
    idOf: ({ place }) => layerId("analysis-drill", { ...analysisHome(place.span),
      drill: place.drill && { ...place.drill, tab: "tasks" } }) },
  "analysis-list": { ...onRight, scope: "item", address: historyAddress,
    idOf: ({ place }) => layerId("analysis-list", { ...analysisHome(place.span), list: place.list }) },
  "analysis-card": { ...onRight, scope: "item", address: historyAddress },
  task: { ...onRight, scope: "item", idOf: ({ owner }) => `task:${owner}`,
    address: (_, tab) => ({ pane: tab.pane ?? "task", view: null, path: tab.path }) },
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
      if (destination !== "analysis" && target.owner === task && target.reads === "file" && target.where === "task") return { kind: "file", path: target.path };
      return (destination === "phone" || destination === "analysis") ? { kind: "file", owner: target.owner, path: target.path } : null;
    },
    address: (task, tab) => itemAddress(viewerAddress(tabOwner(task, tab), tab.path)),
  },
  deliverable: {
    ...onRight, scope: "item",
    idOf: (tab) => `deliverable:${tab.deliverableId}`,
    fromView: (task, _, target, destination) => target?.kind === "deliverable" ? { kind: "deliverable", deliverableId: target.id, ...deliverableViewOf(target), ...(destination === "analysis" && { owner: task }) } : null,
    address: (_, tab) => itemAddress(deliverableAddress(tab.deliverableId, deliverableViewOf(tab))),
  },
  automation: {
    ...onRight, scope: "item",
    idOf: (tab) => `automation:${tab.automationId}`,
    fromView: (task, _, target, destination) => target?.kind === "automation" ? { kind: "automation", automationId: target.automationId, runNumber: target.runNumber, ...(destination === "analysis" && { owner: task }) } : null,
    address: (_, tab) => itemAddress(automationRunAddress(tab.automationId, tab.runNumber)),
  },
  "check-catalog": {
    ...onRight, scope: "item",
    idOf: (tab) => tab.owner
      ? checkCatalogAddress(tab.owner, { check: tab.specificCheck ? tab.check : undefined })
      : "check-catalog",
    fromView: (task, _, target, destination) => {
      if (target?.kind !== "check-catalog") return null;
      const { task: owner, check, path, scope } = target;
      return {
        kind: "check-catalog", ...((task !== owner || destination === "analysis") && { owner }), check, path, scope,
        ...(destination === "changes" && check && { specificCheck: true }),
      };
    },
    address: (task, tab) => itemAddress(checkCatalogAddress(tabOwner(task, tab), tab)),
  },
  checklist: {
    ...onRight, scope: "item",
    idOf: (tab) => tab.owner ? checklistAddress(tab.owner) : "checklist",
    fromView: (task, _, target, destination) => target?.kind === "checklist" && (target.task === task || destination !== "desk")
      ? { kind: "checklist", itemId: target.item ?? "", seq: target.seq, ...(target.task === task && destination !== "analysis" ? {} : { owner: target.task }) }
      : null,
    address: (task, tab) => itemAddress(checklistAddress(tabOwner(task, tab), tab.itemId || undefined, tab.seq)),
  },
  turns: {
    ...onRight, scope: "item",
    idOf: (tab) => tab.owner ? turnsAddress(tab.owner) : "turns",
    fromView: (task, _, target, destination) => target?.kind === "turns" && (target.task === task || destination === "analysis")
      ? { kind: "turns", turnKey: target.turnKey, ...(destination === "analysis" && { owner: target.task }) } : null,
    address: (task, tab) => itemAddress(turnsAddress(tabOwner(task, tab), tab.turnKey)),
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
export const fixedKinds = kindNames.filter(isFixedKind);

export function isFixedKind(kind: Kind): kind is FixedKind {
  return kinds[kind].fixed === true;
}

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
    if (isFixedKind(kind)) continue;
    const tab = kinds[kind].fromView?.(task, addressedPane, target, destination);
    if (tab && isItemTab(tab)) return { ...tab, ...(tab.kind === "files" && path !== undefined ? { path } : {}), id: tabId(tab), lastUsed: 0 };
  }
  return null;
}
