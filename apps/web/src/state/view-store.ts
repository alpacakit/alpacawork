import { unfoldLinkedFolder } from "./files-fold";
import { startTime } from '@/features/telemetry/count';
import { useSyncExternalStore } from "react";
import { create } from "zustand";
import { fileOpening } from "@/domain/task-files";
import { viewerTarget } from "@/domain/viewer-target";
import { keptDeskAddress, ownDeskHistory } from "@/features/inbox/desk-tabs";
import { navigate, type Write } from "@/lib/history";
import { openSettingsAddress, settingsMoved, useDialogStore } from "./dialog-store";
import { isNarrow } from "./narrow";
import { newStand, type SheetStand } from "./sheets";
import { markRead } from "./read-store";
import { useHistoryEvent } from "./history-event";
import { automationsHome, automationsMoved, automationsStepped, type AutomationsPlace, type AutomationView, automationResults, type OpenAutomation, sameView } from "@/features/automations/place";
import { analysisMoved, analysisValues, type AnalysisPlace } from "@/features/analysis/place";
import { changeHistoryHome, changeHistoryMoved, changeHistoryValues, changeScopeMoved, type ChangeHistoryPlace } from "@/features/change-history/place";

/**
 * What the reader is looking at: the list's project, the search,
 * and the full-text panel. Several parts of the screen
 * read and change these, so they live here rather than in one component.
 *
 * Kept elsewhere: task data (TanStack Query, `data/queries.ts`), read marks
 * (`read-store.ts`), the open dialog (`dialog-store.ts`), and anything only
 * one component uses (its own useState).
 */
export { isNarrow, NARROW_QUERY, subscribeNarrow, useNarrow } from "./narrow";
/** A text search shows results in the list's place. */
export const gathering = (state: { query: string }) => !!state.query;
/** The search row stands while asked for and always while a search is set; pressing its button closes what stands. */
export const isSearchShown = (state: { searchOpen: boolean; query: string }) => state.searchOpen || gathering(state);
/**
 * The reader's report column, file sheet, context page, or the task's figures (its Stats page).
 */
export type ReaderPane = "task" | "files" | "about" | "stats";

/**
 * The pane a task opens on: the one named, else History. On a phone, whose panes take each other's place, moving the
 * open reader to another task keeps the pane shown, since every task has one of each, unless a row or a picture is
 * named; what is open over it (a file, a deliverable, a check) is the left task's own and is let go with it.
 */
export function openingPane({ task, pane, event, image }: { task: string; pane?: ReaderPane; event?: string | null; image?: string | null },
  from?: { task: string | null; pane: ReaderPane }): ReaderPane {
  return pane ?? (!isNarrow() || event || image || !from?.task || task === from.task ? "task" : from.pane);
}

/**
 * What the URL shows. A task it names that is still being looked up is kept as the URL names it
 * (`taskAddress`, with `task` null): the screen waits for it, and writes it back as it is.
 */
export const TASK_LISTS = ["inbox", "automations", "other"] as const;
export type TaskList = typeof TASK_LISTS[number];

export type Navigation = { list: TaskList; summary: boolean; project: string | null; task: string | null; taskAddress: string | null; pane: ReaderPane; path: string | null; query: string; image: string | null;
  /** The document read in the viewer (see viewer-target.ts), a surface as `image` is. */
  view: string | null; event: string | null; turnSequence?: boolean;
  /** The automations face (its table or its runs); null on another face. A task may be open over any face. */
  automations: AutomationsPlace | null;
  /**
   * The automation open in the reader's window, over any face, as a task is: the window shows one or the other, so at
   * most one of `automation` and the reader's task is set.
   */
  automation: OpenAutomation | null;
  /** The analysis face and what is open on it; null on another face. At most one face field is set. */
  analysis: AnalysisPlace | null;
  /** The change history face and its filters; null on another face. */
  changes: ChangeHistoryPlace | null;
  /** What belongs to no task, open beside the face's own content (`beside-tab.ts`); null on the list of tasks. */
  beside: string | null;
  /** The page of the settings open over all of it (`settingsAddress`); null while they are closed. */
  settings: string | null };
