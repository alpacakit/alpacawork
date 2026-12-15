import { create } from "zustand";
import { automationRunAddress, checklistAddress, deliverableAddress, deliverableViewOf, viewerAddress, viewerTarget, type DeliverableView } from "@/domain/viewer-target";
import { openAnalysis } from "@/features/analysis/open";
import { openAutomation, openAutomations } from "@/features/automations/open";
import { useConversation } from "@/features/coordinator/coordinator";
import { foldsOpen } from "@/features/tree/section-fold";
import { scrollMotion } from "@/lib/motion";
import { NARROW_QUERY, useViewStore, type ReaderPane } from "@/state/view-store";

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
export type InboxPage = "stats" | "context";

export type InboxTab =
  | { id: string; kind: "file"; path: string; lastUsed: number }
  | ({ id: string; kind: "deliverable"; deliverableId: string; lastUsed: number } & DeliverableView)
  | { id: string; kind: "automation"; automationId: string; runNumber?: number; lastUsed: number }
  | { id: "checklist"; kind: "checklist"; itemId: string; seq?: number; lastUsed: number }
  | { id: "page"; kind: "page"; page: InboxPage; lastUsed: number }
  | { id: "files"; kind: "files"; lastUsed: number };

/** History is always tab #1; up to 3 item tabs sit beside it so the bar never overflows or demands manual cleanup. */
const MAX_EXTRA_TABS = 3;
const CHECKLIST_TAB_ID = "checklist";
const PAGE_TAB_ID = "page";
const FILES_TAB_ID = "files";
const fileTabId = (path: string) => `file:${path}`;
const deliverableTabId = (id: string) => `deliverable:${id}`;
/** One tab per deliverable: opening it another way (version, part, history) replaces how that tab shows it. */
const deliverableTab = (deliverableId: string, view: DeliverableView = {}): InboxTab => ({
  id: deliverableTabId(deliverableId),
  kind: "deliverable",
  deliverableId,
  ...deliverableViewOf(view),
  lastUsed: 0,
});
const automationTabId = (id: string) => `automation:${id}`;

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

/** Derive the active center tab from the URL-backed view store (`view` and `reader.pane`), or null for History. */
export function tabFromView(taskId: string | undefined, pane: ReaderPane, view: string | null): InboxTab | null {
  if (!taskId) return null;
  // The Files pane owns its folder and the viewer over it, including image slides.
  if (pane === "files") return { id: FILES_TAB_ID, kind: "files", lastUsed: 0 };
  const target = view ? viewerTarget(view) : null;
  if (target) {
    if (target.kind === "file") {
      if (target.reads === "file" && target.where === "task" && target.owner === taskId) {
        return { id: fileTabId(target.path), kind: "file", path: target.path, lastUsed: 0 };
      }
      // Diffs, code files, and other tasks stay with the reader's UrlViewer.
      return null;
    }
    if (target.kind === "deliverable") {
      return deliverableTab(target.id, target);
    }
    if (target.kind === "automation") {
      return {
        id: automationTabId(target.automationId),
        kind: "automation",
        automationId: target.automationId,
        runNumber: target.runNumber,
        lastUsed: 0,
      };
    }
    if (target.kind === "checklist" && target.task === taskId) {
      return { id: CHECKLIST_TAB_ID, kind: "checklist", itemId: target.item ?? "", seq: target.seq, lastUsed: 0 };
    }
  }
  if (pane === "about") return { id: PAGE_TAB_ID, kind: "page", page: "context", lastUsed: 0 };
  if (pane === "stats") return { id: PAGE_TAB_ID, kind: "page", page: "stats", lastUsed: 0 };
  return null;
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
}));

export function useTaskTabs(taskId: string | undefined): InboxTab[] {
  return useInboxStore((state) => (taskId ? state.tabsByTask[taskId] ?? EMPTY_TABS : EMPTY_TABS));
}

export function openInboxFile(taskId: string, path: string) {
  useInboxStore.getState().setSourceCheck(taskId, null);
  useInboxStore.getState().recordTab(taskId, { id: fileTabId(path), kind: "file", path, lastUsed: 0 });
  useViewStore.getState().setView(viewerAddress(taskId, path), "task");
}

