import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { create } from "zustand";
import { viewerTarget } from "@/domain/viewer-target";
import { navigate, type DeskIntent, type Write } from "@/lib/history";
import { forgetLayer } from "@/features/analysis/kept";
import { layerName } from "@/features/analysis/place";
import { reducedMotion, duration, easing } from "@/lib/motion";
import { leaveSettingsDraft, openSettingsAddress, settingsAddress, useDialogStore } from "@/state/dialog-store";
import type { ViewerPosition } from "@/state/history-step";
import { faceOf, isNarrow, readerOn, screenNavigation, useViewStore, type Navigation } from "@/state/view-store";
import { closeTab, columnOf, defaultAnalysisLayout, defaultLayout, defaultResourceLayout, defaultSettingsLayout, deskFromStep, deskStepOf, drawnAt, drawnDesk, emptyTabs, fixedSlot, mainSlot, maxLastUsed, moveTab, openTab, resetLayout, placeFor, restoreMaximize, settleMaximize, showingTab, shownAt, shownIn, slots, switchTask, tabsAt, targetBeside, targetInRows, toggleMaximize, trimSplits, visibleSlots, type DeskArrangement, type DeskStep, type DrawnDesk, type Entry, type MoveTarget, type TaskTabs } from "./desk-layout";
import { analysisDeskLayout, deskLayout, resourceDeskLayout, settingsDeskLayout } from "./desk-preferences";
import { ANALYSIS_DESK, addressAnalysisTab, analysisDeskTab, analysisLayerTabs } from "./analysis-desk-address";
import { roomForNewColumn, startNewColumn } from "./column-width";
import { openedFaceTab } from "./desk-reader-address";
import { addressResourceDeskTab, faceDesk, isResourceDesk, resourceDeskTab, type ResourceDeskKind } from "./resource-desk-address";
import { isFaceDesk, isFixedKind, SETTINGS_DESK, tabAddress, tabFromView, tabId, tabOwner, type Column, type Kind, type PressedAt, type Slot, type TabRef } from "./tab-kinds";

/**
 * `last` is the desk last shown, whose shared tabs the next task takes over, also across the app's other faces.
 * `oneColumn`: the window has room for one column, which then draws both (`foldDesk`).
 */
type DeskState = { tasks: Record<string, TaskTabs>; last?: string; oneColumn: boolean };
const createDeskStore = () => create<DeskState>(() => ({ tasks: {}, oneColumn: false }));
export const useDeskTabs = createDeskStore();
const useAnalysisDeskTabs = createDeskStore();
const settingsDesk = { store: createDeskStore(), preferences: settingsDeskLayout, defaults: defaultSettingsLayout };
const taskDesk = { store: useDeskTabs, preferences: deskLayout, defaults: defaultLayout };
const analysisDesk = { store: useAnalysisDeskTabs, preferences: analysisDeskLayout, defaults: defaultAnalysisLayout };
const resourceDeskModel = (key: ResourceDeskKind) => ({
  store: createDeskStore(), preferences: resourceDeskLayout(key), defaults: () => defaultResourceLayout(key),
});
const resourceDesks = { automations: resourceDeskModel("automations"), changes: resourceDeskModel("changes") };
export const deskModel = (key: string | null) =>
  isResourceDesk(key) ? resourceDesks[key] : key === ANALYSIS_DESK ? analysisDesk : key === SETTINGS_DESK ? settingsDesk : taskDesk;

function deskInView(key: string) {
  const { store, preferences } = deskModel(key);
  const { tasks, oneColumn } = store.getState();
  return drawnDesk(preferences.get(), tasks[key] ?? emptyTabs, oneColumn);
}

/** What the window has room for as something opens on a desk: a task's has the Overview beside it. */
const deskRoom = (key: string) =>
  ({ oneColumn: deskModel(key).store.getState().oneColumn, newColumn: roomForNewColumn(!isFaceDesk(key)) });

/** Every opening and choice of a tab on a desk, with the room its window has. */
const openOn = (key: string, layout: DeskArrangement, tabs: TaskTabs, ref: TabRef, options: Omit<Parameters<typeof openTab>[3], "now" | keyof ReturnType<typeof deskRoom>>) =>
  openTab(layout, tabs, ref, { ...options, ...deskRoom(key), now: ++tick });

/**
 * After an opening on the desk that stood as `before`: a second column it brought starts at a width that reads well,
 * also one that a maximized pane covers for now.
 */
