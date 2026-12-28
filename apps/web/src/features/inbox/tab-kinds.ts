import type { OpenAutomation } from "@/features/automations/place";
import type { AnalysisLayer } from "@/features/analysis/place";
import { changeListAddress, readChangeFilters, type ChangeHistoryPlace } from "@/features/change-history/place";
import { automationAddress, automationCalendarAddress, automationsAddress, changesAddress, checkCatalogAddress, checklistAddress, deliverableAddress, deliverableDiffAddress, deliverableHtmlAddress, deliverableViewOf, turnsAddress, automationViewOf, viewerAddress, viewerTarget, type AutomationPart, type AutomationViewFields, type CheckCatalogView, type DeliverableDiffView, type DeliverablePartAddress, type DeliverableView } from "@/domain/viewer-target";
import type { ReaderPane } from "@/state/view-store";
import { followsTask } from "./beside-scope";

export type InboxPage = "stats" | "context";
export type Column = "center" | "right";
export type Slot = `${Column}.${"top" | "bottom"}`;

type TabFields = {
  history: object;
  analysis: object;
  automations: object;
  changes: object;
  "automation-preview": OpenAutomation;
  "analysis-check": { place: AnalysisLayer };
  "analysis-drill": { place: AnalysisLayer };
  "analysis-list": { place: AnalysisLayer };
  "analysis-card": { place: AnalysisLayer };
  task: { owner: string; event?: string };
  "task-overview": { owner: string };
  file: { path: string; owner?: string };
  deliverable: { deliverableId: string; owner?: string } & DeliverableView;
  "deliverable-diff": DeliverableDiffView & { owner?: string };
  "deliverable-html": DeliverablePartAddress & { owner?: string };
  automation: { automationId: string; owner?: string } & AutomationViewFields;
  /** One part of an automation in a tab of its own, beside a task on a computer. Elsewhere the automation's tab has them all. */
  "automation-part": { automationId: string; pane: AutomationPart };
  "check-catalog": CheckCatalogView & { owner?: string; specificCheck?: true };
  checklist: { itemId: string; seq?: number; owner?: string };
  turns: { turnKey?: string; owner?: string };
  stats: { owner?: string };
  context: { owner?: string };
  files: { path?: string; owner?: string };
  /** The app's change history and automations beside a task. `seq`: the change opened in the list's place. */
  "app-changes": { seq?: number };
  "app-automations": object;
  "app-automation-calendar": object;
  /** The change history seen through one of its groups: one tab, which moves from group to group. */
  "app-group": { group: number; seq?: number };
  /** The change history as something pressed asks for it (a day, an item): one tab, which moves to what is asked next. */
  "change-list": { changes: ChangeHistoryPlace };
};
export type Kind = keyof TabFields;
export type TabRef<K extends Kind = Kind> = { [P in K]: { kind: P } & TabFields[P] }[K];
export type FaceDeskKind = "analysis" | "automations" | "changes";
export const isFaceDeskKind = (key: string | null): key is FaceDeskKind =>
  key === "analysis" || key === "automations" || key === "changes";
export type FixedKind = "history" | FaceDeskKind;
export type AnalysisKind = "analysis-check" | "analysis-drill" | "analysis-list" | "analysis-card";
export type ItemKind = Exclude<Kind, FixedKind | AnalysisKind | "task" | "task-overview" | "automation-preview">;
export const isItemTab = (ref: TabRef): ref is TabRef<ItemKind> =>
  !isFixedKind(ref.kind) && ref.kind !== "task" && ref.kind !== "task-overview" && ref.kind !== "automation-preview" && !("place" in ref);
export type InboxTab = TabRef<ItemKind> & { id: string; lastUsed: number };
/** The task a tab draws its content from: another task's item when the tab names an owner, else the reader's task. */
export const tabOwner = (task: string, tab: TabRef) => "owner" in tab && tab.owner ? tab.owner : task;
/** Whether what a tab or an address names is owned by a project (its files, its checks), which belongs to no task. */
export const ofProject = (owner: string | undefined): owner is string => !!owner?.startsWith("P");

