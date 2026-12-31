import { useMemo } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { deviceValue, jsonCodec } from "@/lib/device-storage";
import { navigate, type Write } from "@/lib/history";
import { closeBeside, closePhonePanel, type ViewerPosition } from "@/state/history-step";
import { faceOf, storedReaderTask, useViewStore } from "@/state/view-store";
import { besideAddress } from "./beside-tab";
import { carriedTab, changeClosed, isFaceDeskKind, isItemTab, isKnownTab, nextTabId, tabAddress, tabFromView, tabId, takeOverTabs, type InboxTab, type ItemKind, type TabRef } from "./tab-kinds";

type PhoneTabs = {
  tabs: InboxTab[]; active: InboxTab;
  /** The ids of the tabs shown in the row's one place for everything else that are still open, the last shown last. */
  seen: string[];
  openers: Map<string, string>; positions: Map<string, ViewerPosition>;
};
type PhoneTabStore = {
  tasks: Partial<Record<string, PhoneTabs>>;
  show: (task: string, tab: InboxTab) => void;
  /** The task last read, whose shared tabs the next one takes over. */
  last?: string;
  turnTo: (task: string) => void;
};

/** The deliverables always stand in a task's row, beside History and the Overview. Every other tab is opened and closed. */
export const standsInRow = (tab: TabRef) => tab.kind === "files" && !tab.owner;

/** The tab in the row's one place for everything else: the one last shown. */
export const placedTab = ({ tabs, seen }: Pick<PhoneTabs, "tabs" | "seen">) =>
  tabs.find(tab => tab.id === seen.at(-1));

/** What a device keeps of the open tabs: which they are, not where each was read. */
type KeptTabs = { last?: string; tasks: Record<string, Pick<PhoneTabs, "tabs" | "seen"> & { active: string }> };
/** How many tasks' tabs a device keeps, the ones opened last. */
const KEPT_TASKS = 50;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";

const keptTabs = deviceValue<KeptTabs>("alpacawork.inbox.phoneTabs", jsonCodec<KeptTabs>((value) => {
  if (!record(value) || !record(value.tasks)) return null;
  const tasks = Object.entries(value.tasks).flatMap(([task, open]) => {
    if (!record(open) || !Array.isArray(open.tabs)) return [];
    const tabs = open.tabs.filter((tab): tab is InboxTab => record(tab) && isKnownTab(tab as { kind: string }) && isItemTab(tab as TabRef) && tabId(tab as TabRef) === tab.id);
    if (!tabs.length) return [];
    const has = (id: unknown): id is string => tabs.some(tab => tab.id === id);
    return [[task, { tabs, active: has(open.active) ? open.active : tabs[0]!.id, seen: Array.isArray(open.seen) ? open.seen.filter(has) : [] }] as const];
  });
  return { ...(typeof value.last === "string" && { last: value.last }), tasks: Object.fromEntries(tasks) };
}), { tasks: {} });

const opened = ({ last, tasks }: KeptTabs): Pick<PhoneTabStore, "last" | "tasks"> => ({
  last, tasks: Object.fromEntries(Object.entries(tasks).map(([task, { tabs, active, seen }]) =>
    [task, { tabs, active: tabs.find(tab => tab.id === active)!, seen, openers: new Map(), positions: new Map() }])),
});
const kept = ({ last, tasks }: PhoneTabStore): KeptTabs => ({
  last, tasks: Object.fromEntries(Object.entries(tasks).slice(-KEPT_TASKS).flatMap(([task, open]) =>
    open ? [[task, { tabs: open.tabs, active: open.active.id, seen: open.seen }]] : [])),
});

/**
 * Open tabs belong to the task, or to the face they stand over (its name in the task's place), and stay open on this
 * device (`keptTabs`). The URL only selects the visible resource.
 */
