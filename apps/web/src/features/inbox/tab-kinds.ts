import type { OpenAutomation } from "@/features/automations/place";
import type { AnalysisPlace } from "@/features/analysis/place";
import { appContentAddress, automationRunAddress, checkCatalogAddress, checklistAddress, deliverableAddress, deliverableDiffAddress, deliverableHtmlAddress, deliverableViewOf, turnsAddress, viewerAddress, viewerTarget, type CheckCatalogView, type DeliverableDiffView, type DeliverablePartAddress, type DeliverableView } from "@/domain/viewer-target";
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
  task: { owner: string; event?: string };
  "task-overview": { owner: string };
  file: { path: string; owner?: string };
  deliverable: { deliverableId: string; owner?: string } & DeliverableView;
  "deliverable-diff": DeliverableDiffView & { owner?: string };
  "deliverable-html": DeliverablePartAddress & { owner?: string };
  automation: { automationId: string; runNumber?: number; owner?: string };
  "check-catalog": CheckCatalogView & { owner?: string; specificCheck?: true };
  checklist: { itemId: string; seq?: number; owner?: string };
  turns: { turnKey?: string; owner?: string };
  /** One turn's work: the turn picked, or the newest as it comes. */
  work: { turnKey?: string };
  stats: { owner?: string };
  context: { owner?: string };
  files: { path?: string; owner?: string };
  /** The app's change history and automations beside a task: its own and its child tasks', or everyone's. */
  "app-changes": { all?: true };
  "app-automations": { all?: true };
};
export type Kind = keyof TabFields;
export type TabRef<K extends Kind = Kind> = { [P in K]: { kind: P } & TabFields[P] }[K];
export type FaceDeskKind = "analysis" | "automations" | "changes";
export type FixedKind = "history" | "overview" | FaceDeskKind;
export type AnalysisKind = "analysis-check" | "analysis-drill" | "analysis-list" | "analysis-card";
export type ItemKind = Exclude<Kind, FixedKind | AnalysisKind | "task" | "task-overview" | "automation-preview">;
export const isItemTab = (ref: TabRef): ref is TabRef<ItemKind> =>
  !isFixedKind(ref.kind) && ref.kind !== "task" && ref.kind !== "task-overview" && ref.kind !== "automation-preview" && !("place" in ref);
export type InboxTab = TabRef<ItemKind> & { id: string; lastUsed: number };
/** The task a tab draws its content from: another task's item when the tab names an owner, else the reader's task. */
export const tabOwner = (task: string, tab: TabRef) => "owner" in tab && tab.owner ? tab.owner : task;
type Target = ReturnType<typeof viewerTarget>;
type Address = { pane: ReaderPane; view: string | null; path?: string; summary?: boolean };
type Destination = "desk" | "phone" | "analysis" | "changes";

