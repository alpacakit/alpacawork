import { createContext, useCallback, useContext, useLayoutEffect, useRef } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { viewerTarget } from "@/domain/viewer-target";
import { currentStepIndex, currentStepKey, navigate } from "@/lib/history";
import { useDeviceValue } from "@/lib/device-storage";
import { useViewStore, type ReaderPane } from "@/state/view-store";
import { closeTab, emptyTabs, moveTab, openTab, resetLayout, restoreMaximize, restoreSlot, settleMaximize, showingTab, shownAt, switchTask, tabsAt, toggleMaximize, trimSplits, visibleSlots, type DeskLayout, type Entry, type MoveTarget, type TaskTabs } from "./desk-layout";
import { deskLayout } from "./desk-preferences";
import { tabAddress, tabFromView, tabId, type Column, type Slot, type TabRef } from "./tab-kinds";

type DeskState = { tasks: Record<string, TaskTabs>; rightVisible: boolean; rightPeek: boolean; peekRequest?: object };
export const useDeskTabs = create<DeskState>(() => ({ tasks: {}, rightVisible: false, rightPeek: false }));
export const DeskTabsContext = createContext(false);

let tick = 0;
let focusedSlot: Slot | undefined;
let lastOpener: HTMLElement | undefined;
const steps = new Map<string, DeskStep>();
let lastStep: DeskStep | undefined;

const slotOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>("[data-desk-slot]")?.dataset.deskSlot as Slot | undefined : undefined;

function focusSlot(at: Slot | undefined) {
  if (!at) return;
  requestAnimationFrame(() => document.querySelector<HTMLElement>(
    `[data-desk-slot="${at}"] [role="tab"][aria-selected="true"]`,
  )?.focus({ preventScroll: true }));
}

type DeskPlace = { task: string; pane: ReaderPane; view: string | null; event: string | null; path?: string };
type DeskStep = {
  task: string;
  id: string;
  from?: Slot;
  opener?: HTMLElement;
  maximizedBefore: Slot | null;
  maximizedAfter: Slot | null;
};

function recordDeskStep(key: string | null, step: DeskStep) {
  lastStep = step;
  if (key) steps.set(key, step);
}

/** Restore or reapply the maximize transition that a step made; steps that did not change maximize leave layout untouched. */
function stepMaximize(layout: DeskLayout, task: TaskTabs, step: DeskStep | undefined, target: "before" | "after"): DeskLayout {
  if (!step || step.maximizedBefore === step.maximizedAfter) return layout;
  const slot = target === "before" ? step.maximizedBefore : step.maximizedAfter;
  if (!slot) return restoreMaximize(layout);
  return tabsAt(layout, task, slot).length
    ? (layout.maximized === slot ? layout : { ...layout, maximized: slot })
    : restoreMaximize(layout);
}
function addressTab(task: string, tab: { ref: TabRef } | undefined) {
  const { pane, view, path } = tab ? tabAddress(task, tab.ref) : { pane: "task", view: null, path: undefined } as const;
  const reader = useViewStore.getState();
  if (reader.reader.pane === pane && reader.view === view && (path === undefined || reader.filePath?.path === path) && !reader.event) return;
  if (view) reader.setView(view, pane);
  else if (path !== undefined) reader.setFilePath(task, path);
  else reader.setReaderPane(pane);
}

function selectDeskTab(task: string, tab: Entry) {
  const state = useDeskTabs.getState();
  const layout = deskLayout.get();
  const current = state.tasks[task] ?? emptyTabs;
  const next = openTab(layout, current, tab.ref, { from: tab.at, rightVisible: state.rightVisible, now: ++tick });
  applyLayout({ layout: next.layout, tasks: state.tasks[task] === next.tabs ? state.tasks : { ...state.tasks, [task]: next.tabs } });
}

export function activateDeskTab(task: string, tab: Entry) {
  navigate(() => {
    const state = useDeskTabs.getState();
    selectDeskTab(task, tab);
    if (tab.ref.kind === "overview") return;
    if (tab.ref.kind === "history") {
      const addressed = state.tasks[task]?.open.find((entry) => entry.id === urlTabId(task));
      if (addressed?.at && addressed.at !== tab.at) return;
    }
    addressTab(task, tab);
  }, { bound: true });
}

