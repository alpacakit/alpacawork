import { useEffect, useState } from "react";
import { create } from "zustand";
import { useSurfaceReveal } from "@/components/ui/preserved-surface";
import { fileOpening } from "@/domain/task-files";
import { deliverableViewOf, type CheckCatalogView, type DeliverableDiffView, type DeliverablePartAddress, type DeliverableView } from "@/domain/viewer-target";
import { openAnalysis } from "@/features/analysis/open";
import { openAutomation, openAutomations } from "@/features/automations/open";
import { openChangeHistory } from "@/features/change-history/open";
import { dismissSearch } from "@/features/chrome/search-ref";
import { foldConversation } from "@/features/coordinator/coordinator";
import { navigate } from "@/lib/history";
import { scrollMotion } from "@/lib/motion";
import { closePhonePanel, closeReaderStep } from "@/state/history-step";
import { faceOf, isNarrow, isSearchShown, leaveSettingsFace, storedReaderTask, useNarrow, useViewStore, type ReaderPane } from "@/state/view-store";

import { showDeskHistoryFrom } from "./desk-tabs";
import { setPhoneTabOpener, updatePhoneTab, usePhonePanel } from "./phone-tabs";
import { tabAddress, tabFromView, tabId, type InboxTab, type InboxPage, type TabRef, type ItemKind, type Slot } from "./tab-kinds";
export { tabFromView, type InboxTab, type InboxPage } from "./tab-kinds";

export function expandMobileSheetIfNarrow() {
  if (isNarrow() && !useViewStore.getState().reader.whole) {
    useViewStore.getState().setReaderWhole(true);
  }
}


export type InboxNavTarget = "inbox" | "analysis" | "automations" | "changes";
/** Right-column sections in the order the user judges a task. */
export type InboxSectionKey = "checklist" | "artifacts" | "automations" | "family" | "dependencies" | "stats" | "context";
const deliverableTab = (deliverableId: string, view: DeliverableView = {}) =>
  itemTab({ kind: "deliverable", deliverableId, ...deliverableViewOf(view) });

function itemTab(ref: TabRef<ItemKind>): InboxTab {
  return { ...ref, id: tabId(ref), lastUsed: 0 };
}

type InboxState = {
  /** Per task and right-column section, the signature last seen; closed sections whose signature moved on show the dot. */
  seen: Record<string, Partial<Record<InboxSectionKey, string>>>;
  markSeen: (task: string, section: InboxSectionKey, signature: string) => void;
  /** Per task, the last History signature seen while History tab was active, so background arrivals light up the History tab dot. */
  historySeen: Record<string, string>;
  markHistorySeen: (task: string, signature: string) => void;
  /** Check item that jumped to the currently opened deliverable, so the right column keeps its origin mark. */
  sourceCheckByTask: Record<string, { itemId: string; deliverableId: string } | null>;
  setSourceCheck: (taskId: string, source: { itemId: string; deliverableId: string } | null) => void;
  /**
   * One request to move a task's History, for the History shown when it was asked (`showing`), or for the next one
   * to show when none was. It is gone once History lands on it, and when a different showing of that History begins.
   */
  historyMove: { taskId: string; target: HistoryTarget; nonce: number; showing: string | null } | null;
  moveHistoryTo: (taskId: string, target: HistoryTarget) => void;
  finishHistoryMove: (nonce: number) => void;
  /** Per task, the History on screen now: one key per time it comes into view. */
  historyShowing: Record<string, string>;
  showHistory: (taskId: string, showing: string) => void;
  hideHistory: (taskId: string, showing: string) => void;
};
let historyMoves = 0;
type HistoryTarget = { kind: 'turn'; turnKey: string } | { kind: 'latest' };

export const useInboxStore = create<InboxState>((set) => ({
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
  historyMove: null,
  moveHistoryTo: (taskId, target) =>
    set((state) => ({ historyMove: { taskId, target, nonce: ++historyMoves, showing: state.historyShowing[taskId] ?? null } })),
  finishHistoryMove: (nonce) =>
    set((state) => (state.historyMove?.nonce === nonce ? { historyMove: null } : state)),
  historyShowing: {},
  showHistory: (taskId, showing) =>
    set((state) => {
      const move = state.historyMove?.taskId === taskId ? state.historyMove : null;
      return {
        historyShowing: { ...state.historyShowing, [taskId]: showing },
        ...(move && move.showing !== showing && { historyMove: move.showing === null ? { ...move, showing } : null }),
      };
    }),
  hideHistory: (taskId, showing) =>
    set((state) => {
      if (state.historyShowing[taskId] !== showing) return state;
      const { [taskId]: _gone, ...historyShowing } = state.historyShowing;
      return { historyShowing };
    }),
}));