export const usePhoneTabs = create<PhoneTabStore>((set) => ({
  ...opened(keptTabs.get()),
  show: (task, tab) => set((state) => {
    const open = state.tasks[task];
    if (open?.active === tab) return state;
    const tabs = open?.tabs ?? [];
    const next = tabs.some(item => item.id === tab.id)
      ? tabs.map(item => item.id === tab.id ? tab : item)
      : [...tabs, tab];
    return { tasks: { ...state.tasks, [task]: { tabs: next, active: tab, seen: standsInRow(tab) ? open?.seen ?? [] : [...(open?.seen ?? []).filter(id => id !== tab.id), tab.id], openers: open?.openers ?? new Map(), positions: open?.positions ?? new Map() } } };
  }),
  turnTo: (task) => set(({ last, tasks }) => {
    if (last === task) return { last };
    const before = last ? tasks[last] : undefined, own = tasks[task];
    const tabs = takeOverTabs(before?.tabs ?? [], own?.tabs ?? [], tab => tab, ({ id, lastUsed, ...ref }, own): InboxTab =>
      ({ ...carriedTab(ref as TabRef<ItemKind>, own) as TabRef<ItemKind>, id, lastUsed }));
    const wanted = before && nextTabId(before.active, before.openers.get(before.active.id));
    const active = tabs.find(tab => tab.id === wanted) ?? tabs.find(tab => tab.id === own?.active.id) ?? tabs[0];
    const carried = before?.seen ?? [];
    const seen = [...(own?.seen ?? []).filter(id => !carried.includes(id)), ...carried].filter(id => tabs.some(tab => tab.id === id));
    const { [task]: _own, ...others } = tasks;
    return { last: task, tasks: active
      ? { ...others, [task]: { tabs, active, seen, openers: own?.openers ?? new Map(), positions: own?.positions ?? new Map() } } : others };
  }),
}));

usePhoneTabs.subscribe((now, before) => {
  if (now.tasks !== before.tasks || now.last !== before.last) keptTabs.set(kept(now));
});

/** An open tab keeps the one it was first opened from, as on the desk, unless it now takes the whole screen from another. */
export function setPhoneTabOpener(task: string, id: string, maximized: boolean) {
  const tabs = usePhoneTabs.getState().tasks[task];
  if (tabs && tabs.active.id !== id && (maximized || !tabs.openers.has(id))) tabs.openers.set(id, tabs.active.id);
}

/** Updates a kept tab's address without opening or selecting the tab. */
export function updatePhoneTab(task: string, ref: TabRef<ItemKind>) {
  const id = tabId(ref);
  usePhoneTabs.setState(state => {
    const open = state.tasks[task];
    const previous = open?.tabs.find(tab => tab.id === id);
    if (!open || !previous) return state;
    const tab: InboxTab = { ...ref, id, lastUsed: previous.lastUsed };
    const tabs = open.tabs.map(item => item.id === id ? tab : item);
    const active = open.active.id === id ? tab : open.active;
    return { tasks: { ...state.tasks, [task]: { ...open, tabs, active } } };
  });
}

/** What the address of a task's panel is made of. */
const panelAddress = (state: ReturnType<typeof useViewStore.getState>) => ({
  task: storedReaderTask(state) ?? undefined, pane: state.reader.pane, view: state.view,
  path: state.filePath?.taskId === state.selected ? state.filePath?.path : undefined,
});
const panelTab = ({ task, pane, view, path }: ReturnType<typeof panelAddress>) => tabFromView(task, pane, view, path, "phone");

export function usePhonePanel() {
  const { task, pane, view, path } = useViewStore(useShallow(panelAddress));
  return useMemo(() => panelTab({ task, pane, view, path }), [task, pane, view, path]);
}

export function usePhoneTabReading(task: string, id: string | undefined) {
  return useMemo(() => {
    if (!id) return null;
    const positions = () => usePhoneTabs.getState().tasks[task]?.positions;
    return {
      read: () => positions()?.get(id),
      note: (change: Partial<ViewerPosition>) => {
        const open = usePhoneTabs.getState().tasks[task];
        if (open?.tabs.some(item => item.id === id)) {
          open.positions.set(id, { ...open.positions.get(id), ...change });
        }
      },
    };
  }, [task, id]);
}

