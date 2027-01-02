import type { ViewerPosition } from "@/state/history-step";
import { carriedTab, fixedKinds, isFixedKind, isSharedTab, kinds, nextTabId, tabId, takeOverTabs, wayOf, type Column, type FaceDeskKind, type FixedKind, type PressedAt, type Slot, type TabRef } from "./tab-kinds";

export const columns = ["center", "right"] as const;
export const slots = ["center.top", "center.bottom", "right.top", "right.bottom"] as const;
export const topOf = (column: Column): Slot => `${column}.top`;
export const columnOf = (slot: Slot): Column => slot.startsWith("center.") ? "center" : "right";
export const opposite = (column: Column): Column => column === "center" ? "right" : "center";
export const fixedSlot = (layout: DeskLayout, kind: FixedKind): Slot => layout.home[kind];
/** Where the desk's own content stands, and what is opened from outside its panes. */
export const mainSlot = ({ home, fixedOrder: [first] }: DeskLayout): Slot => first ? home[first] : "center.top";

export type DeskLayout = {
  /** Where each tab that never closes stays. Opened items have no place of their own; `placeFor` picks it. */
  home: Record<FixedKind, Slot>;
  fixedOrder: FixedKind[];
  split: Record<Column, number | null>;
  maximized: Slot | null;
};
type LayoutRules = { itemLimit: number };
export type DeskArrangement = DeskLayout & LayoutRules;
const layoutFor = (fixedOrder: FixedKind[], itemLimit: number): DeskArrangement => ({
  home: Object.fromEntries(fixedOrder.map((kind) => [kind, kinds[kind].fixed])) as DeskLayout["home"],
  fixedOrder,
  split: { center: null, right: null },
  maximized: null,
  itemLimit,
});
export const defaultLayout = () => layoutFor(["history"], 3);
export const defaultAnalysisLayout = () => layoutFor(["analysis"], 4);
/** The desk with no tab of its own: it goes with its last one. */
export const defaultSettingsLayout = () => layoutFor([], 4);
export const defaultResourceLayout = (face: Exclude<FaceDeskKind, "analysis">) => layoutFor([face], 4);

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
  /** The selected tab used last: the one in view where the desk stands in one column. */
  front?: string;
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
    front: frontOf(layout, tabs)?.id,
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
  const placements = new Map(tabsOf(layout, tabs).map(tab => [tab.id, tab.at]));
  for (const from of slots) {
    const id = step.shown[from];
    const at = id && placements.get(id);
    if (at && (at === from || !tabs.shown[at])) tabs.shown[at] = id;
  }
  if (step.front !== undefined && latest(shownIn(layout, tabs, slots))?.id !== step.front) {
    const lastUsed = Math.max(finiteLastUsed(options.now), maxLastUsed(open)) + 1;
    tabs = { ...tabs, open: tabsOf(layout, tabs).map(tab => tab.id === step.front ? { ...tab, lastUsed } : tab) };
  }
  if (addressed) {
    const { open } = tabs;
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

const fixedEntry = Object.fromEntries(slots.map((at) => [
  at, Object.fromEntries(fixedKinds.map((kind) => [kind, { ref: { kind }, id: kind, at, lastUsed: 0 }])),
])) as Record<Slot, Record<FixedKind, Entry>>;

export function tabsAt(layout: DeskLayout, task: TaskTabs, at: Slot): Entry[] {
  const open = task.open.filter((tab) => tab.at === at && (!isFixedKind(tab.ref.kind) || fixedSlot(layout, tab.ref.kind) === at));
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

export function visibleSlots(layout: DeskLayout, task: TaskTabs): Slot[] {
  const occupied = slots.filter((at) => tabsAt(layout, task, at).length);
  return layout.maximized && occupied.includes(layout.maximized) ? [layout.maximized] : occupied;
}

export function showingTab(layout: DeskLayout, task: TaskTabs, matches: (ref: TabRef) => boolean): Entry | undefined {
  for (const at of visibleSlots(layout, task)) {
    const entry = shownAt(layout, task, at);
    if (entry && matches(entry.ref)) return entry;
  }
  return undefined;
}

const latest = (entries: readonly Entry[]) => entries.reduce<Entry | undefined>((last, tab) =>
  !last || tab.lastUsed > last.lastUsed ? tab : last, undefined);

/** The tab each of these panes shows. */
export const shownIn = (layout: DeskLayout, task: TaskTabs, among: readonly Slot[]) =>
  among.flatMap((at) => shownAt(layout, task, at) ?? []);

const frontOf = (layout: DeskLayout, task: TaskTabs) => latest(shownIn(layout, task, visibleSlots(layout, task)));

/** Where a slot is drawn: one column takes the right column's tabs into its first row. */
export const drawnAt = (at: Slot, oneColumn: boolean): Slot => oneColumn && columnOf(at) === "right" ? "center.top" : at;

export type DrawnDesk = { layout: DeskArrangement; tabs: TaskTabs };

/**
 * The desk as a room for one column draws it: the right column's tabs stand among the first row's in the order of
 * `open`, and the one used last shows. The places the tabs have stay as they are, so a wider window has both columns
 * again.
 */
export function foldDesk(layout: DeskArrangement, task: TaskTabs): DrawnDesk {
  const rows = tabsOf(layout, task);
  if (!rows.some((tab) => columnOf(tab.at) === "right")) return { layout, tabs: task };
  const home = { ...layout.home };
  for (const kind of layout.fixedOrder) home[kind] = drawnAt(home[kind], true);
  const joined = slots.filter((at) => drawnAt(at, true) === "center.top");
  return {
    layout: { ...layout, home, split: { ...layout.split, right: null }, maximized: layout.maximized && drawnAt(layout.maximized, true) },
    tabs: {
      open: rows.map((tab) => columnOf(tab.at) === "right" ? { ...tab, at: drawnAt(tab.at, true) } : tab),
      shown: { "center.top": latest(shownIn(layout, task, joined))?.id, "center.bottom": task.shown["center.bottom"] },
    },
  };
}

/** The last folding of each set of tabs, so reading the desk again gives the same tabs. */
const folded = new WeakMap<TaskTabs, { of: DeskArrangement; desk: DrawnDesk }>();

/** The desk as it is drawn, for the columns the window has room for. */
export function drawnDesk(layout: DeskArrangement, tabs: TaskTabs, oneColumn: boolean): DrawnDesk {
  if (!oneColumn) return { layout, tabs };
  const last = folded.get(tabs);
  if (last?.of === layout) return last.desk;
  const desk = foldDesk(layout, tabs);
  folded.set(tabs, { of: layout, desk });
  return desk;
}

/**
 * `from` is where the press was: the slot whose content it is, or the list at the left; `at` is a slot already settled:
 * the one the person chose, as the add menu of a pane does, or where what they read stands. `newColumn`: a column that had nothing in it may appear.
 */
type DeskDestination = { from?: PressedAt; at?: Slot; oneColumn?: boolean; newColumn?: boolean };

/**
 * Where a tab opens: the one place that decides it, by the way its kind opens (`wayOf`). No column is split.
 * What is picked in the list at the left always takes History's pane, and its tab comes there from any other. `here`
 * takes the pane that was pressed, or History's from outside the panes. `beside` goes to the right of what was pressed,
 * never to its left, into a pane of opened items first; the column appears if it had nothing in it and there is room for
 * it (`newColumn`). With nothing to the right it opens over what was pressed. Where one column is drawn, a pane drawn
 * apart from what was pressed goes first. An open tab comes forward where it is, unless it is behind what was pressed.
 */
export function placeFor(layout: DeskLayout, task: TaskTabs, ref: TabRef, options: DeskDestination): Slot {
  const { from, at, oneColumn = false, newColumn = true } = options;
  if (isFixedKind(ref.kind)) return fixedSlot(layout, ref.kind);
  if (layout.maximized) return layout.maximized;
  if (from === "list") return at ?? mainSlot(layout);
  const id = tabId(ref);
  const existing = task.open.find((tab) => tab.id === id);
  if (existing && (at || existing.at !== from || shownAt(layout, task, existing.at)?.id === id)) return existing.at;
  if (at) return at;
  const source = from ?? mainSlot(layout);
  if (wayOf(ref.kind) === "here") return source;
  const visible = visibleSlots(layout, task);
  const reachable = columns.flatMap((column) => {
    const panes = visible.filter((slot) => columnOf(slot) === column);
    return panes.length || !newColumn ? panes : [topOf(column)];
  });
  const covers = (slot: Slot) => drawnAt(slot, oneColumn) === drawnAt(source, oneColumn);
  // One column has no left: only a pane drawn over the same place counts there.
  const leftOfPressed = (slot: Slot) => !!from && columnOf(from) === "right" && columnOf(slot) === "center" && (!oneColumn || covers(slot));
  const held = new Set(layout.fixedOrder.map((kind) => fixedSlot(layout, kind)));
  const lastItem = (slot: Slot) => maxLastUsed(task.open.filter((tab) => tab.at === slot && !isFixedKind(tab.ref.kind)));
  const [best] = reachable.filter((slot) => slot !== source && !leftOfPressed(slot)).sort((a, b) =>
    Number(covers(a)) - Number(covers(b))
    || Number(held.has(a)) - Number(held.has(b))
    || Number(columnOf(a) === columnOf(source)) - Number(columnOf(b) === columnOf(source))
    || lastItem(b) - lastItem(a));
  return best ?? source;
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
  now: number; maximize?: boolean;
} & DeskDestination): { layout: DeskArrangement; tabs: TaskTabs; at: Slot } {
  const at = placeFor(layout, task, ref, options);
  const id = tabId(ref);
  const existing = task.open.find((tab) => tab.id === id);
  const opener = options.from && options.from !== "list" ? shownAt(layout, task, options.from) : undefined;
  const openedMaximized = options.maximize && opener && opener.id !== id;
  const from = openedMaximized ? opener.id : existing?.from ?? (opener?.id !== id ? opener?.id : undefined);
  const maximizedFrom = openedMaximized ? layout.maximized : existing?.maximizedFrom;
  const entry: Entry = { ...existing, ref, id, at, from, lastUsed: options.now, maximizedFrom };
  // The tab this one covers was in view until now, so it is the one that comes back when this one closes.
  const drawn = drawnDesk(layout, task, options.oneColumn ?? false);
  const covered = shownAt(drawn.layout, drawn.tabs, drawnAt(at, options.oneColumn ?? false))?.id;
  // A fixed tab joins the open ones with its first use, ahead of them: that is where it stands in the row.
  const unused = tabsAt(layout, task, at).filter((tab) => kinds[tab.ref.kind].fixed && !task.open.some((other) => other.id === tab.id));
  const ordered = [...(unused.some((tab) => tab.id === covered || tab.id === id) ? unused : []), ...task.open]
    .map((tab) => tab.id === covered ? { ...tab, lastUsed: options.now - 0.5 } : tab);
  // The pane the tab leaves goes back to what was read in it before.
  const left = existing && existing.at !== at && shownAt(layout, task, existing.at)?.id === id
    ? restoreSelection(layout, task, existing.at, id) : task;
  const tabs: TaskTabs = {
    open: capItems(layout, upsert(ordered, entry), at, id),
    shown: { ...left.shown, [at]: id },
  };
  const nextLayout = options.maximize
    ? (layout.maximized === at ? layout : { ...layout, maximized: at })
    : settleMaximize(layout, tabs, at);
  return { layout: nextLayout, tabs, at };
}

function restoreSelection(layout: DeskLayout, task: TaskTabs, at: Slot, leaving?: string): TaskTabs {
  const choices = tabsAt(layout, task, at).filter((tab) => tab.id !== leaving);
  return { ...task, shown: { ...task.shown, [at]: latest(choices)?.id } };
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
    const wanted = nextTabId(last.ref, last.from);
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

/** Every tab in the one order all the slots take theirs from; a fixed tab that was never moved comes first. */
function tabsOf(layout: DeskLayout, task: TaskTabs): Entry[] {
  const place = new Map(task.open.map((tab, index) => [tab, index]));
  return slots.flatMap((at) => tabsAt(layout, task, at)).sort((a, b) => (place.get(a) ?? -1) - (place.get(b) ?? -1));
}

function insert(entries: Entry[], entry: Entry, before: string | undefined, beside: (at: Slot) => boolean): Entry[] {
  const open = entries.filter((other) => other.id !== entry.id);
  const index = open.findIndex((other) => other.id === before && beside(other.at));
  open.splice(index < 0 ? open.length : index, 0, entry);
  return open;
}

function remapColumn(layout: DeskArrangement, tasks: Record<string, TaskTabs>, column: Column, from: Slot, to: Slot, ratio: number | null, splittingTask?: string): DeskChange {
  const home = { ...layout.home };
  for (const kind of layout.fixedOrder) if (home[kind] === from) home[kind] = to;
  const nextTasks: Record<string, TaskTabs> = {};
  for (const [task, tabs] of Object.entries(tasks)) {
    const source = shownAt(layout, tabs, from);
    const destination = shownAt(layout, tabs, to);
    const moves = (entry: Entry) => entry.at === from && (!splittingTask || splittingTask === task || kinds[entry.ref.kind].fixed);
    const shown = { ...tabs.shown, [from]: source && !moves(source) ? source.id : undefined,
      [to]: destination?.id ?? (source && moves(source) ? source.id : undefined) };
    const entries = tabsOf(layout, tabs);
    // What comes from the other row stands after the tabs already in this one.
    const open = capSlots(layout, [...entries.filter((tab) => !moves(tab)), ...entries.filter(moves).map((tab) => ({ ...tab, at: to }))]);
    nextTasks[task] = { open, shown };
  }
  return { layout: { ...layout, home, split: { ...layout.split, [column]: ratio } }, tasks: nextTasks };
}

/**
 * A single visible pane can split even when a saved layout still remembers two rows. Drawn as one column, the right
 * column's tabs stay in the upper pane, so they are no reason to put a tab above them.
 */
export function planSplit(layout: DeskArrangement, task: TaskTabs, id: string, { column, split }: SplitTarget, oneColumn = false) {
  if (layout.maximized) return;
  const top = topOf(column);
  const bottom = `${column}.bottom` as const;
  const seen = drawnDesk(layout, task, oneColumn);
  const upper = tabsAt(seen.layout, seen.tabs, top);
  const lower = tabsAt(seen.layout, seen.tabs, bottom);
  if (!!upper.length === !!lower.length) return;
  const occupied = upper.length ? top : bottom;
  const others = split === "top" ? tabsAt(layout, task, occupied) : upper.length ? upper : lower;
  if (!others.some((entry) => entry.id !== id)) return;
  if (!tabsOf(layout, task).some((entry) => entry.id === id)) return;
  return {
    occupied,
    at: split === "top" ? top : bottom,
    remainder: split === "top" ? bottom : top,
    ratio: layout.split[column] ?? 0.5,
  };
}

/**
 * A pointer drop and its keyboard equivalent apply the same placement and ordering change. `oneColumn`: the target
 * names a pane as one column draws it (`foldDesk`).
 */
export function moveTab(layout: DeskArrangement, tasks: Record<string, TaskTabs>, task: string, id: string, target: MoveTarget, oneColumn = false): DeskChange {
  if ("at" in target) return moveToSlot(layout, tasks, task, id, target, oneColumn);
  const { column } = target;
  const top = topOf(column);
  const bottom = `${column}.bottom` as const;
  if ("merge" in target) {
    const merged = remapColumn(layout, tasks, column, bottom, top, null);
    return settleChange(merged.layout, merged.tasks, task, top);
  }
  const plan = planSplit(layout, tasks[task] ?? emptyTabs, id, target, oneColumn);
  if (!plan) return { layout, tasks };
  const split = plan.occupied === plan.at
    ? remapColumn(layout, tasks, column, plan.occupied, plan.remainder, plan.ratio, task)
    : { layout: { ...layout, split: { ...layout.split, [column]: plan.ratio } }, tasks };
  return moveToSlot(split.layout, split.tasks, task, id, { at: plan.at }, false);
}

/** Where a tab goes in the other column: the pane that stands there, else its first row. */
export function targetBeside(layout: DeskLayout, task: TaskTabs, tab: Entry): TabBarTarget {
  const other = opposite(columnOf(tab.at));
  return { at: visibleSlots(layout, task).find((at) => columnOf(at) === other) ?? topOf(other) };
}

/** What a tab does to the rows of its column: puts the two together, else takes the lower one. None where it cannot. */
export function targetInRows(layout: DeskArrangement, task: TaskTabs, tab: Entry): MoveTarget | undefined {
  const column = columnOf(tab.at);
  if (visibleSlots(layout, task).filter((at) => columnOf(at) === column).length === 2) return { column, merge: true };
  const lower: SplitTarget = { column, split: "bottom" };
  return planSplit(layout, task, tab.id, lower) && lower;
}

/** Within the pane it is drawn in, a tab changes its order and keeps its slot. */
function moveToSlot(layout: DeskArrangement, tasks: Record<string, TaskTabs>, task: string, id: string, target: TabBarTarget, oneColumn: boolean): DeskChange {
  const tabs = tasks[task] ?? emptyTabs;
  const entry = tabsOf(layout, tabs).find((tab) => tab.id === id);
  if (!entry || target.before === id) return { layout, tasks };
  const inTarget = (at: Slot) => drawnAt(at, oneColumn) === target.at;
  const to = inTarget(entry.at) ? entry.at : target.at;

  const fixed = kinds[entry.ref.kind].fixed;
  const nextLayout = isFixedKind(entry.ref.kind)
    ? { ...layout, home: { ...layout.home, [entry.ref.kind]: to } } : { ...layout };
  const nextTasks = { ...tasks, [task]: tabs };
  for (const [key, current] of Object.entries(nextTasks)) {
    if (!fixed && key !== task) continue;
    const entries = tabsOf(layout, current);
    const moving = entries.find((tab) => tab.id === id);
    if (!moving) continue;
    const remainder = moving.at && moving.at !== to && shownAt(layout, current, moving.at)?.id === id
      ? restoreSelection(layout, current, moving.at, id) : current;
    const open = capItems(layout, insert(entries, { ...moving, at: to }, target.before, inTarget), to, id);
    nextTasks[key] = {
      ...remainder,
      open,
      shown: key === task ? { ...remainder.shown, [to]: id } : remainder.shown,
    };
    if (fixed && key === task) {
      nextLayout.fixedOrder = open.flatMap((tab) =>
        isFixedKind(tab.ref.kind) ? [tab.ref.kind] : []);
    }
  }
  return settleChange(nextLayout, nextTasks, task, to === entry.at ? undefined : to);
}

/** Resetting the layout gathers the opened items here. */
const resetSlot: Slot = "right.top";

export function resetLayout(tasks: Record<string, TaskTabs>, layout = defaultLayout()): DeskChange {
  const reset: Record<string, TaskTabs> = {};
  for (const [task, tabs] of Object.entries(tasks)) {
    const open = capSlots(layout, tabs.open.filter((tab) => !kinds[tab.ref.kind].fixed)
      .map((tab) => ({ ...tab, at: tab.at && resetSlot })));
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