function revealHiddenTab(task: string, id: string) {
  const { rightVisible, tasks } = useDeskTabs.getState();
  const tabs = tasks[task];
  if (!tabs || rightVisible) return;
  const layout = deskLayout.get();
  const entry = tabs.open.find((entry) => entry.id === id);
  if (entry?.at?.startsWith("right.") && !visibleSlots(layout, tabs, false).includes(entry.at)) {
    useDeskTabs.setState({ peekRequest: {} });
  }
}

function shownMatchingTab(layout: DeskLayout, tabs: TaskTabs, task: string, ref: TabRef, rightVisible: boolean) {
  const id = tabId(ref);
  const desired = tabAddress(task, ref);
  return showingTab(layout, tabs, rightVisible, (candidate) => {
    if (tabId(candidate) !== id) return false;
    const address = tabAddress(task, candidate);
    return address.pane === desired.pane && address.view === desired.view && address.path === desired.path;
  });
}

export function openDeskTab(task: string, ref: TabRef, options?: { maximize?: boolean }) {
  const state = useDeskTabs.getState();
  const maximize = !!options?.maximize;
  if (!maximize && !state.tasks[task]) return;
  const current = state.tasks[task] ?? emptyTabs;
  const layout = deskLayout.get();
  const shown = shownMatchingTab(layout, current, task, ref, state.rightVisible || state.rightPeek);
  if (shown && (!maximize || layout.maximized === shown.at)) return;
  const next = openTab(layout, current, ref, { from: focusedSlot, rightVisible: state.rightVisible, now: ++tick, maximize });
  applyLayout({ layout: next.layout, tasks: state.tasks[task] === next.tabs ? state.tasks : { ...state.tasks, [task]: next.tabs } });
  const id = tabId(ref);
  recordDeskStep(currentStepKey(), {
    task,
    id,
    from: focusedSlot,
    opener: lastOpener,
    maximizedBefore: layout.maximized,
    maximizedAfter: next.layout.maximized,
  });
  if (!maximize) revealHiddenTab(task, id);
}

export function closeDeskTab(task: string, tab: Entry) {
  navigate(() => {
    const layout = deskLayout.get();
    const { tasks } = useDeskTabs.getState();
    const change = closeTab(layout, tasks, task, tab.id);
    applyLayout(change);
    if (urlTabId(task) === tab.id) addressTab(task, shownAt(change.layout, change.tasks[task]!, tab.at));
    focusSlot(tab.at);
  }, { bound: true });
}

function urlTabId(task: string) {
  const { reader, view, filePath } = useViewStore.getState();
  return tabFromView(task, reader.pane, view, filePath?.path)?.id;
}

function applyLayout(change: ReturnType<typeof resetLayout>, task?: string) {
  const layout = task ? settleMaximize(change.layout, change.tasks[task] ?? emptyTabs) : change.layout;
  if (layout !== deskLayout.get()) deskLayout.set(layout);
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

function applyArrangement(change: ReturnType<typeof resetLayout>, task: string | null) {
  const current = useDeskTabs.getState();
  const addressed = task ? current.tasks[task]?.open.find((entry) => entry.id === urlTabId(task)) : undefined;
  applyLayout(change);
  if (!task || !addressed || change.tasks[task]?.open.some((entry) => entry.id === addressed.id)) return;
  const next = change.tasks[task] ?? emptyTabs;
  const at = addressed.at && visibleSlots(change.layout, next, current.rightVisible).includes(addressed.at)
    ? addressed.at : change.layout.home[addressed.ref.kind];
  addressTab(task, shownAt(change.layout, next, at));
}

export function moveDeskTab(task: string, id: string, target: MoveTarget) {
  navigate(() => {
    const layout = deskLayout.get();
    const state = useDeskTabs.getState();
    const change = moveTab(layout, state.tasks, task, id, target);
    applyArrangement(change, task);
    const moved = change.tasks[task]?.open.find((entry) => entry.id === id);
    if (moved && !("merge" in target) && moved.ref.kind !== "history" && moved.ref.kind !== "overview") addressTab(task, moved);
    focusDeskTab(id);
  }, { bound: true, write: "over" });
}

export function keepSplit(column: Column, ratio: number) {
  const layout = deskLayout.get();
  if (layout.split[column] !== null) deskLayout.set({ ...layout, split: { ...layout.split, [column]: ratio } });
}

export function toggleDeskMaximize(at: Slot) {
  const next = toggleMaximize(deskLayout.get(), at);
  deskLayout.set(next);
  requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>(`[data-desk-slot="${at}"] [data-desk-maximize]`)?.focus({ preventScroll: true });
  });
}

