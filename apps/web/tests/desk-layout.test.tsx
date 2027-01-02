import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { closeTab, defaultAnalysisLayout, defaultLayout, deskFromStep, deskStepOf, drawnDesk, emptyTabs, moveTab, openTab, placeFor, planSplit, resetLayout, restoreMaximize, settleMaximize, showingTab, shownAt, switchTask, tabsAt, toggleMaximize, trimSplits, visibleSlots } from "@/features/inbox/desk-layout";
import { analysisDeskLayout, deskLayout } from "@/features/inbox/desk-preferences";
import { activateDeskTab, closeDeskTab, closeDeskTabsBeside, deskModel, moveDeskTab, openDeskTab, resetDeskLayout, showDesk, toggleDeskMaximize, useDeskPlacement, useDeskTabReading, useDeskTabs, useDeskTabTakesKeys } from "@/features/inbox/desk-tabs";
import { ANALYSIS_DESK } from "@/features/inbox/analysis-desk-address";
import { tabsToTuck, useDesk, useDeskShape, useDeskTabFit } from "@/features/inbox/DeskWorkspace";
import { AnalysisDesk } from "@/features/inbox/AnalysisDesk";
import { TooltipProvider } from "@/features/inbox/ui/tooltip";
import { startI18n } from "@alpacawork/i18n";
import { useTabPresentation } from "@/features/inbox/TaskTabs";
import { TuckedTabs } from "@/features/inbox/TuckedTabs";
import { analysisHome, normalizeDrill } from "@/features/analysis/place";
import { openDeliverableFromCheck, openInboxCheck, openInboxDeliverable, openInboxDeliverableDiff, openInboxOverview, openInboxTurns, openReaderFile } from "@/features/inbox/state";
import { openListedTask } from "@/features/tree/listed-tasks";
import { openScreenLink, useUrlBootstrap } from "@/state/bootstrap";
import { screenNavigation, useViewStore } from "@/state/view-store";
import { automation, listOf, seedAutomations } from "./automation-fixture";
import { dto, narrowScreen, screenData, TestWorkspace, tree } from "./fixtures";
import { fakeNavigation, sessionHistory } from "./navigation-fake";

const deliverable = { kind: "deliverable", deliverableId: "D1" } as const;
const file = { kind: "file", path: "notes.md" } as const;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
  deskLayout.set(defaultLayout());
  analysisDeskLayout.set(defaultAnalysisLayout());
  const { store } = deskModel(ANALYSIS_DESK);
  store.setState(store.getInitialState());
  useDeskTabs.setState(useDeskTabs.getInitialState());
  useViewStore.setState(useViewStore.getInitialState());
});

test("a file link brings its tab forward even while the address still names that file", () => {
  const address = "T1/notes.md";
  const url = new URL("/?task=T1", location.origin);
  url.searchParams.set("view", address);
  history.replaceState(null, "", url);
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement("T1", false);
    return null;
  }
  render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  const layout = defaultLayout();
  const opened = openTab(layout, emptyTabs, file, { from: "center.top", now: 1 }).tabs;
  const covered = openTab(layout, opened, deliverable, { at: "right.top", now: 2 }).tabs;
  useDeskTabs.setState({ tasks: { T1: covered } });

  act(() => openReaderFile("T1", file.path));

  expect(shownAt(layout, useDeskTabs.getState().tasks.T1!, "right.top")?.id).toBe("file:notes.md");
  expect(useViewStore.getState().view).toBe(address);
});

test("History stays visible while an item is opened and its row stops showing when another item covers it", () => {
  const layout = defaultLayout();
  const opened = openTab(layout, emptyTabs, deliverable, { from: "center.top", now: 1 }).tabs;
  const history = (tabs: typeof opened) => showingTab(layout, tabs, (ref) => ref.kind === "history");
  const item = (tabs: typeof opened) => showingTab(layout, tabs, (ref) => ref.kind === "deliverable");
  expect(history(opened)?.at).toBe("center.top");
  expect(item(opened)?.at).toBe("right.top");

  const covered = openTab(layout, opened, file, { from: "center.top", now: 2 }).tabs;
  expect(history(covered)?.at).toBe("center.top");
  expect(item(covered)).toBeUndefined();
});

test("what says more about the thing pressed opens to its right, and over it where nothing is to the right", () => {
  const layout = defaultLayout();
  const check = { kind: "checklist", itemId: "C1" } as const;
  for (const ref of [deliverable, file, check, { kind: "change-list", changes: {} } as const]) {
    expect(placeFor(layout, emptyTabs, ref, { from: "right.top" })).toBe("right.top");
    expect(placeFor(layout, emptyTabs, ref, { from: "center.top" })).toBe("right.top");
    expect(placeFor(layout, emptyTabs, ref, {})).toBe("right.top");
  }
  const opened = openTab(layout, emptyTabs, file, { at: "center.top", now: 1 }).tabs;
  const moved = moveTab(layout, { T1: opened }, "T1", "file:notes.md", { at: "right.top" });
  expect(placeFor(moved.layout, moved.tasks.T1!, { kind: "file", path: "other.md" }, { from: "right.top" })).toBe("right.top");
});

test("what is gone on to takes the pane it was pressed in, or History's from outside the panes", () => {
  const layout = defaultLayout();
  const list = { kind: "automation-list", automations: { tab: "list" } } as const;
  for (const ref of [list, { kind: "app-automation-calendar" }, { kind: "change-history", changes: { day: "today" } }] as const) {
    expect(placeFor(layout, emptyTabs, ref, {})).toBe("center.top");
    expect(placeFor(layout, emptyTabs, ref, { from: "center.top" })).toBe("center.top");
    expect(placeFor(layout, emptyTabs, ref, { from: "right.top" })).toBe("right.top");
    expect(placeFor({ ...layout, home: { ...layout.home, history: "right.top" } }, emptyTabs, ref, {})).toBe("right.top");
  }
  // Open already, it comes forward where it stands.
  const open = openTab(layout, emptyTabs, list, { from: "right.top", now: 1 }).tabs;
  expect(placeFor(layout, open, list, {})).toBe("right.top");
});

test("opened items gather in the slot without History, so it stays in view", () => {
  const layout = defaultLayout();
  const opened = openTab(layout, emptyTabs, file, { from: "center.top", now: 1 }).tabs;
  const split = moveTab(layout, { T1: opened }, "T1", "file:notes.md", { column: "center", split: "bottom" });
  expect(placeFor(split.layout, split.tasks.T1!, deliverable, { from: "center.top" })).toBe("right.top");
  expect(placeFor(split.layout, split.tasks.T1!, deliverable, { from: "right.top" })).toBe("right.top");
  // One column has no left and right, so what is drawn apart from the pane pressed still takes it.
  expect(placeFor(split.layout, split.tasks.T1!, deliverable, { from: "right.top", oneColumn: true })).toBe("center.bottom");
});

test("a tab goes where the last one went, keeps a History moved to the right in view, and leaves the pane pressed uncovered", () => {
  const start = defaultLayout();
  const first = openTab(start, emptyTabs, file, { from: "center.top", now: 1 }).tabs;
  const second = openTab(start, first, { kind: "file", path: "more.md" }, { from: "center.top", now: 2 }).tabs;
  const split = moveTab(start, { T1: second }, "T1", "file:more.md", { column: "right", split: "bottom" });
  const { layout } = split, tabs = split.tasks.T1!;
  expect(placeFor(layout, tabs, deliverable, { from: "center.top" })).toBe("right.bottom");
  const inCenter = moveTab(start, { T1: first }, "T1", "file:notes.md", { column: "center", split: "bottom" });
  expect(placeFor(inCenter.layout, inCenter.tasks.T1!, deliverable, { from: "center.top", oneColumn: true })).toBe("center.bottom");

  const movedHistory = { ...layout, home: { ...layout.home, history: "right.top" as const } };
  const beside = { open: [...tabs.open, { id: "turns", ref: { kind: "turns" } as const, at: "center.top" as const, lastUsed: 0 }], shown: {} };
  expect(placeFor(movedHistory, { ...beside, open: beside.open.map(tab => tab.at === "right.bottom" ? { ...tab, lastUsed: 0 } : tab) }, deliverable, { from: "center.top" })).toBe("right.bottom");
  // Asked for from outside the panes, nothing is to its left.
  expect(placeFor(movedHistory, { open: beside.open.filter(tab => tab.at === "center.top"), shown: {} }, deliverable, {})).toBe("center.top");
});

