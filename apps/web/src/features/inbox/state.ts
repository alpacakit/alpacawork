import { create } from "zustand";
import { openAnalysis } from "@/features/analysis/open";
import { openAutomations } from "@/features/automations/open";
import { useConversation } from "@/features/coordinator/coordinator";
import { useViewStore } from "@/state/view-store";

export type InboxListMode = "inbox" | "other";
export type InboxNavTarget = "inbox" | "analysis" | "automations";
/** Right-column sections in the order the user judges a task. */
export type InboxSectionKey = "running" | "checklist" | "artifacts" | "automations" | "family" | "dependencies" | "stats" | "context";
export type InboxPage = "stats" | "context";

export type InboxTab =
  | { id: string; kind: "file"; path: string; lastUsed: number }
  | { id: "checklist"; kind: "checklist"; itemId: string; lastUsed: number }
  | { id: "page"; kind: "page"; page: InboxPage; lastUsed: number };

type TaskTabDeck = {
  tabs: InboxTab[];
  activeId: string; // "history" | tab.id
};

/** History is always tab #1; up to 3 item tabs sit beside it so the bar never overflows or demands manual cleanup. */
const MAX_EXTRA_TABS = 3;
export const HISTORY_TAB_ID = "history";
export const CHECKLIST_TAB_ID = "checklist";
export const PAGE_TAB_ID = "page";
const fileTabId = (path: string) => `file:${path}`;

const EMPTY_DECK: TaskTabDeck = { tabs: [], activeId: HISTORY_TAB_ID };

let clockSeq = 1;
const nextTick = () => ++clockSeq;

function evictOldestIfFull(tabs: InboxTab[], activeId: string): InboxTab[] {
  if (tabs.length < MAX_EXTRA_TABS) return tabs;
  // Prefer evicting the least-recently-used tab that is not currently active.
  let victimIdx = -1;
  let oldest = Infinity;
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i]!;
    if (tab.id === activeId && tabs.length > 1) continue;
    if (tab.lastUsed < oldest) {
      oldest = tab.lastUsed;
      victimIdx = i;
    }
  }
  if (victimIdx < 0) victimIdx = 0;
  return tabs.filter((_, idx) => idx !== victimIdx);
}

/** A tab with a fixed id (the checklist detail, the stats/context page) is replaced in place rather than added again. */
function putTab(state: InboxState, taskId: string, tab: InboxTab) {
  const deck = state.tabsByTask[taskId] ?? EMPTY_DECK;
  const nextTabs = deck.tabs.some((t) => t.id === tab.id)
    ? deck.tabs.map((t) => (t.id === tab.id ? tab : t))
    : [...evictOldestIfFull(deck.tabs, deck.activeId), tab];
  return { tabsByTask: { ...state.tabsByTask, [taskId]: { tabs: nextTabs, activeId: tab.id } } };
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
  /** Per task, open browser-like tabs beside History in the center panel. */
  tabsByTask: Record<string, TaskTabDeck>;
  openFileTab: (taskId: string, path: string) => void;
  openChecklistTab: (taskId: string, itemId: string) => void;
  /** Stats or the context, read wide in one reused tab beside History. */
  openPageTab: (taskId: string, page: InboxPage) => void;
  activateTab: (taskId: string, tabId: string) => void;
  closeTab: (taskId: string, tabId: string) => void;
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
  openFileTab: (taskId, path) =>
    set((state) => putTab(state, taskId, { id: fileTabId(path), kind: "file", path, lastUsed: nextTick() })),
  openChecklistTab: (taskId, itemId) =>
    set((state) => putTab(state, taskId, { id: CHECKLIST_TAB_ID, kind: "checklist", itemId, lastUsed: nextTick() })),
  openPageTab: (taskId, page) =>
    set((state) => putTab(state, taskId, { id: PAGE_TAB_ID, kind: "page", page, lastUsed: nextTick() })),
  activateTab: (taskId, tabId) =>
    set((state) => {
      const deck = state.tabsByTask[taskId] ?? EMPTY_DECK;
      if (tabId !== HISTORY_TAB_ID && !deck.tabs.some((t) => t.id === tabId)) return state;
      const tick = nextTick();
      const nextTabs =
        tabId === HISTORY_TAB_ID
          ? deck.tabs
          : deck.tabs.map((t) => (t.id === tabId ? { ...t, lastUsed: tick } : t));
      return {
        tabsByTask: {
          ...state.tabsByTask,
          [taskId]: { tabs: nextTabs, activeId: tabId },
        },
      };
    }),
  closeTab: (taskId, tabId) =>
    set((state) => {
      const deck = state.tabsByTask[taskId] ?? EMPTY_DECK;
      const idx = deck.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return state;
      const nextTabs = deck.tabs.filter((t) => t.id !== tabId);
      let nextActive = deck.activeId;
      if (deck.activeId === tabId) {
        nextActive = idx > 0 ? nextTabs[idx - 1]!.id : nextTabs[0]?.id ?? HISTORY_TAB_ID;
      }
      return {
        tabsByTask: {
          ...state.tabsByTask,
          [taskId]: { tabs: nextTabs, activeId: nextActive },
        },
      };
    }),
}));

export function useTaskTabDeck(taskId: string | undefined): TaskTabDeck {
  return useInboxStore((state) => (taskId ? state.tabsByTask[taskId] ?? EMPTY_DECK : EMPTY_DECK));
}

export function pickInboxTarget(target: InboxNavTarget) {
  if (target === "analysis") {
    openAnalysis();
    requestAnimationFrame(() => {
      const conv = useConversation.getState();
      conv.setOpen(true);
      conv.setExpanded(true);
    });
    return;
  }
  if (target === "automations") {
    openAutomations();
    useConversation.getState().setExpanded(false);
    return;
  }
  const view = useViewStore.getState();
  if (view.automations || view.analysis) view.showAutomations(null);
  useInboxStore.getState().setListMode(target);
  useConversation.getState().setExpanded(false);
}
