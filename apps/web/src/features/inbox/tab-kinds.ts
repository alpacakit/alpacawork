import { automationListAddress, readAutomationList, type AutomationListView, type OpenAutomation } from "@/features/automations/place";
import type { AnalysisLayer } from "@/features/analysis/place";
import { changeHistoryAddress, changeListAddress, openedChangeAddress, readChangeFilters, readOpenedChange, type ChangeHistoryPlace, type OpenedChangePlace } from "@/features/change-history/place";
import { automationAddress, automationCalendarAddress, automationsAddress, changesAddress, checkCatalogAddress, checklistAddress, deliverableAddress, deliverableDiffAddress, deliverableHtmlAddress, deliverableViewOf, turnsAddress, automationViewOf, viewerAddress, viewerTarget, type AutomationViewFields, type CheckCatalogView, type DeliverableDiffView, type DeliverablePartAddress, type DeliverableView } from "@/domain/viewer-target";
import type { ReaderPane } from "@/state/view-store";

export type InboxPage = "stats" | "context";
export type Column = "center" | "right";
export type Slot = `${Column}.${"top" | "bottom"}`;
/** Where an opening was pressed: a pane of the desk, or the list the desk is turned by (the tasks and automations at the left). */
export type PressedAt = Slot | "list";

type TabFields = {
  history: object;
  analysis: object;
  automations: object;
  changes: object;
  /** The automation read over a face, in the tabs `automation` has. */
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
  /** The automation read, and one of its runs: a tab each, which move from automation to automation and from run to run. */
  automation: { automationId: string; owner?: string } & AutomationViewFields;
  "check-catalog": CheckCatalogView & { owner?: string; specificCheck?: true };
  checklist: { itemId: string; seq?: number; owner?: string };
  turns: { turnKey?: string; owner?: string };
  stats: { owner?: string };
  context: { owner?: string };
  files: { path?: string; owner?: string };
  /** The app's change history and automations beside a task. */
  "app-changes": object;
  "app-automations": object;
  "app-automation-calendar": object;
  /** The change history seen through one of its groups: one tab, which moves from group to group. */
  "app-group": { group: number };
  /** The change history itself: one tab, which stays as it stands from task to task. */
  "change-history": { changes: ChangeHistoryPlace };
  /** The changes something pressed asks for (a day's, an item's): one tab, which moves to what is asked next. */
  "change-list": { changes: ChangeHistoryPlace };
  /** The change read, from whichever list of them: one tab, which moves from change to change. */
  change: OpenedChangePlace;
  /** The automations themselves: one tab, which stays as it stands from task to task. */
  "automation-list": AutomationListView;
  /** The settings, on every desk while they are open. `page`: as the URL's `settings` names it (`settingsAddress`). */
  settings: { page: string };
};
export type Kind = keyof TabFields;
export type TabRef<K extends Kind = Kind> = { [P in K]: { kind: P } & TabFields[P] }[K];
export type FaceDeskKind = "analysis" | "automations" | "changes";
export const isFaceDeskKind = (key: string | null): key is FaceDeskKind =>
  key === "analysis" || key === "automations" || key === "changes";
/** The desk of the settings opened with nothing else open. */
export const SETTINGS_DESK = "settings-alone";
/** Whether a desk is no task's: a face's, or the settings' own. */
export const isFaceDesk = (key: string | null): key is FaceDeskKind | typeof SETTINGS_DESK => isFaceDeskKind(key) || key === SETTINGS_DESK;
export type FixedKind = "history" | FaceDeskKind;
export type AnalysisKind = "analysis-check" | "analysis-drill" | "analysis-list" | "analysis-card";
export type ItemKind = Exclude<Kind, FixedKind | AnalysisKind | "task" | "task-overview" | "automation-preview" | "settings">;
export const isItemTab = (ref: TabRef): ref is TabRef<ItemKind> =>
  !isFixedKind(ref.kind) && ref.kind !== "task" && ref.kind !== "task-overview" && ref.kind !== "automation-preview" && ref.kind !== "settings" && !("place" in ref);
export type InboxTab = TabRef<ItemKind> & { id: string; lastUsed: number };
/** The task a tab draws its content from: another task's item when the tab names an owner, else the reader's task. */
export const tabOwner = (task: string, tab: TabRef) => "owner" in tab && tab.owner ? tab.owner : task;
/** Whether what a tab or an address names is owned by a project (its files, its checks), which belongs to no task. */
export const ofProject = (owner: string | undefined): owner is string => !!owner?.startsWith("P");
type Target = ReturnType<typeof viewerTarget>;
type Address = { pane: ReaderPane; view: string | null; path?: string; summary?: boolean };
/** `analysis`: a face's tab of a task's own content. `beside`: a face's tab of what belongs to no task (`beside-tab.ts`). */
type Destination = "desk" | "phone" | "analysis" | "beside";

