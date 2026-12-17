import { fixedKinds, kindNames, kinds, tabId, type Column, type Kind, type Slot, type TabRef } from "./tab-kinds";

export const columns = ["center", "right"] as const;
export const slots = ["center.top", "center.bottom", "right.top", "right.bottom"] as const;
export const topOf = (column: Column): Slot => `${column}.top`;
export const columnOf = (slot: Slot): Column => slot.startsWith("center.") ? "center" : "right";
export const opposite = (column: Column): Column => column === "center" ? "right" : "center";
export const fixedSlot = (layout: DeskLayout, kind: FixedKind): Slot => layout.home[kind];

type FixedKind = typeof fixedKinds[number];
export type DeskLayout = {
  home: Record<Kind, Slot>;
  fixedOrder: FixedKind[];
  split: Record<Column, number | null>;
  width: Record<"left" | "right", number | null>;
  rightFolded: boolean;
};
export const defaultLayout = (): DeskLayout => ({
  home: Object.fromEntries(kindNames.map((kind) => [kind, kinds[kind].defaultHome])) as DeskLayout["home"],
  fixedOrder: [...fixedKinds],
  split: { center: null, right: null },
  width: { left: null, right: null },
  rightFolded: false,
});

export type Entry = { ref: TabRef; id: string; at: Slot; from?: string; lastUsed: number };
export type TaskTabs = {
  open: Entry[];
  shown: Partial<Record<Slot, string>>;
  previous: Partial<Record<Slot, string>>;
};
export const emptyTabs: TaskTabs = { open: [], shown: {}, previous: {} };
export const MAX_ITEMS = 3;
export const MIN_SLOT_HEIGHT = 140;
export const minWidth = { center: 360, right: 280 } as const;

export function tabsAt(layout: DeskLayout, task: TaskTabs, at: Slot): Entry[] {
  const open = task.open.filter((tab) => tab.at === at);
  for (const kind of [...layout.fixedOrder].reverse()) {
    if (fixedSlot(layout, kind) !== at) continue;
    const existing = open.find((tab) => tab.id === kind);
    if (!existing) open.unshift({ ref: { kind }, id: kind, at, lastUsed: 0 });
  }
  return open;
}

export function shownAt(layout: DeskLayout, task: TaskTabs, at: Slot): Entry | undefined {
  const entries = tabsAt(layout, task, at);
  return entries.find((tab) => tab.id === task.shown[at]) ?? entries[0];
}

export function visibleSlots(layout: DeskLayout, task: TaskTabs, rightVisible: boolean): Slot[] {
  return slots.filter((at) => (rightVisible || columnOf(at) === "center") && tabsAt(layout, task, at).length);
}

/** The only destination rule for open intents, including items named by the URL. */
export function placeFor(layout: DeskLayout, task: TaskTabs, ref: TabRef, options: {
  from?: Slot; rightVisible: boolean;
}): Slot {
  const { from, rightVisible } = options;
  const home = layout.home[ref.kind];
  if (kinds[ref.kind].fixed) return home;
  const existing = task.open.find((tab) => tab.id === tabId(ref));
  if (existing) return existing.at;
  const visible = visibleSlots(layout, task, rightVisible);
  if (!from) {
    if (!rightVisible && columnOf(home) === "right") return visible[0] ?? "center.top";
    if (home.endsWith(".bottom") && layout.split[columnOf(home)] === null) return kinds[ref.kind].defaultHome;
    return home;
  }
  const alternatives = visible.filter((at) => at !== from);
  if (alternatives.includes(home)) return home;
  if (alternatives.length) return alternatives.reduce((latest, at) =>
    (shownAt(layout, task, at)?.lastUsed ?? 0) > (shownAt(layout, task, latest)?.lastUsed ?? 0) ? at : latest,
  );
  return rightVisible ? topOf(opposite(columnOf(from))) : from;
}

export function capItems(open: Entry[], at: Slot, keep: string): Entry[] {
  const items = open.filter((tab) => tab.at === at && !kinds[tab.ref.kind].fixed);
  if (items.length <= MAX_ITEMS) return open;
  const ordered = items.filter((tab) => tab.id !== keep).sort((a, b) => a.lastUsed - b.lastUsed);
  const evicted = new Set(ordered.slice(0, items.length - MAX_ITEMS));
  return open.filter((tab) => !evicted.has(tab));
}

export function openTab(layout: DeskLayout, task: TaskTabs, ref: TabRef, options: {
  from?: Slot; rightVisible: boolean; now: number;
}): TaskTabs {
  const at = placeFor(layout, task, ref, options);
  const id = tabId(ref);
  const existing = task.open.find((tab) => tab.id === id);
  const from = existing?.from ?? (options.from ? shownAt(layout, task, options.from)?.id : undefined);
  const entry: Entry = { ref, id, at, from, lastUsed: options.now };
  const shown = shownAt(layout, task, at)?.id;
  return {
    open: existing ? task.open.map((tab) => tab === existing ? entry : tab) : capItems([...task.open, entry], at, id),
    shown: { ...task.shown, [at]: id },
    previous: id === shown ? task.previous : { ...task.previous, [at]: shown },
  };
}

