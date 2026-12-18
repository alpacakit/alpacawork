import { afterEach, expect, test } from "vitest";
import { closeTab, defaultLayout, emptyTabs, moveTab, openTab, placeFor, planSplit, resetLayout, restoreMaximize, settleMaximize, showingTab, shownAt, switchTask, tabsAt, toggleMaximize, trimSplits, visibleSlots } from "@/features/inbox/desk-layout";
import { useDeskTabs } from "@/features/inbox/desk-tabs";
import { openReaderFile } from "@/features/inbox/state";
import { useViewStore } from "@/state/view-store";

const deliverable = { kind: "deliverable", deliverableId: "D1" } as const;
const file = { kind: "file", path: "notes.md" } as const;

afterEach(() => {
  useDeskTabs.setState(useDeskTabs.getInitialState());
  useViewStore.setState(useViewStore.getInitialState());
});

test("a file link brings its tab forward even while the address still names that file", () => {
  const layout = defaultLayout();
  const opened = openTab(layout, emptyTabs, file, { from: "center.top", rightVisible: true, now: 1 }).tabs;
  const overview = openTab(layout, opened, { kind: "overview" }, { rightVisible: true, now: 2 }).tabs;
  useDeskTabs.setState({ tasks: { T1: overview }, rightVisible: true });
  const address = "T1/notes.md";
  useViewStore.setState((state) => ({ selected: "T1", view: address, reader: { ...state.reader, open: true, pane: "task" } }));

  openReaderFile("T1", file.path);

  expect(shownAt(layout, useDeskTabs.getState().tasks.T1!, "right.top")?.id).toBe("file:notes.md");
  expect(useViewStore.getState().view).toBe(address);
});

test("History stays visible while an item is opened and its row stops showing when Overview covers it", () => {
  const layout = defaultLayout();
  const opened = openTab(layout, emptyTabs, deliverable, { from: "center.top", rightVisible: true, now: 1 }).tabs;
  const history = (tabs: typeof opened) => showingTab(layout, tabs, true, (ref) => ref.kind === "history");
  const item = (tabs: typeof opened) => showingTab(layout, tabs, true, (ref) => ref.kind === "deliverable");
  expect(history(opened)?.at).toBe("center.top");
  expect(item(opened)?.at).toBe("right.top");

  const overview = openTab(layout, opened, { kind: "overview" }, { rightVisible: true, now: 2 }).tabs;
  expect(history(overview)?.at).toBe("center.top");
  expect(item(overview)).toBeUndefined();
});

test("openings use the other visible slot and an already open item keeps its own slot", () => {
  const layout = defaultLayout();
  expect(placeFor(layout, emptyTabs, deliverable, { from: "center.top", rightVisible: true })).toBe("right.top");
  expect(placeFor(layout, emptyTabs, deliverable, { from: "right.top", rightVisible: true })).toBe("center.top");
  expect(placeFor(layout, emptyTabs, deliverable, { from: "center.top", rightVisible: false })).toBe("center.top");

  const tabs = openTab(layout, emptyTabs, deliverable, { from: "right.top", rightVisible: true, now: 1 }).tabs;
  expect(placeFor(layout, tabs, { ...deliverable, version: 2 }, { from: "center.top", rightVisible: true })).toBe("center.top");

  const grouped = { ...layout, home: { ...layout.home, overview: "center.top" as const } };
  expect(placeFor(grouped, emptyTabs, deliverable, { from: "center.top", rightVisible: true })).toBe("right.top");

  const split = { ...layout, split: { center: null, right: 0.5 }, home: { ...layout.home, overview: "right.bottom" as const } };
  const two = openTab(split, emptyTabs, file, { rightVisible: true, now: 1 }).tabs;
  expect(placeFor(split, two, deliverable, { from: "right.bottom", rightVisible: true })).toBe("right.top");
});

test("switching tasks returns an item slot to its face when its source is in another slot", () => {
  const layout = defaultLayout();
  const before = openTab(layout, emptyTabs, deliverable, { from: "center.top", rightVisible: true, now: 1 }).tabs;
  const previousVisit = openTab(layout, emptyTabs, file, { from: "center.top", rightVisible: true, now: 2 }).tabs;
  expect(shownAt(layout, switchTask(layout, before, previousVisit), "right.top")?.id).toBe("overview");
  expect(shownAt(layout, switchTask(layout, before, previousVisit), "center.top")?.id).toBe("history");
  const files = { kind: "files" } as const;
  const filesOnRight = openTab(layout, emptyTabs, files, { from: "center.top", rightVisible: true, now: 3 }).tabs;
  const filesOnCenter = openTab(layout, emptyTabs, files, { from: "right.top", rightVisible: true, now: 4 }).tabs;
  const switched = switchTask(layout, filesOnRight, filesOnCenter);
  expect(shownAt(layout, switched, "center.top")?.id).toBe("files");
  expect(shownAt(layout, switched, "right.top")?.id).toBe("overview");
});