test("an open tab comes forward where it is, from behind the list that was pressed too", () => {
  const layout = defaultLayout();
  const open = openTab(layout, emptyTabs, deliverable, { from: "center.top", now: 1 }).tabs;
  expect(placeFor(layout, open, { ...deliverable, version: 2 }, { from: "right.top" })).toBe("right.top");
  const covered = openTab(layout, open, file, { at: "right.top", now: 2 }).tabs;
  expect(placeFor(layout, covered, deliverable, { from: "center.top" })).toBe("right.top");
  expect(placeFor(layout, covered, deliverable, { at: "right.top", from: "right.top" })).toBe("right.top");
  const beside = openTab(layout, covered, deliverable, { from: "right.top", now: 3 }).tabs;
  expect(shownAt(layout, beside, "right.top")?.id).toBe("deliverable:D1");
  expect(shownAt(layout, beside, "center.top")?.id).toBe("history");
});

test("switching tasks leaves the items of the task before behind", () => {
  const layout = defaultLayout();
  const before = openTab(layout, emptyTabs, deliverable, { from: "center.top", now: 1 }).tabs;
  const previousVisit = openTab(layout, emptyTabs, file, { from: "center.top", now: 2 }).tabs;
  expect(shownAt(layout, switchTask(layout, before, previousVisit), "right.top")?.id).toBe("file:notes.md");
  expect(shownAt(layout, switchTask(layout, before, previousVisit), "center.top")?.id).toBe("history");
});

test("a shared tab is open for every task or for none, where and as it was for the task before", () => {
  const layout = defaultLayout();
  const changes = { kind: "app-changes" } as const;
  const open = (tabs: typeof emptyTabs, ref: Parameters<typeof openTab>[2], at: "center.top" | "right.top", now: number) =>
    openTab(layout, tabs, ref, { at, now }).tabs;
  const ids = (tabs: typeof emptyTabs, at: "center.top" | "right.top") => tabsAt(layout, tabs, at).map(tab => tab.id);
  const before = open(open(emptyTabs, { kind: "turns" }, "center.top", 1), changes, "right.top", 2);
  const own = open(open(open(emptyTabs, { kind: "app-changes" }, "center.top", 3), { kind: "stats" }, "right.top", 4), file, "right.top", 5);

  const next = switchTask(layout, before, own);
  expect(ids(next, "center.top")).toEqual(["history", "turns"]);
  expect(new Set(ids(next, "right.top"))).toEqual(new Set(["app-changes", "file:notes.md"]));
  expect(shownAt(layout, next, "center.top")?.id).toBe("turns");
  expect(shownAt(layout, next, "right.top")?.ref).toEqual(changes);
});

test("shared tabs do not use up the places kept for opened items", () => {
  const layout = defaultLayout();
  const items = [1, 2, 3].map(id => ({ ...deliverable, deliverableId: `D${id}` }));
  const tabs = [...items, { kind: "turns" } as const, { kind: "context" } as const].reduce((tabs, ref, now) =>
    openTab(layout, tabs, ref, { at: "right.top", now }).tabs, emptyTabs);
  expect(tabsAt(layout, tabs, "right.top")).toHaveLength(5);
});

test("a tab in view takes keys while the address names it or no tab that closes", () => {
  const { result } = renderHook(() => [useDeskTabTakesKeys("T2", file), useDeskTabTakesKeys("T2", deliverable)]);
  expect(result.current, "the next task's address names its History alone").toEqual([true, true]);
  act(() => useViewStore.setState({ view: "T2/notes.md" }));
  expect(result.current).toEqual([true, false]);
});

/** A desk on T1 with `ref` over its History, driven through the address as the app drives it. */
function deskOver(ref: Parameters<typeof openDeskTab>[1], oneColumn = false) {
  history.replaceState(null, "", "/?task=T1");
  const data = screenData(tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2" })] }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement(useViewStore(state => state.selected), oneColumn);
    return null;
  }
  render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  act(() => openDeskTab("T1", ref, { from: "center.top" }));
  const opened = useDeskTabs.getState().tasks.T1!.open.find(tab => tab.id === ref.kind)!;
  act(() => moveDeskTab("T1", opened.id, { at: "center.top" }));
  return {
    front: () => {
      const { tasks, oneColumn } = useDeskTabs.getState();
      const { layout, tabs } = drawnDesk(deskLayout.get(), tasks[useViewStore.getState().selected!] ?? emptyTabs, oneColumn);
      return visibleSlots(layout, tabs).map(at => shownAt(layout, tabs, at)?.id)[0];
    },
    addressed: () => {
      const { search } = location;
      const view = new URLSearchParams(search).get("view"), tab = new URLSearchParams(search).get("tab");
      return view?.split(":")[0] ?? tab ?? "history";
    },
  };
}

test.each([
  ["app-automation-calendar", "automation-calendar"], ["app-changes", "changes"], ["turns", "turns"], ["stats", "stats"], ["context", "about"],
] as const)("opening another task shows its History at once over %s, and going on to the next one keeps that tab", (kind, address) => {
  const desk = deskOver({ kind });
  expect([desk.front(), desk.addressed()]).toEqual([kind, address]);

  act(() => useViewStore.getState().openTask("T2", { reader: true, step: true }));
  expect([useViewStore.getState().selected, desk.front(), desk.addressed()]).toEqual(["T2", kind, address]);

  act(() => openListedTask("T1"));
  expect([useViewStore.getState().selected, desk.front(), desk.addressed()]).toEqual(["T1", "history", "history"]);
  expect(useDeskTabs.getState().tasks.T1!.open.map(tab => tab.id), "the tab stays open behind it").toContain(kind);
});

test("an address of another task followed inside the screen opens its History, not the pane being read", () => {
  const desk = deskOver({ kind: "stats" });
  act(() => openScreenLink("/?task=T2"));
  expect([useViewStore.getState().selected, desk.front(), desk.addressed()]).toEqual(["T2", "history", "history"]);
});

test("opening a task after the last one was closed over a shared tab shows its History", () => {
  const desk = deskOver({ kind: "app-automation-calendar" });
  act(() => useViewStore.getState().closeDetail());
  act(() => openListedTask("T2"));
  expect([desk.front(), desk.addressed()]).toEqual(["history", "history"]);
});

test("a tab beside History, or maximized over it, gives way to an opened task's History and stays for a step", () => {
  const desk = deskOver({ kind: "app-automation-calendar" });
  act(() => moveDeskTab("T1", "app-automation-calendar", { at: "right.top" }));
  act(() => toggleDeskMaximize("right.top"));
  act(() => useViewStore.getState().openTask("T2", { reader: true, step: true }));
  expect([deskLayout.get().maximized, desk.front(), desk.addressed()]).toEqual(["right.top", "app-automation-calendar", "automation-calendar"]);
  act(() => openListedTask("T1"));
  expect([deskLayout.get().maximized, desk.front(), desk.addressed()]).toEqual([null, "history", "history"]);
  expect(shownAt(deskLayout.get(), useDeskTabs.getState().tasks.T1!, "right.top")?.id, "beside History it stays in view").toBe("app-automation-calendar");
});

test("where one column is drawn, an opened task's History comes over the right column's tab", () => {
  const desk = deskOver({ kind: "app-automation-calendar" }, true);
  act(() => moveDeskTab("T1", "app-automation-calendar", { at: "right.top" }));
  expect(desk.front()).toBe("app-automation-calendar");
  act(() => useViewStore.getState().openTask("T2", { reader: true, step: true }));
  expect([desk.front(), desk.addressed()]).toEqual(["app-automation-calendar", "automation-calendar"]);
  act(() => openListedTask("T1"));
  expect([desk.front(), desk.addressed()]).toEqual(["history", "history"]);
});

test("an unused split disappears", () => {
  const layout = { ...defaultLayout(), split: { center: null, right: 0.5 } };
  expect(trimSplits(layout, {}).split.right).toBeNull();
});

test("opening never splits a column, even when History was left in its lower half", () => {
  const layout = { ...defaultLayout(), split: { center: 0.5, right: null } };
  const below = { ...layout, home: { history: "center.bottom" as const } as typeof layout.home };
  for (const ref of [deliverable, file, { kind: "checklist", itemId: "C1" } as const]) {
    for (const from of ["right.top", "center.bottom"] as const) {
      const opened = openTab(below, emptyTabs, ref, { from, now: 1 });
      expect(opened.at).toBe("right.top");
      expect(visibleSlots(opened.layout, opened.tabs)).toEqual(["center.bottom", "right.top"]);
    }
  }
});