function select(task: string, tab: InboxTab) {
  if (isFaceDeskKind(task)) {
    useViewStore.getState().showBeside(besideAddress(tab));
    return;
  }
  const { pane, view, path } = tabAddress(task, tab);
  const reader = useViewStore.getState();
  if (view) reader.setView(view, pane);
  else if (pane === "files") reader.showFileList(task, path ?? "");
  else reader.setReaderPane(pane);
}

function isOpenContext(task: string) {
  const state = useViewStore.getState();
  const reading = storedReaderTask(state);
  return isFaceDeskKind(task) ? faceOf(state) === task && !reading && !state.automation : reading === task;
}

/** Change what the visible tab shows without leaving it, in the same browser step unless `write` says otherwise. */
export function changePhoneTab<K extends ItemKind>(task: string, tab: TabRef<K>, changes: Partial<TabRef<K>>, write: Write = "over") {
  navigate(() => {
    if (!isOpenContext(task)) return;
    const active = usePhoneTabs.getState().tasks[task]?.active;
    if (active?.id !== tabId(tab)) return;

    const next = { ...active, ...changes } as InboxTab;
    if (tabAddress(task, active).view === tabAddress(task, next).view) return;
    updatePhoneTab(task, next);
    select(task, next);
  }, { bound: true, write });
}

export function activatePhoneTab(task: string, id: string) {
  navigate(() => {
    if (!isOpenContext(task)) return;
    const tab = usePhoneTabs.getState().tasks[task]?.tabs.find(item => item.id === id);
    if (tab) select(task, tab);
  }, { bound: true });
}

/** A tab pressed, as on a desk (`pressDeskTab`). */
export function pressPhoneTab(task: string, tab: InboxTab, shown: boolean) {
  const closed = shown && changeClosed(tab);
  if (closed) changePhoneTab(task, tab, closed, { closes: "chSeq" });
  else activatePhoneTab(task, tab.id);
}

/** Closes the tab the panel shows; false when none is open over the page. */
export function closeShownPhoneTab(): boolean {
  const state = useViewStore.getState();
  const task = storedReaderTask(state), key = task ?? faceOf(state);
  const open = usePhoneTabs.getState().tasks[key];
  const id = task ? panelTab(panelAddress(state))?.id : state.beside ? open?.active.id : undefined;
  if (!id || !open?.tabs.some(tab => tab.id === id)) return false;
  closePhoneTab(key, id);
  return true;
}

export function closePhoneTab(task: string, id: string) {
  navigate(() => {
    if (!isOpenContext(task)) return;
    const { tasks } = usePhoneTabs.getState();
    const open = tasks[task];
    const at = open?.tabs.findIndex(item => item.id === id) ?? -1;
    if (!open || at < 0) return;
    open.positions.delete(id);
    const tabs = open.tabs.filter(item => item.id !== id);
    const opener = open.openers.get(id);
    open.openers.delete(id);
    const reader = useViewStore.getState();
    const path = reader.filePath?.taskId === task ? reader.filePath.path : undefined;
    // Back and Forward can restore a view whose underlying folder differs from the one kept in the tabs.
    const shown = isFaceDeskKind(task) ? !!reader.beside : !!tabFromView(task, reader.reader.pane, reader.view, path, "phone");
    const underlying = !isFaceDeskKind(task) && reader.view ? tabFromView(task, reader.reader.pane, null, path, "phone") : null;
    const active = open.active.id === id ? tabs.find(tab => tab.id === opener) ?? tabs[at] ?? tabs[at - 1] : open.active;
    if (!active) {
      const remaining = { ...tasks };
      delete remaining[task];
      usePhoneTabs.setState({ tasks: remaining });
      if (!shown) return;
      if (isFaceDeskKind(task)) closeBeside();
      else if (underlying) select(task, underlying);
      else closePhonePanel();
      return;
    }
    usePhoneTabs.setState({ tasks: { ...tasks, [task]: { ...open, tabs, active, seen: open.seen.filter(item => item !== id) } } });
    // Closed from beside History or the Overview, that stays in view.
    if (shown && active !== open.active) select(task, underlying?.id === active.id ? underlying : active);
  }, { bound: true, write: "over" });
}