/** Which face the screen shows: the list of tasks to work with (Use), the analysis, the automations, or the change history. */
export type FaceName = "use" | "analysis" | "automations" | "changes";
export const faceOf = (navigation: Pick<Navigation, "automations" | "analysis" | "changes">): FaceName =>
  navigation.automations ? "automations" : navigation.analysis ? "analysis" : navigation.changes ? "changes" : "use";
/**
 * Whether a face's own part is under the task's panel: a task opens over any face as one panel (`openTask` leaves the
 * face as it is). What is under it stays drawn, hidden where it would stand in the panel's place, so closing the task
 * shows it as it was left (its scroll, what was open in it): never taken off the page for the while.
 */
/** The task the navigation's reader shows, known or waited for. */
export const readerOn = (navigation: Navigation) => navigation.task ?? navigation.taskAddress;
/** A place in the reader: a task and what of it is shown (Reports, About, Files and the folder or file open there). */
export type ReaderPlace = { task: string; pane: ReaderPane; path: string | null };
/** Where the navigation's reader is, when it is open. */
export const readerPlace = (navigation: Navigation): ReaderPlace | null => {
  const task = readerOn(navigation);
  return task ? { task, pane: navigation.pane, path: navigation.path } : null;
};

/** Opening a file reads it in the phone resource panel. An explicit zoom within a document still uses the gallery. */
export const fileOpeningInReader = (task: string, path: string) => fileOpening(task, path, isNarrow() ? "view" : "image");

