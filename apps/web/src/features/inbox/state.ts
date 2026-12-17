import { create } from "zustand";
import { deliverableViewOf, type DeliverableView } from "@/domain/viewer-target";
import { openAnalysis } from "@/features/analysis/open";
import { openAutomation, openAutomations } from "@/features/automations/open";
import { foldConversation } from "@/features/coordinator/coordinator";
import { scrollMotion } from "@/lib/motion";
import { closeReaderStep } from "@/state/history-step";
import { NARROW_QUERY, useViewStore } from "@/state/view-store";

import { reopenDeskTab } from "./desk-tabs";
import { tabAddress, tabId, type InboxTab, type InboxPage, type TabRef, type ItemKind } from "./tab-kinds";
export { tabFromView, type InboxTab, type InboxPage } from "./tab-kinds";

const isNarrowViewport = () => typeof matchMedia === "function" && matchMedia(NARROW_QUERY).matches;

export function expandMobileSheetIfNarrow() {
  if (isNarrowViewport() && !useViewStore.getState().reader.whole) {
    useViewStore.getState().setReaderWhole(true);
  }
}

export type InboxListMode = "inbox" | "other";
export type InboxNavTarget = "inbox" | "analysis" | "automations";
/** Right-column sections in the order the user judges a task. */
export type InboxSectionKey = "checklist" | "artifacts" | "automations" | "family" | "dependencies" | "stats" | "context";
/** The phone keeps one row of tabs in its sheet. */
const MAX_EXTRA_TABS = 3;
const deliverableTab = (deliverableId: string, view: DeliverableView = {}) =>
  itemTab({ kind: "deliverable", deliverableId, ...deliverableViewOf(view) });

function itemTab(ref: TabRef<ItemKind>): InboxTab {
  return { ...ref, id: tabId(ref), lastUsed: 0 };
}

const EMPTY_TABS: InboxTab[] = [];

let clockSeq = 1;
const nextTick = () => ++clockSeq;

function evictOldestIfFull(tabs: InboxTab[]): InboxTab[] {
  if (tabs.length < MAX_EXTRA_TABS) return tabs;
  let victimIdx = -1;
  let oldest = Infinity;
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i]!;
    if (tab.lastUsed < oldest) {
      oldest = tab.lastUsed;
      victimIdx = i;
    }
  }
  if (victimIdx < 0) victimIdx = 0;
  return tabs.filter((_, idx) => idx !== victimIdx);
}

type InboxState = {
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
  recordTab: (taskId: string, tab: InboxTab) => void;
  removeTab: (taskId: string, tabId: string) => void;
  /** Check item that jumped to the currently opened deliverable, so the right column keeps its origin mark. */
  sourceCheckByTask: Record<string, { itemId: string; deliverableId: string } | null>;
  setSourceCheck: (taskId: string, source: { itemId: string; deliverableId: string } | null) => void;
  /** The latest overview turn jump into History's center column, as a fresh nonce for the same turn to light again. */
  turnJump: { taskId: string; turnKey: string; nonce: number } | null;
  jumpToTurn: (taskId: string, turnKey: string) => void;
};

export const useInboxStore = create<InboxState>((set) => ({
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
  recordTab: (taskId, tab) =>
    set((state) => {
      const tabs = state.tabsByTask[taskId] ?? EMPTY_TABS;
      const existing = tabs.some((entry) => entry.id === tab.id);
      const stamped = { ...tab, lastUsed: nextTick() };
      const nextTabs = existing
        ? tabs.map((entry) => (entry.id === tab.id ? stamped : entry))
        : [...evictOldestIfFull(tabs), stamped];
      return { tabsByTask: { ...state.tabsByTask, [taskId]: nextTabs } };
    }),
  removeTab: (taskId, tabId) =>
    set((state) => {
      const tabs = state.tabsByTask[taskId] ?? EMPTY_TABS;
      if (!tabs.some((entry) => entry.id === tabId)) return state;
      return { tabsByTask: { ...state.tabsByTask, [taskId]: tabs.filter((entry) => entry.id !== tabId) } };
    }),
  sourceCheckByTask: {},
  setSourceCheck: (taskId, source) =>
    set((state) => ({
      sourceCheckByTask: { ...state.sourceCheckByTask, [taskId]: source },
    })),
  turnJump: null,
  jumpToTurn: (taskId, turnKey) =>
    set((state) => ({
      turnJump: { taskId, turnKey, nonce: (state.turnJump?.nonce ?? 0) + 1 },
    })),
}));