test("moving a fourth item into a slot keeps the moved item and removes the least recently used item", () => {
  const layout = defaultLayout();
  let tabs = emptyTabs;
  for (const id of [1, 2, 3]) {
    tabs = openTab(layout, tabs, { ...deliverable, deliverableId: `D${id}` }, { from: "center.top", now: id }).tabs;
  }
  tabs = openTab(layout, tabs, file, { from: "right.top", now: 4 }).tabs;
  const moved = moveTab(layout, { T1: tabs }, "T1", "file:notes.md", { at: "right.top" });
  expect(tabsAt(moved.layout, moved.tasks.T1!, "right.top").map((entry) => entry.id))
    .toEqual(["deliverable:D2", "deliverable:D3", "file:notes.md"]);
});

test("one column draws both: the last tab chosen is in front, an opened item covers its opener, and nothing moves for good", () => {
  const layout = defaultLayout();
  const item = openTab(layout, emptyTabs, deliverable, { from: "center.top", oneColumn: true, now: 1 }).tabs;
  const seen = drawnDesk(layout, item, true);
  expect(visibleSlots(seen.layout, seen.tabs)).toEqual(["center.top"]);
  expect(tabsAt(seen.layout, seen.tabs, "center.top").map(({ id }) => id)).toEqual(["history", "deliverable:D1"]);
  expect(shownAt(seen.layout, seen.tabs, "center.top")?.id).toBe("deliverable:D1");

  const back = openTab(layout, item, { kind: "history" }, { from: "center.top", at: "center.top", oneColumn: true, now: 2 }).tabs;
  const again = drawnDesk(layout, back, true);
  expect(shownAt(again.layout, again.tabs, "center.top")?.id).toBe("history");
  // The wider window has the two columns it had.
  expect(visibleSlots(layout, back)).toEqual(["center.top", "right.top"]);
  expect(shownAt(layout, back, "right.top")?.id).toBe("deliverable:D1");
});

test("a step of a maximized tab shows that tab again in one column, over History used since", () => {
  const layout = defaultLayout();
  const opened = openTab(layout, emptyTabs, { kind: "turns" }, { from: "center.top", now: 1 });
  const maximized = { ...layout, maximized: opened.at };
  const step = deskStepOf(maximized, "T1", opened.tabs);
  const since = openTab(maximized, opened.tabs, { kind: "history" }, { now: 2 });
  const view = drawnDesk(maximized, deskFromStep(maximized, since.tabs, step, null, { oneColumn: true, now: 2 }), true);
  expect(shownAt(view.layout, view.tabs, "center.top")?.ref.kind).toBe("turns");
});

test("arranging tabs in one column changes their order there, and a wider window still has its two columns", () => {
  const layout = defaultLayout();
  let tabs = emptyTabs;
  for (const n of [1, 2, 3, 4, 5]) {
    tabs = openTab(layout, tabs, { ...deliverable, deliverableId: `D${n}` }, { at: n < 3 ? "center.top" : "right.top", now: n }).tabs;
  }
  const ids = (change: ReturnType<typeof moveTab>, at: "center.top" | "center.bottom" | "right.top", oneColumn: boolean) => {
    const seen = drawnDesk(change.layout, change.tasks.T1!, oneColumn);
    return tabsAt(seen.layout, seen.tabs, at).map(({ id }) => id.replace("deliverable:", ""));
  };
  const last = moveTab(layout, { T1: tabs }, "T1", "deliverable:D1", { at: "center.top" }, true);
  expect(ids(last, "center.top", true)).toEqual(["history", "D2", "D3", "D4", "D5", "D1"]);
  expect([ids(last, "center.top", false), ids(last, "right.top", false)]).toEqual([["history", "D2", "D1"], ["D3", "D4", "D5"]]);
  const first = moveTab(last.layout, last.tasks, "T1", "deliverable:D5", { at: "center.top", before: "history" }, true);
  expect(ids(first, "center.top", true)).toEqual(["D5", "history", "D2", "D3", "D4", "D1"]);
  expect(ids(first, "right.top", false)).toEqual(["D5", "D3", "D4"]);

  const split = moveTab(first.layout, first.tasks, "T1", "deliverable:D3", { column: "center", split: "bottom" }, true);
  expect([ids(split, "center.top", true), ids(split, "center.bottom", true)]).toEqual([["D5", "history", "D2", "D4", "D1"], ["D3"]]);
  expect(ids(split, "right.top", false)).toEqual(["D5", "D4"]);
  const joined = moveTab(split.layout, split.tasks, "T1", "deliverable:D3", { column: "center", merge: true }, true);
  expect(ids(joined, "center.top", true)).toEqual(["D5", "history", "D2", "D4", "D1", "D3"]);

  // Back to a step with another tab in front
  const step = { ...deskStepOf(joined.layout, "T1", joined.tasks.T1!), front: "deliverable:D3" };
  const back = { layout: joined.layout, tasks: { T1: deskFromStep(joined.layout, joined.tasks.T1!, step, null, {}) } };
  expect(ids(back, "center.top", true)).toEqual(["D5", "history", "D2", "D4", "D1", "D3"]);
});

test("the lower split target creates a pane when the bottom slot fills the column", () => {
  const layout = defaultLayout();
  layout.home.history = "center.bottom";
  layout.split.center = 0.6;
  const tabs = openTab(layout, emptyTabs, file, { at: "center.bottom", now: 1 }).tabs;
  const target = { column: "center", split: "bottom" } as const;
  expect(visibleSlots(layout, tabs)).toEqual(["center.bottom"]);
  expect(planSplit(layout, tabs, "file:notes.md", target)).toMatchObject({ at: "center.bottom", ratio: 0.6 });

  const moved = moveTab(layout, { T1: tabs }, "T1", "file:notes.md", target);
  expect(shownAt(moved.layout, moved.tasks.T1!, "center.top")?.id).toBe("history");
  expect(shownAt(moved.layout, moved.tasks.T1!, "center.bottom")?.id).toBe("file:notes.md");
  expect(planSplit(moved.layout, moved.tasks.T1!, "file:notes.md", target)).toBeUndefined();
});