export function openInboxDeliverable(
  taskId: string | null | undefined,
  deliverableId: string,
  options?: DeliverableView,
) {
  const resolvedTask = taskId || useViewStore.getState().selected;
  if (resolvedTask) {
    useInboxStore.getState().setSourceCheck(resolvedTask, null);
    useInboxStore.getState().recordTab(resolvedTask, deliverableTab(deliverableId, options));
  }
  useViewStore.getState().setView(deliverableAddress(deliverableId, options), "task");
  expandMobileSheetIfNarrow();
}

export function openDeliverableFromCheck(
  taskId: string,
  deliverableId: string,
  itemId: string,
  options?: DeliverableView,
) {
  useInboxStore.getState().setSourceCheck(taskId, { itemId, deliverableId });
  useInboxStore.getState().recordTab(taskId, deliverableTab(deliverableId, options));
  useViewStore.getState().setView(deliverableAddress(deliverableId, options), "task");
  expandMobileSheetIfNarrow();
}

export function openInboxAutomationRun(taskId: string, automationId: string, runNumber?: number) {
  const { automations, analysis } = useViewStore.getState();
  // On wide screens when the automations or analysis face is active, CenterWorkspace (inline item tabs)
  // is not mounted; open the automation window directly so TaskAutomationRuns and OriginLine remain functional.
  if (!isNarrowViewport() && (automations !== null || analysis !== null)) {
    openAutomation(automationId, "log", runNumber);
    return;
  }
  useInboxStore.getState().setSourceCheck(taskId, null);
  useInboxStore.getState().recordTab(taskId, {
    id: automationTabId(automationId),
    kind: "automation",
    automationId,
    runNumber,
    lastUsed: 0,
  });
  useViewStore.getState().setView(automationRunAddress(automationId, runNumber), "task");
  expandMobileSheetIfNarrow();
}

export function openInboxCheck(taskId: string, itemId: string, seq?: number) {
  useInboxStore.getState().setSourceCheck(taskId, null);
  useInboxStore.getState().recordTab(taskId, { id: CHECKLIST_TAB_ID, kind: "checklist", itemId, seq, lastUsed: 0 });
  useViewStore.getState().setView(checklistAddress(taskId, itemId || undefined, seq), "task");
  expandMobileSheetIfNarrow();
}

export function openInboxPage(taskId: string, page: InboxPage) {
  useInboxStore.getState().setSourceCheck(taskId, null);
  useInboxStore.getState().recordTab(taskId, { id: PAGE_TAB_ID, kind: "page", page, lastUsed: 0 });
  useViewStore.getState().setReaderPane(page === "context" ? "about" : "stats");
}

export function openInboxFiles(taskId: string) {
  useInboxStore.getState().setSourceCheck(taskId, null);
  useInboxStore.getState().recordTab(taskId, { id: FILES_TAB_ID, kind: "files", lastUsed: 0 });
  useViewStore.getState().setReaderPane("files");
}

export function showInboxHistory() {
  useViewStore.getState().setReaderPane("task");
}

export function activateInboxTab(taskId: string, tab: InboxTab) {
  switch (tab.kind) {
    case "file":
      openInboxFile(taskId, tab.path);
      return;
    case "deliverable":
      openInboxDeliverable(taskId, tab.deliverableId, deliverableViewOf(tab));
      return;
    case "automation":
      openInboxAutomationRun(taskId, tab.automationId, tab.runNumber);
      return;
    case "checklist":
      openInboxCheck(taskId, tab.itemId, tab.seq);
      return;
    case "page":
      openInboxPage(taskId, tab.page);
      return;
    case "files":
      openInboxFiles(taskId);
      return;
  }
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
  else if (narrow && (view.reader.open || view.automation)) view.closeReader();
  useInboxStore.getState().setListMode("inbox");
  const folds = foldsOpen.get();
  if (folds.review === false) {
    const next = { ...folds };
    delete next.review;
    foldsOpen.set(next);
  }
  const conversation = useConversation.getState();
  if (conversation.expanded) {
    if (narrow && document.activeElement instanceof HTMLElement && document.activeElement.closest("[data-coordinator-card]")) {
      document.activeElement.blur();
    }
    conversation.setExpanded(false);
  }
  document.querySelector("[data-inbox-list-scroll]")?.scrollTo({ top: 0, behavior: scrollMotion() });
}
