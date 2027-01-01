import type { ChangeHistoryKind } from "@alpacawork/contract";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { useSurfaceReveal } from "@/components/ui/preserved-surface";
import { fileOpening } from "@/domain/task-files";
import { deliverableViewOf, viewerAddress, type CheckCatalogView, type DeliverableDiffView, type DeliverablePartAddress, type DeliverableView } from "@/domain/viewer-target";
import { openAnalysis } from "@/features/analysis/open";
import { automationListAddress, automationResults, type AutomationView } from "@/features/automations/place";
import { leaveCalendarAt, openAutomation, placeLeft, showAutomationsFace, showAutomationsTab, type SoughtRun } from "@/features/automations/open";
import { openChangeHistory, returnToChangeList } from "@/features/change-history/open";
import { changeHistoryAddress, changeListAddress, isPartOfHistory, type ChangeHistoryPlace } from "@/features/change-history/place";
import { CHANGES_TAB, groupTabPlace, updateTabFilters, type ChangesContent } from "@/features/change-history/tab-places";
import { dismissSearch } from "@/features/chrome/search-ref";
import { foldConversation } from "@/features/coordinator/coordinator";
import { navigate } from "@/lib/history";
import { scrollMotion } from "@/lib/motion";
import { closePhonePanel, closeReaderStep } from "@/state/history-step";
import { faceOf, isNarrow, isSearchShown, leaveSettingsFace, storedReaderTask, useNarrow, useViewStore, type ReaderPane } from "@/state/view-store";

import { activateDeskTab, changeDeskTab, deskModel, showDeskHistoryFrom } from "./desk-tabs";
import { activatePhoneTab, setPhoneTabOpener, updatePhoneTab, usePhonePanel, usePhoneTabs } from "./phone-tabs";
import { besideTab } from "./beside-tab";
import { closeOpenedTab, openBeside } from "./desk-reader-address";
import type { InboxSectionKey } from "./overview-layout";
import { returnToTasks } from "./task-face";
import { ofProject, tabAddress, tabFromView, tabId, type InboxTab, type InboxPage, type TabRef, type ItemKind, type Slot } from "./tab-kinds";
export { tabFromView, type InboxTab, type InboxPage } from "./tab-kinds";

export function expandMobileSheetIfNarrow() {
  if (isNarrow() && !useViewStore.getState().reader.sheet?.whole) {
    useViewStore.getState().setReaderSheet({ whole: true });
  }
}


export type InboxNavTarget = "inbox" | "analysis" | "changes";
export type { InboxSectionKey };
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
  /** One press that asked for a task's turn list, on a turn or on the newest with checks. It is gone once the list shows it. */
  turnsAsked: { taskId: string; turnKey?: string; nonce: number } | null;
  askTurns: (taskId: string, turnKey?: string) => void;
  finishTurnsAsked: (nonce: number) => void;
  /** Per task, the History on screen now: one key per time it comes into view. */
  historyShowing: Record<string, string>;
  showHistory: (taskId: string, showing: string) => void;
  hideHistory: (taskId: string, showing: string) => void;
};
let historyMoves = 0;
let turnAsks = 0;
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
  turnsAsked: null,
  askTurns: (taskId, turnKey) => set({ turnsAsked: { taskId, turnKey, nonce: ++turnAsks } }),
  finishTurnsAsked: (nonce) =>
    set((state) => (state.turnsAsked?.nonce === nonce ? { turnsAsked: null } : state)),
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

export type OpenItemOptions = { maximize?: boolean; fromSlot?: Slot | null; at?: Slot };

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
  const opening = { maximize: !!options?.maximize, at: options?.at };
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
    if (narrow) {
      const host = storedReaderTask(reader);
      if (host && tabFromView(host, reader.reader.pane, reader.view, reader.filePath?.path, "phone")) {
        setPhoneTabOpener(host, tab.id, opening.maximize);
      }
      if (opening.maximize) expandMobileSheetIfNarrow();
    }
    if (view) reader.setView(view, pane);
    else reader.setReaderPane(pane);
  }, { bound: !openingTask, fromSlot, opening });
}

export function openInboxFile(taskId: string, path: string) {
  openItem(taskId, itemTab({ kind: "file", path }));
}