test("reset and merge cap each slot, and joining a pane leaves another task's tabs in place", () => {
  const layout = defaultLayout();
  let tabs = emptyTabs;
  for (const n of [1, 2, 3, 4, 5]) {
    tabs = openTab(layout, tabs, { ...deliverable, deliverableId: `D${n}` }, {
      ...(n <= 2 ? { at: "center.top" as const } : { from: "center.top" as const }), now: n,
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
  const tabs = openTab(layout, emptyTabs, deliverable, { at: "center.top", now: 1 }).tabs;
  const picked = openTab(layout, tabs, { kind: "history" }, { from: "center.top", now: 2 }).tabs;
  expect(tabsAt(layout, picked, "center.top").map(({ id }) => id)).toEqual(["history", "deliverable:D1"]);
  expect(shownAt(layout, picked, "center.top")?.id).toBe("history");
});

test("maximizing a slot shows only that slot and ends only when the slot empties or another slot is placed", () => {
  const base = defaultLayout();
  const opened = openTab(base, emptyTabs, deliverable, { from: "center.top", now: 1 }).tabs;
  const maxCenter = toggleMaximize(base, "center.top");
  expect(visibleSlots(maxCenter, opened)).toEqual(["center.top"]);
  expect(placeFor(maxCenter, opened, file, { from: "center.top" })).toBe("center.top");
  expect(placeFor(maxCenter, opened, deliverable, { from: "center.top" })).toBe("center.top");
  expect(planSplit(maxCenter, openTab(maxCenter, opened, file, { from: "center.top", now: 2 }).tabs, "file:notes.md", { column: "center", split: "bottom" })).toBeUndefined();
  expect(settleMaximize(maxCenter, opened, "right.top").maximized).toBeNull();
  expect(toggleMaximize(maxCenter, "center.top").maximized).toBeNull();

  const two = openTab(base, opened, file, { at: "right.top", now: 2 }).tabs;
  const split = moveTab(base, { T1: two }, "T1", "deliverable:D1", { column: "right", split: "bottom" });
  const maxSplit = toggleMaximize(split.layout, "right.bottom");
  expect(visibleSlots(maxSplit, split.tasks.T1!)).toEqual(["right.bottom"]);
  // Reload starts with empty open tabs; split trimming keeps maximize until the task's tab loads, then settles it.
  const preLoad = trimSplits(maxSplit, {});
  expect(preLoad.maximized).toBe("right.bottom");
  const reloaded = openTab(preLoad, emptyTabs, deliverable, { now: 3 });
  expect(reloaded.layout.maximized).toBe("right.bottom");
  expect(settleMaximize(preLoad, emptyTabs).maximized).toBeNull();

  const closed = closeTab(maxSplit, split.tasks, "T1", "deliverable:D1");
  expect(closed.layout.maximized).toBeNull();
  expect(visibleSlots(closed.layout, closed.tasks.T1!)).toEqual(["center.top", "right.top"]);

  const movedAway = moveTab(maxSplit, split.tasks, "T1", "deliverable:D1", { at: "center.top" });
  expect(movedAway.layout.maximized).toBeNull();

  const merged = moveTab(maxSplit, split.tasks, "T1", "deliverable:D1", { column: "right", merge: true });
  expect(merged.layout.maximized).toBeNull();
});

test("opening a tab with maximize places it in the destination slot and maximizes that slot, and restoring keeps the tab", () => {
  const base = defaultLayout();
  const opened = openTab(base, emptyTabs, deliverable, { from: "center.top", now: 1, maximize: true });
  expect(opened.layout.maximized).toBe("right.top");
  expect(visibleSlots(opened.layout, opened.tabs)).toEqual(["right.top"]);
  expect(shownAt(opened.layout, opened.tabs, "right.top")?.id).toBe("deliverable:D1");

  const restored = restoreMaximize(opened.layout);
  expect(restored.maximized).toBeNull();
  expect(visibleSlots(restored, opened.tabs)).toEqual(["center.top", "right.top"]);
  expect(shownAt(restored, opened.tabs, "right.top")?.id).toBe("deliverable:D1");
});

test("opening with maximize records one history snapshot, Back and Forward restore it, and manual maximize updates the current snapshot", async () => {
  const session = sessionHistory();
  fakeNavigation();
  history.replaceState(null, "", "/");
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "First" }), dto({ id: "T2", title: "Second" })] }));

  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement("T1", false);
    return <div data-desk-slot="center.top"><button type="button" data-opener="" /></div>;
  }

  const move = (delta: number) => new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => setTimeout(resolve, 0), { once: true });
    history.go(delta);
  });

  const mounted = render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  const push = vi.spyOn(history, "pushState");

  // With no task selected on desktop, opening a deliverable maximized opens its task in one entry.
  act(() => { openInboxDeliverable("T2", "D1", { maximize: true }); });
  expect(push).toHaveBeenCalledTimes(1);
  expect(useViewStore.getState().selected).toBe("T2");
  expect(deskLayout.get().maximized).toBe("right.top");
  expect(shownAt(deskLayout.get(), useDeskTabs.getState().tasks.T2!, "right.top")?.id).toBe("deliverable:D1");

  // Back returns to the no-task screen with nothing maximized.
  await act(() => move(-1));
  expect(useViewStore.getState().selected).toBeNull();
  expect(useViewStore.getState().reader.open).toBe(false);
  expect(deskLayout.get().maximized).toBeNull();

  // Open T1 unmaximized, then click maximize-open from center.top.
  act(() => { useViewStore.getState().openTask("T1", { reader: true }); });
  const opener = mounted.container.querySelector<HTMLButtonElement>("[data-opener]")!;
  act(() => { opener.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
  const pushesBefore = push.mock.calls.length;
  act(() => { openInboxDeliverable("T1", "D1", { maximize: true }); });
  expect(push.mock.calls.length).toBe(pushesBefore + 1);
  expect(deskLayout.get().maximized).toBe("right.top");
  expect(shownAt(deskLayout.get(), useDeskTabs.getState().tasks.T1!, "right.top")?.id).toBe("deliverable:D1");

  // Back restores the previous unmaximized desk; Forward maximizes it again.
  await act(() => move(-1));
  expect(deskLayout.get().maximized).toBeNull();
  expect(shownAt(deskLayout.get(), useDeskTabs.getState().tasks.T1!, "right.top")).toBeUndefined();
  await act(() => move(1));
  expect(deskLayout.get().maximized).toBe("right.top");
  expect(shownAt(deskLayout.get(), useDeskTabs.getState().tasks.T1!, "right.top")?.id).toBe("deliverable:D1");

  // Manual pane maximize replaces the current snapshot without pushing a step; moving on and going Back restores it.
  await act(() => move(-1));
  expect(deskLayout.get().maximized).toBeNull();
  const entriesBeforeToggle = session._entries.length;
  act(() => { toggleDeskMaximize("center.top"); });
  expect(deskLayout.get().maximized).toBe("center.top");
  expect(session._entries.length).toBe(entriesBeforeToggle);
  act(() => { useViewStore.getState().openTask("T2", { reader: true }); });
  act(() => { toggleDeskMaximize("center.top"); });
  expect(deskLayout.get().maximized).toBeNull();
  await act(() => move(-1));
  expect(useViewStore.getState().selected).toBe("T1");
  expect(deskLayout.get().maximized).toBe("center.top");
});

test("opening a deliverable on a narrow viewport with no task selected does not open a task sheet", () => {
  const phone = narrowScreen(true);
  try {
    useViewStore.setState((state) => ({ selected: null, view: null, reader: { ...state.reader, open: false, pane: "task" } }));
    openInboxDeliverable("T2", "D1");
    const after = useViewStore.getState();
    expect(after.reader.open).toBe(false);
    expect(after.selected).toBeNull();
  } finally {
    phone.restore();
  }
});

test("the analysis keeps drill-down, check history and deliverable tabs together through Back and Forward", async () => {
  sessionHistory();
  fakeNavigation();
  history.replaceState(null, "", "/?face=analysis&agent=1");
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "First" }), dto({ id: "T2", title: "Second" })] }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement(ANALYSIS_DESK, false);
    return null;
  }
  const move = (delta: number) => new Promise<void>(resolve => {
    window.addEventListener("popstate", () => setTimeout(resolve, 0), { once: true });
    history.go(delta);
  });
  render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  const { store } = deskModel(ANALYSIS_DESK);
  const tabs = () => store.getState().tasks[ANALYSIS_DESK] ?? emptyTabs;
  const selected = (at: "center.top" | "right.top") => shownAt(analysisDeskLayout.get(), tabs(), at)?.ref.kind;
  expect(visibleSlots(analysisDeskLayout.get(), tabs())).toEqual(["center.top"]);
  expect(selected("center.top")).toBe("analysis");

  const check = { ...analysisHome(), check: "K42" };
  act(() => useViewStore.getState().showAnalysis(check));
  act(() => useViewStore.getState().showAnalysis({ ...check, drill: normalizeDrill({ source: "checkNg", tab: "history" }) }));
  act(() => openInboxCheck("T1", "C1", 12));
  act(() => openDeliverableFromCheck("T1", "D1", "C1", { version: 2, maximize: true }));
  expect(location.search).toContain("face=analysis");
  expect(location.search).toContain("task=T1");
  expect(tabsAt(analysisDeskLayout.get(), tabs(), "right.top").map(tab => tab.ref.kind))
    .toEqual(["analysis-check", "analysis-drill", "checklist", "deliverable"]);
  expect(selected("right.top")).toBe("deliverable");
  expect(analysisDeskLayout.get().maximized).toBe("right.top");

  await act(() => move(-1));
  expect(selected("right.top")).toBe("checklist");
  expect(analysisDeskLayout.get().maximized).toBeNull();
  await act(() => move(-1));
  expect(selected("right.top")).toBe("analysis-drill");
  await act(() => move(1));
  await act(() => move(1));
  expect(selected("right.top")).toBe("deliverable");

  act(() => toggleDeskMaximize("right.top"));
  const item = tabs().open.find(tab => tab.ref.kind === "checklist")!;
  const taskLayout = deskLayout.get();
  act(() => moveDeskTab(ANALYSIS_DESK, item.id, { column: "center", split: "bottom" }));
  expect(visibleSlots(analysisDeskLayout.get(), tabs())).toContain("center.bottom");
  expect(deskLayout.get()).toBe(taskLayout);
  act(() => resetDeskLayout(item.id));
  expect(analysisDeskLayout.get().split.center).toBeNull();

  const drill = tabs().open.find(tab => tab.ref.kind === "analysis-drill")!;
  act(() => activateDeskTab(ANALYSIS_DESK, drill));
  expect(location.search).toContain("drill=checkNg");
  expect(location.search).not.toContain("task=");
  expect(tabs().open.some(tab => tab.ref.kind === "deliverable")).toBe(true);
});

