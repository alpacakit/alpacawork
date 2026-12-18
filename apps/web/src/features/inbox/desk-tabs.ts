import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { viewerTarget } from "@/domain/viewer-target";
import { navigate } from "@/lib/history";
import { reducedMotion } from "@/lib/motion";
import { faceOf, isNarrow, readerOn, useViewStore, type Navigation } from "@/state/view-store";
import { closeTab, columnOf, deskFromStep, deskStepOf, emptyTabs, moveTab, openTab, placeFor, resetLayout, restoreMaximize, settleMaximize, showingTab, shownAt, slots, switchTask, toggleMaximize, trimSplits, visibleSlots, type DeskStep, type Entry, type MoveTarget, type TaskTabs } from "./desk-layout";
import { deskLayout } from "./desk-preferences";
import { tabAddress, tabFromView, tabId, type Column, type Slot, type TabRef } from "./tab-kinds";

type DeskState = { tasks: Record<string, TaskTabs>; rightVisible: boolean; rightPeek: boolean; peekRequest?: object };
export const useDeskTabs = create<DeskState>(() => ({ tasks: {}, rightVisible: false, rightPeek: false }));
export const DeskTabsContext = createContext(false);

let tick = 0;
let focusedSlot: Slot | undefined;

const slotOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>("[data-desk-slot]")?.dataset.deskSlot as Slot | undefined : undefined;

function focusSlot(at: Slot | undefined) {
  if (!at) return;
  requestAnimationFrame(() => document.querySelector<HTMLElement>(
    `[data-desk-slot="${at}"] [role="tab"][aria-selected="true"]`,
  )?.focus({ preventScroll: true }));
}

function addressTab(task: string, tab: { ref: TabRef } | undefined) {
  const { pane, view, path } = tab ? tabAddress(task, tab.ref) : { pane: "task", view: null, path: undefined } as const;
  const reader = useViewStore.getState();
  if (reader.reader.pane === pane && reader.view === view && (path === undefined || reader.filePath?.path === path) && !reader.event) return;
  if (view) reader.setView(view, pane);
  else if (path !== undefined) reader.setFilePath(task, path);
  else reader.setReaderPane(pane);
}

/** Keep the source tab at its new place in the document and bring History forward if it is covered. */
export function showDeskHistoryFrom(task: string, source: TabRef) {
  const state = useDeskTabs.getState();
  const tabs = state.tasks[task] ?? emptyTabs;
  const id = tabId(source);
  const addressed = urlTabId(task);
  const shown = (kind: string) => {
    const current = useDeskTabs.getState();
    return showingTab(deskLayout.get(), current.tasks[task] ?? emptyTabs,
      current.rightVisible || current.rightPeek, ref => tabId(ref) === kind);
  };
  const open = tabs.open.map(entry => entry.id === id ? { ...entry, ref: source } : entry);
  useDeskTabs.setState({ tasks: { ...state.tasks, [task]: { ...tabs, open } } });
  if (!shown("history")) openDeskTab(task, { kind: "history" });
  if (addressed === id || (addressed && !shown(addressed))) addressTab(task, shown(addressed));
}

function selectDeskTab(task: string, tab: Entry) {
  const state = useDeskTabs.getState();
  const layout = deskLayout.get();
  const current = state.tasks[task] ?? emptyTabs;
  const options = { from: tab.at, rightVisible: state.rightVisible };
  const opened = openTab(layout, current, tab.ref, { ...options, now: ++tick });
  applyLayout({ layout: opened.layout, tasks: state.tasks[task] === opened.tabs ? state.tasks : { ...state.tasks, [task]: opened.tabs } });
}

export function openDeskTab(task: string, ref: TabRef, options: { maximize?: boolean; sameTask?: boolean } = {}) {
  const state = useDeskTabs.getState();
  const layout = deskLayout.get();
  const current = state.tasks[task] ?? emptyTabs;
  const opened = openTab(layout, current, ref, {
    from: options.sameTask ? focusedSlot : undefined,
    rightVisible: state.rightVisible,
    now: ++tick,
    maximize: options.maximize,
  });
  const nextTasks = state.tasks[task] === opened.tabs ? state.tasks : { ...state.tasks, [task]: opened.tabs };
  applyLayout({ layout: trimSplits(opened.layout, nextTasks), tasks: nextTasks });
  revealHiddenTab(task, tabId(ref));
}