export function openReaderFile(taskId: string, path: string, { sourcePane, maximize }: { sourcePane?: ReaderPane; maximize?: boolean } = {}) {
  // A project's file belongs to no task to open it in.
  if (ofProject(taskId)) return openAsTab(viewerAddress(taskId, path));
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

/** Opens an automation, one of its runs or the runs that share a row, beside the task, or in the window over a face. */
export function openInboxAutomationRun(taskId: string, automationId: string, view: AutomationView = automationResults, options?: OpenItemOptions) {
  const { automations, changes } = useViewStore.getState();
  if (!isNarrow() && (automations !== null || changes !== null)) {
    openAutomation(automationId, view);
    return;
  }
  openItem(taskId, itemTab({ kind: "automation", automationId, ...view }), null, undefined, options);
}

export function openInboxCheck(taskId: string, itemId: string, seq?: number) {
  openItem(taskId, itemTab({ kind: "checklist", itemId, seq }));
}

export function openInboxTurns(taskId: string, turnKey?: string) {
  useInboxStore.getState().askTurns(taskId, turnKey);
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

/** The tabs the add menu offers, in its order: what a task has much of, then the app's own content beside it. */
export const ADDED_TABS = { task: ["turns", "files", "context", "stats"], app: ["app-changes", "app-automations", "app-automation-calendar"] } as const;
export type AddedTab = typeof ADDED_TABS[keyof typeof ADDED_TABS][number];

/** Shows a tab of the add menu: where it already stands, else at the end of the tabs the button is of. */
export function addInboxTab(taskId: string, kind: AddedTab, at?: Slot) {
  showInboxTab(taskId, { kind }, at);
}

/** Where a task's tab stands open, with what it shows; it can stand covered by another. */
const openedDeskTab = (taskId: string, id: string) => deskModel(taskId).store.getState().tasks[taskId]?.open.find(entry => entry.id === id);
const openedPhoneTab = (taskId: string, id: string) => usePhoneTabs.getState().tasks[taskId]?.tabs.find(kept => kept.id === id);

/** Brings a tab forward as it was left where it already shows what is asked for, else opens it there. */
function showInboxTab(taskId: string, ref: TabRef<ItemKind>, at?: Slot) {
  const tab = itemTab(ref);
  const holds = (kept: TabRef) => Object.entries(ref).every(([name, value]) => kept[name as keyof TabRef] === value);
  const desk = isNarrow() ? undefined : openedDeskTab(taskId, tab.id), phone = isNarrow() ? openedPhoneTab(taskId, tab.id) : undefined;
  if (desk && holds(desk.ref)) activateDeskTab(taskId, desk);
  else if (phone && holds(phone)) activatePhoneTab(taskId, tab.id);
  // Standing, it moves to what is asked for where it stands.
  else openItem(taskId, tab, null, undefined, desk ? undefined : { at });
}

/** Opens the change history beside a task: on one change where `seq` names it, else on the whole list, or that of `kind`. */
export function openInboxChanges(taskId: string, seq?: number, kind?: ChangeHistoryKind) {
  if (seq === undefined) updateTabFilters(CHANGES_TAB, { group: undefined, kind, target: undefined, q: undefined, day: undefined });
  openItem(taskId, itemTab({ kind: "app-changes", seq }));
}

/** Opens a group of the change history beside a task, on one of its changes where `seq` names it. */
export function openInboxGroup(taskId: string, group: number, seq?: number, at?: Slot) {
  if (seq !== undefined) updateTabFilters(groupTabPlace(group), { day: undefined });
  showInboxTab(taskId, { kind: "app-group", group, ...(seq !== undefined && { seq }) }, at);
}

/** Gives the list back in a tab of the changes beside a task, shown or covered: what was open may not be in another list of them. */
export function closeOpenedChange(taskId: string, content: ChangesContent) {
  const id = tabId(content === CHANGES_TAB ? { kind: "app-changes" } : { kind: "app-group", group: 0 });
  const ref = isNarrow() ? openedPhoneTab(taskId, id) : openedDeskTab(taskId, id)?.ref;
  if (ref?.kind !== "app-changes" && ref?.kind !== "app-group") return;
  if (!ref.seq || ref.kind === "app-group" && groupTabPlace(ref.group) !== content) return;
  if (isNarrow()) updatePhoneTab(taskId, { ...ref, seq: undefined });
  else changeDeskTab(taskId, ref, { seq: undefined });
}

/** The task whose own tabs what is opened now joins: the one read, where its tabs are on screen rather than a face's. */
function hostTask() {
  const state = useViewStore.getState();
  return isNarrow() || faceOf(state) === "use" ? storedReaderTask(state) : null;
}

/** Opens what an address names as a tab of its own, of the task read or else of the face: where it stands is its kind's (`placeFor`). */
export function openAsTab(view: string) {
  const task = hostTask();
  if (!task) {
    if (besideTab(view)) openBeside(view);
    return;
  }
  const tab = tabFromView(task, "task", view, undefined, isNarrow() ? "phone" : "desk");
  if (tab) openItem(task, tab);
}

/** Opens an automation beside what is on screen: as a tab of the task read, or else in the reader's window. */
export function openAutomationBeside(id: string, { view = automationResults, ...options }: OpenItemOptions & { view?: AutomationView } = {}) {
  const task = hostTask();
  if (task) openInboxAutomationRun(task, id, view, options);
  else openAutomation(id, view);
}

/** The pane the open automation is read at, on screen or in its tab. A run belongs to its automation alone. */
function automationPaneRead(): AutomationView {
  const state = useViewStore.getState(), desk = hostTask() ?? faceOf(state), id = tabId({ kind: "automation", automationId: "" });
  const tab = isNarrow() ? openedPhoneTab(desk, id) : openedDeskTab(desk, id)?.ref;
  const read = state.automation ?? (tab?.kind === "automation" || tab?.kind === "automation-preview" ? tab : null);
  return read?.pane ? { pane: read.pane } : automationResults;
}

/** Opens what is pressed in a list of automations: unless the press names a view, it is read on at the pane of the one before. */
export const openListedAutomation = (id: string, view: AutomationView = automationPaneRead()) => openAutomationBeside(id, { view });

/**
 * The desk a list of the whole app joins as a tab: of the task read, or of the face shown, unless that face is the list
 * itself. None on a phone and where nothing is read, where the list has its face.
 */
function deskForList(own: "automations" | "changes") {
  if (isNarrow()) return null;
  const face = faceOf(useViewStore.getState());
  return hostTask() ?? (face === "use" || face === own ? null : face);
}

/** Opens the automations where they already stand open, else where they were last left. */
export function openAutomations() {
  leaveSettingsFace(() => {
    const desk = deskForList("automations"), open = desk && openedDeskTab(desk, "automation-list");
    if (!desk) showAutomationsFace();
    else if (open) activateDeskTab(desk, open);
    else openAsTab(automationListAddress({ automations: placeLeft() }));
  });
}

/**
 * Opens the change history at `place`: a part of it (an item's changes, a day's) beside what is read, or all of it where
 * the automations would open. The face shows either where it is on screen or nothing is read.
 */
export function openChanges(place: ChangeHistoryPlace) {
  leaveSettingsFace(() => {
    const state = useViewStore.getState(), task = hostTask(), onFace = !task && state.changes;
    // Settings sit over the list as it stands, in a tab covered by another one too.
    if (place.settings) {
      const desk = task ?? faceOf(state), standing = (kind: "change-list" | "change-history") => {
        const tab = isNarrow() ? openedPhoneTab(desk, kind) : openedDeskTab(desk, kind)?.ref;
        return tab?.kind === kind ? tab.changes : undefined;
      };
      place = { ...onFace || (standing("change-list") ?? standing("change-history")), ...place };
    }
    const part = isPartOfHistory(place), nothingRead = !task && faceOf(state) === "use" && !state.automation;
    if (part ? onFace || nothingRead : !deskForList("changes")) openChangeHistory(place);
    else openAsTab(part ? changeListAddress(place) : changeHistoryAddress(place));
  });
}

/** Shows the automations' calendar beside what is on screen: as a tab of the task read, or else on the automations face, before what is open there. Left as it was unless a run is sought. */
export function openAutomationCalendar(sought?: SoughtRun) {
  const task = hostTask();
  navigate(() => {
    // What is searched for beside a task is a task.
    if (sought) leaveCalendarAt(sought, task ? "" : useViewStore.getState().query.trim().toLowerCase());
    if (task) return addInboxTab(task, "app-automation-calendar");
    showAutomationsTab("calendar");
    const face = isNarrow() ? undefined : openedDeskTab("automations", "automations");
    if (face) activateDeskTab("automations", face);
    else closeOpenedTab();
    // Back leads to what stood before it.
  }, task ? undefined : { write: "open" });
}

export function showInboxHistory() {
  useViewStore.getState().setReaderSummary(false);
}

export function pickInboxTarget(target: InboxNavTarget) {
  if (target === "analysis") {
    openAnalysis();
    return;
  }
  if (target === "changes") {
    returnToChangeList();
    return;
  }
  const narrow = isNarrow(), away = faceOf(useViewStore.getState()) !== "use";
  // The list changes beside what is read; what stands in front of it goes only with the face, or with a phone's sheet.
  const move = narrow || away ? leaveSettingsFace : (run: () => void) => run();
  move(() => {
    const view = useViewStore.getState();
    if (narrow && (view.reader.open || view.automation) && !view.analysis && !view.automations && !view.changes) closeReaderStep();
    navigate(() => {
      if (away) returnToTasks();
      if (isSearchShown(useViewStore.getState())) dismissSearch();
      if (!away) useViewStore.getState().setList("inbox");
    });
    foldConversation(narrow);
    if (away) return;
    document.querySelector("[data-inbox-list-scroll]")?.scrollTo({ top: 0, behavior: scrollMotion() });
  });
}