test("an unused split disappears while a saved home keeps a split available", () => {
  const layout = { ...defaultLayout(), split: { center: null, right: 0.5 } };
  expect(trimSplits(layout, {}).split.right).toBeNull();
  const withHome = { ...layout, home: { ...layout.home, file: "right.bottom" as const } };
  expect(trimSplits(withHome, {}).split.right).toBe(0.5);
  expect(placeFor(withHome, emptyTabs, file, { rightVisible: true })).toBe("right.bottom");
  expect(placeFor(withHome, emptyTabs, file, { from: "center.top", rightVisible: true })).toBe("right.bottom");
});

test("moving a fourth item into a slot keeps the moved item and removes the least recently used item", () => {
  const layout = defaultLayout();
  let tabs = emptyTabs;
  for (const id of [1, 2, 3]) {
    tabs = openTab(layout, tabs, { ...deliverable, deliverableId: `D${id}` }, { from: "center.top", rightVisible: true, now: id }).tabs;
  }
  tabs = openTab(layout, tabs, file, { from: "right.top", rightVisible: true, now: 4 }).tabs;
  const moved = moveTab(layout, { T1: tabs }, "T1", "file:notes.md", { at: "right.top" });
  expect(tabsAt(moved.layout, moved.tasks.T1!, "right.top").map((entry) => entry.id))
    .toEqual(["overview", "deliverable:D2", "deliverable:D3", "file:notes.md"]);
});

test("the only occupied column stays visible when there is no room for a second one", () => {
  const layout = defaultLayout();
  layout.home.history = "right.top";
  expect(visibleSlots(layout, emptyTabs, false)).toEqual(["right.top"]);
  expect(placeFor(layout, emptyTabs, file, { from: "right.top", rightVisible: false })).toBe("right.top");
});

test("the lower split target creates a pane when the bottom slot fills the column", () => {
  const layout = defaultLayout();
  layout.home.history = layout.home.overview = "center.bottom";
  layout.split.center = 0.6;
  const tabs = openTab(layout, emptyTabs, { kind: "overview" }, { rightVisible: false, now: 1 }).tabs;
  const target = { column: "center", split: "bottom" } as const;
  expect(visibleSlots(layout, tabs, false)).toEqual(["center.bottom"]);
  expect(planSplit(layout, tabs, "overview", target)).toMatchObject({ at: "center.bottom", ratio: 0.6 });

  const moved = moveTab(layout, { T1: tabs }, "T1", "overview", target);
  expect(shownAt(moved.layout, moved.tasks.T1!, "center.top")?.id).toBe("history");
  expect(shownAt(moved.layout, moved.tasks.T1!, "center.bottom")?.id).toBe("overview");
  expect(planSplit(moved.layout, moved.tasks.T1!, "overview", target)).toBeUndefined();
});

test("reset and merge cap each slot, and joining a pane leaves another task's tabs in place", () => {
  const layout = defaultLayout();
  let tabs = emptyTabs;
  for (const n of [1, 2, 3, 4, 5]) {
    tabs = openTab(layout, tabs, { ...deliverable, deliverableId: `D${n}` }, {
      from: n <= 2 ? "right.top" : "center.top", rightVisible: true, now: n,
    }).tabs;
  }
  const divided = moveTab(layout, { T1: tabs, T2: tabs }, "T1", "deliverable:D5", { column: "right", split: "bottom" });
  const splitDrop = moveTab(divided.layout, divided.tasks, "T2", "deliverable:D4", { at: "right.top" });
  expect(splitDrop.tasks.T1).toBe(divided.tasks.T1);
  expect(tabsAt(splitDrop.layout, splitDrop.tasks.T2!, "right.top").map(({ id }) => id)).toContain("deliverable:D4");

  const first = moveTab(splitDrop.layout, splitDrop.tasks, "T1", "deliverable:D1", { at: "right.bottom" });
  const both = moveTab(first.layout, first.tasks, "T1", "deliverable:D2", { at: "right.bottom" });
  const itemIds = (entries: ReturnType<typeof tabsAt>) => entries.filter(({ ref }) => ref.kind === "deliverable").map(({ id }) => id).sort();
  expect(itemIds(tabsAt(both.layout, both.tasks.T1!, "right.top"))).toHaveLength(2);
  expect(itemIds(tabsAt(both.layout, both.tasks.T1!, "right.bottom"))).toHaveLength(3);
  const merged = moveTab(both.layout, both.tasks, "T1", "deliverable:D5", { column: "right", merge: true });
  for (const task of [merged.tasks.T1!, merged.tasks.T2!]) {
    expect(itemIds(tabsAt(merged.layout, task, "right.top"))).toEqual(["deliverable:D3", "deliverable:D4", "deliverable:D5"]);
  }
  const reset = resetLayout(splitDrop.tasks);
  for (const task of [reset.tasks.T1!, reset.tasks.T2!]) {
    expect(tabsAt(reset.layout, task, "right.top").filter(({ ref }) => ref.kind === "deliverable").map(({ id }) => id).sort())
      .toEqual(["deliverable:D3", "deliverable:D4", "deliverable:D5"]);
  }
});