/** The move the History on screen is to make: none while the request waits for a History to show, or outlived the one it was for. */
export const shownHistoryMove = (taskId: string) => ({ historyMove: move, historyShowing }: InboxState) =>
  move && move.taskId === taskId && move.showing !== null && move.showing === historyShowing[taskId] ? move : null;

let historyShowings = 0;
/** Says this task's History is on screen: from when it shows (again) until it is hidden, covered by a phone panel, turned to another task or gone. */
export function useHistoryShowing(taskId: string) {
  const [instance] = useState(() => ++historyShowings);
  const reveal = useSurfaceReveal();
  const narrow = useNarrow();
  const covered = !!usePhonePanel() && narrow;
  const [shown, setShown] = useState({ taskId, covered, times: 0 });
  if (shown.taskId !== taskId || shown.covered !== covered) setShown({ taskId, covered, times: shown.times + 1 });
  const showing = covered ? null : `${instance}:${reveal}:${shown.times}`;
  useEffect(() => {
    if (!showing) return;
    useInboxStore.getState().showHistory(taskId, showing);
    return () => useInboxStore.getState().hideHistory(taskId, showing);
  }, [taskId, showing]);
}

export type OpenItemOptions = { maximize?: boolean; fromSlot?: Slot | null };

function openItem(
  taskId: string | null | undefined,
  tab: InboxTab,
  source: { itemId: string; deliverableId: string } | null = null,
  paneOverride?: ReaderPane,
  options?: OpenItemOptions,
) {
  const narrow = isNarrow();
  if (taskId) {
    useInboxStore.getState().setSourceCheck(taskId, source);
  }
  const address = tabAddress(taskId ?? "", tab);
  const { view } = address;
  const pane = paneOverride ?? address.pane;
  const opening = { maximize: !!options?.maximize };
  const fromSlot = options?.fromSlot;
  const current = useViewStore.getState();
  if (!narrow && faceOf(current) !== "use") {
    const owner = ("owner" in tab && tab.owner) || taskId || storedReaderTask(current);
    if (!owner) return;
    navigate(() => {
      const reader = useViewStore.getState();
      if (!reader.reader.open || reader.selected !== owner || reader.reader.summary) reader.openTask(owner, { reader: true, pane });
      if (view) reader.setView(view, pane);
      else reader.setReaderPane(pane);
    }, { bound: true, fromSlot, opening });
    return;
  }
  const taskToOpen = (reader: ReturnType<typeof useViewStore.getState>) => {
    if (narrow) return null;
    const shown = reader.reader.open ? reader.selected : null;
    if (opening.maximize && faceOf(reader) !== "use") return shown ?? taskId;
    return shown ? null : taskId;
  };
  const openingTask = taskToOpen(current);
  navigate(() => {
    const reader = useViewStore.getState();
    const task = taskToOpen(reader);
    if (task) reader.openTask(task, { reader: true, pane, leaveFace: true });
    if (narrow && opening.maximize) {
      const host = storedReaderTask(reader);
      if (host && tabFromView(host, reader.reader.pane, reader.view, reader.filePath?.path, "phone")) {
        setPhoneTabOpener(host, tab.id);
      }
      expandMobileSheetIfNarrow();
    }
    if (view) reader.setView(view, pane);
    else reader.setReaderPane(pane);
  }, { bound: !openingTask, fromSlot, opening });
}

export function openInboxFile(taskId: string, path: string) {
  openItem(taskId, itemTab({ kind: "file", path }));
}

export function openReaderFile(taskId: string, path: string, { sourcePane, maximize }: { sourcePane?: ReaderPane; maximize?: boolean } = {}) {
  const reader = useViewStore.getState();
  const onTaskFace = faceOf(reader) === "use";
  if (!isNarrow() && (!onTaskFace || (reader.reader.open && reader.selected === taskId))) {
    const tab = tabFromView(taskId, "task", fileOpening(taskId, path).view, undefined, onTaskFace ? "desk" : "analysis");
    if (tab?.kind === "file") {
      const source = sourcePane ?? reader.reader.pane;
      // The Files list stays in its own desk tab. Other panes remain part of the address for Back.
      openItem(taskId, tab, null, onTaskFace && source !== "files" ? source : undefined, { maximize });
      return;
    }
  }
  reader.openTaskFile(taskId, path);
}