interface TabKind<K extends Kind> {
  defaultHome: Slot;
  scope: "task" | "item";
  fixed?: true;
  /** Opens beside a task only: on the app's own faces the same content is the face itself. */
  besideTask?: true;
  /** What the next task's tab takes from this one, besides being open. */
  carries?: (tab: TabRef<K>) => Partial<TabRef<K>>;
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
  analysis: { defaultHome: "center.top", scope: "task", fixed: true, address: historyAddress },
  automations: { defaultHome: "center.top", scope: "task", fixed: true, address: historyAddress },
  changes: { defaultHome: "center.top", scope: "task", fixed: true, address: historyAddress },
  "automation-preview": { ...onRight, scope: "item", address: historyAddress },
  "analysis-check": { ...onRight, scope: "item", address: historyAddress },
  "analysis-drill": { ...onRight, scope: "item", address: historyAddress },
  "analysis-list": { ...onRight, scope: "item", address: historyAddress },
  "analysis-card": { ...onRight, scope: "item", address: historyAddress },
  task: { ...onRight, scope: "item", idOf: ({ owner }) => `task:${owner}`, address: historyAddress },
  "task-overview": { ...onRight, scope: "item", address: () => ({ pane: "task", view: null, summary: true }) },
  files: {
    ...onRight, scope: "task",
    idOf: (tab) => tab.owner ? `files:${tab.owner}` : "files",
    fromView: (task, pane, _, destination) => pane === "files"
      ? { kind: "files", ...(destination === "analysis" && { owner: task }) } : null,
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
  "deliverable-diff": {
    ...onRight, scope: "item",
    idOf: deliverableDiffAddress,
    fromView: (task, _, target, destination) => target?.kind === "deliverable-diff"
      ? { ...target, ...(destination === "analysis" && { owner: task }) } : null,
    address: (_, tab) => itemAddress(deliverableDiffAddress(tab)),
  },
  "deliverable-html": {
    ...onRight, scope: "item",
    idOf: deliverableHtmlAddress,
    fromView: (task, _, target, destination) => target?.kind === "deliverable-html"
      ? { ...target, ...(destination === "analysis" && { owner: task }) } : null,
    address: (_, tab) => itemAddress(deliverableHtmlAddress(tab)),
  },
  automation: {
    ...onRight, scope: "item",
    idOf: (tab) => `automation:${tab.automationId}`,
    fromView: (task, _, target, destination) => target?.kind === "automation" ? { kind: "automation", automationId: target.automationId, runNumber: target.runNumber, ...(destination === "analysis" && { owner: task }) } : null,
    address: (_, tab) => itemAddress(automationRunAddress(tab.automationId, tab.runNumber)),
  },
  "check-catalog": {
    ...onRight, scope: "task",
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
    idOf: (tab) => tab.owner
      ? checklistAddress(tab.owner, tab.itemId || undefined)
      : (tab.itemId ? `checklist:${tab.itemId}` : "checklist"),
    fromView: (task, _, target, destination) => target?.kind === "checklist" && (target.task === task || destination !== "desk")
      ? { kind: "checklist", itemId: target.item ?? "", seq: target.seq, ...(target.task === task && destination !== "analysis" ? {} : { owner: target.task }) }
      : null,
    address: (task, tab) => itemAddress(checklistAddress(tabOwner(task, tab), tab.itemId || undefined, tab.seq)),
  },
  turns: {
    ...onRight, scope: "task",
    idOf: (tab) => tab.owner ? turnsAddress("turns", tab.owner) : "turns",
    fromView: (task, _, target, destination) => target?.kind === "turns" && (target.task === task || destination === "analysis")
      ? { kind: "turns", turnKey: target.turnKey, ...(destination === "analysis" && { owner: target.task }) } : null,
    address: (task, tab) => itemAddress(turnsAddress("turns", tabOwner(task, tab), tab.turnKey)),
  },
  work: {
    ...onRight, scope: "task", besideTask: true,
    fromView: (task, _, target, destination) => target?.kind === "work" && target.task === task && (destination === "desk" || destination === "phone")
      ? { kind: "work", turnKey: target.turnKey } : null,
    address: (task, tab) => itemAddress(turnsAddress("work", task, tab.turnKey)),
  },
  stats: {
    ...onRight, scope: "task",
    idOf: (tab) => tab.owner ? `stats:${tab.owner}` : "stats",
    fromView: (task, pane, target, destination) => !target && pane === "stats"
      ? { kind: "stats", ...(destination === "analysis" && { owner: task }) } : null,
    address: () => ({ pane: "stats", view: null }),
  },
  context: {
    ...onRight, scope: "task",
    idOf: (tab) => tab.owner ? `context:${tab.owner}` : "context",
    fromView: (task, pane, target, destination) => !target && pane === "about"
      ? { kind: "context", ...(destination === "analysis" && { owner: task }) } : null,
    address: () => ({ pane: "about", view: null }),
  },
  "app-changes": appContent("changes"),
  "app-automations": appContent("automations"),
};

function appContent<K extends "app-changes" | "app-automations">(content: "changes" | "automations"): TabKind<K> {
  const kind = `app-${content}` as K;
  return {
    ...onRight, scope: "task", besideTask: true,
    carries: ({ all }) => ({ all }) as Partial<TabRef<K>>,
    fromView: (task, _, target, destination) =>
      target?.kind === content && target.task === task && (destination === "desk" || destination === "phone")
        ? { kind, ...(target.all && { all: true }) } as TabRef<K> : null,
    address: (task, tab) => itemAddress(appContentAddress(content, task, tab.all)),
  };
}

export const kindNames = Object.keys(kinds) as Kind[];
export const fixedKinds = kindNames.filter(isFixedKind);

export function isFixedKind(kind: Kind): kind is FixedKind {
  return kinds[kind].fixed === true;
}

/** Whether a tab shows the task in view, whichever that is: it stays open from task to task and holds that task's content. */
export const isSharedTab = (ref: TabRef): boolean => kinds[ref.kind].scope === "task" && !("owner" in ref && ref.owner);

/** The same tab for the next task: where that task last stood in it, with what the reader chose for every task. */
export function carriedTab<K extends Kind>(tab: TabRef<K>, own?: TabRef): TabRef {
  return { ...(own?.kind === tab.kind ? own : { kind: tab.kind }), ...kinds[tab.kind as K].carries?.(tab) } as TabRef;
}

/** The tab the next task shows in place of this one: the same tab when it is shared, else the one it was opened from. */
export const nextTabId = (last: TabRef, openedFrom: string | undefined) => isSharedTab(last) ? tabId(last) : openedFrom;

/** The next task's opened tabs: its own items, and the shared ones as they are open for the task before. */
export function takeOverTabs<T>(before: readonly T[], own: readonly T[], refOf: (tab: T) => TabRef, carry: (tab: T, own?: T) => T): T[] {
  const id = (tab: T) => tabId(refOf(tab));
  const opened = (tab: T) => isSharedTab(refOf(tab)) && !isFixedKind(refOf(tab).kind);
  const mine = new Map(own.map(tab => [id(tab), tab]));
  const shared = new Map(before.filter(opened).map(tab => [id(tab), carry(tab, mine.get(id(tab)))]));
  return [
    ...own.flatMap(tab => !opened(tab) ? [tab] : shared.get(id(tab)) ?? []),
    ...[...shared].flatMap(([key, tab]) => mine.has(key) ? [] : [tab]),
  ];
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
