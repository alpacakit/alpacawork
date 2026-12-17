import { create } from "zustand";
import { fileOpening } from "@/domain/task-files";
import { deliverableViewOf, type DeliverableView } from "@/domain/viewer-target";
import { openAnalysis } from "@/features/analysis/open";
import { openAutomation, openAutomations } from "@/features/automations/open";
import { foldConversation } from "@/features/coordinator/coordinator";
import { scrollMotion } from "@/lib/motion";
import { closeReaderStep } from "@/state/history-step";
import { faceOf, NARROW_QUERY, useViewStore, type ReaderPane } from "@/state/view-store";

import { phoneTabs, recordPhoneTab, removePhoneTab, reopenDeskTab } from "./desk-tabs";
import { tabAddress, tabFromView, tabId, type InboxTab, type InboxPage, type TabRef, type ItemKind } from "./tab-kinds";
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
const deliverableTab = (deliverableId: string, view: DeliverableView = {}) =>
  itemTab({ kind: "deliverable", deliverableId, ...deliverableViewOf(view) });

function itemTab(ref: TabRef<ItemKind>): InboxTab {
  return { ...ref, id: tabId(ref), lastUsed: 0 };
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

function openItem(taskId: string | null | undefined, tab: InboxTab, source: { itemId: string; deliverableId: string } | null = null, paneOverride?: ReaderPane) {
  const narrow = isNarrowViewport();
  if (taskId) {
    useInboxStore.getState().setSourceCheck(taskId, source);
    if (narrow) recordPhoneTab(taskId, tab);
  }
  const address = tabAddress(taskId ?? "", tab);
  const { view } = address;
  const pane = paneOverride ?? address.pane;
  const reader = useViewStore.getState();
  if (taskId && !narrow && reader.reader.pane === pane && reader.view === view) reopenDeskTab(taskId, tab.id);
  if (view) reader.setView(view, pane);
  else reader.setReaderPane(pane);
}

export function openInboxFile(taskId: string, path: string) {
  openItem(taskId, itemTab({ kind: "file", path }));
}

export function openReaderFile(taskId: string, path: string, sourcePane?: ReaderPane) {
  const reader = useViewStore.getState();
  if (!isNarrowViewport() && reader.reader.open && reader.selected === taskId && faceOf(reader) === "use") {
    const tab = tabFromView(taskId, "task", fileOpening(taskId, path).view);
    if (tab?.kind === "file") {
      const source = sourcePane ?? reader.reader.pane;
      // The Files list stays in its own desk tab. Other panes remain part of the address for Back.
      openItem(taskId, tab, null, source === "files" ? "task" : source);
      return;
    }
  }
  reader.openTaskFile(taskId, path);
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
  const tabs = phoneTabs(taskId);
  const idx = tabs.findIndex((entry) => entry.id === tabId);
  removePhoneTab(taskId, tabId);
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