type ViewState = {
  /**
   * The project Task the list is narrowed to (its ID, the URL's `project`): its subtree, nested projects included; null
   * shows every project. What the screen opens and the project are kept one where the URL is written (state/bootstrap.ts):
   * a task opened outside it widens the list to every project, and choosing a project closes what is outside it.
   */
  project: string | null;
  /** Narrow the list to one project, or show every project. */
  setProject: (project: string | null) => void;
  list: TaskList;
  setList: (list: TaskList) => void;
  query: string;
  /** Whether the first URL navigation has been applied to this screen. */
  navigationReady: boolean;
  /** An edit before that navigation takes precedence over the initial URL, including an empty query. */
  queryEditedBeforeNavigation: boolean;
  /** The underlying task selection. Use the current reader for controls beside the face. */
  selected: string | null;
  /** The image named by the URL in either the report or file slider. */
  image: string | null;
  setImage: (image: string | null) => void;
  /** The document read in the viewer over the reader, as the URL's `view` names it. */
  view: string | null;
  setView: (view: string | null, pane?: ReaderPane) => void;
  /** The report row open in the task's column, as the URL's `event` names it: a time mark, a link or the row itself. */
  event: string | null;
  setEvent: (event: string | null) => void;
  /** The full text: whether it is shown and which pane it shows. */
  reader: { open: boolean; pane: ReaderPane;
    /**
     * The task's Overview chosen in History's place (its tab in the reader's tab row, or beside History on a phone's
     * sheet): what the reader shows there when it has its own tabs, and what closing a tab opened from it, or leaving
     * that tab's task, comes back to. On a phone sheet a tab opened from it stands over this base. Only History chosen,
     * or a row named, ends it (`keptSummary`).
     */
    summary: boolean;
    /** How this reader entry began, written with the entry itself. */
    entry: "fresh" | "switch" | "navigation";
    returnTo: { element: HTMLElement; selected: string | null } | null; turnSequence?: boolean;
    /** Counts the reader's openings by hand (not its moving on to the next question): each is a card of its own. */
    opening?: number;
    /**
     * On a phone the reader is a sheet from the bottom (`TaskSheet`), the same one while it goes from a task to an
     * automation and back. How tall it stands is kept with the step (`HistoryEntry.sheet`), so going back finds what was
     * there as tall as it was left.
     */
    sheet?: SheetStand;
    /**
     * The task the URL opens the reader on that is still being looked up, as the URL names it (`awaitedTask`): the
     * reader stands, waiting for it, with no task selected.
     */
    address?: string | null };
  /**
   * The folder or file open in a rule tab (the Files tab's `path` in the URL):
   * "" is the Task folder, "dir/" a folder, anything else a file or request ID.
   */
  filePath: { taskId: string; path: string } | null;
  /** Narrow width only: the search row is shown (its button in the app bar). It is always shown while a search is set. */
  searchOpen: boolean;
  openSearch: () => void;
  closeSearch: () => void;
  toggleSearch: () => void;
  setQuery: (query: string, options?: { leaveFace?: boolean }) => void;
  clearSearch: () => void;
  select: (id: string) => void;
  /**
   * Opens a task: on the desk at its History, unless the call names a pane. `step`: the reader goes on to the next task
   * from the one it shows, in the tab being read.
   */
  openTask: (id: string, options?: { step?: boolean; pane?: ReaderPane; reader?: boolean; whole?: boolean; returnTo?: HTMLElement; turnSequence?: boolean; event?: string | null; leaveFace?: boolean }) => void;
  closeDetail: (id?: string) => void;
  openReader: (id: string) => void;
  closeReader: () => void;
  setReaderPane: (pane: ReaderPane) => void;
  /** Show the task's Overview in History's place, ending any other pane; false chooses History. */
  setReaderSummary: (summary: boolean) => void;
  setReaderSheet: (stand: Partial<SheetStand>) => void;
  /**
   * A path of a Task's folder pressed (a link, an attachment), opened as it opens (fileOpening): a file read in the viewer
   * over what the reader shows, where it shows one; else, and for a folder or a picture, the Task's Files tab on it.
   */
  openTaskFile: (taskId: string, path: string) => void;
  /** Change the folder shown in Files without closing a document beside it. */
  setFilePath: (taskId: string, path: string) => void;
  /** Show Files on a folder, dismissing a document shown in its place. */
  showFileList: (taskId: string, path: string) => void;
  /** The automations face and what is open on it (`Navigation.automations`). */
  automations: AutomationsPlace | null;
  /** The automation open in the reader's window (`Navigation.automation`). */
  automation: OpenAutomation | null;
  /** Opens an automation in the reader's window over the face shown (a task open there gives way to it). */
  openAutomation: (id: string, view?: AutomationView) => void;
  /** Shows another part of the automation open. */
  setAutomationView: (view: AutomationView) => void;
  /** Shows the automations at a place (closing a task open over another place, ending a search); null goes back to the list of tasks. */
  showAutomations: (place: AutomationsPlace | null) => void;
  /** The analysis face and what is open on it (`Navigation.analysis`). */
  analysis: AnalysisPlace | null;
  /** Shows the analysis at a place, as `showAutomations` shows the automations; null goes back to the list of tasks. */
  showAnalysis: (place: AnalysisPlace | null) => void;
  /** The change history face and its filters (`Navigation.changes`). */
  changes: ChangeHistoryPlace | null;
  /** Shows the change history at a place, as `showAutomations` shows the automations; null goes back to the list of tasks. */
  showChanges: (place: ChangeHistoryPlace | null) => void;
  /** Filters the change history shown, whatever is open beside it. */
  filterChanges: (place: ChangeHistoryPlace) => void;
  /** What is open beside the face's own content (`Navigation.beside`). */
  beside: string | null;
  /** Opens it over the face shown, in the reader's place; over the list of tasks, on the change history. Null closes it. */
  showBeside: (address: string | null) => void;
  /** Apply a validated URL as one transition, without the side effects of the individual navigation actions. */
  applyNavigation: (navigation: Navigation, sheet?: SheetStand) => void;
};

/**
 * An input drawn inside the full text (the body editor, the send-back) lives as long as that task's full text is open: closing it, or opening
 * another task in it, ends the input and its draft.
 */
function endReaderInput(next: string | null) {
  const dialogs = useDialogStore.getState();
  const dialog = dialogs.dialog;
  if (dialog?.kind === "input" && dialog.taskId !== next) dialogs.close();
}

/**
 * The shared cleanup when the full text closes: its input ends, and a jump to an event still on its way
 * is let go (its callers clear `event`).
 */
function finishReaderClose() {
  endReaderInput(null);
  useHistoryEvent.getState().pick("", null);
}

function closedReader(reader: ViewState["reader"]): ViewState["reader"] {
  finishReaderClose();
  return readerWithoutSelection({ reader, selected: null, automation: null }).reader;
}

type FaceReader = Pick<ViewState, "reader" | "selected" | "automation">;

