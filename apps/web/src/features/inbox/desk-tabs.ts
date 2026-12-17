import { useLayoutEffect, useRef } from "react";
import { create } from "zustand";
import { currentStepKey, navigate } from "@/lib/history";
import { useNarrow, useViewStore, type ReaderPane } from "@/state/view-store";
import { closeTab, emptyTabs, moveTab, openTab, resetLayout, restoreSlot, shownAt, switchTask, trimSplits, visibleSlots, type Entry, type MoveTarget, type TaskTabs } from "./desk-layout";
import { deskLayout } from "./desk-preferences";
import { tabAddress, tabFromView, type Slot } from "./tab-kinds";

type DeskState = { tasks: Record<string, TaskTabs>; rightVisible: boolean };
export const useDeskTabs = create<DeskState>(() => ({ tasks: {}, rightVisible: false }));

let tick = 0;
let focusedSlot: Slot | undefined;

const slotOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>("[data-desk-slot]")?.dataset.deskSlot as Slot | undefined : undefined;

function setTask(task: string, tabs: TaskTabs) {
  useDeskTabs.setState(({ tasks }) => ({ tasks: { ...tasks, [task]: tabs } }));
}

function focusSlot(at: Slot | undefined) {
  if (!at) return;
  requestAnimationFrame(() => document.querySelector<HTMLElement>(
    `[data-desk-slot="${at}"] [role="tab"][aria-selected="true"]`,
  )?.focus({ preventScroll: true }));
}

type DeskPlace = { task: string; pane: ReaderPane; view: string | null; event: string | null };
type DeskStep = { task: string; id: string; from?: Slot; opener?: HTMLElement };
let explicitTab: string | undefined;

function addressTab(task: string, tab: Entry | undefined) {
  const { pane, view } = tab ? tabAddress(task, tab.ref) : { pane: "task", view: null } as const;
  const reader = useViewStore.getState();
  explicitTab = tab?.id;
  if (view) reader.setView(view, pane);
  else if (reader.reader.pane !== pane || reader.view) reader.setReaderPane(pane);
}

export function activateDeskTab(task: string, tab: Entry) {
  navigate(() => {
    const state = useDeskTabs.getState();
    setTask(task, openTab(deskLayout.get(), state.tasks[task] ?? emptyTabs, tab.ref, {
      from: tab.at, rightVisible: state.rightVisible, now: ++tick,
    }));
    addressTab(task, tab);
  }, { bound: true });
}

export function closeDeskTab(task: string, tab: Entry) {
  navigate(() => {
    const layout = deskLayout.get();
    const { tasks } = useDeskTabs.getState();
    const tabs = tasks[task] ?? emptyTabs;
    const next = closeTab(layout, tabs, tab.id);
    setTask(task, next);
    const trimmed = trimSplits(layout, useDeskTabs.getState().tasks);
    if (trimmed !== layout) deskLayout.set(trimmed);
    if (tabFromView(task, useViewStore.getState().reader.pane, useViewStore.getState().view)?.id === tab.id) {
      addressTab(task, shownAt(layout, next, tab.at));
    }
    focusSlot(tab.at);
  }, { bound: true });
}

function applyLayout(change: ReturnType<typeof resetLayout>) {
  if (change.layout !== deskLayout.get()) deskLayout.set(change.layout);
  if (change.tasks !== useDeskTabs.getState().tasks) useDeskTabs.setState({ tasks: change.tasks });
}

export function focusDeskTab(id: string) {
  requestAnimationFrame(() => {
    const key = CSS.escape(id);
    const tab = [...document.querySelectorAll<HTMLElement>(`[data-desk-tab="${key}"] [role="tab"], [data-desk-strip-tab="${key}"]`)]
      .find((element) => element.getClientRects().length);
    tab?.focus({ preventScroll: true });
  });
}

export function moveDeskTab(task: string, id: string, target: MoveTarget) {
  applyLayout(moveTab(deskLayout.get(), useDeskTabs.getState().tasks, task, id, target));
  focusDeskTab(id);
}

export function resetDeskLayout(id: string) {
  applyLayout(resetLayout(useDeskTabs.getState().tasks));
  focusDeskTab(id);
}