export function activateDeskTab(task: string, tab: Entry) {
  navigate(() => {
    const state = useDeskTabs.getState();
    selectDeskTab(task, tab);
    if (tab.ref.kind === "history" || tab.ref.kind === "overview") {
      const addressed = state.tasks[task]?.open.find((entry) => entry.id === urlTabId(task));
      const addressedElsewhere = addressed && addressed.at !== tab.at;
      const unaddressedOverview = !addressed && tab.ref.kind === "overview";
      if (addressedElsewhere || unaddressedOverview) return;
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

export function reopenDeskTab(task: string, id: string) {
  const state = useDeskTabs.getState();
  const tabs = state.tasks[task];
  if (!tabs || showingTab(deskLayout.get(), tabs, state.rightVisible || state.rightPeek, (ref) => tabId(ref) === id)) return;
  const entry = tabs.open.find((tab) => tab.id === id);
  if (!entry?.at) return;
  selectDeskTab(task, { ...entry, at: entry.at });
  revealHiddenTab(task, id);
}

export function closeDeskTab(task: string, tab: Entry) {
  navigate(() => {
    const layout = deskLayout.get();
    const { tasks } = useDeskTabs.getState();
    const change = closeTab(layout, tasks, task, tab.id);
    applyLayout(change);
    if (urlTabId(task) === tab.id) addressTab(task, shownAt(change.layout, change.tasks[task]!, tab.at));
    focusSlot(tab.at);
  }, { bound: true, write: "over" });
}

function urlTabId(task: string) {
  const { reader, view, filePath } = useViewStore.getState();
  return tabFromView(task, reader.pane, view, filePath?.path)?.id;
}

function applyLayout(change: ReturnType<typeof resetLayout>, task?: string, placed?: Slot) {
  const layout = task ? settleMaximize(change.layout, change.tasks[task] ?? emptyTabs, placed) : change.layout;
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
  navigate(() => {
    const next = toggleMaximize(deskLayout.get(), at);
    deskLayout.set(next);
  }, { bound: true, write: "over" });
  requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>(`[data-desk-slot="${at}"] [data-desk-maximize]`)?.focus({ preventScroll: true });
  });
}

export function restoreDeskMaximize() {
  navigate(() => {
    const layout = deskLayout.get();
    const next = restoreMaximize(layout);
    if (next !== layout) deskLayout.set(next);
  }, { bound: true, write: "over" });
}

export function resetDeskLayout(id: string) {
  navigate(() => applyArrangement(resetLayout(useDeskTabs.getState().tasks), useViewStore.getState().selected), { bound: true, write: "over" });
  focusDeskTab(id);
}

/** The desktop layout supplies placement context for new openings, before their history entry is written. */
export function useDeskPlacement(rightVisible: boolean) {
  useLayoutEffect(() => {
    useDeskTabs.setState({ rightVisible });
    return () => useDeskTabs.setState({ rightVisible: false });
  }, [rightVisible]);

  useLayoutEffect(() => {
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const note = (event: Event) => { focusedSlot = slotOf(event.target); };
    document.addEventListener("pointerdown", note, options);
    document.addEventListener("focusin", note, options);
    return () => { listeners.abort(); focusedSlot = undefined; };
  }, []);
}

function deskTask(navigation: Navigation) {
  return !isNarrow() && faceOf(navigation) === "use" ? navigation.task : null;
}

function clearDeskMaximize(navigation: Navigation) {
  if (isNarrow()) return;
  // A task entry whose task is still being resolved has no desk yet; keep the maximize for it.
  if (faceOf(navigation) === "use" && readerOn(navigation)) return;
  const layout = deskLayout.get();
  const next = restoreMaximize(layout);
  if (next !== layout) deskLayout.set(next);
}

export function captureDesk(navigation: Navigation): DeskStep | undefined {
  const task = deskTask(navigation);
  if (!task) return;
  return deskStepOf(deskLayout.get(), task, useDeskTabs.getState().tasks[task] ?? emptyTabs);
}

/** Draw attention to the panes whose displayed task or tab changed on a history move. */
export function flashDeskChange(before: DeskStep | undefined, after: DeskStep | undefined) {
  if (!after || reducedMotion()) return;
  const changed = slots.filter(slot => after.shown[slot] &&
    (before?.task !== after.task || before.shown[slot] !== after.shown[slot]));
  if (!changed.length) return;
  requestAnimationFrame(() => {
    for (const slot of changed) {
      const pane = document.querySelector<HTMLElement>(`[data-desk-slot="${slot}"]`);
      if (!pane?.getClientRects().length || pane.closest("[inert]")) continue;
      pane.animate([
        { outline: "2px solid var(--working)", outlineOffset: "-2px" },
        { outlineColor: "transparent", outlineOffset: "-2px" },
      ], { duration: 550, easing: "ease-out" });
    }
  });
}

const addressedTab = ({ pane, view, path, event }: Navigation, task: string) =>
  tabFromView(task, pane, view, path ?? undefined) ?? (event || view !== null ? { kind: "history" } as const : null);

/** Rebuild the desktop view from an entry, including entries with the same URL. */
export function showDesk(navigation: Navigation, step?: DeskStep) {
  const task = deskTask(navigation);
  if (!task) {
    clearDeskMaximize(navigation);
    return;
  }
  const { tasks, rightVisible } = useDeskTabs.getState();
  const layout = deskLayout.get();
  const addressed = addressedTab(navigation, task);
  const hasStep = step?.task === task;
  // A row beneath a tab does not replace the tab the entry selected.
  const ref = hasStep && addressed?.kind === "history" ? null : addressed;
  const saved = hasStep ? step : deskStepOf(layout, task, emptyTabs);
  const desiredMax = saved.maximized && (!saved.maximized.endsWith(".bottom") || layout.split[columnOf(saved.maximized)] !== null)
    ? saved.maximized : null;
  const nextLayout = layout.maximized === desiredMax ? layout : { ...layout, maximized: desiredMax };
  const tabs = deskFromStep(nextLayout, tasks[task] ?? emptyTabs, saved, ref, { rightVisible });
  const at = !hasStep && ref ? tabs.open.find(tab => tab.id === tabId(ref))?.at : undefined;
  applyLayout({ layout: nextLayout, tasks: { ...tasks, [task]: tabs } }, task, at ?? undefined);
  if (ref) revealHiddenTab(task, tabId(ref));
}

/** Settle a new opening synchronously, so its entry captures the desktop selection that it displays. */
export function changeDesk(before: Navigation, after: Navigation, linked: boolean) {
  const task = deskTask(after);
  if (!task) {
    clearDeskMaximize(after);
    return;
  }
  const previous = deskTask(before);
  const sameTask = previous === task;
  const { tasks, rightVisible } = useDeskTabs.getState();
  let layout = deskLayout.get();
  let tabs = tasks[task] ?? emptyTabs;
  if (previous && !sameTask) tabs = switchTask(layout, tasks[previous] ?? emptyTabs, tabs);
  const changed = !sameTask || before.pane !== after.pane || before.view !== after.view
    || before.path !== after.path || before.event !== after.event;
  const ref = changed && addressedTab(after, task);
  let at: Slot | undefined;
  if (ref && (sameTask || !previous || linked || after.view !== null || after.event)) {
    const options = { from: sameTask ? focusedSlot : undefined, rightVisible };
    const id = tabId(ref);
    const selected = showingTab(layout, tabs, true, tab => tabId(tab) === id);
    const desired = tabAddress(task, ref);
    const shown = selected && tabAddress(task, selected.ref);
    if (!shown || shown.pane !== desired.pane || shown.view !== desired.view || shown.path !== desired.path) {
      at = placeFor(layout, tabs, ref, options);
      const opened = openTab(layout, tabs, ref, { ...options, now: ++tick });
      layout = opened.layout;
      tabs = opened.tabs;
    }
  }
  if (tabs !== tasks[task] || layout !== deskLayout.get()) {
    const next = { ...tasks, [task]: tabs };
    applyLayout({ layout: trimSplits(layout, next), tasks: next }, task, at);
  }
  if (ref && changed) revealHiddenTab(task, tabId(ref));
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
  const shown = (matches: (ref: TabRef) => boolean) => {
    if (!desk || !current || !task) return undefined;
    const state = useDeskTabs.getState();
    return showingTab(deskLayout.get(), state.tasks[task] ?? emptyTabs, state.rightVisible || state.rightPeek, matches);
  };
  const entry = useSyncExternalStore(subscribeDeskVisibility, () => shown((ref) => select(ref) !== undefined));
  const readerShown = useSyncExternalStore(subscribeDeskVisibility,
    () => !desk || !!(reader.host && shown((ref) => ref.kind === reader.host)));
  return { value: entry ? select(entry.ref) : readerShown ? reader.value : undefined, entry };
}

function subscribeDeskVisibility(notify: () => void) {
  const tabs = useDeskTabs.subscribe(notify);
  const layout = deskLayout.subscribe(notify);
  return () => { tabs(); layout(); };
}