export function openInboxDeliverable(taskId: string | null | undefined, deliverableId: string, options?: DeliverableView & OpenItemOptions) {
  openItem(taskId || useViewStore.getState().selected, deliverableTab(deliverableId, options), null, undefined, options);
}

export function openInboxDeliverableDiff(taskId: string | null | undefined, diff: DeliverableDiffView) {
  const task = taskId || useViewStore.getState().selected;
  const source = task ? useInboxStore.getState().sourceCheckByTask[task] : null;
  openItem(task, itemTab({ kind: "deliverable-diff", ...diff }), source?.deliverableId === diff.deliverableId ? source : null);
}

export function openInboxDeliverableHtml(taskId: string | null | undefined, part: DeliverablePartAddress, fromSlot: Slot | null) {
  const task = taskId || useViewStore.getState().selected;
  const source = task ? useInboxStore.getState().sourceCheckByTask[task] : null;
  openItem(task, itemTab({ kind: "deliverable-html", ...part }), source?.deliverableId === part.deliverableId ? source : null,
    undefined, { maximize: true, fromSlot });
}

export function openDeliverableFromCheck(taskId: string, deliverableId: string, itemId: string, options?: DeliverableView & OpenItemOptions) {
  openItem(taskId, deliverableTab(deliverableId, options), { itemId, deliverableId }, undefined, options);
}

export function openInboxAutomationRun(taskId: string, automationId: string, runNumber?: number) {
  const { automations, changes } = useViewStore.getState();
  if (!isNarrow() && (automations !== null || changes !== null)) {
    openAutomation(automationId, "log", runNumber);
    return;
  }
  openItem(taskId, itemTab({ kind: "automation", automationId, runNumber }));
}

export function openInboxCheck(taskId: string, itemId: string, seq?: number) {
  openItem(taskId, itemTab({ kind: "checklist", itemId, seq }));
}

export function openInboxTurns(taskId: string, turnKey?: string) {
  openItem(taskId, itemTab({ kind: "turns", turnKey }));
}

export function jumpFromInboxTurns(taskId: string, turnKey: string) {
  const narrow = isNarrow();
  const source = { kind: "turns", turnKey } as const;
  if (narrow) {
    updatePhoneTab(taskId, source);
    closePhonePanel();
  }
  navigate(() => {
    if (!narrow) {
      const state = useViewStore.getState();
      if (faceOf(state) !== "use") state.openTask(taskId, { reader: true, pane: "task", event: null });
      else showDeskHistoryFrom(taskId, source);
    }
    else if (useViewStore.getState().reader.summary) useViewStore.getState().setReaderSummary(false);
    useInboxStore.getState().moveHistoryTo(taskId, { kind: 'turn', turnKey });
  }, { from: taskId, write: "over" });
}

/** Open a task's one shared Overview tab, or bring it forward on a desktop face desk. */
export function openInboxOverview(taskId: string) {
  navigate(() => {
    const current = useViewStore.getState();
    current.openTask(taskId, { reader: true, pane: "task", event: null });
    current.setReaderSummary(true);
  }, { bound: true, opening: { maximize: false } });
}

export function openInboxCheckCatalog(owner: string, view: CheckCatalogView = {}, options?: OpenItemOptions) {
  const task = storedReaderTask(useViewStore.getState()) ?? owner;
  openItem(task, itemTab({ kind: "check-catalog", ...view, ...(owner !== task && { owner }) }), null, undefined, options);
}

export function openInboxPage(taskId: string, page: InboxPage) {
  openItem(taskId, itemTab({ kind: page }));
}

export function openInboxFiles(taskId: string) {
  openItem(taskId, itemTab({ kind: "files" }));
}

export function showInboxHistory() {
  useViewStore.getState().setReaderSummary(false);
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
  if (target === "changes") {
    openChangeHistory();
    return;
  }
  leaveSettingsFace(() => {
    const view = useViewStore.getState();
    const narrow = isNarrow();
    if (narrow && (view.reader.open || view.automation) && !view.analysis && !view.automations && !view.changes) closeReaderStep();
    navigate(() => {
      const current = useViewStore.getState();
      if (current.automations || current.analysis || current.changes) current.showAutomations(null);
      if (isSearchShown(current)) dismissSearch();
      current.setList("inbox");
    });
    foldConversation(narrow);
    document.querySelector("[data-inbox-list-scroll]")?.scrollTo({ top: 0, behavior: scrollMotion() });
  });
}
