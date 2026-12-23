import type { ViewerPosition } from "@/state/history-step";
import { carriedTab, fixedKinds, isFixedKind, isSharedTab, kindNames, kinds, tabId, takeOverTabs, type Column, type FaceDeskKind, type FixedKind, type Kind, type Slot, type TabRef } from "./tab-kinds";

export const columns = ["center", "right"] as const;
export const slots = ["center.top", "center.bottom", "right.top", "right.bottom"] as const;
export const topOf = (column: Column): Slot => `${column}.top`;
export const columnOf = (slot: Slot): Column => slot.startsWith("center.") ? "center" : "right";
export const opposite = (column: Column): Column => column === "center" ? "right" : "center";
export const fixedSlot = (layout: DeskLayout, kind: FixedKind): Slot => layout.home[kind];

export type DeskLayout = {
  home: Record<Kind, Slot>;
  fixedOrder: FixedKind[];
  split: Record<Column, number | null>;
  maximized: Slot | null;
};
type LayoutRules = { itemLimit: number };
export type DeskArrangement = DeskLayout & LayoutRules;
const itemKinds = kindNames.filter(kind => !isFixedKind(kind) && kind !== "automation-preview" && !kind.startsWith("analysis-"));
export const taskKinds: Kind[] = ["history", "overview", ...itemKinds.filter(kind => kind !== "task" && kind !== "task-overview")];
const besideTask = (kind: Kind) => kind.startsWith("app-");
export const analysisKinds = kindNames.filter(kind => (!isFixedKind(kind) || kind === "analysis") && kind !== "automation-preview" && !besideTask(kind));
export const resourceDeskKinds = (face: Exclude<FaceDeskKind, "analysis">): Kind[] =>
  [face, ...itemKinds.filter(kind => !besideTask(kind)), "automation-preview"];
const layoutFor = (available: readonly Kind[], itemLimit: number): DeskArrangement => ({
  home: Object.fromEntries(available.map((kind) => [kind, kinds[kind].defaultHome])) as DeskLayout["home"],
  fixedOrder: available.filter(isFixedKind),
  split: { center: null, right: null },
  maximized: null,
  itemLimit,
});
export const defaultLayout = () => layoutFor(taskKinds, 3);
export const defaultAnalysisLayout = () => layoutFor(analysisKinds, 4);
export const defaultResourceLayout = (face: Exclude<FaceDeskKind, "analysis">) => layoutFor(resourceDeskKinds(face), 4);

export type Entry = {
  ref: TabRef; id: string; at: Slot; from?: string; lastUsed: number;
  /** The layout to restore after closing a linked tab opened maximized. */
  maximizedFrom?: Slot | null;
  reading?: ViewerPosition;
};
export type TaskTabs = {
  open: Entry[];
  shown: Partial<Record<Slot, string>>;
};
export const emptyTabs: TaskTabs = { open: [], shown: {} };
export type DeskStep = {
  task: string;
  items: (Pick<Entry, "ref" | "at" | "from" | "maximizedFrom"> & { lastUsed?: number })[];
  shown: TaskTabs["shown"];
  maximized: Slot | null;
};

export function deskStepOf(layout: DeskLayout, task: string, tabs: TaskTabs): DeskStep {
  const shown: TaskTabs["shown"] = {};
  for (const at of slots) {
    const tab = shownAt(layout, tabs, at);
    if (tab) shown[at] = tab.id;
  }
  return {
    task,
    shown,
    maximized: layout.maximized,
    items: tabs.open.filter(tab => !kinds[tab.ref.kind].fixed)
      .map(({ ref, at, from, maximizedFrom, lastUsed }) => ({ ref, at, from, maximizedFrom, lastUsed })),
  };
}