function settleColumns(key: string, before: DrawnDesk, after: DrawnDesk) {
  const count = ({ layout, tabs }: DrawnDesk) => new Set(visibleSlots(restoreMaximize(layout), tabs).map(columnOf)).size;
  if (count(before) < 2 && count(after) === 2) startNewColumn(key, !isFaceDesk(key));
}

/** The place a tab drawn at `at` has: the column a narrow window folded away, or the one it is drawn in. */
function placeOf(layout: DeskArrangement, tabs: TaskTabs, id: string | undefined, at: Slot): Slot {
  return slots.find(slot => tabsAt(layout, tabs, slot).some(tab => tab.id === id)) ?? at;
}

/** The place of the tab that shows in a pane as it is drawn. */
function placeDrawnAt(key: string, from: Slot): Slot {
  const { store, preferences } = deskModel(key);
  const view = deskInView(key);
  return placeOf(preferences.get(), store.getState().tasks[key] ?? emptyTabs, shownAt(view.layout, view.tabs, from)?.id, from);
}

/** Where an opening was pressed, as its desk places it. */
const sourceOf = (key: string, from: PressedAt | null | undefined): PressedAt | undefined =>
  !from || from === "list" ? from ?? undefined : placeDrawnAt(key, from);

export const DeskTabsContext = createContext<string | null>(null);
/** Whether the shared surface this is drawn in shows: it stays mounted behind the tab in front of it. */
export const SurfaceShown = createContext(true);

/** Reading state follows a live tab across slots and survives temporary unmounting. */
export function useDeskTabReading(desk: string | null, id: string) {
  return useMemo(() => {
    if (!desk) return null;
    const { store } = deskModel(desk);
    return {
      read: () => store.getState().tasks[desk]?.open.find(tab => tab.id === id)?.reading,
      // Written in place: no screen draws it, and every scroll and fold writes it, so the desk is not told to draw again.
      note: (change: Partial<ViewerPosition>) => {
        const tab = store.getState().tasks[desk]?.open.find(each => each.id === id);
        if (tab) tab.reading = { ...tab.reading, ...change };
      },
    };
  }, [desk, id]);
}

let tick = 0;
let focusedSlot: PressedAt | undefined;
/** The tick at which the person was last in a slot: a tab opened or chosen since is newer than that. */
let focusedAt = 0;

function syncTick(items: readonly { lastUsed?: number }[]) {
  tick = Math.max(tick, maxLastUsed(items));
}

/** The tasks and automations at the left, with what is searched in them; the conversation beside them is not among them. */
const LIST = "[data-inbox-left] :is([data-inbox-pane], [data-inbox-task-list])";

function slotOf(target: EventTarget | null): PressedAt | undefined {
  if (!(target instanceof Element)) return undefined;
  const slot = target.closest<HTMLElement>("[data-desk-slot]")?.dataset.deskSlot as Slot | undefined;
  return slot ?? (target.closest(LIST) ? "list" : undefined);
}

/** Where an opening was pressed, before any asynchronous lookup or navigation. */
export const deskSourceSlot = (target?: EventTarget | null): PressedAt | null =>
  (target === undefined ? focusedSlot : slotOf(target)) ?? null;

/** `held` had the focus as the tab was closed. */
function focusSlot(at: Slot | undefined, held: Element | null) {
  if (!at) return;
  requestAnimationFrame(() => {
    // Focus that has moved during the close was taken back by what opened the tab (the row in the list beside it).
    const now = document.activeElement;
    if (now && now !== document.body && now !== held) return;
    document.querySelector<HTMLElement>(`[data-desk-slot="${at}"] [role="tab"][aria-selected="true"]`)?.focus({ preventScroll: true });
  });
}

function addressTab(task: string, tab: { ref: TabRef } | undefined) {
  const { settings, showSettingsAt } = useDialogStore.getState();
  if (tab?.ref.kind === "settings") return showSettingsAt(settingsAddress(settings) ?? tab.ref.page);
  showSettingsAt(null);
  if (task === SETTINGS_DESK) return;
  if (isResourceDesk(task)) return addressResourceDeskTab(task, tab?.ref);
  if (task === ANALYSIS_DESK) return addressAnalysisTab(tab?.ref);
  const { pane, view, path } = tab ? tabAddress(task, tab.ref) : { pane: "task", view: null, path: undefined } as const;
  const reader = useViewStore.getState();
  if (reader.reader.pane === pane && reader.view === view && (path === undefined || reader.filePath?.path === path) && !reader.event) return;
  if (view) reader.setView(view, pane);
  else if (path !== undefined) reader.setFilePath(task, path);
  else reader.setReaderPane(pane);
}