export function restoreDeskMaximize() {
  const layout = deskLayout.get();
  const next = restoreMaximize(layout);
  if (next !== layout) deskLayout.set(next);
}

export function resetDeskLayout(id: string) {
  navigate(() => applyArrangement(resetLayout(useDeskTabs.getState().tasks), useViewStore.getState().selected), { bound: true, write: "over" });
  focusDeskTab(id);
}

export function useDeskNavigation(active: boolean, rightVisible: boolean, task: string | null, pane: ReaderPane, view: string | null, event: string | null, path?: string) {
  const before = useRef<DeskPlace | null>(null);
  const lastIndex = useRef<number | undefined>(undefined);
  const traversed = useRef(false);

  useLayoutEffect(() => {
    if (!active) return;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const note = (event: Event) => {
      focusedSlot = slotOf(event.target);
      lastOpener = event.target instanceof HTMLElement ? event.target : undefined;
    };
    document.addEventListener("pointerdown", note, options);
    document.addEventListener("focusin", note, options);
    window.addEventListener("popstate", () => { traversed.current = true; }, options);
    return () => { listeners.abort(); focusedSlot = undefined; lastOpener = undefined; steps.clear(); lastStep = undefined; };
  }, [active]);

  useLayoutEffect(() => {
    if (useDeskTabs.getState().rightVisible !== rightVisible) useDeskTabs.setState({ rightVisible });
    const index = currentStepIndex();
    const prevIndex = lastIndex.current;
    lastIndex.current = index;
    if (!active || !task) {
      // Leaving the desk (e.g. Back to the taskless root after ⤢ from the coordinator) skips the
      // same-task restore path below, so undo any maximize that the leaving step introduced.
      if (lastStep) {
        const current = deskLayout.get();
        const next = stepMaximize(current, useDeskTabs.getState().tasks[lastStep.task] ?? emptyTabs, lastStep, "before");
        if (next !== current) deskLayout.set(next);
      }
      before.current = null;
      lastStep = undefined;
      return;
    }
    const previous = before.current;
    before.current = { task, pane, view, event, path };
    const direction = prevIndex !== undefined && index !== undefined ? index - prevIndex : undefined;
    const goBack = direction !== undefined ? direction < 0 : traversed.current;
    const key = currentStepKey();
    const remembered = key ? steps.get(key) : undefined;
    const traversing = goBack || !!(remembered && traversed.current);
    traversed.current = false;
    if (!traversing && previous?.task === task && previous.pane === pane && previous.view === view && previous.event === event && previous.path === path) return;
    const state = useDeskTabs.getState();
    let allTabs = state.tasks;
    const saved = deskLayout.get();
    let layout = previous ? saved : trimSplits(saved, allTabs);
    let tabs = allTabs[task] ?? emptyTabs;
    const sameTask = previous?.task === task;
    if (previous && !sameTask) tabs = switchTask(layout, allTabs[previous.task] ?? emptyTabs, tabs);
    const ref = tabFromView(task, pane, view, path);
    const leaving = lastStep;
    const leaver = tabs.open.find((entry) => entry.id === leaving?.id);
    const restore = sameTask && (goBack || (!ref && !event && (previous.pane !== "task" || previous.view !== null)));
    if (restore && leaving?.task === task && leaving.id !== ref?.id && leaver?.at
      && shownAt(layout, tabs, leaver.at)?.id === leaver.id) {
      const change = restoreSlot(layout, { ...allTabs, [task]: tabs }, task, leaver.at, leaver.id);
      allTabs = change.tasks;
      tabs = allTabs[task]!;
      layout = stepMaximize(change.layout, tabs, leaving, "before");
      if (leaving.opener?.isConnected && leaving.opener.getClientRects().length) requestAnimationFrame(() => leaving.opener?.focus({ preventScroll: true }));
      else focusSlot(leaving.from);
    }
    let opened = false;
    if (ref) {
      const from = sameTask ? (traversing ? remembered?.from : focusedSlot) : undefined;
      const beforeMaximize = layout.maximized;
      const alreadyShown = !!shownMatchingTab(layout, tabs, task, ref, true);
      // A task switch has already resolved what each slot should show. Only an explicit link into it overrides that.
      if (!alreadyShown && (sameTask || view !== null || !previous || useViewStore.getState().reader.entry === "navigation")) {
        const next = openTab(layout, tabs, ref, { from, rightVisible, now: ++tick });
        layout = next.layout;
        tabs = next.tabs;
        opened = sameTask;
      }
      if (traversing && remembered?.id === ref.id) {
        if (!goBack) layout = stepMaximize(layout, tabs, remembered, "after");
        lastStep = remembered;
      } else {
        // openDeskTab already opened the tab and recorded its maximize transition synchronously
        // before this effect ran (and is the only writer when the URL does not change). Keep
        // that record instead of overwriting maximizedBefore when this effect did not open it.
        const existing = key ? steps.get(key) : lastStep;
        if (!opened && existing?.task === task && existing.id === ref.id && existing.maximizedAfter === layout.maximized) {
          lastStep = existing;
        } else {
          recordDeskStep(key, {
            task,
            id: ref.id,
            from,
            opener: lastOpener,
            maximizedBefore: beforeMaximize,
            maximizedAfter: layout.maximized,
          });
        }
      }
    } else {
      lastStep = undefined;
      // Jumps to a History row must reveal History at its current placement.
      if (event || view !== null) {
        const next = openTab(layout, tabs, { kind: "history" }, { rightVisible, now: ++tick });
        layout = next.layout;
        tabs = next.tabs;
      }
    }
    const nextTasks = allTabs[task] === tabs ? allTabs : { ...allTabs, [task]: tabs };
    applyLayout({ layout: trimSplits(layout, nextTasks), tasks: nextTasks }, task);
    if (ref && opened) revealHiddenTab(task, ref.id);
  }, [active, task, pane, view, event, path, rightVisible]);

  return useCallback((entry: Entry) => {
    if (!task) return;
    const leaving = lastStep;
    const restored = restoreSlot(deskLayout.get(), useDeskTabs.getState().tasks, task, entry.at, entry.id);
    const taskTabs = restored.tasks[task] ?? emptyTabs;
    const layout = leaving?.task === task && leaving.id === entry.id
      ? stepMaximize(restored.layout, taskTabs, leaving, "before")
      : restored.layout;
    applyLayout({ layout, tasks: restored.tasks });
    if (urlTabId(task) === entry.id) navigate(() => addressTab(task, shownAt(layout, taskTabs, entry.at)), { bound: true, write: "over" });
    if (leaving?.id === entry.id && leaving.opener?.isConnected) requestAnimationFrame(() => leaving.opener?.focus({ preventScroll: true }));
    else focusSlot(leaving?.from ?? entry.at);
  }, [task]);
}