function finiteLastUsed(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function maxLastUsed(items: readonly { lastUsed?: number }[]): number {
  let max = 0;
  for (const item of items) {
    const value = finiteLastUsed(item.lastUsed);
    if (value > max) max = value;
  }
  return max;
}

/** Resolve the saved tabs at today's placements. A merge can put two saved selections in one slot. */
export function deskFromStep(layout: DeskArrangement, current: TaskTabs, step: DeskStep, addressed: TabRef | null,
  options: DeskDestination & { now?: number }): TaskTabs {
  const saved = new Map(step.items.map(item => [tabId(item.ref), item]));
  const open = current.open.flatMap(tab => {
    if (kinds[tab.ref.kind].fixed) return [tab];
    const item = saved.get(tab.id);
    if (!item) return [];
    saved.delete(tab.id);
    return [{ ...tab, ref: item.ref, from: item.from, maximizedFrom: item.maximizedFrom, lastUsed: item.lastUsed === undefined ? finiteLastUsed(tab.lastUsed) : finiteLastUsed(item.lastUsed) }];
  });
  for (const [id, item] of saved) {
    const available = !item.at.endsWith(".bottom") || layout.split[columnOf(item.at)] !== null;
    const at = available ? item.at : placeFor(layout, { open, shown: {} }, item.ref, options);
    open.push({ ...item, id, at, lastUsed: finiteLastUsed(item.lastUsed) });
  }
  let tabs: TaskTabs = { open, shown: {} };
  const placements = new Map(rowsOf(layout, tabs).map(tab => [tab.id, tab.at]));
  for (const from of slots) {
    const id = step.shown[from];
    const at = id && placements.get(id);
    if (at && (at === from || !tabs.shown[at])) tabs.shown[at] = id;
  }
  if (addressed) {
    const id = tabId(addressed);
    const existing = open.find(tab => tab.id === id);
    const nextNow = Math.max(finiteLastUsed(options.now), maxLastUsed(open)) + 1;
    tabs = existing
      ? { open: upsert(open, { ...existing, ref: addressed }), shown: { ...tabs.shown, [existing.at]: id } }
      : openTab(layout, tabs, addressed, { ...options, now: nextNow }).tabs;
  }
  return tabs;
}

export const MIN_SLOT_HEIGHT = 140;
export const minWidth = { center: 360, right: 280 } as const;

const fixedEntry = Object.fromEntries(slots.map((at) => [
  at, Object.fromEntries(fixedKinds.map((kind) => [kind, { ref: { kind }, id: kind, at, lastUsed: 0 }])),
])) as Record<Slot, Record<FixedKind, Entry>>;

export function tabsAt(layout: DeskLayout, task: TaskTabs, at: Slot): Entry[] {
  const open = task.open.filter((tab) => tab.at === at && (!kinds[tab.ref.kind].fixed || layout.home[tab.ref.kind] === at));
  for (const kind of [...layout.fixedOrder].reverse()) {
    if (fixedSlot(layout, kind) !== at) continue;
    const existing = open.find((tab) => tab.id === kind);
    if (!existing) open.unshift(fixedEntry[at][kind]);
  }
  return open;
}

export function shownAt(layout: DeskLayout, task: TaskTabs, at: Slot, entries = tabsAt(layout, task, at)): Entry | undefined {
  return entries.find((tab) => tab.id === task.shown[at]) ?? entries[0];
}

export function toggleMaximize(layout: DeskArrangement, at: Slot): DeskArrangement {
  return { ...layout, maximized: layout.maximized === at ? null : at };
}

export function restoreMaximize(layout: DeskArrangement): DeskArrangement {
  return layout.maximized ? { ...layout, maximized: null } : layout;
}

/** End maximize when the current task has no tab in that slot, or a tab was placed elsewhere. */
export function settleMaximize(layout: DeskArrangement, task: TaskTabs, placed?: Slot): DeskArrangement {
  if (!layout.maximized) return layout;
  if (placed && placed !== layout.maximized) return { ...layout, maximized: null };
  return tabsAt(layout, task, layout.maximized).length ? layout : { ...layout, maximized: null };
}

export function visibleSlots(layout: DeskLayout, task: TaskTabs, rightVisible: boolean): Slot[] {
  const occupied = slots.filter((at) => tabsAt(layout, task, at).length);
  if (layout.maximized && occupied.includes(layout.maximized)) return [layout.maximized];
  const center = occupied.filter((at) => columnOf(at) === "center");
  return rightVisible || !center.length ? occupied : center;
}

export function showingTab(layout: DeskLayout, task: TaskTabs, rightVisible: boolean, matches: (ref: TabRef) => boolean): Entry | undefined {
  for (const at of visibleSlots(layout, task, rightVisible)) {
    const entry = shownAt(layout, task, at);
    if (entry && matches(entry.ref)) return entry;
  }
  return undefined;
}

/** `at` is the slot the person asked for; without it the tab goes beside the one it was opened from. */
type DeskDestination = { from?: Slot; at?: Slot; rightVisible: boolean };

/** The desktop destination rule for open intents, including items named by the URL. */
export function placeFor(layout: DeskLayout, task: TaskTabs, ref: TabRef, options: DeskDestination): Slot {
  const { from, rightVisible } = options;
  const home = layout.home[ref.kind];
  if (kinds[ref.kind].fixed) return home;
  if (layout.maximized) return layout.maximized;
  const existing = task.open.find((tab) => tab.id === tabId(ref));
  if (existing?.at) return existing.at;
  if (options.at) return options.at;
  const visible = visibleSlots(layout, task, rightVisible);
  const source = from && tabsAt(layout, task, from).length ? from : undefined;
  if (!source) {
    if (!rightVisible && columnOf(home) === "right") return visible[0] ?? "center.top";
    return home;
  }
  const retained = Object.values(layout.home).filter((at) =>
    layout.split[columnOf(at)] !== null && (columnOf(at) === "center" || rightVisible));
  const alternatives = [...new Set([...visible, ...retained])].filter((at) => at !== source);
  if (alternatives.includes(home)) return home;
  if (alternatives.length) return alternatives.reduce((latest, at) =>
    (shownAt(layout, task, at)?.lastUsed ?? 0) > (shownAt(layout, task, latest)?.lastUsed ?? 0) ? at : latest,
  );
  return rightVisible ? topOf(opposite(columnOf(source))) : source;
}

/** Each slot keeps the latest few opened items; the tabs shared by every task are not among them. */
function capItems({ itemLimit }: LayoutRules, open: Entry[], at: Slot, keep?: string): Entry[] {
  const items = open.filter((tab) => tab.at === at && !isSharedTab(tab.ref));
  if (items.length <= itemLimit) return open;
  const ordered = items.filter((tab) => tab.id !== keep).sort((a, b) => a.lastUsed - b.lastUsed);
  const evicted = new Set(ordered.slice(0, items.length - itemLimit));
  return open.filter((tab) => !evicted.has(tab));
}

function capSlots(layout: DeskArrangement, open: Entry[]): Entry[] {
  return slots.reduce<Entry[]>((entries, at) => capItems(layout, entries, at), open);
}

function upsert(open: Entry[], entry: Entry): Entry[] {
  return open.some((tab) => tab.id === entry.id)
    ? open.map((tab) => tab.id === entry.id ? entry : tab)
    : [...open, entry];
}

export function openTab(layout: DeskArrangement, task: TaskTabs, ref: TabRef, options: {
  from?: Slot; at?: Slot; rightVisible: boolean; now: number; maximize?: boolean;
}): { layout: DeskArrangement; tabs: TaskTabs; at: Slot } {
  const at = placeFor(layout, task, ref, options);
  const id = tabId(ref);
  const existing = task.open.find((tab) => tab.id === id);
  const opener = options.from ? shownAt(layout, task, options.from) : undefined;
  const openedMaximized = options.maximize && opener && opener.id !== id;
  const from = openedMaximized ? opener.id : existing?.from ?? (opener?.id !== id ? opener?.id : undefined);
  const maximizedFrom = openedMaximized ? layout.maximized : existing?.maximizedFrom;
  const entry: Entry = { ...existing, ref, id, at, from, lastUsed: options.now, maximizedFrom };
  const ordered = kinds[ref.kind].fixed && !existing
    ? [...tabsAt(layout, task, at).filter((tab) => kinds[tab.ref.kind].fixed && !task.open.some((other) => other.id === tab.id)), ...task.open]
    : task.open;
  const tabs: TaskTabs = {
    open: capItems(layout, upsert(ordered, entry), at, id),
    shown: { ...task.shown, [at]: id },
  };
  const nextLayout = options.maximize
    ? (layout.maximized === at ? layout : { ...layout, maximized: at })
    : settleMaximize(layout, tabs, at);
  return { layout: nextLayout, tabs, at };
}

function restoreSelection(layout: DeskLayout, task: TaskTabs, at: Slot, leaving?: string): TaskTabs {
  const choices = tabsAt(layout, task, at).filter((tab) => tab.id !== leaving);
  const next = choices.reduce<Entry | undefined>((latest, tab) =>
    !latest || tab.lastUsed > latest.lastUsed ? tab : latest, undefined);
  return { ...task, shown: { ...task.shown, [at]: next?.id } };
}

function settleChange(layout: DeskArrangement, tasks: DeskChange["tasks"], task: string, placed?: Slot): DeskChange {
  return { layout: settleMaximize(trimSplits(layout, tasks), tasks[task] ?? emptyTabs, placed), tasks };
}

function changeTask(layout: DeskArrangement, tasks: DeskChange["tasks"], task: string, tabs: TaskTabs): DeskChange {
  return settleChange(layout, { ...tasks, [task]: tabs }, task);
}

export function closeTab(layout: DeskArrangement, tasks: DeskChange["tasks"], task: string, id: string, returnToOpener = false):
  DeskChange & { opener?: Entry } {
  const tabs = tasks[task] ?? emptyTabs;
  const tab = tabs.open.find((entry) => entry.id === id);
  if (!tab || kinds[tab.ref.kind].fixed) return { layout, tasks };
  const next = shownAt(layout, tabs, tab.at)?.id === id ? restoreSelection(layout, tabs, tab.at, id) : tabs;
  const remaining = { ...next, open: tabs.open.filter(entry => entry !== tab) };
  if (returnToOpener && tab.maximizedFrom !== undefined) {
    const opener = slots.flatMap(at => tabsAt(layout, remaining, at)).find(entry => entry.id === tab.from);
    if (opener) {
      const maximized = layout.maximized === tab.at ? (tab.maximizedFrom ? opener.at : null) : layout.maximized;
      return {
        ...changeTask({ ...layout, maximized }, tasks, task, {
          ...remaining, shown: { ...remaining.shown, [opener.at]: opener.id },
        }),
        opener,
      };
    }
  }
  return changeTask(layout, tasks, task, remaining);
}

/**
 * The next task's tabs. The shared ones are open as they are for the task before, in the same slots; the items are the
 * next task's own. A slot goes on showing its shared tab, or, from an item, the tab that item was opened from.
 */
export function switchTask(layout: DeskArrangement, before: TaskTabs, next: TaskTabs): TaskTabs {
  const open = takeOverTabs(before.open, next.open, tab => tab.ref, ({ id, ref, at, lastUsed }, own): Entry =>
    ({ ...own, id, at, lastUsed, ref: carriedTab(ref, own?.ref) }));
  const tabs = { ...next, open };
  const shown = { ...next.shown };
  for (const at of slots) {
    const last = shownAt(layout, before, at);
    if (!last) continue;
    const available = tabsAt(layout, tabs, at).filter(tab => isSharedTab(tab.ref));
    const wanted = isSharedTab(last.ref) ? last.id : last.from;
    shown[at] = (available.find(tab => tab.id === wanted) ?? available[0])?.id ?? shown[at];
  }
  return { ...tabs, shown };
}

export function trimSplits(layout: DeskArrangement, tasks: Record<string, TaskTabs>): DeskArrangement {
  const used = new Set<Slot>([
    ...Object.values(layout.home),
    ...Object.values(tasks).flatMap((task) => task.open.flatMap((tab) => tab.at ? [tab.at] : [])),
  ]);
  const split = { ...layout.split };
  for (const column of columns) if (!used.has(`${column}.bottom`)) split[column] = null;
  return columns.every((column) => split[column] === layout.split[column]) ? layout : { ...layout, split };
}

type TabBarTarget = { at: Slot; before?: string };
type SplitTarget = { column: Column; split: "top" | "bottom" };
export type MoveTarget = TabBarTarget | SplitTarget | { column: Column; merge: true };
type DeskChange = { layout: DeskArrangement; tasks: Record<string, TaskTabs> };

function rowsOf(layout: DeskLayout, task: TaskTabs): Entry[] {
  return slots.flatMap((at) => tabsAt(layout, task, at));
}

function insert(entries: Entry[], entry: Entry, target: TabBarTarget): Entry[] {
  const open = entries.filter((other) => other.id !== entry.id);
  const at = open.findIndex((other) => other.at === target.at && other.id === target.before);
  open.splice(at < 0 ? open.length : at, 0, { ...entry, at: target.at });
  return open;
}

function remapColumn(layout: DeskArrangement, tasks: Record<string, TaskTabs>, column: Column, from: Slot, to: Slot, ratio: number | null, splittingTask?: string): DeskChange {
  const home = { ...layout.home };
  for (const kind of kindNames) if (home[kind] === from) home[kind] = to;
  const nextTasks: Record<string, TaskTabs> = {};
  for (const [task, tabs] of Object.entries(tasks)) {
    const source = shownAt(layout, tabs, from);
    const destination = shownAt(layout, tabs, to);
    const moves = (entry: Entry) => entry.at === from && (!splittingTask || splittingTask === task || kinds[entry.ref.kind].fixed);
    const shown = { ...tabs.shown, [from]: source && !moves(source) ? source.id : undefined,
      [to]: destination?.id ?? (source && moves(source) ? source.id : undefined) };
    const moved = rowsOf(layout, tabs).map((tab) => moves(tab) ? { ...tab, at: to } : tab);
    const open = capSlots(layout, moved);
    nextTasks[task] = { open, shown };
  }
  return { layout: { ...layout, home, split: { ...layout.split, [column]: ratio } }, tasks: nextTasks };
}

/** A single visible pane can split even when a saved layout still remembers two rows. */
export function planSplit(layout: DeskLayout, task: TaskTabs, id: string, { column, split }: SplitTarget) {
  if (layout.maximized) return;
  const top = topOf(column);
  const bottom = `${column}.bottom` as const;
  const upper = tabsAt(layout, task, top);
  const lower = tabsAt(layout, task, bottom);
  if (!!upper.length === !!lower.length) return;
  if (!(upper.length ? upper : lower).some((entry) => entry.id !== id)) return;
  if (!rowsOf(layout, task).some((entry) => entry.id === id)) return;
  return {
    occupied: upper.length ? top : bottom,
    at: split === "top" ? top : bottom,
    remainder: split === "top" ? bottom : top,
    ratio: layout.split[column] ?? 0.5,
  };
}

/** A pointer drop and its keyboard equivalent apply the same placement and ordering change. */
export function moveTab(layout: DeskArrangement, tasks: Record<string, TaskTabs>, task: string, id: string, target: MoveTarget): DeskChange {
  if ("at" in target) return moveToSlot(layout, tasks, task, id, target);
  const { column } = target;
  const top = topOf(column);
  const bottom = `${column}.bottom` as const;
  if ("merge" in target) {
    const merged = remapColumn(layout, tasks, column, bottom, top, null);
    return settleChange(merged.layout, merged.tasks, task, top);
  }
  const plan = planSplit(layout, tasks[task] ?? emptyTabs, id, target);
  if (!plan) return { layout, tasks };
  const split = plan.occupied === plan.at
    ? remapColumn(layout, tasks, column, plan.occupied, plan.remainder, plan.ratio, task)
    : { layout: { ...layout, split: { ...layout.split, [column]: plan.ratio } }, tasks };
  return moveToSlot(split.layout, split.tasks, task, id, { at: plan.at });
}

function moveToSlot(layout: DeskArrangement, tasks: Record<string, TaskTabs>, task: string, id: string, target: TabBarTarget): DeskChange {
  const tabs = tasks[task] ?? emptyTabs;
  const entry = rowsOf(layout, tabs).find((tab) => tab.id === id);
  if (!entry || target.before === id) return { layout, tasks };

  const fixed = kinds[entry.ref.kind].fixed;
  const nextLayout = { ...layout, home: { ...layout.home, [entry.ref.kind]: target.at } };
  const nextTasks = { ...tasks, [task]: tabs };
  for (const [key, current] of Object.entries(nextTasks)) {
    if (!fixed && key !== task) continue;
    const entries = rowsOf(layout, current);
    const moving = entries.find((tab) => tab.id === id);
    if (!moving) continue;
    const remainder = moving.at && moving.at !== target.at && shownAt(layout, current, moving.at)?.id === id
      ? restoreSelection(layout, current, moving.at, id) : current;
    const open = capItems(layout, insert(entries, moving, target), target.at, id);
    nextTasks[key] = {
      ...remainder,
      open,
      shown: key === task ? { ...remainder.shown, [target.at]: id } : remainder.shown,
    };
    if (fixed && key === task) {
      nextLayout.fixedOrder = open.flatMap((tab) =>
        isFixedKind(tab.ref.kind) ? [tab.ref.kind] : []);
    }
  }
  return settleChange(nextLayout, nextTasks, task, target.at);
}

export function resetLayout(tasks: Record<string, TaskTabs>, layout = defaultLayout()): DeskChange {
  const reset: Record<string, TaskTabs> = {};
  for (const [task, tabs] of Object.entries(tasks)) {
    const open = capSlots(layout, tabs.open.filter((tab) => !kinds[tab.ref.kind].fixed)
      .map((tab) => ({ ...tab, at: tab.at && layout.home[tab.ref.kind] })));
    const shown: TaskTabs["shown"] = {};
    for (const id of Object.values(tabs.shown)) {
      const entry = open.find((tab) => tab.id === id);
      const at = entry?.at;
      if (entry && at && (!shown[at] || entry.lastUsed > (open.find((tab) => tab.id === shown[at])?.lastUsed ?? 0))) {
        shown[at] = id;
      }
    }
    reset[task] = { open, shown };
  }
  return { layout, tasks: reset };
}
