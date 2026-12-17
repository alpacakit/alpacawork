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
};
export const defaultLayout = (): DeskLayout => ({
  home: Object.fromEntries(kindNames.map((kind) => [kind, kinds[kind].defaultHome])) as DeskLayout["home"],
  fixedOrder: [...fixedKinds],
  split: { center: null, right: null },
});

export type OpenTab = { ref: TabRef; id: string; at: Slot | null; from?: string; lastUsed: number };
export type Entry = OpenTab & { at: Slot };
export type TaskTabs = {
  open: OpenTab[];
  shown: Partial<Record<Slot, string>>;
  previous: Partial<Record<Slot, string>>;
};
export const emptyTabs: TaskTabs = { open: [], shown: {}, previous: {} };
export const MAX_ITEMS = 3;
export const MIN_SLOT_HEIGHT = 140;
export const minWidth = { center: 360, right: 280 } as const;

const fixedEntry = Object.fromEntries(slots.map((at) => [
  at, Object.fromEntries(fixedKinds.map((kind) => [kind, { ref: { kind }, id: kind, at, lastUsed: 0 }])),
])) as Record<Slot, Record<FixedKind, Entry>>;

export function tabsAt(layout: DeskLayout, task: TaskTabs, at: Slot): Entry[] {
  const open = task.open.filter((tab): tab is Entry => tab.at === at && (!kinds[tab.ref.kind].fixed || layout.home[tab.ref.kind] === at));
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

export function visibleSlots(layout: DeskLayout, task: TaskTabs, rightVisible: boolean): Slot[] {
  const occupied = slots.filter((at) => tabsAt(layout, task, at).length);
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

/** The only destination rule for open intents, including items named by the URL. */
export function placeFor(layout: DeskLayout, task: TaskTabs, ref: TabRef, options: {
  from?: Slot; rightVisible: boolean;
}): Slot {
  const { from, rightVisible } = options;
  const home = layout.home[ref.kind];
  if (kinds[ref.kind].fixed) return home;
  const existing = task.open.find((tab) => tab.id === tabId(ref));
  if (existing?.at) return existing.at;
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

function capItems(open: OpenTab[], at: Slot | null, keep?: string): OpenTab[] {
  const items = open.filter((tab) => tab.at === at && !kinds[tab.ref.kind].fixed);
  if (items.length <= MAX_ITEMS) return open;
  const ordered = items.filter((tab) => tab.id !== keep).sort((a, b) => a.lastUsed - b.lastUsed);
  const evicted = new Set(ordered.slice(0, items.length - MAX_ITEMS));
  return open.filter((tab) => !evicted.has(tab));
}

function capSlots(open: OpenTab[]): OpenTab[] {
  return slots.reduce<OpenTab[]>((entries, at) => capItems(entries, at), open);
}

function upsert(open: OpenTab[], entry: OpenTab): OpenTab[] {
  return open.some((tab) => tab.id === entry.id)
    ? open.map((tab) => tab.id === entry.id ? entry : tab)
    : [...open, entry];
}

export function recordUnplaced(task: TaskTabs, ref: TabRef, now: number): TaskTabs {
  const id = tabId(ref);
  const entry = task.open.find((tab) => tab.id === id);
  return { ...task, open: capItems(upsert(task.open, { ...entry, ref, id, at: entry?.at ?? null, lastUsed: now }), null, id) };
}

export function placeUnplaced(layout: DeskLayout, task: TaskTabs, rightVisible: boolean): TaskTabs {
  let tabs = task;
  for (const entry of task.open) {
    if (entry.at !== null) continue;
    const at = placeFor(layout, tabs, entry.ref, { rightVisible });
    tabs = { ...tabs, open: capItems(upsert(tabs.open, { ...entry, at }), at) };
  }
  return tabs;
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
  const ordered = kinds[ref.kind].fixed && !existing
    ? [...tabsAt(layout, task, at).filter((tab) => kinds[tab.ref.kind].fixed && !task.open.some((other) => other.id === tab.id)), ...task.open]
    : task.open;
  return {
    open: capItems(upsert(ordered, entry), at, id),
    shown: { ...task.shown, [at]: id },
    previous: id === shown ? task.previous : { ...task.previous, [at]: shown },
  };
}

function restoreSelection(layout: DeskLayout, task: TaskTabs, at: Slot, leaving?: string): TaskTabs {
  const choices = tabsAt(layout, task, at).filter((tab) => tab.id !== leaving);
  const next = choices.find((tab) => tab.id === task.previous[at]) ?? choices[0];
  const open = !next && leaving ? task.open.filter((tab) => tab.id !== leaving || kinds[tab.ref.kind].fixed) : task.open;
  return { open, shown: { ...task.shown, [at]: next?.id }, previous: { ...task.previous, [at]: undefined } };
}

function changeTask(layout: DeskLayout, tasks: DeskChange["tasks"], task: string, tabs: TaskTabs): DeskChange {
  const next = { ...tasks, [task]: tabs };
  return { layout: trimSplits(layout, next), tasks: next };
}

export function restoreSlot(layout: DeskLayout, tasks: DeskChange["tasks"], task: string, at: Slot, leaving?: string): DeskChange {
  return changeTask(layout, tasks, task, restoreSelection(layout, tasks[task] ?? emptyTabs, at, leaving));
}

export function closeTab(layout: DeskLayout, tasks: DeskChange["tasks"], task: string, id: string): DeskChange {
  const tabs = tasks[task] ?? emptyTabs;
  const tab = tabs.open.find((entry) => entry.id === id);
  if (!tab || kinds[tab.ref.kind].fixed) return { layout, tasks };
  const next = tab.at && shownAt(layout, tabs, tab.at)?.id === id ? restoreSelection(layout, tabs, tab.at, id) : tabs;
  return changeTask(layout, tasks, task, { ...next, open: tabs.open.filter((entry) => entry !== tab) });
}

/** Carry task-wide faces across; return from an item to its origin if that origin is still in the slot. */
export function switchTask(layout: DeskLayout, before: TaskTabs, next: TaskTabs): TaskTabs {
  const shown = { ...next.shown };
  let open = next.open;
  const carried: TaskTabs["shown"] = {};
  const relocated: TaskTabs["shown"] = {};
  for (const at of slots) {
    const last = shownAt(layout, before, at);
    if (!last) continue;
    const available = tabsAt(layout, next, at);
    shown[at] = available.find((tab) => tab.id === last.from)?.id
      ?? available.find((tab) => kinds[tab.ref.kind].scope === "task")?.id
      ?? shown[at];
    if (kinds[last.ref.kind].scope !== "task") continue;
    const fixed = kinds[last.ref.kind].fixed;
    const existing = open.find((tab) => tab.id === last.id);
    const destination = fixed ? layout.home[last.ref.kind] : existing?.at ?? at;
    if (!fixed && !existing?.at) {
      const ref = existing?.ref ?? (last.ref.kind === "files" ? { kind: "files" } as const : last.ref);
      open = capItems(upsert(open, { ...last, ref, at: destination, from: undefined }), destination, last.id);
    }
    (destination === at ? carried : relocated)[destination] = last.id;
  }
  Object.assign(shown, carried, relocated);
  return { ...next, open, shown };
}

export function trimSplits(layout: DeskLayout, tasks: Record<string, TaskTabs>): DeskLayout {
  const used = new Set<Slot>([
    ...Object.values(layout.home),
    ...Object.values(tasks).flatMap((task) => task.open.flatMap((tab) => tab.at ? [tab.at] : [])),
  ]);
  const split = { ...layout.split };
  for (const column of columns) if (!used.has(`${column}.bottom`)) split[column] = null;
  return columns.every((column) => split[column] === layout.split[column]) ? layout : { ...layout, split };
}

type TabBarTarget = { at: Slot; before?: string };
export type MoveTarget = TabBarTarget | { column: Column; split: "top" | "bottom" } | { column: Column; merge: true };
type DeskChange = { layout: DeskLayout; tasks: Record<string, TaskTabs> };

function rowsOf(layout: DeskLayout, task: TaskTabs): OpenTab[] {
  return [...slots.flatMap((at) => tabsAt(layout, task, at)), ...task.open.filter((tab) => tab.at === null)];
}

function insert(entries: OpenTab[], entry: OpenTab, target: TabBarTarget): OpenTab[] {
  const open = entries.filter((other) => other.id !== entry.id);
  const at = open.findIndex((other) => other.at === target.at && other.id === target.before);
  open.splice(at < 0 ? open.length : at, 0, { ...entry, at: target.at });
  return open;
}

function remapColumn(layout: DeskLayout, tasks: Record<string, TaskTabs>, column: Column, from: Slot, to: Slot, ratio: number | null): DeskChange {
  const home = { ...layout.home };
  for (const kind of kindNames) if (home[kind] === from) home[kind] = to;
  const nextTasks: Record<string, TaskTabs> = {};
  for (const [task, tabs] of Object.entries(tasks)) {
    const source = shownAt(layout, tabs, from);
    const destination = shownAt(layout, tabs, to);
    const shown = { ...tabs.shown, [from]: undefined, [to]: destination?.id ?? source?.id };
    const previous = { ...tabs.previous, [from]: undefined, [to]: tabs.previous[to] ?? tabs.previous[from] };
    const moved = rowsOf(layout, tabs).map((tab) => tab.at === from ? { ...tab, at: to } : tab);
    const open = capSlots(moved);
    nextTasks[task] = { open, shown, previous };
  }
  return { layout: { ...layout, home, split: { ...layout.split, [column]: ratio } }, tasks: nextTasks };
}

export function canSplit(layout: DeskLayout, task: TaskTabs, id: string, column: Column) {
  const visible = visibleSlots(layout, task, true).filter((slot) => columnOf(slot) === column);
  if (visible.length !== 1) return false;
  return tabsAt(layout, task, visible[0]!).some((tab) => tab.id !== id);
}

/** A pointer drop and its keyboard equivalent apply the same placement and ordering change. */
export function moveTab(layout: DeskLayout, tasks: Record<string, TaskTabs>, task: string, id: string, target: MoveTarget): DeskChange {
  if ("at" in target) return moveToSlot(layout, tasks, task, id, target);
  const { column } = target;
  const top = topOf(column);
  const bottom = `${column}.bottom` as const;
  if ("merge" in target) return remapColumn(layout, tasks, column, bottom, top, null);
  const dest = target.split === "top" ? top : bottom;
  if (layout.split[column] !== null) return moveToSlot(layout, tasks, task, id, { at: dest });
  if (!canSplit(layout, tasks[task] ?? emptyTabs, id, column)) return { layout, tasks };
  const other = dest === top ? bottom : top;
  const split = remapColumn(layout, tasks, column, dest, other, 0.5);
  return moveToSlot(split.layout, split.tasks, task, id, { at: dest });
}

function moveToSlot(layout: DeskLayout, tasks: Record<string, TaskTabs>, task: string, id: string, target: TabBarTarget): DeskChange {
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
    const open = capItems(insert(entries, moving, target), target.at, id);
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
    const open = capSlots(tabs.open.filter((tab) => !kinds[tab.ref.kind].fixed)
      .map((tab) => ({ ...tab, at: tab.at && layout.home[tab.ref.kind] })));
    const shown: TaskTabs["shown"] = {};
    for (const id of Object.values(tabs.shown)) {
      const entry = open.find((tab) => tab.id === id);
      const at = entry?.at;
      if (entry && at && (!shown[at] || entry.lastUsed > (open.find((tab) => tab.id === shown[at])?.lastUsed ?? 0))) {
        shown[at] = id;
      }
    }
    reset[task] = { open, shown, previous: {} };
  }
  return { layout, tasks: reset };
}