/**
 * Bring the History of the desk's task forward if it is covered. The address keeps naming the tab it named (`addressed`)
 * unless that one is what History now covers: with History in view already, nothing moved, even where it is maximized over that tab.
 */
function showDeskHistory(task: string, addressed: string | null | undefined) {
  const shown = (id: string) => {
    const view = deskInView(task);
    return showingTab(view.layout, view.tabs, ref => tabId(ref) === id);
  };
  const covered = !shown("history");
  if (covered) openDeskTab(task, { kind: "history" });
  if (addressed) addressTab(task, covered ? shown(addressed) : deskInView(task).tabs.open.find(tab => tab.id === addressed));
}

/** Keep the source tab at its new place in the document and bring History forward if it is covered. */
export function showDeskHistoryFrom(task: string, source: TabRef) {
  const state = useDeskTabs.getState();
  const tabs = state.tasks[task] ?? emptyTabs;
  const id = tabId(source);
  const addressed = urlTabId(task);
  const open = tabs.open.map(entry => entry.id === id ? { ...entry, ref: source } : entry);
  useDeskTabs.setState({ tasks: { ...state.tasks, [task]: { ...tabs, open } } });
  showDeskHistory(task, addressed);
}

/** Before the task whose desk is in view is opened again: what then shows it, its History brought forward. */
export function ownDeskHistory(task: string): (() => void) | undefined {
  if (deskTask(screenNavigation()) !== task) return undefined;
  const addressed = urlTabId(task);
  return () => showDeskHistory(task, addressed);
}

/** The tabs of a task as the desk turns to it from the one last shown. */
function turnedTabs(task: string): TaskTabs {
  const { tasks, last } = useDeskTabs.getState();
  const own = tasks[task] ?? emptyTabs;
  return last && last !== task ? switchTask(deskLayout.get(), tasks[last] ?? emptyTabs, own) : own;
}

/** The address of what stands where History does (or maximized over it) as the desk in view goes on to `task`. */
export function keptDeskAddress(task: string) {
  const from = deskTask(screenNavigation());
  if (!from || isFaceDesk(from)) return undefined;
  const { layout, tabs } = drawnDesk(deskLayout.get(), turnedTabs(task), useDeskTabs.getState().oneColumn);
  const tab = shownAt(layout, tabs, standing({ layout, tabs }, fixedSlot(layout, "history")));
  return tab && tabAddress(task, tab.ref);
}

function selectDeskTab(task: string, tab: Entry) {
  const { store, preferences } = deskModel(task);
  const state = store.getState();
  const saved = preferences.get();
  const current = state.tasks[task] ?? emptyTabs;
  const at = placeOf(saved, current, tab.id, tab.at);
  // The pane stays maximized as its other tab comes forward, wherever that tab has its place.
  const maximized = saved.maximized && drawnAt(saved.maximized, state.oneColumn) === drawnAt(at, state.oneColumn) ? at : saved.maximized;
  const layout = maximized === saved.maximized ? saved : { ...saved, maximized };
  const opened = openOn(task, layout, current, tab.ref, { from: at, at });
  applyLayout(task, { layout: opened.layout, tasks: state.tasks[task] === opened.tabs ? state.tasks : { ...state.tasks, [task]: opened.tabs } });
}

export function openDeskTab(task: string, ref: TabRef, options: { maximize?: boolean; from?: PressedAt | null } = {}) {
  const { store, preferences } = deskModel(task);
  const state = store.getState();
  const layout = preferences.get();
  const current = state.tasks[task] ?? emptyTabs;
  const opened = openOn(task, layout, current, ref, {
    from: sourceOf(task, options.from),
    maximize: options.maximize,
  });
  settleColumns(task, { layout, tabs: current }, opened);
  const nextTasks = state.tasks[task] === opened.tabs ? state.tasks : { ...state.tasks, [task]: opened.tabs };
  applyLayout(task, { layout: trimSplits(opened.layout, nextTasks), tasks: nextTasks });
}

export function activateDeskTab(task: string, tab: Entry) {
  navigate(() => {
    const addressed = deskInView(task).tabs.open.find((entry) => entry.id === urlTabId(task));
    selectDeskTab(task, tab);
    if ((tab.ref.kind === "history" || isResourceDesk(tab.ref.kind)) && addressed && addressed.at !== tab.at) return;
    addressTab(task, tab);
  }, { bound: true });
}