/** A face taking the task's place starts without a reader selection. */
function readerWithoutSelection(state: FaceReader): FaceReader {
  return { selected: null, automation: null, reader: { ...state.reader, open: false, address: null, pane: "task", summary: false, returnTo: null, sheet: undefined } };
}

type CurrentReader = { task: string | null; address: string | null; automation: OpenAutomation | null };
const NO_CURRENT_READER: CurrentReader = { task: null, address: null, automation: null };

function visibleReader(state: FaceReader, covered: boolean): CurrentReader {
  if (covered) return NO_CURRENT_READER;
  const task = storedReaderTask(state);
  return { task, address: task ?? awaitedTask(state), automation: state.automation };
}

/** The selection shown beside the current face. A reader covered by a phone's settings keeps its own place in the store. */
export function currentReader() {
  return visibleReader(useViewStore.getState(), isNarrow() && useDialogStore.getState().settingsShown);
}

/**
 * One subscription over the view and the dialog, so a part redraws only when what it selects changes, not
 * whenever the reader is covered or uncovered. `select` returns a primitive.
 */
export function useCurrentReader<T extends string | number | boolean | null>(select: (reader: CurrentReader) => T): T {
  return useSyncExternalStore(subscribeCurrentReader, () => select(currentReader()));
}

export function subscribeCurrentReader(onChange: () => void) {
  const fromView = useViewStore.subscribe(onChange);
  const fromDialog = useDialogStore.subscribe(onChange);
  return () => { fromView(); fromDialog(); };
}

/** Return to the list row that opened the reader, or its regular task control. */
function focusReturn(element: HTMLElement | null, selectors: string[]) {
  const transition = useViewStore.getState().reader;
  requestAnimationFrame(() => {
    if (useViewStore.getState().reader !== transition) return;
    if (element?.isConnected && getComputedStyle(element).display !== "none") {
      element.focus({ preventScroll: true });
      return;
    }
    for (const selector of selectors) {
      const target = document.querySelector<HTMLElement>(selector);
      if (target && getComputedStyle(target).display !== "none") { target.focus({ preventScroll: true }); return; }
    }
  });
}

/** Where focus goes once the reader now open has closed (by `closeReader`, or by going back past its steps). */
export function readerFocusReturn(): () => void {
  const { selected, reader } = useViewStore.getState();
  if (!selected || !reader.open) return () => {};
  const element = reader.returnTo?.element ?? null;
  return () => focusReturn(element, [`[data-read="${CSS.escape(selected)}"]`, `[data-unit-row="${CSS.escape(selected)}"]`]);
}

/** Whether the reader's window stands, on a task (known or waited for) or on an automation. */
const readerStands = ({ reader, automation }: Pick<ViewState, "reader" | "automation">) => reader.open || !!automation;
/**
 * How tall `opened` (a task or an automation) is to stand. Over a sheet, as tall as that one: whole where it is, else at
 * its share with nothing chosen yet. Opened again where it stands already, what was chosen for it holds.
 */
export const nextStand = (state: FaceReader, opened: string | null, whole?: boolean): SheetStand => {
  const under = readerStands(state) ? state.reader.sheet : undefined;
  if (!under) return newStand(whole);
  const again = opened !== null && opened === (storedReaderAddress(state) ?? state.automation?.id);
  return { share: under.share, whole: whole ?? (again ? under.whole : under.whole || undefined) };
};

const pressedReaderEntry = (reader: ViewState["reader"]) => reader.open ? "switch" : "fresh";
export const readerOpenedByPress = ({ reader }: Pick<ViewState, "reader">) => reader.entry !== "navigation";
/**
 * The task the reader waits for, as the URL names it: the reader is open on no task selected, which only the URL makes
 * (every action that opens it selects a task; every one that closes it closes it).
 */
export const awaitedTask = ({ reader, selected }: Pick<ViewState, "reader" | "selected">) =>
  reader.open && !selected ? reader.address ?? null : null;

/** The task kept by the reader, including while covered. Screen controls use the current reader instead. */
export const storedReaderTask = ({ reader, selected }: Pick<ViewState, "reader" | "selected">) => reader.open ? selected : null;
/** The stored reader's task or the URL address it waits for. */
export const storedReaderAddress = (state: Pick<ViewState, "reader" | "selected">) => storedReaderTask(state) ?? awaitedTask(state);