export function useDeskPeekVisibility(peek: boolean) {
  useLayoutEffect(() => {
    if (!peek) return;
    useDeskTabs.setState({ rightPeek: true });
    return () => useDeskTabs.setState({ rightPeek: false });
  }, [peek]);
}

/** Use the selected desk tabs, or the URL for content drawn by the reader itself. */
export function useVisibleTaskTab<T>(task: string | null | undefined, select: (ref: TabRef) => T | undefined) {
  const desk = useContext(DeskTabsContext);
  const current = useViewStore((state) => !!task && state.selected === task && state.reader.open);
  const layout = useDeviceValue(deskLayout);
  const reader = useViewStore(useShallow((state): { value?: T; host?: "files" | "history" } => {
    if (!task || state.selected !== task) return {};
    const tab = tabFromView(task, state.reader.pane, state.view);
    const target = state.view && viewerTarget(state.view);
    const file = target && target.kind === "file" && target.owner === task
      ? select({ kind: "file", path: target.path }) : undefined;
    if (!desk) return { value: file ?? select(tab ?? { kind: "history" }) };
    // A patch or a link directly into Files can open a reader overlay without creating a file tab.
    if (file !== undefined && (!tab || tab.kind === "files")) {
      return { value: file, host: tab ? "files" : "history" };
    }
    return {};
  }));
  const entry = useDeskTabs((state) => {
    if (!desk || !current || !task) return undefined;
    return showingTab(layout, state.tasks[task] ?? emptyTabs, state.rightVisible || state.rightPeek, (ref) => select(ref) !== undefined);
  });
  const readerShown = useDeskTabs((state) => {
    if (!desk) return true;
    return !!(current && task && reader.host
      && showingTab(layout, state.tasks[task] ?? emptyTabs, state.rightVisible || state.rightPeek, (ref) => ref.kind === reader.host));
  });
  return { value: entry ? select(entry.ref) : readerShown ? reader.value : undefined, entry };
}