/** Change what an open tab shows, in view or covered, keeping the selection of every slot and, unless `write` says otherwise, the browser step. */
export function changeDeskTab<K extends Kind>(task: string, tab: TabRef<K>, changes: Partial<TabRef<K>>, write: Write = "over") {
  navigate(() => {
    const { store } = deskModel(task);
    const { tasks } = store.getState();
    const tabs = tasks[task] ?? emptyTabs;
    const id = tabId(tab);
    const entry = tabs.open.find(tab => tab.id === id);
    if (!entry) return;

    const ref = { ...entry.ref, ...changes } as TabRef;
    if (tabAddress(task, entry.ref).view === tabAddress(task, ref).view) return;
    const open = tabs.open.map(tab => tab.id === id ? { ...tab, ref } : tab);
    store.setState({ tasks: { ...tasks, [task]: { ...tabs, open } } });
    if (urlTabId(task) === entry.id) addressTab(task, { ref });
  }, { bound: true, write });
}

/** The pane in view at a place, or the first one when closing or moving a tab took the pane there away. */
function standing({ layout, tabs }: ReturnType<typeof drawnDesk>, at: Slot): Slot {
  const visible = visibleSlots(layout, tabs);
  return visible.includes(at) ? at : visible[0]!;
}

/** Whether the tabs hold the settings, and with them the one draft the person is asked about as a tab closes. */
const holdsSettings = (tabs: readonly Entry[]) => tabs.some(tab => tab.ref.kind === "settings");
/** Closes `tabs` by `close`, once the settings among them let their draft go. */
function closing(tabs: readonly Entry[], close: () => void) {
  if (holdsSettings(tabs)) leaveSettingsDraft(close);
  else close();
}
/** What closes with its tab, besides the tab itself. */
function letGo(tabs: readonly Entry[]) {
  for (const { ref } of tabs) if ("place" in ref) forgetLayer(layerName(ref.place));
  if (holdsSettings(tabs)) useDialogStore.getState().keepSettings(null);
}

export function closeDeskTab(task: string, tab: Entry) {
  const held = document.activeElement;
  closing([tab], () => navigate(() => {
    const { store, preferences } = deskModel(task);
    const layout = preferences.get();
    const { tasks } = store.getState();
    const addressed = urlTabId(task) === tab.id;
    const change = closeTab(layout, tasks, task, tab.id, addressed);
    letGo([tab]);
    applyLayout(task, change);
    const { oneColumn } = store.getState();
    const view = drawnDesk(change.layout, change.tasks[task] ?? emptyTabs, oneColumn);
    const at = standing(view, drawnAt((change.opener ?? tab).at, oneColumn));
    if (addressed) addressTab(task, change.opener ?? shownAt(view.layout, view.tabs, at));
    focusSlot(at, held);
  }, { bound: true, write: tab.ref.kind === "task" || tab.ref.kind === "settings" || tab.maximizedFrom !== undefined ? "close" : "over" }));
}

/**
 * The tab in front, which the keys act on: the one in the pane the person is in, or one opened or chosen since they went there.
 * Where that one is not among the `fitting`, the newest other tab in view.
 */
function frontTab(fitting: (tab: Entry) => boolean) {
  const key = deskTask(screenNavigation());
  if (!key) return undefined;
  const { layout, tabs } = deskInView(key);
  const visible = visibleSlots(layout, tabs);
  const shown = shownIn(layout, tabs, visible).sort((a, b) => b.lastUsed - a.lastUsed);
  // The document hears no focus event as the focus enters a frame.
  const held = document.activeElement;
  const inFrame = held instanceof HTMLIFrameElement ? slotOf(held) : undefined;
  const at = inFrame ?? (shown[0] && shown[0].lastUsed > focusedAt ? undefined : focusedSlot);
  const here = at && at !== "list" && visible.includes(at) ? shownAt(layout, tabs, at) : undefined;
  const tab = [here, ...shown].find(tab => tab && fitting(tab));
  return tab && { desk: key, layout, tabs, tab };
}

/** The front tab among those that close: History never does. */
export function frontDeskTab(): { desk: string; id: string } | undefined {
  const front = frontTab(tab => !isFixedKind(tab.ref.kind));
  return front && { desk: front.desk, id: front.tab.id };
}

/** Moves the front tab to the other column, as its menu does. */
export function moveFrontTabBeside() {
  const front = frontTab(() => true);
  // A window with room for one column has no other to move to.
  if (!front || deskModel(front.desk).store.getState().oneColumn) return;
  moveDeskTab(front.desk, front.tab.id, targetBeside(front.layout, front.tabs, front.tab));
}

/** Splits the front tab's column under it, or puts the two rows together, as its menu does. */
export function splitFrontTab() {
  const front = frontTab(() => true);
  const target = front && targetInRows(front.layout, front.tabs, front.tab);
  if (target) moveDeskTab(front.desk, front.tab.id, target);
}

