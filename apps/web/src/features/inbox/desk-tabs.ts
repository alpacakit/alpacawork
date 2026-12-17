import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import { fileOpening } from "@/domain/task-files";
import { currentStepIndex, currentStepKey, navigate } from "@/lib/history";
import { NARROW_QUERY, useNarrow, useViewStore, type ReaderPane } from "@/state/view-store";
import { closeTab, emptyTabs, moveTab, openTab, placeUnplaced, recordUnplaced, resetLayout, restoreSlot, shownAt, switchTask, trimSplits, visibleSlots, type Entry, type MoveTarget, type OpenTab, type TaskTabs } from "./desk-layout";
import { deskLayout } from "./desk-preferences";
import { tabAddress, tabFromView, type Column, type InboxTab, type Slot, type TabRef } from "./tab-kinds";

type DeskState = { tasks: Record<string, TaskTabs>; rightVisible: boolean; peekRequest?: object };
export const useDeskTabs = create<DeskState>(() => ({ tasks: {}, rightVisible: false }));

let tick = 0;
let focusedSlot: Slot | undefined;

const slotOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>("[data-desk-slot]")?.dataset.deskSlot as Slot | undefined : undefined;

function setTask(task: string, tabs: TaskTabs) {
  useDeskTabs.setState((state) => state.tasks[task] === tabs ? state : { tasks: { ...state.tasks, [task]: tabs } });
}

function focusSlot(at: Slot | undefined) {
  if (!at) return;
  requestAnimationFrame(() => document.querySelector<HTMLElement>(
    `[data-desk-slot="${at}"] [role="tab"][aria-selected="true"]`,
  )?.focus({ preventScroll: true }));
}

type DeskPlace = { task: string; pane: ReaderPane; view: string | null; event: string | null; path?: string; index?: number };
type DeskStep = { task: string; id: string; from?: Slot; opener?: HTMLElement };
const itemTabs = (open: OpenTab[] | undefined): InboxTab[] => (open ?? []).flatMap(({ ref, id, lastUsed }) =>
  ref.kind === "history" || ref.kind === "overview" ? [] : [{ ...ref, id, lastUsed }]);

export function phoneTabs(task: string): InboxTab[] {
  return itemTabs(useDeskTabs.getState().tasks[task]?.open);
}

export function usePhoneTabs(task: string | undefined): InboxTab[] {
  const open = useDeskTabs((state) => task ? state.tasks[task]?.open : undefined);
  return useMemo(() => itemTabs(open), [open]);
}

export function recordPhoneTab(task: string, tab: InboxTab) {
  setTask(task, recordUnplaced(useDeskTabs.getState().tasks[task] ?? emptyTabs, tab, ++tick));
}

export function removePhoneTab(task: string, id: string) {
  const tabs = useDeskTabs.getState().tasks[task];
  if (tabs?.open.some((tab) => tab.id === id)) {
    setTask(task, { ...tabs, open: tabs.open.filter((tab) => tab.id !== id) });
  }
}

/** Opening a document from Files gives it a desk tab while the list stays in place. */
export function openReaderFile(task: string, path: string, sourcePane?: ReaderPane) {
  const state = useViewStore.getState();
  if ((sourcePane ?? state.reader.pane) === "files" && state.reader.open && state.selected === task && !state.analysis && !state.automations
    && typeof matchMedia === "function" && !matchMedia(NARROW_QUERY).matches) {
    const opening = fileOpening(task, path);
    const tab = tabFromView(task, "task", opening.view);
    if (opening.view && tab?.kind === "file") {
      if (state.view === opening.view && state.reader.pane === "task") reopenDeskTab(task, tab.id);
      else state.setView(opening.view, "task");
      return;
    }
  }
  state.openTaskFile(task, path);
}

function addressTab(task: string, tab: { ref: TabRef } | undefined) {
  const { pane, view, path } = tab ? tabAddress(task, tab.ref) : { pane: "task", view: null, path: undefined } as const;
  const reader = useViewStore.getState();
  if (reader.reader.pane === pane && reader.view === view && (path === undefined || reader.filePath?.path === path) && !reader.event) return;
  if (view) reader.setView(view, pane);
  else if (path !== undefined) reader.setFilePath(task, path);
  else reader.setReaderPane(pane);
}

