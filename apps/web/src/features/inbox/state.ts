import { create } from "zustand";
import { checklistAddress, viewerAddress, viewerTarget } from "@/domain/viewer-target";
import { openAnalysis } from "@/features/analysis/open";
import { openAutomations } from "@/features/automations/open";
import { useViewStore, type ReaderPane } from "@/state/view-store";

export type InboxListMode = "inbox" | "other";
export type InboxNavTarget = "inbox" | "analysis" | "automations";
/** Right-column sections in the order the user judges a task. */
export type InboxSectionKey = "running" | "checklist" | "artifacts" | "automations" | "family" | "dependencies" | "stats" | "context";
export type InboxPage = "stats" | "context";

export type InboxTab =
  | { id: string; kind: "file"; path: string; lastUsed: number }
  | { id: "checklist"; kind: "checklist"; itemId: string; lastUsed: number }
  | { id: "page"; kind: "page"; page: InboxPage; lastUsed: number };

/** History is always tab #1; up to 3 item tabs sit beside it so the bar never overflows or demands manual cleanup. */
const MAX_EXTRA_TABS = 3;
const CHECKLIST_TAB_ID = "checklist";
const PAGE_TAB_ID = "page";
const fileTabId = (path: string) => `file:${path}`;

const EMPTY_TABS: InboxTab[] = [];

let clockSeq = 1;
const nextTick = () => ++clockSeq;

function evictOldestIfFull(tabs: InboxTab[], keepId?: string): InboxTab[] {
  if (tabs.length < MAX_EXTRA_TABS) return tabs;
  // Prefer evicting the least-recently-used tab that is not currently active.
  let victimIdx = -1;
  let oldest = Infinity;
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i]!;
    if (tab.id === keepId && tabs.length > 1) continue;
    if (tab.lastUsed < oldest) {
      oldest = tab.lastUsed;
      victimIdx = i;
    }
  }
  if (victimIdx < 0) victimIdx = 0;
  return tabs.filter((_, idx) => idx !== victimIdx);
}

function sameTab(a: InboxTab, b: InboxTab): boolean {
  if (a.kind !== b.kind || a.id !== b.id) return false;
  if (a.kind === "file" && b.kind === "file") return a.path === b.path;
  if (a.kind === "checklist" && b.kind === "checklist") return a.itemId === b.itemId;
  if (a.kind === "page" && b.kind === "page") return a.page === b.page;
  return false;
}

/** Derive the active center tab from the URL-backed view store (`view` and `reader.pane`), or null for History. */
export function tabFromView(taskId: string | undefined, pane: ReaderPane, view: string | null): InboxTab | null {
  if (!taskId) return null;
  const target = view ? viewerTarget(view) : null;
  if (target) {
    if (target.kind === "file") {
      if (target.reads === "file" && target.where === "task" && target.owner === taskId) {
        return { id: fileTabId(target.path), kind: "file", path: target.path, lastUsed: 0 };
      }
      // Diffs, code files, and other tasks stay with the reader's UrlViewer.
      return null;
    }
    if (target.kind === "checklist" && target.task === taskId) {
      return { id: CHECKLIST_TAB_ID, kind: "checklist", itemId: target.item ?? "", lastUsed: 0 };
    }
  }
  if (pane === "about") return { id: PAGE_TAB_ID, kind: "page", page: "context", lastUsed: 0 };
  if (pane === "stats") return { id: PAGE_TAB_ID, kind: "page", page: "stats", lastUsed: 0 };
  return null;
}

const initialSections = {
  doing: false, review: true, awaited: true, todo: true, held: true, done: false, earlier: false,
};

type InboxState = {
  openSections: typeof initialSections;
  toggleSection: (section: keyof typeof initialSections) => void;
  listMode: InboxListMode;
  setListMode: (next: InboxListMode) => void;
  /** Per task and right-column section, the signature last seen; closed sections whose signature moved on show the dot. */
  seen: Record<string, Partial<Record<InboxSectionKey, string>>>;
  markSeen: (task: string, section: InboxSectionKey, signature: string) => void;
  /** Per task, the last History signature seen while History tab was active, so background arrivals light up the History tab dot. */
  historySeen: Record<string, string>;
  markHistorySeen: (task: string, signature: string) => void;
  /** Per task, recently opened tabs sitting beside History in the center tab bar (the active tab itself lives in the URL). */
  tabsByTask: Record<string, InboxTab[]>;
  recordTab: (taskId: string, tab: InboxTab, keepId?: string) => void;
  removeTab: (taskId: string, tabId: string) => void;
};