test("a turns tab beside the analysis has its task's gear in the tab row", () => {
  history.replaceState(null, "", "/?face=analysis&agent=1");
  const data = screenData(tree({ tasks: [dto({ id: "T1" }), dto({ id: "T2" })] }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement(ANALYSIS_DESK, false);
    return <AnalysisDesk {...useDeskShape(useDesk(ANALYSIS_DESK), false)} />;
  }
  const view = render(<TestWorkspace data={data}><TooltipProvider><DeskHost /></TooltipProvider></TestWorkspace>);
  act(() => openInboxTurns("T2"));
  const pane = view.container.querySelector('[data-desk-slot="right.top"]')!;
  expect(pane.querySelector("[data-desk-body] [data-check-catalog-open]")).toBeNull();
  fireEvent.click(pane.querySelector("[data-desk-tab-actions] [data-check-catalog-open]")!);
  expect(deskModel(ANALYSIS_DESK).store.getState().tasks[ANALYSIS_DESK]!.open.map(tab => tab.ref))
    .toContainEqual(expect.objectContaining({ kind: "check-catalog", owner: "T2" }));
});

test("analysis opens a Git diff over the comparison it came from, which has nothing to its right", () => {
  history.replaceState(null, "", "/?face=analysis&agent=1");
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement(ANALYSIS_DESK, false);
    return <button type="button" data-desk-slot="right.top">PR diff</button>;
  }
  const mounted = render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  act(() => openInboxDeliverable("T1", "D1", { version: 2, against: 1 }));
  const opener = mounted.getByRole("button", { name: "PR diff" });
  act(() => {
    opener.focus();
    openInboxDeliverableDiff("T1", { deliverableId: "D1", version: 2, part: "PR", gitKind: "pr" });
  });

  const tabs = deskModel(ANALYSIS_DESK).store.getState().tasks[ANALYSIS_DESK]!;
  expect(shownAt(analysisDeskLayout.get(), tabs, "center.top")?.ref.kind).toBe("analysis");
  expect(shownAt(analysisDeskLayout.get(), tabs, "right.top")?.ref.kind).toBe("deliverable-diff");
  expect(tabs.open.map(tab => tab.ref)).toContainEqual(expect.objectContaining({ kind: "deliverable", version: 2, against: 1 }));
});

test("reopening a covered analysis deliverable shows the requested version immediately", () => {
  history.replaceState(null, "", "/?face=analysis&agent=1");
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement(ANALYSIS_DESK, false);
    return null;
  }
  render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  act(() => openInboxDeliverable("T1", "D1", { version: 1 }));
  act(() => openInboxCheck("T1", "C1"));
  const { store } = deskModel(ANALYSIS_DESK);
  const shownVersions: (number | undefined)[] = [];
  const stop = store.subscribe(state => {
    const ref = shownAt(analysisDeskLayout.get(), state.tasks[ANALYSIS_DESK]!, "right.top")?.ref;
    if (ref?.kind === "deliverable") shownVersions.push(ref.version);
  });
  try {
    act(() => openInboxDeliverable("T1", "D1", { version: 2 }));
    expect(shownVersions).toEqual([2]);
  } finally { stop(); }
});

test("analysis detail tabs update in place, keep task and deliverable tabs, and follow Back and Forward", async () => {
  sessionHistory();
  fakeNavigation();
  history.replaceState(null, "", "/?face=analysis&agent=1");
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "First" }), dto({ id: "T2", title: "Second" })] }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement(ANALYSIS_DESK, false);
    return null;
  }
  const move = (delta: number) => new Promise<void>(resolve => {
    window.addEventListener("popstate", () => setTimeout(resolve, 0), { once: true });
    history.go(delta);
  });
  render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  const { store } = deskModel(ANALYSIS_DESK);
  const tabs = () => store.getState().tasks[ANALYSIS_DESK] ?? emptyTabs;
  const refs = () => tabs().open.map(tab => tab.ref);
  const drillTabs = () => tabs().open.filter(tab => tab.id === "analysis-drill");
  const selected = () => shownAt(analysisDeskLayout.get(), tabs(), "right.top")?.ref;
  const span = { period: "7d" } as const;
  const days = (day: string) => ({ from: day, to: day });
  const showDrill = (selection: Parameters<typeof normalizeDrill>[0], nextSpan: typeof span | { period: "28d" } = span) =>
    act(() => useViewStore.getState().showAnalysis({ span: nextSpan, list: null, card: null, drill: normalizeDrill(selection) }));

  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  act(() => openInboxDeliverable("T1", "D1", { version: 2 }));
  expect(refs().some(ref => ref.kind === "task")).toBe(true);
  expect(refs().some(ref => ref.kind === "deliverable")).toBe(true);

  showDrill({ source: "acceptance", days: days("2026-12-12") });
  expect(drillTabs()).toHaveLength(1);
  expect(drillTabs()[0]!.ref).toMatchObject({ kind: "analysis-drill", place: { drill: { days: days("2026-12-12") } } });
  showDrill({ source: "acceptance", days: days("2026-12-13") });
  expect(drillTabs()).toHaveLength(1);
  expect(drillTabs()[0]!.ref).toMatchObject({ kind: "analysis-drill", place: { drill: { days: days("2026-12-13") } } });
  await act(() => move(-1));
  expect(selected()).toMatchObject({ kind: "analysis-drill", place: { drill: { source: "acceptance", days: days("2026-12-12") } } });
  await act(() => move(1));
  expect(selected()).toMatchObject({ kind: "analysis-drill", place: { drill: { source: "acceptance", days: days("2026-12-13") } } });
  showDrill({ source: "runFailures", days: days("2026-12-13"), cause: "timeout", model: "opus" });
  expect(drillTabs()).toHaveLength(1);
  expect(drillTabs()[0]!.ref).toMatchObject({ kind: "analysis-drill", place: { drill: { source: "runFailures", cause: "timeout", model: "opus" } } });
  showDrill({ source: "runFailures", days: days("2026-12-13"), cause: "session_limit", model: "opus" });
  expect(drillTabs()).toHaveLength(1);
  expect(drillTabs()[0]!.ref).toMatchObject({ kind: "analysis-drill", place: { drill: { source: "runFailures", cause: "session_limit" } } });
  showDrill({ source: "checkNg", check: "K42", tab: "tasks" }, { period: "28d" });
  expect(drillTabs()).toHaveLength(1);
  expect(drillTabs()[0]!.ref).toMatchObject({ kind: "analysis-drill", place: { drill: { source: "checkNg", check: "K42" } } });
  // The days stand in one place, the URL's: a tab with days of its own would show others than the left.
  expect(drillTabs()[0]!.ref).not.toHaveProperty("place.span");
  expect(refs().some(ref => ref.kind === "task" && ref.owner === "T1")).toBe(true);
  expect(refs().some(ref => ref.kind === "deliverable" && ref.deliverableId === "D1")).toBe(true);

  await act(() => move(-1));
  expect(selected()).toMatchObject({ kind: "analysis-drill", place: { drill: { source: "runFailures", cause: "session_limit" } } });
  expect(useViewStore.getState().analysis?.span).toEqual({ period: "7d" });
  await act(() => move(-1));
  expect(selected()).toMatchObject({ kind: "analysis-drill", place: { drill: { source: "runFailures", cause: "timeout" } } });
  await act(() => move(1));
  await act(() => move(1));
  expect(selected()).toMatchObject({ kind: "analysis-drill", place: { drill: { source: "checkNg", check: "K42" } } });
  expect(useViewStore.getState().analysis?.span).toEqual({ period: "28d" });
  expect(drillTabs()).toHaveLength(1);
});