export function restoreSlot(layout: DeskLayout, task: TaskTabs, at: Slot, leaving?: string): TaskTabs {
  const choices = tabsAt(layout, task, at).filter((tab) => tab.id !== leaving);
  const next = choices.find((tab) => tab.id === task.previous[at]) ?? choices[0];
  return { ...task, shown: { ...task.shown, [at]: next?.id }, previous: { ...task.previous, [at]: undefined } };
}

export function closeTab(layout: DeskLayout, task: TaskTabs, id: string): TaskTabs {
  const tab = task.open.find((entry) => entry.id === id);
  if (!tab || kinds[tab.ref.kind].fixed) return task;
  const next = shownAt(layout, task, tab.at)?.id === id ? restoreSlot(layout, task, tab.at, id) : task;
  return { ...next, open: task.open.filter((entry) => entry !== tab) };
}

/** Carry task-wide faces across; return from an item to its origin if that origin is still in the slot. */
export function switchTask(layout: DeskLayout, before: TaskTabs, next: TaskTabs): TaskTabs {
  const shown = { ...next.shown };
  for (const at of slots) {
    const last = shownAt(layout, before, at);
    if (!last) continue;
    const available = tabsAt(layout, next, at);
    const wanted = kinds[last.ref.kind].scope === "task" ? last.id : last.from;
    shown[at] = available.find((tab) => tab.id === wanted)?.id
      ?? available.find((tab) => kinds[tab.ref.kind].scope === "task")?.id
      ?? shown[at];
  }
  return { ...next, shown };
}

export function trimSplits(layout: DeskLayout, tasks: Record<string, TaskTabs>): DeskLayout {
  const used = new Set<Slot>([
    ...Object.values(layout.home),
    ...Object.values(tasks).flatMap((task) => task.open.map((tab) => tab.at)),
  ]);
  const split = { ...layout.split };
  for (const column of columns) if (!used.has(`${column}.bottom`)) split[column] = null;
  return columns.every((column) => split[column] === layout.split[column]) ? layout : { ...layout, split };
}

export type MoveTarget = { at: Slot; before?: string };
type DeskChange = { layout: DeskLayout; tasks: Record<string, TaskTabs> };

function rowsOf(layout: DeskLayout, task: TaskTabs): Entry[] {
  return slots.flatMap((at) => tabsAt(layout, task, at));
}

function insert(entries: Entry[], entry: Entry, target: MoveTarget): Entry[] {
  const open = entries.filter((other) => other.id !== entry.id);
  const at = open.findIndex((other) => other.at === target.at && other.id === target.before);
  open.splice(at < 0 ? open.length : at, 0, { ...entry, at: target.at });
  return open;
}

/** A pointer drop and its keyboard equivalent apply the same placement and ordering change. */
export function moveTab(layout: DeskLayout, tasks: Record<string, TaskTabs>, task: string, id: string, target: MoveTarget): DeskChange {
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
    const remainder = moving.at !== target.at && shownAt(layout, current, moving.at)?.id === id
      ? restoreSlot(layout, current, moving.at, id) : current;
    const open = insert(entries, moving, target);
    nextTasks[key] = {
      ...remainder,
      open,
      shown: key === task ? { ...remainder.shown, [target.at]: id } : remainder.shown,
    };
    if (fixed && key === task) {
      nextLayout.fixedOrder = open.flatMap((tab) =>
        tab.ref.kind === "history" || tab.ref.kind === "overview" ? [tab.ref.kind] : []);
    }
  }
  return { layout: trimSplits(nextLayout, nextTasks), tasks: nextTasks };
}

export function resetLayout(tasks: Record<string, TaskTabs>): DeskChange {
  const layout = defaultLayout();
  const reset: Record<string, TaskTabs> = {};
  for (const [task, tabs] of Object.entries(tasks)) {
    const open = tabs.open.filter((tab) => !kinds[tab.ref.kind].fixed)
      .map((tab) => ({ ...tab, at: layout.home[tab.ref.kind] }));
    const shown: TaskTabs["shown"] = {};
    for (const id of Object.values(tabs.shown)) {
      const entry = open.find((tab) => tab.id === id);
      if (entry && (!shown[entry.at] || entry.lastUsed > (open.find((tab) => tab.id === shown[entry.at])?.lastUsed ?? 0))) {
        shown[entry.at] = id;
      }
    }
    reset[task] = { open, shown, previous: {} };
  }
  return { layout, tasks: reset };
}