export const useInboxStore = create<InboxState>((set) => ({
  openSections: initialSections,
  toggleSection: (section) =>
    set(({ openSections }) => ({ openSections: { ...openSections, [section]: !openSections[section] } })),
  listMode: "inbox",
  setListMode: (listMode) => set({ listMode }),
  seen: {},
  markSeen: (task, section, signature) =>
    set((state) =>
      state.seen[task]?.[section] === signature
        ? state
        : { seen: { ...state.seen, [task]: { ...state.seen[task], [section]: signature } } },
    ),
  historySeen: {},
  markHistorySeen: (task, signature) =>
    set((state) =>
      state.historySeen[task] === signature
        ? state
        : { historySeen: { ...state.historySeen, [task]: signature } },
    ),
  tabsByTask: {},
  recordTab: (taskId, tab, keepId) =>
    set((state) => {
      const tabs = state.tabsByTask[taskId] ?? EMPTY_TABS;
      const existing = tabs.find((entry) => entry.id === tab.id);
      const stamped = { ...tab, lastUsed: nextTick() };
      if (existing && sameTab(existing, tab)) {
        const nextTabs = tabs.map((entry) => (entry.id === tab.id ? stamped : entry));
        return { tabsByTask: { ...state.tabsByTask, [taskId]: nextTabs } };
      }
      const nextTabs = existing
        ? tabs.map((entry) => (entry.id === tab.id ? stamped : entry))
        : [...evictOldestIfFull(tabs, keepId), stamped];
      return { tabsByTask: { ...state.tabsByTask, [taskId]: nextTabs } };
    }),
  removeTab: (taskId, tabId) =>
    set((state) => {
      const tabs = state.tabsByTask[taskId] ?? EMPTY_TABS;
      if (!tabs.some((entry) => entry.id === tabId)) return state;
      return { tabsByTask: { ...state.tabsByTask, [taskId]: tabs.filter((entry) => entry.id !== tabId) } };
    }),
}));

export function useTaskTabs(taskId: string | undefined): InboxTab[] {
  return useInboxStore((state) => (taskId ? state.tabsByTask[taskId] ?? EMPTY_TABS : EMPTY_TABS));
}

export function openInboxFile(taskId: string, path: string) {
  useInboxStore.getState().recordTab(taskId, { id: fileTabId(path), kind: "file", path, lastUsed: 0 });
  useViewStore.getState().setView(viewerAddress(taskId, path), "task");
}

export function openInboxCheck(taskId: string, itemId: string) {
  useInboxStore.getState().recordTab(taskId, { id: CHECKLIST_TAB_ID, kind: "checklist", itemId, lastUsed: 0 });
  useViewStore.getState().setView(checklistAddress(taskId, itemId || undefined), "task");
}

export function openInboxPage(taskId: string, page: InboxPage) {
  useInboxStore.getState().recordTab(taskId, { id: PAGE_TAB_ID, kind: "page", page, lastUsed: 0 });
  useViewStore.getState().setReaderPane(page === "context" ? "about" : "stats");
}

export function showInboxHistory() {
  useViewStore.getState().setReaderPane("task");
}

export function activateInboxTab(taskId: string, tab: InboxTab) {
  switch (tab.kind) {
    case "file":
      openInboxFile(taskId, tab.path);
      return;
    case "checklist":
      openInboxCheck(taskId, tab.itemId);
      return;
    case "page":
      openInboxPage(taskId, tab.page);
      return;
  }
}

export function closeInboxTab(taskId: string, tabId: string, activeTabId: string | null) {
  const tabs = useInboxStore.getState().tabsByTask[taskId] ?? EMPTY_TABS;
  const idx = tabs.findIndex((entry) => entry.id === tabId);
  const nextTabs = idx >= 0 ? tabs.filter((entry) => entry.id !== tabId) : tabs;
  useInboxStore.getState().removeTab(taskId, tabId);
  if (activeTabId === tabId) {
    const neighbor = idx > 0 ? nextTabs[idx - 1] : nextTabs[0];
    if (neighbor) activateInboxTab(taskId, neighbor);
    else showInboxHistory();
  }
}

/** Opens a task from the persistent left list, leaving any non-task face so the task screen takes center stage. */
export function openInboxTask(id: string) {
  useViewStore.getState().openTask(id, { reader: true, leaveFace: true });
}

export function pickInboxTarget(target: InboxNavTarget) {
  if (target === "analysis") {
    openAnalysis();
    return;
  }
  if (target === "automations") {
    openAutomations();
    return;
  }
  const view = useViewStore.getState();
  if (view.automations || view.analysis) view.showAutomations(null);
  useInboxStore.getState().setListMode(target);
}