test("analysis lists and checks reuse their tab and a drill-down from a check opens beside it", async () => {
  sessionHistory();
  fakeNavigation();
  history.replaceState(null, "", "/?face=analysis&agent=1");
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "First" })] }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement(ANALYSIS_DESK, false);
    return null;
  }
  render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  const { store } = deskModel(ANALYSIS_DESK);
  const tabs = () => store.getState().tasks[ANALYSIS_DESK] ?? emptyTabs;
  const only = (id: string) => tabs().open.filter(tab => tab.id === id);
  const span = { period: "7d" } as const;
  const list = (set: "finished" | "passed", day: string) => ({
    span, card: null,
    list: { set, value: set === "passed" ? "lead" as const : null, group: null, member: null, days: { from: day, to: day } },
  });

  act(() => useViewStore.getState().showAnalysis(list("finished", "2026-12-12")));
  expect(only("analysis-list")).toHaveLength(1);
  expect(only("analysis-list")[0]!.ref).toMatchObject({ kind: "analysis-list", place: { list: { set: "finished", days: { from: "2026-12-12", to: "2026-12-12" } } } });
  act(() => useViewStore.getState().showAnalysis(list("passed", "2026-12-13")));
  expect(only("analysis-list")).toHaveLength(1);
  expect(only("analysis-list")[0]!.ref).toMatchObject({ kind: "analysis-list", place: { list: { set: "passed", value: "lead", days: { from: "2026-12-13", to: "2026-12-13" } } } });

  act(() => useViewStore.getState().showAnalysis({ span, list: null, card: null, check: "K42" }));
  act(() => useViewStore.getState().showAnalysis({ span, list: null, card: null, check: "K43" }));
  expect(only("analysis-check")).toHaveLength(1);
  expect(only("analysis-check")[0]!.ref).toMatchObject({ kind: "analysis-check", place: { check: "K43" } });
  act(() => useViewStore.getState().showAnalysis({ span, list: null, card: null, check: "K43",
    drill: normalizeDrill({ source: "checkNg", check: "K43", metric: "firstNg", tab: "tasks" }) }));
  expect(only("analysis-check")).toHaveLength(1);
  expect(only("analysis-drill")).toHaveLength(1);
  expect(only("analysis-drill")[0]!.ref).toMatchObject({ kind: "analysis-drill", place: { check: "K43", drill: { source: "checkNg", check: "K43", metric: "firstNg" } } });
});

test("selecting the same analysis while a task tab is shown brings its detail tab back to the front", async () => {
  sessionHistory();
  fakeNavigation();
  history.replaceState(null, "", "/?face=analysis&agent=1");
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "First" })] }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement(ANALYSIS_DESK, false);
    return null;
  }
  render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  const { store } = deskModel(ANALYSIS_DESK);
  const tabs = () => store.getState().tasks[ANALYSIS_DESK] ?? emptyTabs;
  const selected = () => shownAt(analysisDeskLayout.get(), tabs(), "right.top")?.ref;
  const place = { span: { period: "7d" } as const, list: null, card: null,
    drill: normalizeDrill({ source: "acceptance", days: { from: "2026-12-12", to: "2026-12-12" } }) };
  act(() => useViewStore.getState().showAnalysis(place));
  expect(selected()?.kind).toBe("analysis-drill");
  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  expect(selected()?.kind).toBe("task");
  expect(useViewStore.getState().reader.open).toBe(true);

  act(() => useViewStore.getState().showAnalysis(place));
  expect(useViewStore.getState().reader.open).toBe(false);
  expect(selected()).toMatchObject({ kind: "analysis-drill", place: { drill: { source: "acceptance" } } });
  expect(tabs().open.filter(tab => tab.id === "analysis-drill")).toHaveLength(1);
  expect(tabs().open.some(tab => tab.id === "task:T1")).toBe(true);
  expect(new URL(location.href).searchParams.has("task")).toBe(false);
});

test("one shared task Overview tab updates in place and follows Back, Forward, closing and reloading", async () => {
  sessionHistory();
  fakeNavigation();
  history.replaceState(null, "", "/?face=analysis&agent=1");
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "First" }), dto({ id: "T2", title: "Second" })] }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement(ANALYSIS_DESK, false);
    return null;
  }
  const move = (delta: number) => new Promise<void>(resolve => {
    window.addEventListener("popstate", () => setTimeout(resolve, 0), { once: true });
    history.go(delta);
  });
  const view = render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  const { store } = deskModel(ANALYSIS_DESK);
  const tabs = () => store.getState().tasks[ANALYSIS_DESK] ?? emptyTabs;
  const overviews = () => tabs().open.filter(entry => entry.id === "task-overview");
  const selected = () => shownAt(analysisDeskLayout.get(), tabs(), "right.top");
  const query = () => new URL(location.href).searchParams;

  act(() => { useViewStore.getState().openTask("T1", { reader: true }); });
  act(() => { openInboxOverview("T1"); });
  expect(overviews()).toHaveLength(1);
  expect(overviews()[0]!.ref).toEqual({ kind: "task-overview", owner: "T1" });
  expect(selected()?.id).toBe("task-overview");
  expect(query().get("summary")).toBe("1");
  expect(query().get("task")).toBe("T1");

  act(() => { closeDeskTab(ANALYSIS_DESK, overviews()[0]!); });
  expect(overviews()).toHaveLength(0);
  expect(selected()?.id).toBe("task:T1");
  expect(query().get("summary")).toBeNull();
  expect(query().get("task")).toBe("T1");

  act(() => { openInboxOverview("T1"); });
  act(() => { useViewStore.getState().openTask("T2", { reader: true }); });
  expect(selected()?.id).toBe("task:T2");
  expect(tabs().open.some(entry => entry.id === "task:T1")).toBe(true);
  expect(overviews()).toHaveLength(1);
  expect(query().get("summary")).toBeNull();
  act(() => { openInboxOverview("T2"); });
  expect(overviews()).toHaveLength(1);
  expect(overviews()[0]!.ref).toEqual({ kind: "task-overview", owner: "T2" });
  expect(selected()?.id).toBe("task-overview");
  expect(query().get("task")).toBe("T2");

  await act(() => move(-1));
  expect(selected()?.id).toBe("task:T2");
  expect(query().get("summary")).toBeNull();
  await act(() => move(-1));
  expect(selected()?.id).toBe("task-overview");
  expect(overviews()[0]!.ref).toEqual({ kind: "task-overview", owner: "T1" });
  expect(query().get("summary")).toBe("1");
  await act(() => move(1));
  await act(() => move(1));
  expect(selected()?.id).toBe("task-overview");
  expect(overviews()[0]!.ref).toEqual({ kind: "task-overview", owner: "T2" });

  view.unmount();
  store.setState(store.getInitialState());
  useViewStore.setState(useViewStore.getInitialState());
  history.replaceState(null, "", "/?face=analysis&task=T1&summary=1&agent=1");
  render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const reloaded = (store.getState().tasks[ANALYSIS_DESK] ?? emptyTabs).open.filter(item => item.id === "task-overview");
  expect(reloaded).toHaveLength(1);
  expect(reloaded[0]!.ref).toEqual({ kind: "task-overview", owner: "T1" });
  expect(shownAt(analysisDeskLayout.get(), store.getState().tasks[ANALYSIS_DESK] ?? emptyTabs, "right.top")?.id).toBe("task-overview");
});