export function useDeskNavigation(active: boolean, rightVisible: boolean, task: string | null, pane: ReaderPane, view: string | null, event: string | null) {
  const before = useRef<DeskPlace | null>(null);
  const steps = useRef(new Map<string, DeskStep>());
  const lastStep = useRef<DeskStep | undefined>(undefined);
  const traversed = useRef(false);
  const opener = useRef<HTMLElement | undefined>(undefined);

  useLayoutEffect(() => {
    if (!active) return;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const note = (event: Event) => {
      focusedSlot = slotOf(event.target);
      opener.current = event.target instanceof HTMLElement ? event.target : undefined;
    };
    document.addEventListener("pointerdown", note, options);
    document.addEventListener("focusin", note, options);
    window.addEventListener("popstate", () => { traversed.current = true; }, options);
    return () => { listeners.abort(); focusedSlot = undefined; };
  }, [active]);

  useLayoutEffect(() => {
    if (useDeskTabs.getState().rightVisible !== rightVisible) useDeskTabs.setState({ rightVisible });
    if (!active || !task) {
      before.current = null;
      lastStep.current = undefined;
      return;
    }
    const previous = before.current;
    before.current = { task, pane, view, event };
    const traversing = traversed.current;
    traversed.current = false;
    const picked = explicitTab;
    explicitTab = undefined;
    if (!traversing && previous?.task === task && previous.pane === pane && previous.view === view && previous.event === event) return;
    const state = useDeskTabs.getState();
    const layout = deskLayout.get();
    let tabs = state.tasks[task] ?? emptyTabs;
    const sameTask = previous?.task === task;
    if (previous && !sameTask) tabs = switchTask(layout, state.tasks[previous.task] ?? emptyTabs, tabs);
    const ref = tabFromView(task, pane, view);
    const key = currentStepKey();
    const leaving = lastStep.current;
    const restore = sameTask && !picked && (traversing || (!ref && !!previous.view && !event));
    if (restore && leaving?.task === task && leaving.id !== ref?.id) {
      const at = tabs.open.find((tab) => tab.id === leaving.id)?.at;
      if (at) tabs = restoreSlot(layout, tabs, at, leaving.id);
      if (leaving.opener?.isConnected) requestAnimationFrame(() => leaving.opener?.focus({ preventScroll: true }));
      else focusSlot(leaving.from);
    }
    if (ref && picked !== ref.id) {
      const remembered = key ? steps.current.get(key) : undefined;
      const visible = visibleSlots(layout, tabs, rightVisible);
      const from = sameTask && !traversing && focusedSlot
        && (visible.includes(focusedSlot) || rightVisible || focusedSlot.startsWith("right.")) ? focusedSlot : undefined;
      // A task switch has already resolved what each slot should show. Only an explicit link into it overrides that.
      if (sameTask || view !== null || !previous || useViewStore.getState().reader.entry === "navigation") {
        tabs = openTab(layout, tabs, ref, { from, rightVisible, now: ++tick });
      }
      const step = traversing && remembered?.id === ref.id ? remembered : { task, id: ref.id, from, opener: opener.current };
      lastStep.current = step;
      if (key) steps.current.set(key, step);
    } else if (ref && picked) {
      lastStep.current = { task, id: picked, from: focusedSlot, opener: opener.current };
    } else {
      lastStep.current = undefined;
      // Jumps to a History row must reveal History at its current placement.
      if (event || view !== null) tabs = openTab(layout, tabs, { kind: "history" }, { rightVisible, now: ++tick });
    }
    setTask(task, tabs);
  }, [active, task, pane, view, event, rightVisible]);

  return (entry: Entry) => {
    if (!task) return;
    const leaving = lastStep.current;
    const layout = deskLayout.get();
    const tabs = useDeskTabs.getState().tasks[task] ?? emptyTabs;
    const next = restoreSlot(layout, tabs, entry.at, entry.id);
    setTask(task, next);
    if (tabFromView(task, pane, view)?.id === entry.id) navigate(() => addressTab(task, shownAt(layout, next, entry.at)), { bound: true, write: "over" });
    if (leaving?.id === entry.id && leaving.opener?.isConnected) requestAnimationFrame(() => leaving.opener?.focus({ preventScroll: true }));
    else focusSlot(leaving?.from ?? entry.at);
  };
}

/** Content already visible on the desk, when the right column is docked. */
export function useShowingTab(task: string | null | undefined, id: string): Slot | undefined {
  const narrow = useNarrow();
  return useDeskTabs((state) => {
    if (narrow) return undefined;
    const tabs = task ? state.tasks[task] : undefined;
    if (!tabs) return undefined;
    const layout = deskLayout.get();
    return visibleSlots(layout, tabs, state.rightVisible).find((at) => shownAt(layout, tabs, at)?.id === id);
  });
}