/** A search edit made before the first URL navigation takes precedence over that URL (`queryEditedBeforeNavigation`). */
const queryEdit = (state: Pick<ViewState, "navigationReady" | "queryEditedBeforeNavigation">) =>
  ({ queryEditedBeforeNavigation: !state.navigationReady || state.queryEditedBeforeNavigation });

/**
 * An action changing what the URL shows (the reader, its tab, folder, picture and row, the project and search):
 * one intent of the history's (`navigate`, lib/history.ts), applied now or once the page's own move is there, and written
 * into the URL as it applies. A `bound` one acts on what the reader shows when it is called.
 */
function intent<A extends unknown[]>(change: (...args: A) => void, bound: boolean | ((...args: NoInfer<A>) => boolean) = false, write?: Write) {
  return (...args: A) => navigate(() => change(...args), { bound: typeof bound === "boolean" ? bound : bound(...args), write });
}

/** Moving to another face or task, or to another place in the reader, leaves the settings. */
export const leaveSettingsFace = (move: () => void) => useDialogStore.getState().leaveSettings(move);

function faceIntent<A extends unknown[]>(change: (...args: A) => void, bound?: boolean | ((...args: NoInfer<A>) => boolean), write?: Write) {
  const move = intent(change, bound, write);
  return (...args: A) => leaveSettingsFace(() => move(...args));
}

/** The face shown and what is open on it: the automations, the analysis, the change history, or none (the list of tasks). */
type Face = Pick<Navigation, "automations" | "analysis" | "changes" | "beside">;
const NO_FACE: Face = { automations: null, analysis: null, changes: null, beside: null };
/** Two analysis places name the same span and layers when their addresses match. */
const sameAnalysis = (a: AnalysisPlace | null, b: AnalysisPlace | null) => a === b || !!a && !!b
  && String(analysisValues(a)) === String(analysisValues(b));
/** The place the URL names, or the one shown where that is the same: coming back to it redraws nothing. */
const keptChanges = (shown: ChangeHistoryPlace | null, named: ChangeHistoryPlace | null) =>
  String(changeHistoryValues(shown)) === String(changeHistoryValues(named)) ? shown : named;
/**
 * The one move of the face (the automations, analysis, or change history shown at a place, or the list of tasks):
 * what moves under a task open over it closes that task, as moving under any surface does, and so does what is opened
 * in the task's place (`inPlace`).
 */
function toFace(state: ViewState, face: Face, inPlace = false): Partial<ViewState> {
  const moved = inPlace || automationsMoved(state.automations, face.automations)
    || !sameAnalysis(state.analysis, face.analysis)
    || changeScopeMoved(state.changes, face.changes);
  const leavesReader = (moved || !!face.analysis) && state.reader.open;
  if (leavesReader) finishReaderClose();
  return { ...face, ...moved && state.automation ? { automation: null } : {},
    ...leavesReader ? { ...readerWithoutSelection(state), ...NO_SURFACE, event: null } : {} };
}
/** The face shown by its switch, a link or a notification: coming to a face (not the list's) ends a search too. */
const showFace = (state: ViewState, face: Face, inPlace?: boolean): Partial<ViewState> => ({ ...toFace(state, face, inPlace),
  ...(!!face.automations !== !!state.automations || face.analysis || (!!face.changes && !state.changes)) ? { searchOpen: false, query: "", ...state.query ? queryEdit(state) : {} } : {} });

/** What closes with the reader or a move in it: every surface over it (`surfacesOf`, state/history-step.ts). */
const NO_SURFACE = { image: null, view: null } as const;
/** The one rule for the summary over a move of the reader: kept unless the move names History or one of its rows. */
export const keptSummary = (summary: boolean | undefined, move: { event: string | null; history?: boolean }) =>
  !!summary && !move.event && !move.history;
/** The reader as an item opens in it: over the summary on a phone's sheet, in its place on the desk, whose tabs stand side by side. */
const underItem = (reader: ViewState["reader"]) => ({ ...reader, summary: isNarrow() && reader.summary });
/** One transition for switching the reader pane while clearing transient surfaces above it. */
const readerPaneTransition = (state: Pick<ViewState, "reader">, pane: ReaderPane) =>
  ({ ...NO_SURFACE, event: null, reader: { ...underItem(state.reader), pane }, filePath: null });