test("reloading with higher saved lastUsed keeps newly selected tabs ahead of older tabs under the cap", () => {
  sessionHistory();
  fakeNavigation();
  history.replaceState(null, "", "/?face=analysis&task=T3&agent=1");
  const data = screenData(tree({
    tasks: [
      dto({ id: "T1", title: "First" }),
      dto({ id: "T2", title: "Second" }),
      dto({ id: "T3", title: "Third" }),
      dto({ id: "T4", title: "Fourth" }),
    ],
  }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement(ANALYSIS_DESK, false);
    return null;
  }
  render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  const { store } = deskModel(ANALYSIS_DESK);
  const step = {
    task: ANALYSIS_DESK,
    maximized: null,
    shown: { "center.top": "analysis", "right.top": "task:T3" },
    items: [
      {
        ref: { kind: "analysis-list" as const, place: { span: { period: "7d" as const }, list: { set: "finished" as const, value: null, group: null, member: null, days: null }, card: null } },
        at: "right.top" as const,
        lastUsed: 500,
      },
      { ref: { kind: "task" as const, owner: "T1" }, at: "right.top" as const, lastUsed: 501 },
      { ref: { kind: "task" as const, owner: "T2" }, at: "right.top" as const, lastUsed: 502 },
      { ref: { kind: "task" as const, owner: "T3" }, at: "right.top" as const, lastUsed: 503 },
    ],
  };
  act(() => showDesk(screenNavigation(), step));
  const tabs = () => store.getState().tasks[ANALYSIS_DESK] ?? emptyTabs;
  const listTab = tabs().open.find(item => item.id === "analysis-list")!;
  // Selecting the list tab after reload must advance its recency past the restored tasks.
  act(() => activateDeskTab(ANALYSIS_DESK, listTab));
  const refreshedList = tabs().open.find(item => item.id === "analysis-list")!;
  expect(refreshedList.lastUsed).toBeGreaterThan(503);

  act(() => useViewStore.getState().openTask("T4", { reader: true }));
  const remaining = tabs().open.map(item => item.id);
  expect(remaining).toContain("analysis-list");
  expect(remaining).toContain("task:T4");
  expect(remaining).not.toContain("task:T1");
});

test("different checklist items of the same task open separate tabs while switching verdict sequence updates in place", () => {
  sessionHistory();
  fakeNavigation();
  history.replaceState(null, "", "/?face=analysis&agent=1");
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "First" })] }));
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement(ANALYSIS_DESK, false);
    return null;
  }
  render(<TestWorkspace data={data}><DeskHost /></TestWorkspace>);
  const { store } = deskModel(ANALYSIS_DESK);
  const tabs = () => store.getState().tasks[ANALYSIS_DESK] ?? emptyTabs;
  const checks = () => tabs().open.filter(tab => tab.ref.kind === "checklist");

  act(() => openInboxCheck("T1", "C1", 2));
  act(() => openInboxCheck("T1", "C2", 4));
  expect(checks().map(tab => tab.id)).toEqual(["checklist:T1/C1", "checklist:T1/C2"]);
  expect(shownAt(analysisDeskLayout.get(), tabs(), "right.top")?.id).toBe("checklist:T1/C2");

  act(() => openInboxCheck("T1", "C1", 9));
  expect(checks().map(tab => tab.id)).toEqual(["checklist:T1/C1", "checklist:T1/C2"]);
  expect(checks().find(tab => tab.id === "checklist:T1/C1")?.ref).toMatchObject({ kind: "checklist", owner: "T1", itemId: "C1", seq: 9 });
});

test("what the list at the left names comes to History's pane from wherever its tab stands", () => {
  const automation = { kind: "automation", automationId: "A1" } as const, file = { kind: "file", path: "read.md" } as const;
  const before = openTab(defaultLayout(), emptyTabs, file, { from: "right.top", now: 1 });
  const beside = openTab(before.layout, before.tabs, automation, { from: "center.top", now: 2 });
  expect(beside.at).toBe("right.top");
  const picked = openTab(beside.layout, beside.tabs, { ...automation, automationId: "A2" }, { from: "list", now: 3 });
  expect(picked.at).toBe("center.top");
  expect(picked.tabs.open.filter(tab => tab.ref.kind === "automation")).toHaveLength(1);
  expect(shownAt(picked.layout, picked.tabs, "center.top")?.ref).toMatchObject({ automationId: "A2" });
  // The pane it left shows what was read there before, and a run pressed in the automation opens there.
  expect(shownAt(picked.layout, picked.tabs, "right.top")?.ref).toEqual(file);
  expect(placeFor(picked.layout, picked.tabs, { kind: "automation", automationId: "A2", pane: "log", run: 1 }, { from: "center.top" })).toBe("right.top");
  // History moved to the right takes the list's picks with it.
  const moved = { ...defaultLayout(), home: { ...defaultLayout().home, history: "right.top" as const } };
  expect(placeFor(moved, picked.tabs, automation, { from: "list" })).toBe("right.top");
});

test("separate checklist tabs of the same task have distinct visible and accessible names", () => {
  startI18n();
  let described!: ReturnType<typeof useTabPresentation>;
  function Probe() {
    described = useTabPresentation(ANALYSIS_DESK, undefined, [], []);
    return null;
  }
  render(<TestWorkspace><Probe /></TestWorkspace>);
  const c1 = { kind: "checklist", owner: "T1", itemId: "C1", seq: 2 } as const;
  const c2 = { kind: "checklist", owner: "T1", itemId: "C2", seq: 4 } as const;

  const loading1 = described(c1);
  const loading2 = described(c2);
  expect(loading1.name).not.toBe(loading2.name);
  expect(loading1.accessibleName).not.toBe(loading2.accessibleName);
  expect(loading1.name).toContain("C1");
  expect(loading2.name).toContain("C2");
  // An automation and one of its runs are named apart, whatever is read in them and whichever kind of tab it is, and apart from their list.
  for (const of of [{ kind: "automation-preview", id: "A1" }, { kind: "automation", automationId: "A1" }] as const) {
    expect(described({ ...of, pane: "log", run: 11 })).toMatchObject({ name: "Run details", accessibleName: "Run details · Run #11 · A1", tip: "Run #11 · A1" });
    expect(described({ ...of, pane: "log" })).toMatchObject({ name: "Automation", accessibleName: "Automation · A1", tip: "A1" });
  }
  for (const list of [{ kind: "automations" }, { kind: "automation-list", automations: { tab: "list" } }] as const) expect(described(list).name).toBe("Automation list");
  expect(loading1.accessibleName).toContain("T1");
  expect(loading1.accessibleName).toContain("C1");

  const loaded1 = described(c1, {
    task: "T1", item: "C1", text: "First check passes", verdicts: [],
    now: { status: "ng", verdict: null }, through: 0, asOf: null,
  });
  const loaded2 = described(c2, {
    task: "T1", item: "C2", text: "Second check passes", verdicts: [],
    now: { status: "ok", verdict: null }, through: 0, asOf: null,
  });
  expect(loaded1.name).toBe("C1 · First check passes");
  expect(loaded2.name).toBe("C2 · Second check passes");
  expect(loaded1.accessibleName).toBe("T1 · C1 · First check passes");
  expect(loaded2.accessibleName).toBe("T1 · C2 · Second check passes");
});

test("choosing another tab changes neither the width a tab keeps nor which tabs are tucked away", () => {
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly report: () => void) {}
    observe() { this.report(); }
    disconnect() {}
  });
  const widths: Record<string, number> = { history: 70, automations: 120, turns: 150, checks: 160 };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { width: this.hasAttribute("data-bar") ? 400 : widths[this.dataset.deskTab!] ?? 30 } as DOMRect;
  });
  function Row({ selected }: { selected: string }) {
    const bar = useRef<HTMLDivElement>(null);
    useDeskTabFit(bar, "T1");
    return <div ref={bar} data-bar>
      {Object.keys(widths).map(id => <span key={id} data-desk-tab={id} data-desk-fixed={id === "history" ? "" : undefined}
        data-active={id === selected || undefined} aria-selected={id === selected} />)}
      <span data-desk-more /><span data-desk-add />
    </div>;
  }
  const row = (selected: string) => {
    render(<Row selected={selected} />);
    const tabs = [...document.querySelectorAll<HTMLElement>("[data-desk-tab]")]
      .map(tab => [tab.dataset.deskTab, tab.style.getPropertyValue("--desk-tab-min"), tab.hasAttribute("data-desk-tucked")]);
    cleanup();
    return tabs;
  };

  // All of the names need 530; shortened, the four tabs fit.
  expect(row("history")).toEqual([["history", "70px", false], ["automations", "100px", false], ["turns", "100px", false], ["checks", "100px", false]]);
  for (const selected of ["automations", "turns", "checks"]) expect(row(selected)).toEqual(row("history"));
});

test("the automation tab behind +N still tells whose run it is", () => {
  startI18n();
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedAutomations(data, listOf([automation({ id: "A1", name: "Morning report" })]));
  const entry = { ref: { kind: "automation", automationId: "A1", pane: "log", run: 11 }, id: "automation", at: "right.top", lastUsed: 0 } as const;
  function Menu() {
    return <TuckedTabs entries={[entry]} describe={useTabPresentation("T1", undefined, [], [])} activate={() => {}} />;
  }
  render(<TestWorkspace data={data}><Menu /></TestWorkspace>);
  fireEvent.click(document.querySelector("[data-desk-more]")!);
  const row = document.querySelector<HTMLElement>("[data-tucked-tab]")!;
  expect(row.textContent).toBe("Run details");
  expect(row.title).toBe("Run #11 · Morning report");
  expect(row.getAttribute("aria-label")).toBe("Run details · Run #11 · Morning report");
});