test("clicking a fixed tab keeps its position in front of an open item", () => {
  const layout = defaultLayout();
  for (const [kind, from, at] of [
    ["history", "right.top", "center.top"],
    ["overview", "center.top", "right.top"],
  ] as const) {
    const tabs = openTab(layout, emptyTabs, deliverable, { from, rightVisible: true, now: 1 }).tabs;
    const picked = openTab(layout, tabs, { kind }, { from: at, rightVisible: true, now: 2 }).tabs;
    expect(tabsAt(layout, picked, at).map(({ id }) => id)).toEqual([kind, "deliverable:D1"]);
    expect(shownAt(layout, picked, at)?.id).toBe(kind);
  }
});

test("maximizing a slot shows only that slot and ends only when the slot empties or another slot is placed", () => {
  const base = defaultLayout();
  const opened = openTab(base, emptyTabs, deliverable, { from: "center.top", rightVisible: true, now: 1 }).tabs;
  const maxCenter = toggleMaximize(base, "center.top");
  expect(visibleSlots(maxCenter, opened, true)).toEqual(["center.top"]);
  expect(placeFor(maxCenter, opened, file, { from: "center.top", rightVisible: true })).toBe("center.top");
  expect(placeFor(maxCenter, opened, deliverable, { from: "center.top", rightVisible: true })).toBe("center.top");
  expect(planSplit(maxCenter, openTab(maxCenter, opened, file, { from: "center.top", rightVisible: true, now: 2 }).tabs, "file:notes.md", { column: "center", split: "bottom" })).toBeUndefined();
  expect(settleMaximize(maxCenter, opened, "right.top").maximized).toBeNull();
  expect(toggleMaximize(maxCenter, "center.top").maximized).toBeNull();

  const split = moveTab(base, { T1: opened }, "T1", "deliverable:D1", { column: "right", split: "bottom" });
  const maxSplit = toggleMaximize(split.layout, "right.bottom");
  expect(visibleSlots(maxSplit, split.tasks.T1!, true)).toEqual(["right.bottom"]);
  // Reload starts with empty open tabs; split trimming keeps maximize until the task's tab loads, then settles it.
  const preLoad = trimSplits(maxSplit, {});
  expect(preLoad.maximized).toBe("right.bottom");
  const reloaded = openTab(preLoad, emptyTabs, deliverable, { rightVisible: true, now: 3 });
  expect(reloaded.layout.maximized).toBe("right.bottom");
  expect(settleMaximize(preLoad, emptyTabs).maximized).toBeNull();

  const closed = closeTab(maxSplit, split.tasks, "T1", "deliverable:D1");
  expect(closed.layout.maximized).toBeNull();
  expect(visibleSlots(closed.layout, closed.tasks.T1!, true)).toEqual(["center.top", "right.top"]);

  const movedAway = moveTab(maxSplit, split.tasks, "T1", "deliverable:D1", { at: "center.top" });
  expect(movedAway.layout.maximized).toBeNull();

  const merged = moveTab(maxSplit, split.tasks, "T1", "deliverable:D1", { column: "right", merge: true });
  expect(merged.layout.maximized).toBeNull();
});

test("opening a tab with maximize places it in the destination slot and maximizes that slot, and restoring keeps the tab", () => {
  const base = defaultLayout();
  const opened = openTab(base, emptyTabs, deliverable, { from: "center.top", rightVisible: true, now: 1, maximize: true });
  expect(opened.at).toBe("right.top");
  expect(opened.layout.maximized).toBe("right.top");
  expect(visibleSlots(opened.layout, opened.tabs, true)).toEqual(["right.top"]);
  expect(shownAt(opened.layout, opened.tabs, "right.top")?.id).toBe("deliverable:D1");

  const restored = restoreMaximize(opened.layout);
  expect(restored.maximized).toBeNull();
  expect(visibleSlots(restored, opened.tabs, true)).toEqual(["center.top", "right.top"]);
  expect(shownAt(restored, opened.tabs, "right.top")?.id).toBe("deliverable:D1");
});