export function activateDeskTab(task: string, tab: Entry) {
  navigate(() => {
    const state = useDeskTabs.getState();
    setTask(task, openTab(deskLayout.get(), state.tasks[task] ?? emptyTabs, tab.ref, {
      from: tab.at, rightVisible: state.rightVisible, now: ++tick,
    }));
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

export function reopenDeskTab(task: string, id: string) {
  const entry = useDeskTabs.getState().tasks[task]?.open.find((tab) => tab.id === id);
  if (!entry?.at) return;
  activateDeskTab(task, { ...entry, at: entry.at });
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
  }, { bound: true });
}

function urlTabId(task: string) {
  const { reader, view, filePath } = useViewStore.getState();
  return tabFromView(task, reader.pane, view, filePath?.path)?.id;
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

export function resetDeskLayout(id: string) {
  navigate(() => applyArrangement(resetLayout(useDeskTabs.getState().tasks), useViewStore.getState().selected), { bound: true, write: "over" });
  focusDeskTab(id);
}

export function useDeskNavigation(active: boolean, rightVisible: boolean, task: string | null, pane: ReaderPane, view: string | null, event: string | null, path?: string) {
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
    const index = currentStepIndex();
    before.current = { task, pane, view, event, path, index };
    const direction = previous?.index !== undefined && index !== undefined ? index - previous.index : undefined;
    const goBack = direction !== undefined ? direction < 0 : traversed.current;
    const key = currentStepKey();
    const remembered = key ? steps.current.get(key) : undefined;
    const traversing = goBack || !!(remembered && traversed.current);
    traversed.current = false;
    if (!traversing && previous?.task === task && previous.pane === pane && previous.view === view && previous.event === event && previous.path === path) return;
    const state = useDeskTabs.getState();
    let allTabs = state.tasks;
    const saved = deskLayout.get();
    let layout = previous ? saved : trimSplits(saved, allTabs);
    let tabs = placeUnplaced(layout, allTabs[task] ?? emptyTabs, rightVisible);
    const sameTask = previous?.task === task;
    if (previous && !sameTask) tabs = switchTask(layout, allTabs[previous.task] ?? emptyTabs, tabs);
    const ref = tabFromView(task, pane, view, path);
    const leaving = lastStep.current;
    const leaver = tabs.open.find((entry) => entry.id === leaving?.id);
    const restore = sameTask && (goBack || (!ref && !event && (previous.pane !== "task" || previous.view !== null)));
    if (restore && leaving?.task === task && leaving.id !== ref?.id && leaver?.at
      && shownAt(layout, tabs, leaver.at)?.id === leaver.id) {
      const change = restoreSlot(layout, { ...allTabs, [task]: tabs }, task, leaver.at, leaver.id);
      layout = change.layout;
      allTabs = change.tasks;
      tabs = allTabs[task]!;
      if (leaving.opener?.isConnected && leaving.opener.getClientRects().length) requestAnimationFrame(() => leaving.opener?.focus({ preventScroll: true }));
      else focusSlot(leaving.from);
    }
    if (ref) {
      const from = sameTask ? (traversing ? remembered?.from : focusedSlot) : undefined;
      const existing = tabs.open.find((tab) => tab.id === ref.id);
      const shown = existing?.at ? shownAt(layout, tabs, existing.at) : undefined;
      const address = shown?.id === ref.id ? tabAddress(task, shown.ref) : undefined;
      const alreadyShown = address?.pane === pane && address.view === view && address.path === path;
      // A task switch has already resolved what each slot should show. Only an explicit link into it overrides that.
      if (!alreadyShown && (sameTask || view !== null || !previous || useViewStore.getState().reader.entry === "navigation")) {
        tabs = openTab(layout, tabs, ref, { from, rightVisible, now: ++tick });
      }
      const step = traversing && remembered?.id === ref.id ? remembered : { task, id: ref.id, from, opener: opener.current };
      lastStep.current = step;
      if (key) steps.current.set(key, step);
      applyLayout({ layout, tasks: allTabs[task] === tabs ? allTabs : { ...allTabs, [task]: tabs } });
      if (!alreadyShown && sameTask) revealHiddenTab(task, ref.id);
    } else {
      lastStep.current = undefined;
      // Jumps to a History row must reveal History at its current placement.
      if (event || view !== null) tabs = openTab(layout, tabs, { kind: "history" }, { rightVisible, now: ++tick });
      applyLayout({ layout, tasks: allTabs[task] === tabs ? allTabs : { ...allTabs, [task]: tabs } });
    }
  }, [active, task, pane, view, event, path, rightVisible]);

  return useCallback((entry: Entry) => {
    if (!task) return;
    const leaving = lastStep.current;
    const change = restoreSlot(deskLayout.get(), useDeskTabs.getState().tasks, task, entry.at, entry.id);
    applyLayout(change);
    if (urlTabId(task) === entry.id) navigate(() => addressTab(task, shownAt(change.layout, change.tasks[task]!, entry.at)), { bound: true, write: "over" });
    if (leaving?.id === entry.id && leaving.opener?.isConnected) requestAnimationFrame(() => leaving.opener?.focus({ preventScroll: true }));
    else focusSlot(leaving?.from ?? entry.at);
  }, [task]);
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