test("a crowded row tucks tabs away from its end and keeps the selected one", () => {
  const row = (selected: string) => ["a", "b", "c", "d"].map(id => ({ id, width: id === selected ? 100 : 30, selected: id === selected }));

  expect(tabsToTuck(row("d"), 190, 30)).toEqual([]);
  // +N takes room of its own, so two tabs give theirs up.
  expect(tabsToTuck(row("d"), 170, 30)).toEqual(["c", "b"]);
  expect(tabsToTuck(row("a"), 170, 30)).toEqual(["d", "c"]);
  // Nothing but the selected tab is left when even it has no room.
  expect(tabsToTuck(row("b"), 40, 30)).toEqual(["d", "c", "a"]);
  // The tabs already tucked stay so while one in sight is chosen; one chosen from among them takes another's place.
  const even = (selected: string) => ["a", "b", "c", "d"].map(id => ({ id, width: 60, selected: id === selected }));
  const tucked = tabsToTuck(even("d"), 150, 30);
  expect(tucked).toEqual(["c", "b"]);
  expect(tabsToTuck(even("a"), 150, 30, tucked)).toEqual(tucked);
  expect(tabsToTuck(even("c"), 150, 30, tucked)).toEqual(["b", "d"]);
  // The desk's own tab stays while the one item left beside it can give the room.
  const own = { id: "history", width: 66, selected: false }, item = (id: string) => ({ id, width: 100, give: 20, selected: id === "b" });
  expect(tabsToTuck([own, item("a"), item("b")], 180, 30)).toEqual(["a"]);
  expect(tabsToTuck([own, item("b")], 146, 30)).toEqual([]);
  expect(tabsToTuck([own, item("b")], 145, 30)).toEqual(["history"]);
});

test("closing the tabs beside one leaves its History and the other pane, and shows it where the closed one was", () => {
  const url = new URL("/?task=T1", location.origin);
  url.searchParams.set("view", "T1/notes.md");
  history.replaceState(null, "", url);
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement("T1", false);
    return null;
  }
  render(<TestWorkspace data={screenData(tree({ tasks: [dto({ id: "T1" })] }))}><DeskHost /></TestWorkspace>);
  const layout = defaultLayout();
  const place = (tabs: typeof emptyTabs, ref: Parameters<typeof openTab>[2], at: "center.top" | "right.top", now: number) =>
    openTab(layout, tabs, ref, { at, now }).tabs;
  let tabs = place(emptyTabs, { kind: "deliverable", deliverableId: "D3" }, "center.top", 1);
  tabs = place(tabs, deliverable, "center.top", 2);
  tabs = place(tabs, { kind: "deliverable", deliverableId: "D2" }, "right.top", 3);
  tabs = place(tabs, file, "center.top", 4);
  useDeskTabs.setState({ tasks: { T1: tabs } });
  const desk = () => useDeskTabs.getState().tasks.T1!;
  const kept = desk().open.find(tab => tab.id === "deliverable:D1")!;

  act(() => closeDeskTabsBeside("T1", kept, desk().open.filter(tab => tab.id === "deliverable:D3" || tab.id === "file:notes.md")));

  expect(tabsAt(layout, desk(), "center.top").map(tab => tab.id)).toEqual(["history", "deliverable:D1"]);
  expect(shownAt(layout, desk(), "center.top")?.id).toBe("deliverable:D1");
  expect(tabsAt(layout, desk(), "right.top").map(tab => tab.id)).toEqual(["deliverable:D2"]);
  expect(new URL(location.href).searchParams.get("view")).not.toBe("T1/notes.md");
});

test("without room for a new column a tab opens over what was pressed, and goes beside it where two already stand", () => {
  const layout = defaultLayout();
  const room = { from: "center.top", newColumn: false } as const;
  const over = openTab(layout, emptyTabs, deliverable, { ...room, now: 1 }).tabs;
  expect(tabsAt(layout, over, "center.top").map(tab => tab.id)).toEqual(["history", "deliverable:D1"]);
  expect(shownAt(layout, over, "center.top")?.id).toBe("deliverable:D1");
  const beside = openTab(layout, emptyTabs, deliverable, { from: "center.top", now: 1 }).tabs;
  expect(placeFor(layout, beside, file, room)).toBe("right.top");
});

test("closing a tab brings back the one it covered, also a History that was never chosen by hand", () => {
  const layout = defaultLayout();
  const room = { from: "center.top", newColumn: false } as const;
  const opened = openTab(layout, emptyTabs, file, { ...room, now: 1 }).tabs;
  // Coming back from another task shows its History.
  const back = { ...opened, shown: { "center.top": "history" } };
  const over = openTab(layout, back, deliverable, { ...room, now: 2 }).tabs;
  expect(tabsAt(layout, over, "center.top").map(tab => tab.id)).toEqual(["history", "file:notes.md", "deliverable:D1"]);
  const closed = closeTab(layout, { T1: over }, "T1", "deliverable:D1").tasks.T1!;
  expect(shownAt(layout, closed, "center.top")?.id).toBe("history");
  // Drawn as one column, the tab covered can have its place in the other.
  const beside = openTab(layout, emptyTabs, deliverable, { from: "center.top", now: 1 }).tabs;
  const folded = openTab(layout, beside, file, { from: "right.top", at: "center.top", oneColumn: true, now: 2 }).tabs;
  const view = drawnDesk(layout, closeTab(layout, { T1: folded }, "T1", "file:notes.md").tasks.T1!, true);
  expect(shownAt(view.layout, view.tabs, "center.top")?.id).toBe("deliverable:D1");
});

function deskOf(oneColumn: boolean) {
  history.replaceState(null, "", "/?task=T1");
  function DeskHost() {
    useUrlBootstrap();
    useDeskPlacement("T1", oneColumn);
    return null;
  }
  render(<TestWorkspace data={screenData(tree({ tasks: [dto({ id: "T1" })] }))}><DeskHost /></TestWorkspace>);
}

test("in one column, closing a chosen tab brings back what was in view, not a tab of the column folded away", () => {
  deskOf(true);
  const layout = defaultLayout();
  const first = openTab(layout, emptyTabs, file, { at: "right.top", now: 1 }).tabs;
  useDeskTabs.setState({ tasks: { T1: openTab(layout, first, deliverable, { at: "right.top", now: 2 }).tabs } });
  const desk = () => drawnDesk(deskLayout.get(), useDeskTabs.getState().tasks.T1!, true);
  const tab = (id: string) => tabsAt(desk().layout, desk().tabs, "center.top").find(tab => tab.id === id)!;
  act(() => activateDeskTab("T1", tab("history")));
  act(() => activateDeskTab("T1", tab("file:notes.md")));
  act(() => closeDeskTab("T1", tab("file:notes.md")));
  expect(shownAt(desk().layout, desk().tabs, "center.top")?.id).toBe("history");
});

test("a column that a link brings starts readable, also under a tab opened maximized", () => {
  deskOf(false);
  const key = "alpacawork.inbox.deskRightWidth";
  try {
    for (const maximize of [false, true]) {
      localStorage.setItem(key, "400");
      useDeskTabs.setState({ tasks: {} });
      act(() => openDeskTab("T1", deliverable, { from: "center.top", maximize }));
      expect(localStorage.getItem(key)).toBe("500");
      deskLayout.set(defaultLayout());
    }
  } finally { localStorage.removeItem(key); }
});

test("a tab keeps where it was read without the desk drawing again for it", () => {
  openDeskTab("T1", deliverable);
  const { store } = deskModel("T1"), id = "deliverable:D1";
  expect(store.getState().tasks.T1!.open.map(tab => tab.id)).toContain(id);
  const { result } = renderHook(() => useDeskTabReading("T1", id)), told = vi.fn(), stop = store.subscribe(told);
  result.current!.note({ scroll: 120 });
  result.current!.note({ kept: { commits: true } });
  expect(told).not.toHaveBeenCalled();
  stop();
  // A tab opened beside it is a change of the desk, which carries the place on.
  openDeskTab("T1", file);
  expect(result.current!.read()).toEqual({ scroll: 120, kept: { commits: true } });
});