const filePathTransition = (state: ViewState, taskId: string, path: string) => ({
  ...(state.reader.pane !== "files" ? readerPaneTransition(state, "files") : {}),
  filePath: { taskId, path },
});

/** The face that comes under what an address opens beside one, where only the tasks stand: an automation's file goes over the automations. */
const faceUnder = (beside: string): Partial<Face> => viewerTarget(beside)?.kind === "file" ? { automations: automationsHome } : { changes: changeHistoryHome };

export const useViewStore = create<ViewState>((set, get) => ({
  project: null,
  setProject: faceIntent((project) => set({ project })),
  list: "inbox",
  setList: intent((list) => set({ list })),
  query: "",
  navigationReady: false,
  queryEditedBeforeNavigation: false,
  selected: null,
  image: null,
  setImage: intent((image) => set({ image }), true),
  view: null,
  setView: faceIntent((view, pane) => set((state) => pane && state.reader.pane !== pane
    ? { ...readerPaneTransition(state, pane), view }
    : { view, ...(view !== null ? { reader: underItem(state.reader) } : {}) }), true),
  event: null,
  setEvent: intent((event) => set({ event }), true),
  reader: { open: false, pane: "task", summary: false, entry: "navigation", returnTo: null },
  filePath: null,
  searchOpen: false,
  openSearch: () => set({ searchOpen: true }),
  closeSearch: () => set({ searchOpen: false }),
  toggleSearch: intent(() => set((state) => isSearchShown(state)
    ? { searchOpen: false, query: "", ...queryEdit(state) }
    : { searchOpen: true })),
  // On analysis/changes (or when explicitly searching tasks), a non-empty query moves to the task list; on automations it filters the current view.
  setQuery: intent((query, options) => set((state) => ({
    ...query && (state.analysis || state.changes || options?.leaveFace && state.automations)
      ? { ...showFace(state, NO_FACE), searchOpen: state.searchOpen }
      : {},
    query,
    ...queryEdit(state),
  }))),
  clearSearch: intent(() => set((state) => ({ query: "", ...queryEdit(state) }))),
  select: intent((id) => set({ selected: id })),
  // The move on to the next question after an answer acts on the reader that took the answer.
  openTask: faceIntent((id, { step = false, pane: requestedPane, reader = false, whole, returnTo, turnSequence = false, event, leaveFace = false } = {}) => {
    // Pressing the task already shown is no opening to wait for.
    if (!(get().reader.open && get().selected === id)) startTime('task', id);
    markRead(id);
    if (reader) endReaderInput(id);
    // On the desk that is this task's own already, its History is what an opening naming no pane leads to.
    const showOwn = reader && requestedPane === undefined ? ownDeskHistory(id) : undefined;
    const kept = step ? keptDeskAddress(id) : undefined;
    set((state) => {
      // The task the reader shows, on the pane it shows, is no move: the row open in it stays open, and a walk
      // through the questions, or a task chosen by hand, stays what it was. Its URL does not change, so its step neither.
      // On a desk an opening without a named pane starts at History, and a step at the tab it keeps. On a phone, whose
      // panes take each other's place, the pane and the summary go on to the next task.
      const faceDesk = !isNarrow() && !leaveFace && faceOf(state) !== "use";
      const pane = openingPane({ task: id, pane: requestedPane ?? kept?.pane, event },
        { task: storedReaderAddress(state), pane: state.reader.pane });
      const here = reader && state.reader.open && state.selected === id && state.reader.pane === pane && !(leaveFace && (state.automations || state.analysis || state.changes));
      const nextEvent = event !== undefined ? event : here ? state.event : null;
      return {
        ...leaveFace ? showFace(state, NO_FACE) : {},
        selected: id, ...reader ? { automation: null } : {},
        ...NO_SURFACE, view: kept?.view ?? null, event: nextEvent,
        filePath: here ? state.filePath : kept?.path !== undefined ? { taskId: id, path: kept.path } : null,
        reader: reader ? { ...state.reader, open: true, pane, summary: faceDesk ? false : keptSummary(state.reader.open && state.reader.summary, { event: nextEvent, history: requestedPane === "task" }), entry: pressedReaderEntry(state.reader), turnSequence: here ? state.reader.turnSequence : turnSequence, opening: (state.reader.opening ?? 0) + (turnSequence ? 0 : 1),
          sheet: nextStand(state, id, whole),
          returnTo: returnTo ? { element: returnTo, selected: state.selected } : null }
          : state.reader.open ? closedReader(state.reader) : state.reader,
      };
    });
    showOwn?.();
  }, (_id, options?) => !!options?.turnSequence, "open"),
  closeDetail: intent((id?: string) => {
    // What the detail shows: the task named, or by default the one selected, or the one the reader waits for.
    const state = get();
    const shown = id ?? state.selected ?? awaitedTask(state);
    if (!shown || shown !== state.selected && shown !== awaitedTask(state)) return;
    const returnTo = state.reader.returnTo;
    set((current) => ({
      selected: returnTo ? returnTo.selected : null,
      ...NO_SURFACE, event: null,
      reader: current.reader.open ? closedReader(current.reader) : current.reader,
    }));
    focusReturn(returnTo?.element ?? null, [`[data-read="${CSS.escape(shown)}"]`, `[data-unit-row="${CSS.escape(shown)}"]`]);
  }),
  openReader: (id) => get().openTask(id, { reader: true, event: null }),
  closeReader: intent(() => {
    const focus = readerFocusReturn();
    const { reader } = get();
    set((state) => ({ ...NO_SURFACE, event: null, automation: null, reader: closedReader(state.reader), selected: reader.returnTo ? reader.returnTo.selected : state.selected }));
    focus();
  }, true),
  setReaderPane: faceIntent((pane) => set((state) => readerPaneTransition(state, pane)), true),
  setReaderSummary: intent((summary) => set((state) => {
    const next = readerPaneTransition(state, "task");
    return { ...next, reader: { ...next.reader, pane: "task", summary } };
  }), true),
  setReaderSheet: intent((stand) => set((state) => ({ reader: { ...state.reader, sheet: { ...state.reader.sheet ?? newStand(), ...stand } } })), true),
  openTaskFile: faceIntent((taskId, path) => {
    unfoldLinkedFolder(taskId, path);
    const opening = fileOpeningInReader(taskId, path);
    if (opening.view && storedReaderAddress(get())) {
      set({ view: opening.view });
      return;
    }
    set((state) => ({ selected: taskId, automation: null, ...NO_SURFACE, image: opening.image, view: opening.view, event: null,
      filePath: { taskId, path: opening.path }, reader: { ...state.reader, open: true, pane: "files", entry: pressedReaderEntry(state.reader), sheet: nextStand(state, taskId) } }));
  }),
  setFilePath: faceIntent((taskId, path) => set(state => filePathTransition(state, taskId, path)), true),
  showFileList: faceIntent((taskId, path) => set(state => ({ ...filePathTransition(state, taskId, path), ...NO_SURFACE })), true),
  automations: null,
  automation: null,
  // The window shows the automation in a task's place: the task open there closes, as opening another task would.
  openAutomation: faceIntent((id, view = automationResults) => {
    set((state) => ({ automation: { id, ...view }, ...NO_SURFACE, event: null, ...state.reader.open && { selected: null },
      reader: { ...state.reader.open ? closedReader(state.reader) : state.reader, entry: pressedReaderEntry(state.reader), sheet: nextStand(state, id) } }));
  }),
  setAutomationView: faceIntent((view) => set((state) => state.automation ? { automation: { id: state.automation.id, ...view } } : {}), true),
  analysis: null,
  changes: null,
  // A task opens over whatever face is shown (openTask leaves the face as it is). Moving the face or what is open on it
  // closes the task over it. Changing a filter or the look of the current face keeps the reader open.
  showAutomations: faceIntent((automations) => set((state) => showFace(state, { ...NO_FACE, automations }))),
  showAnalysis: faceIntent((analysis) => set((state) => showFace(state, { ...NO_FACE, analysis }))),
  showChanges: faceIntent((changes) => set((state) => showFace(state, { ...NO_FACE, changes }))),
  filterChanges: faceIntent((changes) => set((state) => showFace(state, { ...NO_FACE, changes, beside: state.beside }))),
  beside: null,
  showBeside: faceIntent((beside) => set((state) => showFace(state, faceOf(state) !== "use"
    ? { automations: state.automations, analysis: state.analysis, changes: state.changes, beside }
    : { ...NO_FACE, ...beside ? { ...faceUnder(beside), beside } : {} }, beside !== null))),
  /** The URL shown into the store (state/bootstrap.ts): the only other writer of what the URL holds. */
  applyNavigation: (navigation, sheet) => {
    const { list, summary, project, task, taskAddress, pane, path, query, image, view, event, turnSequence, automations, automation, analysis, changes, beside } = navigation;
    endReaderInput(task);
    if (task) markRead(task);
    // The reader shows the task the URL names, or waits for it while it is looked up (`awaitedTask`).
    const shown = readerOn(navigation);
    const returnFocus = !shown && get().reader.open ? readerFocusReturn() : null;
    set((state) => {
      // A URL names the task the detail opens; the list keeps its shape (the task's row is in its group, or
      // under a parent the reader opens), so its parents are not unfolded for it.
      return {
        project, list, query, automations, automation: shown ? null : automation, analysis, changes: keptChanges(state.changes, changes), beside, navigationReady: true, queryEditedBeforeNavigation: false,
        selected: task, image, view, event,
        reader: { ...state.reader, open: !!shown, address: task ? null : taskAddress, pane,
          summary: !!shown && summary, entry: "navigation", returnTo: shown === state.selected ? state.reader.returnTo : null, turnSequence,
          sheet: shown || automation ? sheet ?? newStand() : undefined },
        filePath: shown && path !== null ? { taskId: shown, path } : null,
      };
    });
    useDialogStore.getState().showSettingsAt(navigation.settings);
    returnFocus?.();
  },
}));