/** The automation a tab is about: a tab of the automation itself or of a part of it, or a file in the folder it keeps in a project. */
export function automationOfTab(ref: TabRef): string | null {
  if (ref.kind === "automation" || ref.kind === "automation-part") return ref.automationId;
  return ref.kind === "file" && ofProject(ref.owner) ? /^automations\/(A[1-9]\d*)\//.exec(ref.path)?.[1] ?? null : null;
}
type Target = ReturnType<typeof viewerTarget>;
type Address = { pane: ReaderPane; view: string | null; path?: string; summary?: boolean };
/** `analysis`: a face's tab of a task's own content. `beside`: a face's tab of what belongs to no task (`beside-tab.ts`). */
type Destination = "desk" | "phone" | "analysis" | "beside";

interface TabKind<K extends Kind> {
  scope: "task" | "item";
  /** A tab that never closes, and the slot it starts in. */
  fixed?: Slot;
  /** What the next task's tab takes from this one, besides being open. */
  carries?: (tab: TabRef<K>, project: string | null) => Partial<TabRef<K>>;
  idOf?: (tab: TabRef<K>) => string;
  /** The tab of the item this one shows a part of: they count as one among a slot's opened items. */
  partOf?: (tab: TabRef<K>) => string;
  fromView?: (task: string, pane: ReaderPane, target: Target, destination: Destination) => TabRef<K> | null;
  address: (task: string, tab: TabRef<K>) => Address;
}
const historyAddress = () => ({ pane: "task", view: null } as const);
/** An opened change goes on to the next task with the list it stands in, not where that list is of the task or its project. */
const openedChange = (content: Parameters<typeof followsTask>[0], seq: number | undefined, project: string | null) => ({ seq: followsTask(content, project) ? undefined : seq });
const automationPartOf = ({ pane = "log" }: AutomationViewFields): AutomationPart | null => pane === "log" ? null : pane;
const itemAddress = (view: string): Address => ({ pane: "task", view });