export function useTaskTabs(taskId: string | undefined): InboxTab[] {
  return useInboxStore((state) => (taskId ? state.tabsByTask[taskId] ?? EMPTY_TABS : EMPTY_TABS));
}

function openItem(taskId: string | null | undefined, tab: InboxTab, source: { itemId: string; deliverableId: string } | null = null) {
  if (taskId) {
    useInboxStore.getState().setSourceCheck(taskId, source);
    if (isNarrowViewport()) useInboxStore.getState().recordTab(taskId, tab);
  }
  const { pane, view } = tabAddress(taskId ?? "", tab);
  const reader = useViewStore.getState();
  if (taskId && !isNarrowViewport() && reader.reader.pane === pane && reader.view === view) reopenDeskTab(taskId, tab.id);
  if (view) reader.setView(view, pane);
  else reader.setReaderPane(pane);
}

export function openInboxFile(taskId: string, path: string) {
  openItem(taskId, itemTab({ kind: "file", path }));
}

export function openInboxDeliverable(taskId: string | null | undefined, deliverableId: string, options?: DeliverableView) {
  openItem(taskId || useViewStore.getState().selected, deliverableTab(deliverableId, options));
}

export function openDeliverableFromCheck(taskId: string, deliverableId: string, itemId: string, options?: DeliverableView) {
  openItem(taskId, deliverableTab(deliverableId, options), { itemId, deliverableId });
}

export function openInboxAutomationRun(taskId: string, automationId: string, runNumber?: number) {
  const { automations, analysis } = useViewStore.getState();
  if (!isNarrowViewport() && (automations !== null || analysis !== null)) {
    openAutomation(automationId, "log", runNumber);
    return;
  }
  openItem(taskId, itemTab({ kind: "automation", automationId, runNumber }));
  expandMobileSheetIfNarrow();
}

export function openInboxCheck(taskId: string, itemId: string, seq?: number) {
  openItem(taskId, itemTab({ kind: "checklist", itemId, seq }));
  expandMobileSheetIfNarrow();
}

export function openInboxPage(taskId: string, page: InboxPage) {
  openItem(taskId, itemTab({ kind: "page", page }));
}

export function openInboxFiles(taskId: string) {
  openItem(taskId, itemTab({ kind: "files" }));
}

export function showInboxHistory() {
  useViewStore.getState().setReaderPane("task");
}

export function activateInboxTab(taskId: string, tab: InboxTab) {
  openItem(taskId, tab);
  if (tab.kind === "checklist" || tab.kind === "automation") expandMobileSheetIfNarrow();
}

export function closeInboxTab(taskId: string, tabId: string, activeTabId: string | null) {
  const tabs = useInboxStore.getState().tabsByTask[taskId] ?? EMPTY_TABS;
  const idx = tabs.findIndex((entry) => entry.id === tabId);
  useInboxStore.getState().removeTab(taskId, tabId);
  if (activeTabId === tabId) {
    const neighbor = idx > 0 ? tabs[idx - 1] : tabs[idx + 1];
    if (neighbor) activateInboxTab(taskId, neighbor);
    else showInboxHistory();
  }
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
  const narrow = isNarrowViewport();
  if (view.automations || view.analysis) view.showAutomations(null);
  else if (narrow && (view.reader.open || view.automation)) closeReaderStep();
  useInboxStore.getState().setListMode("inbox");
  foldConversation(narrow);
  document.querySelector("[data-inbox-list-scroll]")?.scrollTo({ top: 0, behavior: scrollMotion() });
}