/** Brings the tab after the front one (or before it) forward, on through the other panes in view and round again. */
export function stepFrontTab(by: 1 | -1) {
  const front = frontTab(() => true);
  if (!front) return;
  const all = visibleSlots(front.layout, front.tabs).flatMap(at => tabsAt(front.layout, front.tabs, at));
  const next = all[(all.findIndex(tab => tab.id === front.tab.id) + by + all.length) % all.length]!;
  if (next.id === front.tab.id) return;
  activateDeskTab(front.desk, next);
  focusDeskTab(next.id);
}

/** False when no tab in view closes. */
export function closeFrontDeskTab(): boolean {
  const front = frontDeskTab();
  return !!front && closeDeskTabById(front.desk, front.id);
}

/** Closes the tabs beside `keep` in its pane, in one step. `keep` comes forward where one of them was shown. */
export function closeDeskTabsBeside(task: string, keep: Entry, others: readonly Entry[]) {
  closing(others, () => navigate(() => {
    const { store, preferences } = deskModel(task);
    const closes = (id: string | null | undefined) => others.some(tab => tab.id === id);
    const addressed = closes(urlTabId(task));
    const at = drawnAt(keep.at, store.getState().oneColumn);
    const before = deskInView(task);
    if (closes(shownAt(before.layout, before.tabs, at)?.id)) selectDeskTab(task, keep);
    applyLayout(task, others.reduce<ReturnType<typeof resetLayout>>(({ layout, tasks }, tab) => closeTab(layout, tasks, task, tab.id),
      { layout: preferences.get(), tasks: store.getState().tasks }));
    letGo(others);
    const after = deskInView(task);
    if (addressed) addressTab(task, shownAt(after.layout, after.tabs, at));
    focusDeskTab(keep.id);
  }, { bound: true, write: "over" }));
}

function urlTabId(task: string) {
  if (openSettingsAddress() !== null) return "settings";
  if (isFaceDesk(task)) {
    const ref = deskAddress(screenNavigation(), task);
    return ref && tabId(ref);
  }
  const { reader, view, filePath } = useViewStore.getState();
  return tabFromView(task, reader.pane, view, filePath?.path)?.id;
}

/**
 * Whether a key is meant for a tab that stands in view: the address names it, or none of the tabs that close (the next
 * task's address names its History while the tabs beside it stay).
 */
export const useDeskTabTakesKeys = (task: string | null, tab: TabRef) => {
  const addressed = useAddressedDeskTab(task);
  return !addressed || addressed === tabId(tab);
};
export function useAddressedDeskTab(task: string | null) {
  // The settings have an address of their own beside the reader's and the face's.
  useDialogStore(openSettingsAddress);
  return useViewStore(() => task ? urlTabId(task) : null);
}

function applyLayout(task: string, change: ReturnType<typeof resetLayout>, placed?: Slot) {
  const { store, preferences } = deskModel(task);
  const layout = settleMaximize(change.layout, change.tasks[task] ?? emptyTabs, placed);
  if (layout !== preferences.get()) preferences.set(layout);
  if (change.tasks !== store.getState().tasks) store.setState({ tasks: change.tasks });
}

/** The tab of the desk in view that was opened or chosen last. */
function latestDeskTab(): string | undefined {
  const key = deskTask(screenNavigation());
  const open = key ? deskModel(key).store.getState().tasks[key]?.open ?? [] : [];
  return open.find(tab => tab.lastUsed === maxLastUsed(open))?.id;
}

export const focusDeskTab = (id: string) => focusTab(() => id);
/** Told by a press on what opens a tab, before that press has opened it. */
export const focusLatestDeskTab = () => focusTab(latestDeskTab);

function focusTab(which: () => string | undefined) {
  requestAnimationFrame(() => {
    const id = which();
    if (!id) return;
    const key = CSS.escape(id);
    const tab = [...document.querySelectorAll<HTMLElement>(`[data-desk-tab="${key}"] [role="tab"]`)]
      .find((element) => element.getClientRects().length);
    tab?.focus({ preventScroll: true });
  });
}

function applyArrangement(change: ReturnType<typeof resetLayout>, task: string) {
  const current = deskModel(task).store.getState();
  const addressed = current.tasks[task]?.open.find((entry) => entry.id === urlTabId(task));
  applyLayout(task, change);
  if (!addressed || change.tasks[task]?.open.some((entry) => entry.id === addressed.id)) return;
  const next = drawnDesk(change.layout, change.tasks[task] ?? emptyTabs, current.oneColumn);
  addressTab(task, shownAt(next.layout, next.tabs, standing(next, drawnAt(addressed.at, current.oneColumn))));
}