function faceMoved(before: Navigation, after: Navigation): boolean {
  return before.project !== after.project || before.list !== after.list
    || automationsStepped(before.automations, after.automations)
    || analysisMoved(before.analysis, after.analysis)
    || changeHistoryMoved(before.changes, after.changes)
    || !!after.beside && before.beside !== after.beside
    || (!before.automations && !after.automations && gathering(before) !== gathering(after));
}

function automationWindowMoved(before: Navigation, after: Navigation): boolean {
  if (!after.automation) return !!before.automation;
  return before.automation?.id !== after.automation.id || !sameView(before.automation, after.automation);
}

function readerWindowMoved(before: Navigation, after: Navigation): boolean {
  const was = readerOn(before), now = readerOn(after);
  if (was !== now) return true;
  return !!now && (before.pane !== after.pane || before.path !== after.path
    || !!before.view && !!after.view && before.view !== after.view);
}

/** Whether the screen moved to another place: its face or scope, search, or the reader's window (opened, switched, or closed). */
export function screenMoved(before: Navigation, after: Navigation): boolean {
  return faceMoved(before, after) || before.summary !== after.summary
    || automationWindowMoved(before, after) || readerWindowMoved(before, after);
}

/** The same place comparison for a history step: closing a window goes back over its own step, not a new one. */
export function stepMoved(before: Navigation, after: Navigation): boolean {
  return settingsMoved(before.settings, after.settings) || faceMoved(before, after) || before.summary !== after.summary
    || !!after.automation && automationWindowMoved(before, after)
    || !!readerOn(after) && readerWindowMoved(before, after);
}

/** What the screen shows, as the URL would say it: `applyNavigation` the other way round. */
export function screenNavigation(state: ViewState = useViewStore.getState()): Navigation {
  const task = storedReaderTask(state);
  const taskAddress = awaitedTask(state);
  const shown = task ?? taskAddress;
  return { project: state.project, list: state.list, summary: !!shown && state.reader.summary, task, taskAddress, pane: state.reader.pane, image: shown ? state.image : null, view: shown ? state.view : null, turnSequence: state.reader.turnSequence,
    event: shown && state.reader.pane === "task" ? state.event : null,
    path: shown && state.filePath?.taskId === shown && state.reader.pane === "files" ? state.filePath.path || null : null,
    query: state.query, automations: state.automations, automation: shown ? null : state.automation, analysis: state.analysis, changes: state.changes, beside: state.beside, settings: openSettingsAddress() };
}