export const kinds: { [K in Kind]: TabKind<K> } = {
  history: { scope: "task", fixed: "center.top", address: historyAddress },
  analysis: { scope: "task", fixed: "center.top", address: historyAddress },
  automations: { scope: "task", fixed: "center.top", address: historyAddress },
  changes: { scope: "task", fixed: "center.top", address: historyAddress },
  "automation-preview": { scope: "item", address: historyAddress },
  "analysis-check": { scope: "item", address: historyAddress },
  "analysis-drill": { scope: "item", address: historyAddress },
  "analysis-list": { scope: "item", address: historyAddress },
  "analysis-card": { scope: "item", address: historyAddress },
  task: { scope: "item", idOf: ({ owner }) => `task:${owner}`, address: historyAddress },
  "task-overview": { scope: "item", address: () => ({ pane: "task", view: null, summary: true }) },
  files: {
    scope: "task",
    idOf: (tab) => tab.owner ? `files:${tab.owner}` : "files",
    fromView: (task, pane, _, destination) => pane === "files"
      ? { kind: "files", ...(destination === "analysis" && { owner: task }) } : null,
    address: (_, tab) => ({ pane: "files", view: null, path: tab.path }),
  },
  file: {
    scope: "item",
    idOf: (tab) => tab.owner ? `file-of:${viewerAddress(tab.owner, tab.path)}` : `file:${tab.path}`,
    fromView: (task, _, target, destination) => {
      if (target?.kind !== "file") return null;
      if (destination !== "analysis" && target.owner === task && target.reads === "file" && target.where === "task") return { kind: "file", path: target.path };
      return (destination === "phone" || destination === "analysis" || ofProject(target.owner)) ? { kind: "file", owner: target.owner, path: target.path } : null;
    },
    address: (task, tab) => itemAddress(viewerAddress(tabOwner(task, tab), tab.path)),
  },
  deliverable: {
    scope: "item",
    idOf: (tab) => `deliverable:${tab.deliverableId}`,
    fromView: (task, _, target, destination) => target?.kind === "deliverable" ? { kind: "deliverable", deliverableId: target.id, ...deliverableViewOf(target), ...(destination === "analysis" && { owner: task }) } : null,
    address: (_, tab) => itemAddress(deliverableAddress(tab.deliverableId, deliverableViewOf(tab))),
  },
  "deliverable-diff": {
    scope: "item",
    idOf: deliverableDiffAddress,
    fromView: (task, _, target, destination) => target?.kind === "deliverable-diff"
      ? { ...target, ...(destination === "analysis" && { owner: task }) } : null,
    address: (_, tab) => itemAddress(deliverableDiffAddress(tab)),
  },
  "deliverable-html": {
    scope: "item",
    idOf: deliverableHtmlAddress,
    fromView: (task, _, target, destination) => target?.kind === "deliverable-html"
      ? { ...target, ...(destination === "analysis" && { owner: task }) } : null,
    address: (_, tab) => itemAddress(deliverableHtmlAddress(tab)),
  },
  automation: {
    scope: "item",
    idOf: (tab) => `automation:${tab.automationId}`,
    fromView: (task, _, target, destination) => target?.kind === "automation" && !(destination === "desk" && automationPartOf(target))
      ? { kind: "automation", automationId: target.automationId, ...automationViewOf(target), ...(destination === "analysis" && { owner: task }) } : null,
    address: (_, tab) => itemAddress(automationAddress(tab.automationId, tab)),
  },
  "automation-part": {
    scope: "item",
    idOf: (tab) => `automation:${tab.automationId}:${tab.pane}`,
    partOf: (tab) => tabId({ kind: "automation", automationId: tab.automationId }),
    fromView: (_task, _pane, target, destination) => {
      const pane = destination === "desk" && target?.kind === "automation" ? automationPartOf(target) : null;
      return pane && target?.kind === "automation" ? { kind: "automation-part", automationId: target.automationId, pane } : null;
    },
    address: (_, tab) => itemAddress(automationAddress(tab.automationId, tab)),
  },
  "check-catalog": {
    scope: "task",
    idOf: (tab) => tab.owner
      ? checkCatalogAddress(tab.owner, { check: tab.specificCheck ? tab.check : undefined })
      : "check-catalog",
    fromView: (task, _, target, destination) => {
      if (target?.kind !== "check-catalog") return null;
      const { task: owner, check, path, scope } = target;
      return {
        kind: "check-catalog", ...((task !== owner || destination === "analysis") && { owner }), check, path, scope,
        ...(destination === "beside" && check && { specificCheck: true }),
      };
    },
    address: (task, tab) => itemAddress(checkCatalogAddress(tabOwner(task, tab), tab)),
  },
  checklist: {
    scope: "item",
    idOf: (tab) => tab.owner
      ? checklistAddress(tab.owner, tab.itemId || undefined)
      : (tab.itemId ? `checklist:${tab.itemId}` : "checklist"),
    fromView: (task, _, target, destination) => target?.kind === "checklist" && (target.task === task || destination !== "desk")
      ? { kind: "checklist", itemId: target.item ?? "", seq: target.seq, ...(target.task === task && destination !== "analysis" ? {} : { owner: target.task }) }
      : null,
    address: (task, tab) => itemAddress(checklistAddress(tabOwner(task, tab), tab.itemId || undefined, tab.seq)),
  },
  turns: {
    scope: "task",
    idOf: (tab) => tab.owner ? turnsAddress(tab.owner) : "turns",
    fromView: (task, _, target, destination) => target?.kind === "turns" && (target.task === task || destination === "analysis")
      ? { kind: "turns", turnKey: target.turnKey, ...(destination === "analysis" && { owner: target.task }) } : null,
    address: (task, tab) => itemAddress(turnsAddress(tabOwner(task, tab), tab.turnKey)),
  },
  stats: {
    scope: "task",
    idOf: (tab) => tab.owner ? `stats:${tab.owner}` : "stats",
    fromView: (task, pane, target, destination) => !target && pane === "stats"
      ? { kind: "stats", ...(destination === "analysis" && { owner: task }) } : null,
    address: () => ({ pane: "stats", view: null }),
  },
  context: {
    scope: "task",
    idOf: (tab) => tab.owner ? `context:${tab.owner}` : "context",
    fromView: (task, pane, target, destination) => !target && pane === "about"
      ? { kind: "context", ...(destination === "analysis" && { owner: task }) } : null,
    address: () => ({ pane: "about", view: null }),
  },
  "app-changes": {
    scope: "task",
    carries: ({ seq }, project) => openedChange("changes", seq, project),
    fromView: (task, _, target, destination) =>
      target?.kind === "changes" && target.group === undefined && target.task === task && (destination === "desk" || destination === "phone")
        ? { kind: "app-changes", seq: target.seq } : null,
    address: (task, { seq }) => itemAddress(changesAddress(task, { seq })),
  },
  "app-automations": {
    scope: "task",
    fromView: (task, _, target, destination) =>
      target?.kind === "automations" && target.task === task && (destination === "desk" || destination === "phone")
        ? { kind: "app-automations" } : null,
    address: (task) => itemAddress(automationsAddress(task)),
  },
  "app-automation-calendar": {
    scope: "task",
    fromView: (task, _, target, destination) =>
      target?.kind === "automation-calendar" && target.task === task && (destination === "desk" || destination === "phone")
        ? { kind: "app-automation-calendar" } : null,
    address: (task) => itemAddress(automationCalendarAddress(task)),
  },
  "app-group": {
    scope: "task",
    carries: ({ group, seq }, project) => ({ group, ...openedChange(`group-${group}`, seq, project) }),
    fromView: (task, _, target, destination) =>
      target?.kind === "changes" && target.group !== undefined && target.task === task && (destination === "desk" || destination === "phone")
        ? { kind: "app-group", group: target.group, seq: target.seq } : null,
    address: (task, { group, seq }) => itemAddress(changesAddress(task, { group, seq })),
  },
  "change-list": {
    scope: "item",
    fromView: (_task, _pane, target, destination) => target?.kind === "change-list" && destination !== "analysis"
      ? { kind: "change-list", changes: readChangeFilters(new URLSearchParams(target.query)) } : null,
    address: (_, { changes }) => itemAddress(changeListAddress(changes)),
  },
};

/** Whether this build has the tab's kind: a saved tab can come from another build. */
export const isKnownTab = (ref: { kind: string }): ref is TabRef => Object.hasOwn(kinds, ref.kind);

export const kindNames = Object.keys(kinds) as Kind[];
export const fixedKinds = kindNames.filter(isFixedKind);

export function isFixedKind(kind: Kind): kind is FixedKind {
  return kinds[kind].fixed !== undefined;
}

/** Whether a tab shows the task in view, whichever that is: it stays open from task to task and holds that task's content. */
export const isSharedTab = (ref: TabRef): boolean => kinds[ref.kind].scope === "task" && !("owner" in ref && ref.owner);

/** The same tab for the next task: where that task last stood in it, with what the reader chose for every task. */
export function carriedTab<K extends Kind>(tab: TabRef<K>, own: TabRef | undefined, project: string | null): TabRef {
  return { ...(own?.kind === tab.kind ? own : { kind: tab.kind }), ...kinds[tab.kind as K].carries?.(tab, project) } as TabRef;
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

/** The ID a tab counts by among a slot's opened items: its item's, or its own. */
export function itemId<K extends Kind>(tab: TabRef<K>): string {
  return kinds[tab.kind as K].partOf?.(tab) ?? tabId(tab);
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