export function moveDeskTab(task: string, id: string, target: MoveTarget) {
  navigate(() => {
    const { store, preferences } = deskModel(task);
    const layout = preferences.get();
    const state = store.getState();
    const change = moveTab(layout, state.tasks, task, id, target, state.oneColumn);
    applyArrangement(change, task);
    const moved = change.tasks[task]?.open.find((entry) => entry.id === id);
    if (moved) {
      selectDeskTab(task, moved);
      if (!isFixedKind(moved.ref.kind)) addressTab(task, moved);
    }
    focusDeskTab(id);
  }, { bound: true, write: "over" });
}

export function keepSplit(column: Column, ratio: number) {
  const { preferences } = deskModel(deskTask(screenNavigation()));
  const layout = preferences.get();
  if (layout.split[column] !== null) preferences.set({ ...layout, split: { ...layout.split, [column]: ratio } });
}

export function toggleDeskMaximize(at: Slot) {
  navigate(() => {
    const key = deskTask(screenNavigation());
    const { preferences } = deskModel(key);
    const layout = preferences.get();
    preferences.set(layout.maximized ? restoreMaximize(layout) : toggleMaximize(layout, key ? placeDrawnAt(key, at) : at));
  }, { bound: true, write: "over" });
  requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>(`[data-desk-slot="${at}"] [data-desk-maximize]`)?.focus({ preventScroll: true });
  });
}

export function restoreDeskMaximize() {
  navigate(() => {
    const { preferences } = deskModel(deskTask(screenNavigation()));
    const layout = preferences.get();
    const next = restoreMaximize(layout);
    if (next !== layout) preferences.set(next);
  }, { bound: true, write: "over" });
}

export function resetDeskLayout(id: string) {
  navigate(() => {
    const key = deskTask(screenNavigation());
    if (!key) return;
    const { store, defaults } = deskModel(key);
    applyArrangement(resetLayout(store.getState().tasks, defaults()), key);
  }, { bound: true, write: "over" });
  focusDeskTab(id);
}

/** The window's room supplies placement context for new openings, before their history entry is written. */
export function useDeskPlacement(task: string | null, oneColumn: boolean) {
  const { store } = deskModel(task);
  useLayoutEffect(() => {
    store.setState({ oneColumn });
    return () => store.setState({ oneColumn: false });
  }, [store, oneColumn]);

  useLayoutEffect(() => {
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const note = (event: Event) => { focusedSlot = slotOf(event.target); focusedAt = tick; };
    document.addEventListener("pointerdown", note, options);
    document.addEventListener("focusin", note, options);
    return () => { listeners.abort(); focusedSlot = undefined; };
  }, []);
}

function deskTask(navigation: Navigation) {
  if (isNarrow()) return null;
  return faceDesk(faceOf(navigation), navigation.task, navigation.settings !== null);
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
  const { store, preferences } = deskModel(task);
  return deskStepOf(preferences.get(), task, store.getState().tasks[task] ?? emptyTabs);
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
        { outline: "2px solid var(--accent)", outlineOffset: "-2px" },
        { outlineColor: "transparent", outlineOffset: "-2px" },
      ], { duration: duration("read"), easing: easing("out") });
    }
  });
}

const taskAddress = ({ pane, view, path, event }: Navigation, task: string) =>
  tabFromView(task, pane, view, path ?? undefined) ?? (event || view !== null ? { kind: "history" } as const : null);

function deskAddress(navigation: Navigation, key: string): TabRef | null {
  if (navigation.settings !== null) return { kind: "settings", page: navigation.settings };
  if (key === SETTINGS_DESK) return null;
  if (isResourceDesk(key)) return resourceDeskTab(navigation, key);
  if (key !== ANALYSIS_DESK) return taskAddress(navigation, key);
  return analysisDeskTab(navigation);
}

export function closeFaceReaderTab(): boolean {
  const navigation = screenNavigation();
  const key = deskTask(navigation);
  if (!key || !isFaceDesk(key)) return false;
  const ref = deskAddress(navigation, key);
  return !!ref && closeDeskTabById(key, tabId(ref));
}

/** Closes an opened tab by its id; false when it is not open there or never closes. */
export function closeDeskTabById(task: string, id: string): boolean {
  const entry = deskModel(task).store.getState().tasks[task]?.open.find(tab => tab.id === id);
  if (!entry || isFixedKind(entry.ref.kind)) return false;
  closeDeskTab(task, entry);
  return true;
}

