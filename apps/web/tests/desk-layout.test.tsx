import { expect, test } from "vitest";
import { defaultLayout, emptyTabs, moveTab, openTab, placeFor, shownAt, switchTask, tabsAt, trimSplits, visibleSlots } from "@/features/inbox/desk-layout";

const deliverable = { kind: "deliverable", deliverableId: "D1" } as const;
const file = { kind: "file", path: "notes.md" } as const;

test("openings use the other visible slot and an already open item keeps its own slot", () => {
  const layout = defaultLayout();
  expect(placeFor(layout, emptyTabs, deliverable, { from: "center.top", rightVisible: true })).toBe("right.top");
  expect(placeFor(layout, emptyTabs, deliverable, { from: "right.top", rightVisible: true })).toBe("center.top");
  expect(placeFor(layout, emptyTabs, deliverable, { from: "center.top", rightVisible: false })).toBe("center.top");

  const tabs = openTab(layout, emptyTabs, deliverable, { from: "right.top", rightVisible: true, now: 1 });
  expect(placeFor(layout, tabs, { ...deliverable, version: 2 }, { from: "center.top", rightVisible: true })).toBe("center.top");

  const grouped = { ...layout, home: { ...layout.home, overview: "center.top" as const } };
  expect(placeFor(grouped, emptyTabs, deliverable, { from: "center.top", rightVisible: true })).toBe("right.top");

  const split = { ...layout, split: { center: null, right: 0.5 }, home: { ...layout.home, overview: "right.bottom" as const } };
  const two = openTab(split, emptyTabs, file, { rightVisible: true, now: 1 });
  expect(placeFor(split, two, deliverable, { from: "right.bottom", rightVisible: true })).toBe("right.top");
});

test("switching tasks returns an item slot to its face when its source is in another slot", () => {
  const layout = defaultLayout();
  const before = openTab(layout, emptyTabs, deliverable, { from: "center.top", rightVisible: true, now: 1 });
  const previousVisit = openTab(layout, emptyTabs, file, { from: "center.top", rightVisible: true, now: 2 });
  expect(shownAt(layout, switchTask(layout, before, previousVisit), "right.top")?.id).toBe("overview");
  expect(shownAt(layout, switchTask(layout, before, previousVisit), "center.top")?.id).toBe("history");
});

test("an unused split disappears while a saved home keeps a split available", () => {
  const layout = { ...defaultLayout(), split: { center: null, right: 0.5 } };
  expect(trimSplits(layout, {}).split.right).toBeNull();
  const withHome = { ...layout, home: { ...layout.home, file: "right.bottom" as const } };
  expect(trimSplits(withHome, {}).split.right).toBe(0.5);
  expect(placeFor(withHome, emptyTabs, file, { rightVisible: true })).toBe("right.bottom");
});

test("moving a fourth item into a slot keeps the moved item and removes the least recently used item", () => {
  const layout = defaultLayout();
  let tabs = emptyTabs;
  for (const id of [1, 2, 3]) {
    tabs = openTab(layout, tabs, { ...deliverable, deliverableId: `D${id}` }, { from: "center.top", rightVisible: true, now: id });
  }
  tabs = openTab(layout, tabs, file, { from: "right.top", rightVisible: true, now: 4 });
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