/**
 * Where a tab opens from what was pressed. `here`: it is what the person goes on to, so it takes the pane they pressed in
 * (History's, from outside the panes). `beside`: it says more about what was pressed, which stays in view to its left.
 * What is picked in the list at the left is gone on to, whatever its kind: the list stands beside the desk as it is.
 */
export type Way = "here" | "beside";

interface TabKind<K extends Kind> {
  scope: "task" | "item";
  /** `beside` unless given. */
  way?: Way;
  /** A tab that never closes, and the slot it starts in. */
  fixed?: Slot;
  /** What the next task's tab takes from this one, besides being open. */
  carries?: (tab: TabRef<K>) => Partial<TabRef<K>>;
  idOf?: (tab: TabRef<K>) => string;
  fromView?: (task: string, pane: ReaderPane, target: Target, destination: Destination) => TabRef<K> | null;
  address: (task: string, tab: TabRef<K>) => Address;
}
const historyAddress = () => ({ pane: "task", view: null } as const);
/** A run is read beside the automation that lists it, so it has a tab of its own. */
const automationTabId = ({ run }: AutomationViewFields) => run === undefined ? "automation" : "automation-run";
const itemAddress = (view: string): Address => ({ pane: "task", view });

export const kinds: { [K in Kind]: TabKind<K> } = {
  history: { scope: "task", fixed: "center.top", address: historyAddress },
  analysis: { scope: "task", fixed: "center.top", address: historyAddress },
  automations: { scope: "task", fixed: "center.top", address: historyAddress },
  changes: { scope: "task", fixed: "center.top", address: historyAddress },
  "automation-preview": { scope: "item", idOf: automationTabId, address: historyAddress },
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
    idOf: automationTabId,
    fromView: (task, _, target, destination) => target?.kind === "automation"
      ? { kind: "automation", automationId: target.automationId, ...automationViewOf(target), ...(destination === "analysis" && { owner: task }) } : null,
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
    fromView: (task, _, target, destination) =>
      target?.kind === "changes" && target.group === undefined && target.task === task && (destination === "desk" || destination === "phone")
        ? { kind: "app-changes" } : null,
    address: (task) => itemAddress(changesAddress(task)),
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
    way: "here",
    fromView: (task, _, target, destination) =>
      target?.kind === "automation-calendar" && target.task === task && (destination === "desk" || destination === "phone")
        ? { kind: "app-automation-calendar" } : null,
    address: (task) => itemAddress(automationCalendarAddress(task)),
  },
  "app-group": {
    scope: "task",
    carries: ({ group }) => ({ group }),
    fromView: (task, _, target, destination) =>
      target?.kind === "changes" && target.group !== undefined && target.task === task && (destination === "desk" || destination === "phone")
        ? { kind: "app-group", group: target.group } : null,
    address: (task, { group }) => itemAddress(changesAddress(task, group)),
  },
  "change-history": {
    scope: "task",
    way: "here",
    carries: ({ changes }) => ({ changes }),
    fromView: (_task, _pane, target, destination) => target?.kind === "change-history" && destination !== "analysis"
      ? { kind: "change-history", changes: readChangeFilters(new URLSearchParams(target.query)) } : null,
    address: (_, { changes }) => itemAddress(changeHistoryAddress(changes)),
  },
  "change-list": {
    scope: "item",
    fromView: (_task, _pane, target, destination) => target?.kind === "change-list" && destination !== "analysis"
      ? { kind: "change-list", changes: readChangeFilters(new URLSearchParams(target.query)) } : null,
    address: (_, { changes }) => itemAddress(changeListAddress(changes)),
  },
  change: {
    scope: "item",
    fromView: (_task, _pane, target, destination) => {
      const opened = target?.kind === "change" && destination !== "analysis" ? readOpenedChange(new URLSearchParams(target.query)) : null;
      // Over a face there is no task for its list to follow.
      return opened && { kind: "change", ...opened, ...(destination === "beside" && { ofTask: undefined }) };
    },
    address: (_, tab) => itemAddress(openedChangeAddress(tab)),
  },
  "automation-list": {
    scope: "task",
    way: "here",
    carries: ({ automations, q }) => ({ automations, q }),
    fromView: (_task, _pane, target, destination) => target?.kind === "automation-list" && destination !== "analysis"
      ? { kind: "automation-list", ...readAutomationList(target.query) } : null,
    address: (_, tab) => itemAddress(automationListAddress(tab)),
  },
  // Named by an address of their own (`Navigation.settings`), over what the desk is of.
  settings: { scope: "task", way: "here", carries: ({ page }) => ({ page }), address: historyAddress },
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
export function carriedTab<K extends Kind>(tab: TabRef<K>, own: TabRef | undefined): TabRef {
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

export const wayOf = (kind: Kind): Way => kinds[kind].way ?? "beside";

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
