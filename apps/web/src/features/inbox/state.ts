import { create } from "zustand";
import { fileOpening } from "@/domain/task-files";
import { deliverableViewOf, type CheckCatalogView, type DeliverableDiffView, type DeliverableView } from "@/domain/viewer-target";
import { openAnalysis } from "@/features/analysis/open";
import { openAutomation, openAutomations } from "@/features/automations/open";
import { openChangeHistory } from "@/features/change-history/open";
import { foldConversation } from "@/features/coordinator/coordinator";
import { navigate } from "@/lib/history";
import { scrollMotion } from "@/lib/motion";
import { closePhonePanel, closeReaderStep } from "@/state/history-step";
import { faceOf, isNarrow, leaveSettingsFace, storedReaderTask, useViewStore, type ReaderPane } from "@/state/view-store";

import { faceDesk } from "./resource-desk-address";
import { deskSourceSlot, openDeskTab, reopenDeskTab, showDeskHistoryFrom } from "./desk-tabs";
import { updatePhoneTab } from "./phone-tabs";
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
  historyMove: { taskId: string; target: HistoryTarget; nonce: number } | null;
  moveHistoryTo: (taskId: string, target: HistoryTarget) => void;
};
type HistoryTarget = { kind: 'turn'; turnKey: string; openChecks: boolean } | { kind: 'latest' };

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
    set((state) => ({
      historyMove: { taskId, target, nonce: (state.historyMove?.nonce ?? 0) + 1 },
    })),
}));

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
  const maximize = !!options?.maximize && !narrow;
  const fromSlot = options?.fromSlot === undefined ? deskSourceSlot() : options.fromSlot;
  const current = useViewStore.getState();
  const face = faceOf(current);
  if (!narrow && face !== "use") {
    const key = faceDesk(face, null)!;
    const owner = ("owner" in tab && tab.owner) || taskId || storedReaderTask(current);
    if (!owner) return;
    navigate(() => {
      const reader = useViewStore.getState();
      if (!reader.reader.open || reader.selected !== owner || reader.reader.summary) reader.openTask(owner, { reader: true, pane });
      if (view) reader.setView(view, pane);
      else reader.setReaderPane(pane);
      const ref = tabFromView(owner, pane, view, address.path, "analysis");
      if (ref && maximize) openDeskTab(key, ref, { maximize: true });
      else if (ref) reopenDeskTab(key, ref.id);
    }, { bound: true });
    return;
  }
  const target = (view: ReturnType<typeof useViewStore.getState>) => {
    const open = view.reader.open && !!view.selected;
    const task = open ? view.selected : taskId;
    // The desk needs its task open first when no task is open, or when ⤢ comes from another face.
    return { task, open, openFirst: !narrow && (!open || (maximize && faceOf(view) !== "use")) && !!task };
  };
  const openingTask = target(useViewStore.getState()).openFirst;
  navigate(() => {
    const current = useViewStore.getState();
    const { task: deskTask, open: currentOpen, openFirst } = target(current);
    if (openFirst && deskTask) {
      current.openTask(deskTask, { reader: true, pane, leaveFace: true });
      if (view) current.setView(view, pane);
    } else {
      if (deskTask && !narrow && !maximize && current.reader.pane === pane && current.view === view) {
        reopenDeskTab(deskTask, tab.id);
      }
      if (view) current.setView(view, pane);
      else current.setReaderPane(pane);
    }
    if (maximize && deskTask) {
      const deskTab = tabFromView(deskTask, pane, view);
      if (deskTab) {
        openDeskTab(deskTask, deskTab, {
          maximize: true,
          from: currentOpen && faceOf(current) === "use" ? fromSlot : undefined,
        });
      }
    }
  }, { bound: !openingTask, fromSlot });
}

export function openInboxFile(taskId: string, path: string) {
  openItem(taskId, itemTab({ kind: "file", path }));
}

export function openReaderFile(taskId: string, path: string, sourcePane?: ReaderPane) {
  const reader = useViewStore.getState();
  const onTaskFace = faceOf(reader) === "use";
  if (!isNarrow() && (!onTaskFace || (reader.reader.open && reader.selected === taskId))) {
    const tab = tabFromView(taskId, "task", fileOpening(taskId, path).view, undefined, onTaskFace ? "desk" : "analysis");
    if (tab?.kind === "file") {
      const source = sourcePane ?? reader.reader.pane;
      // The Files list stays in its own desk tab. Other panes remain part of the address for Back.
      openItem(taskId, tab, null, onTaskFace && source !== "files" ? source : undefined);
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
    useInboxStore.getState().moveHistoryTo(taskId, { kind: 'turn', turnKey, openChecks: false });
  }, { from: taskId, write: "over" });
}

/** Open a task's one shared Overview tab, or bring it forward on a desktop face desk. */
export function openInboxOverview(taskId: string) {
  const state = useViewStore.getState();
  const key = !isNarrow() && faceOf(state) !== "use" ? faceDesk(faceOf(state), null) : null;
  navigate(() => {
    const current = useViewStore.getState();
    current.openTask(taskId, { reader: true, pane: "task", event: null });
    current.setReaderSummary(true);
    if (key) reopenDeskTab(key, "task-overview");
  }, { bound: true });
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
      current.setList("inbox");
    });
    foldConversation(narrow);
    document.querySelector("[data-inbox-list-scroll]")?.scrollTo({ top: 0, behavior: scrollMotion() });
  });
}