/**
 * The settings are one tab, which goes along to every desk while they are open: on the page they are on now, behind
 * what the desk shows where it is new there, and gone from the desks it was left on once they are closed.
 * What a kind `carries` goes from task to task alone; the faces keep desks of their own, which this reaches too.
 */
function withSettings(key: string, layout: DeskArrangement, tabs: TaskTabs): TaskTabs {
  const page = settingsAddress(useDialogStore.getState().settings);
  const entry = tabs.open.find(tab => tab.ref.kind === "settings");
  if (page === null) return entry ? closeTab(layout, { [key]: tabs }, key, entry.id).tasks[key]! : tabs;
  const ref = { kind: "settings", page } as const;
  if (!entry) return { ...tabs, open: [...tabs.open, { ref, id: tabId(ref), at: placeFor(layout, tabs, ref, deskRoom(key)), lastUsed: 0 }] };
  return entry.ref.kind === "settings" && entry.ref.page === page ? tabs
    : { ...tabs, open: tabs.open.map(tab => tab === entry ? { ...tab, ref } : tab) };
}

/** With nothing else left to show, the settings kept behind it are in front again. */
export function showSettingsLeft() {
  const navigation = screenNavigation(), { settings, showSettingsAt } = useDialogStore.getState();
  if (!isNarrow() && settings && faceOf(navigation) === "use" && !readerOn(navigation) && !navigation.automation) showSettingsAt(settingsAddress(settings));
}

/** Rebuild the desktop view from an entry, including entries with the same URL. */
export function showDesk(navigation: Navigation, step?: DeskStep) {
  const task = deskTask(navigation);
  if (!task) {
    clearDeskMaximize(navigation);
    return;
  }
  const { store, preferences } = deskModel(task);
  const { tasks } = store.getState();
  store.setState({ last: task });
  const layout = preferences.get();
  const addressed = deskAddress(navigation, task);
  const hasStep = step?.task === task;
  // A row beneath a tab does not replace the tab the entry selected.
  const ref = hasStep && addressed && isFixedKind(addressed.kind) ? null : addressed;
  const saved = hasStep ? step : deskStepOf(layout, task, emptyTabs);
  const desiredMax = saved.maximized && (!saved.maximized.endsWith(".bottom") || layout.split[columnOf(saved.maximized)] !== null)
    ? saved.maximized : null;
  const nextLayout = layout.maximized === desiredMax ? layout : { ...layout, maximized: desiredMax };
  const layers = !hasStep && navigation.analysis ? analysisLayerTabs(navigation.analysis) : [];
  syncTick(saved.items);
  const restored = deskFromStep(nextLayout, tasks[task] ?? emptyTabs, saved, layers.length ? null : ref, { ...deskRoom(task), now: tick });
  syncTick(restored.open);
  const layered = layers.length
    ? [...layers, ...(ref && (ref.kind === "settings" || openedFaceTab(navigation)) ? [ref] : [])]
      .reduce((current, layer) => openOn(task, nextLayout, current, layer, {}).tabs, restored)
    : restored;
  // The entry says whether the settings are open; what is typed in open ones stays.
  const kept = layered.open.find(tab => tab.ref.kind === "settings")?.ref;
  useDialogStore.getState().keepSettings(kept?.kind === "settings" ? kept.page : null);
  const tabs = withSettings(task, nextLayout, layered);
  if (!hasStep) settleColumns(task, { layout: nextLayout, tabs: emptyTabs }, { layout: nextLayout, tabs });
  const at = !hasStep && ref ? tabs.open.find(tab => tab.id === tabId(ref))?.at : undefined;
  applyLayout(task, { layout: nextLayout, tasks: { ...tasks, [task]: tabs } }, at);
}

/** Settle a new opening synchronously, so its entry captures the desktop selection that it displays. */
export function changeDesk(before: Navigation, after: Navigation, linked: boolean, { fromSlot, opening }: DeskIntent = {}) {
  const task = deskTask(after);
  if (!task) {
    clearDeskMaximize(after);
    return;
  }
  const previous = deskTask(before);
  const sameTask = previous === task;
  const { store, preferences } = deskModel(task);
  const { tasks, last, oneColumn } = store.getState();
  let layout = preferences.get();
  let tabs = isFaceDesk(task) ? tasks[task] ?? emptyTabs : turnedTabs(task);
  if (last !== task) store.setState({ last: task });
  const stood = { layout, tabs };
  // What was read where no desk stood comes along in the face's own pane: it would close otherwise, and it is what was pressed.
  const read = opening && !previous && isFaceDesk(task) ? openedFaceTab(before) : null;
  const readFrom = read ? openOn(task, layout, tabs, read, { at: mainSlot(layout) }) : null;
  if (readFrom) ({ layout, tabs } = readFrom);
  // A task turned to with no tab named is at its History.
  const destination = deskAddress(after, task) ?? (sameTask || isFaceDesk(task) ? null : { kind: "history" } as const);
  // Navigation can update one pane's reading position while the address still names a tab in another pane.
  const ref = !sameTask || linked || opening || JSON.stringify(destination) !== JSON.stringify(deskAddress(before, task))
    ? destination : null;
  let at: Slot | undefined;
  if (ref) {
    // Only an opening is a pick in the list at the left: a tab closed or chosen by a key names another from there too.
    const pressed = fromSlot === "list" && !opening ? null : fromSlot;
    // Tabs opened over a face use their source, as a task's do. A face's own layers use their layout homes.
    const source = readFrom?.at ?? (sameTask && (!isFaceDesk(task) || ref.kind === "settings" || openedFaceTab(after)) ? sourceOf(task, pressed) : undefined);
    const options = { from: source, at: opening?.at };
    const id = tabId(ref);
    const view = drawnDesk(layout, tabs, oneColumn);
    const selected = showingTab(view.layout, view.tabs, tab => tabId(tab) === id);
    const desired = tabAddress(task, ref);
    const shown = selected && tabAddress(task, selected.ref);
    const differs = isFaceDesk(task) ? !selected || JSON.stringify(ref) !== JSON.stringify(selected.ref)
      : !shown || shown.pane !== desired.pane || shown.view !== desired.view || shown.path !== desired.path;
    // A pick in the list at the left moves its tab to History's pane, also where it already shows elsewhere.
    if (differs || opening?.maximize || source === "list") {
      const opened = openOn(task, layout, tabs, ref, { ...options, maximize: opening?.maximize });
      at = opened.at;
      layout = opened.layout;
      tabs = opened.tabs;
    }
  }
  tabs = withSettings(task, layout, tabs);
  settleColumns(task, stood, { layout, tabs });
  if (tabs !== tasks[task] || layout !== preferences.get()) {
    const next = { ...tasks, [task]: tabs };
    applyLayout(task, { layout: trimSplits(layout, next), tasks: next }, at);
  }
}

const HISTORY: TabRef = { kind: "history" };
/** Use the selected desk tabs, or the URL for content drawn by the reader itself. */
export function useVisibleTaskTab<T>(task: string | null | undefined, select: (ref: TabRef) => T | undefined) {
  const desk = useContext(DeskTabsContext);
  const { store, preferences } = deskModel(desk);
  const read = !isFaceDesk(desk) && !!task;
  const pane = useViewStore(state => read && state.selected === task ? state.reader.pane : undefined);
  const view = useViewStore(state => read && state.selected === task ? state.view : null);
  // Kept while the address stands: `select` may hand the tab itself on.
  const { tab, opened } = useMemo((): { tab?: TabRef; opened?: TabRef } => {
    if (!task || !pane) return {};
    const target = view && viewerTarget(view);
    return {
      tab: tabFromView(task, pane, view) ?? undefined,
      opened: target && target.kind === "file" && target.owner === task ? { kind: "file", path: target.path } : undefined,
    };
  }, [task, pane, view]);
  const readHere = (): { value?: T; host?: "files" | "history" } => {
    if (!pane) return {};
    const file = opened && select(opened);
    if (!desk) return { value: file ?? select(tab ?? HISTORY) };
    // A patch or a link directly into Files can open a reader overlay without creating a file tab.
    return file !== undefined && (!tab || tab.kind === "files") ? { value: file, host: tab ? "files" : "history" } : {};
  };
  const reader = readHere();
  const shown = (matches: (ref: TabRef) => boolean) => {
    if (!desk || !task) return undefined;
    const view = deskInView(desk);
    return showingTab(view.layout, view.tabs, ref => tabOwner(desk, ref) === task && matches(ref));
  };
  const subscribe = useCallback((notify: () => void) => {
    const tabs = store.subscribe(notify);
    const layout = preferences.subscribe(notify);
    return () => { tabs(); layout(); };
  }, [store, preferences]);
  const entry = useSyncExternalStore(subscribe, () => shown(ref => select(ref) !== undefined));
  const readerShown = useSyncExternalStore(subscribe,
    () => !desk || !!(reader.host && shown(ref => ref.kind === reader.host)));
  return { value: entry ? select(entry.ref) : readerShown ? reader.value : undefined, entry, desk };
}
