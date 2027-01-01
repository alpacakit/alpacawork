import type { DeliverableView } from "@/domain/viewer-target";
import { closeFaceReaderTab } from "@/features/inbox/desk-tabs";
import { showApp } from "@/features/course/course-state";
import { currentStepKey, goBack, guardPersonMove, navigate, pushStep, replaceStep, stepAddress, traverse, type Write } from "@/lib/history";
import { slots, type DeskStep } from "@/features/inbox/desk-layout";
import { isKnownTab, tabFromView } from "@/features/inbox/tab-kinds";
import { isNarrow, readerFocusReturn, stepMoved, useViewStore, type Navigation, type ReaderPane, type ReaderPlace } from "./view-store";
import { calendarStand, readAutomations, readOpenAutomation, automationResults } from "@/features/automations/place";
import { analysisSurfaces, belowLayer, readAnalysis } from "@/features/analysis/place";
import { readBeside } from "@/features/inbox/beside-tab";
import { leaveSettingsDraft, settingsAddress, settingsMoved, useDialogStore } from "./dialog-store";
import type { SheetStand } from "./sheets";

const HISTORY_KEY = "alpacaworkNavigation";
/**
 * Where the reader was in a place it left: its scroll, and, when a task reference was followed, which one (Back tints
 * it). Every step taken inside the open reader writes it into the step it leaves, so Back lands where the person was
 * reading. The row it was read in is the URL's `event`, kept in the same entry.
 */
/** `rows`: on a Task's reports, the History rows the person opened or closed there, so the pixel lands on the same layout. */
export type ReaderPosition = { task: string; pane: ReaderPane; path: string | null; scroll: number; referenceId?: string; occurrence?: number;
  rows?: Record<string, boolean>;
  /** The saved pixel stood in room lent under the end for the report being read: put back, it stands at the end. */
  heldRange?: true;
  /** The inner scroll of the report containing the followed reference. */
  referenceScroll?: number };
/**
 * `opened`, for each surface of the step's stack (`surfacesOf`), the step to go back to when it closes: its Navigation
 * API entry key (`key`), with `here` when this page opened the surface by a step of its own (the key is the step before
 * that one) or not (a URL opened straight on it: the key is the first step showing it, written over without it). No key:
 * it closes on the step it stands on.
 */
type Opened = { key: string | null; here: boolean };
export type CheckSubjectPosition = { verdict: number; index: number; view?: DeliverableView };
export type ViewerPosition = { scroll?: number; pages?: string[]; checkSubject?: CheckSubjectPosition; unfolded?: string[];
  /** What else of the screen is where the reader is, by its name (`useKeptReading`). */
  kept?: Record<string, unknown>;
  /** The places the same tab goes between, each with its own (`usePlacesReading`). */
  places?: Record<string, ViewerPosition> };
type ViewerEntry = { id: string; position?: ViewerPosition };
export type HistoryEntry = { [HISTORY_KEY]: 1; desk?: DeskStep; readerPosition?: ReaderPosition; viewer?: ViewerEntry;
  turnSequence?: boolean; opened?: Opened[];
  /** How tall the phone's sheet stood on this step (the view's `reader.sheet`). */
  sheet?: SheetStand;
  /**
   * The page of the settings the open one (`page`) was opened from: its address (the URL's `settings`) and its step's
   * entry key. The steps that show something else while their tab stays open carry it on, without that key.
   */
  settingsBehind?: { page: string; address: string; key: string | null } };
/**
 * The step the browser stands on, when alpacawork wrote it. A step outlives a reload, so another build may have written
 * it (an update, or the offline copy): a tab of a kind this build lacks is left out.
 */
export function currentEntry(): HistoryEntry | null {
  const state = history.state as Partial<HistoryEntry> | null;
  if (state?.[HISTORY_KEY] !== 1) return null;
  const entry = state as HistoryEntry;
  if (!entry.desk || entry.desk.items.every(({ ref }) => isKnownTab(ref))) return entry;
  return { ...entry, desk: { ...entry.desk, items: entry.desk.items.filter(({ ref }) => isKnownTab(ref)) } };
}
export const stepEntry = (fields: Omit<HistoryEntry, typeof HISTORY_KEY | "opened" | "settingsBehind"> = {}): HistoryEntry => ({ [HISTORY_KEY]: 1, ...fields });
export const isTurnSequenceNavigation = () => currentEntry()?.turnSequence === true;
export const samePlace = (a: ReaderPlace, b: ReaderPlace) => a.task === b.task && a.pane === b.pane && (a.path ?? null) === (b.path ?? null);

// Keep the latest scroll for a quick Back/Forward even when the old entry's debounced write had not run.
const viewerPositions = new Map<string, ViewerPosition>();
let saveViewerTimer: ReturnType<typeof setTimeout> | undefined;
export const viewerEntryId = () => currentEntry()?.viewer?.id ?? null;
export function viewerPosition(id: string): ViewerPosition | undefined {
  const saved = currentEntry()?.viewer;
  return viewerPositions.get(id) ?? (saved?.id === id ? saved.position : undefined);
}
function saveViewerPosition() {
  clearTimeout(saveViewerTimer);
  const entry = currentEntry(), viewer = entry?.viewer;
  if (!viewer) return;
  const position = viewerPositions.get(viewer.id);
  if (!position) return;
  replaceStep({ ...entry, viewer: { ...viewer, position } }, location.href);
  viewerPositions.delete(viewer.id);
}
export function noteViewerPosition(id: string, move: Partial<ViewerPosition>) {
  if (id !== viewerEntryId()) return;
  viewerPositions.set(id, { ...viewerPosition(id), ...move });
  clearTimeout(saveViewerTimer);
  // A chosen row is discrete and must survive an immediate reload. Scrolling, and what is noted of a place
  // the tab goes between (its scrolling too), writes once it settles or the page goes.
  if (move.scroll === undefined && !move.places) saveViewerPosition();
  else saveViewerTimer = setTimeout(saveViewerPosition, 200);
}
if (typeof window !== "undefined") window.addEventListener("pagehide", saveViewerPosition);

/**
 * The URL is what the screen shows: the list (project, q) and the one reader over it (task, and in it the
 * tab, path, event and image, or a document in the viewer). Reading another task is the reader showing it, one history step, wherever it is pressed
 * (a reference in a report, a row, a card, a notice): Back shows the task before. Of what the URL shows, the reader and
 * what is over it (a picture or the viewer: OVER_READER) are surfaces a person closes; one
 * rule for all of them:
 * - Opening one, or moving to another task, folder, document or project, is a history step (`writeStep`);
 *   closing one never is.
 * - Back, Forward and a reload apply the URL and the entry's desktop tab selection.
 * - The store's part that the URL holds is what the URL shows: a change of it is an intent (`navigate`, lib/history.ts),
 *   written into the URL as it applies (`change`, state/bootstrap.ts), and the URL is shown into the store (`show`),
 *   never the other way round later.
 * - Closing one (×, Esc, a finger, a press behind it) undoes its opening (`closeSurface`): when this page wrote the
 *   step that opened it, it goes back to the step before, so a later Back opens none of them again; when it did not (a
 *   URL opened straight on it), it goes back to the first step showing it and writes the URL without it over it. Each
 *   step keeps where its surfaces were opened (`opened`, `writeStep`).
 * - The settings are a tab of the desk or cover all of it on a phone, and are no part of the stack: moving to another of
 *   their pages is a step, a tab is not, and closing them on a phone goes back to the step they were opened from
 *   (`closeSettings` in state/dialog-store.ts).
 * What is open for a moment only (a menu, a dialog, the coordinator's card) is not in the URL; Back closes it with the
 * page's step (`useCloseOnBack`).
 */
export function surfacesOf(search: string): string[] {
  const url = new URLSearchParams(search);
  const face = faceSurfaces(url), task = url.get("task");
  // The reader's window shows a task, or else an automation (`Navigation.automation`), over the face's own surfaces.
  const automation = task ? null : readOpenAutomation(url);
  if (automation) return [...face, `automation:${automation.id}`,
    ...automation.run !== undefined ? [`run:${automation.run}`] : []];
  if (!task) return face;
  return [...face, task, ...overReader({
    task, pane: paneAt(url), view: url.get("view"), image: url.get("image"), path: url.get("path"),
  }).map(([kind, value]) => `${kind}:${value}`)];
}
/**
 * The face's own surfaces, under the reader's window: analysis layers, where the calendar stands in time (nothing closes
 * it, but a window kept open while it moves closes over the days then shown), and what is open beside the face's content.
 */
const faceSurfaces = (url: URLSearchParams): string[] => {
  const beside = url.has("face") ? readBeside(url) : null, stand = calendarStand(readAutomations(url));
  return [...analysisSurfaces(readAnalysis(url)), ...stand ? [`calendar:${stand}`] : [], ...beside ? [`beside:${beside}`] : []];
};
/** Where the reader's window stands in the stack (`surfacesOf`): over the face's own surfaces. */
const readerDepth = (search: string) => faceSurfaces(new URLSearchParams(search)).length;

function paneAt(url: URLSearchParams): ReaderPane {
  const pane = url.get("tab");
  return pane === "files" || pane === "stats" || pane === "about" ? pane : "task";
}

type OverReader = "panel" | "image" | "view";
type ReaderAddress = Pick<Navigation, "task" | "pane" | "path" | "view" | "image">;

/** The resource panel is one phone surface, even as its tab or folder changes. Image zoom can sit above it. */
function overReader({ task, pane, view, image, path }: ReaderAddress): [OverReader, string][] {
  const pictures: [OverReader, string][] = image ? [["image", image]] : [];
  if (task && isNarrow() && tabFromView(task, pane, view, path ?? undefined, "phone")) {
    return [["panel", task], ...pictures];
  }
  return view ? [...pictures, ["view", view]] : pictures;
}
/** What a surface is (`surfacesOf`): its name before the colon (`automation`, `image`…), an analysis layer, or a task's reader. */
const surfaceKind = (surface: string) => {
  const kind = surface.includes(":") ? surface.slice(0, surface.indexOf(":")) : surface === "card" ? surface : "task";
  // The analysis's layers are one kind: one stands where another stood (analysisSurfaces).
  return ANALYSIS_LAYERS.has(kind) ? "analysis" : kind;
};
const ANALYSIS_LAYERS = new Set(["list", "unit", "card", "check", "drill"]);
const sameStack = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, at) => item === b[at]);

/** The kinds of a stack's surfaces up to `depth`, the one there included; null when none stands there. */
const surfacesOver = (stack: readonly string[], depth: number) =>
  depth < stack.length ? stack.slice(0, depth + 1).map(surfaceKind).join(" ") : null;

const STEP_WRITTEN = "alpacawork-history-changed";
/** Calls `notify` whenever the browser stands on another step, or the one it stands on is written anew. */
export function subscribeStep(notify: () => void) {
  window.addEventListener(STEP_WRITTEN, notify);
  window.addEventListener("popstate", notify);
  return () => { window.removeEventListener(STEP_WRITTEN, notify); window.removeEventListener("popstate", notify); };
}

/** What the settings' page was opened from, for a step from the URL's `settings` of `from` to that of `to`. */
function settingsBehindAt(push: boolean, from: string | null, to: string | null, here: string | null, kept: HistoryEntry["settingsBehind"]) {
  if (push && from !== null && to !== null && settingsMoved(from, to)) {
    // To the page it was opened from is a way back, which has nothing behind it: Back would go round between the two.
    return kept && !settingsMoved(kept.address, to) ? undefined : { page: to, address: from, key: here };
  }
  if (from !== null && to !== null) return kept && { ...kept, page: to };
  if (!kept || !useDialogStore.getState().settings || to !== null && settingsMoved(kept.page, to)) return undefined;
  return { ...kept, key: null };
}

/**
 * Every step this page writes: a new one over the current one (`push`), or the current one written over. Each surface
 * of the new stack still standing on the same surfaces below it keeps where it was opened (a step further back when one
 * is pushed); one new here was opened by this step.
 */
export function writeStep(push: boolean, entry: HistoryEntry, url: string | URL) {
  saveViewerPosition();
  const previous = currentEntry();
  const prior = previous?.opened ?? [];
  const before = new URLSearchParams(location.search), after = new URL(url, location.href).searchParams;
  const was = surfacesOf(location.search);
  const now = surfacesOf(new URL(url, location.href).search);
  // The desk viewer and an automation's window save their reading with the history entry. Phone tabs own their own reading positions.
  const viewer = (after.has("view") || after.has("automation")) && !now.some(surface => surface.startsWith("panel:"))
    ? (!push && ["view", "task", "automation"].every(key => before.get(key) === after.get(key)) && previous?.viewer)
      || { id: crypto.getRandomValues(new Uint32Array(4)).join("-") }
    : undefined;
  // The step written over keeps its key; a pushed one comes after it.
  const here = currentStepKey();
  const opened = now.map((surface, depth): Opened => {
    // A surface stands where one of its own kind stood (another task in the reader, another automation): one of
    // another kind (an automation opened from a task, a task from an automation) is opened by this step.
    const standing = depth < was.length && surfaceKind(was[depth]!) === surfaceKind(surface) && sameStack(was.slice(0, depth), now.slice(0, depth));
    if (standing && prior[depth]) return prior[depth]!;
    // Kept open while what it stands on was replaced (the next task under a phone's panel): it closes over that.
    if (push && surfacesOver(was, depth) === surfacesOver(now, depth)) return { key: null, here: false };
    return push ? { key: here, here: true } : { key: here, here: false };
  });
  const settingsBehind = settingsBehindAt(push, before.get("settings"), after.get("settings"), here, previous?.settingsBehind);
  const step = { ...entry, opened, viewer, settingsBehind };
  if (push) pushStep(step, url);
  else replaceStep(step, url);
  window.dispatchEvent(new Event(STEP_WRITTEN));
}

/** Where the surface at `depth` of the stack was opened, and so where closing it goes back to. */
const openedAt = (depth: number) => surfacesOf(location.search).length > depth ? currentEntry()?.opened?.[depth] : undefined;

/**
 * Closes the surface at `depth` of the stack and every one over it (0: the reader). When this page opened it, the page
 * goes to the step before the one that opened it, past every step taken while it stayed open (`landed` runs there).
 * When it did not (a URL opened straight on it), it goes to the first step that showed it and `apply` writes the stack
 * below over that step. Either way no step showing it is left behind for Back to open again. The browser goes there
 * and says when it is there (the Navigation API, by `traverse` in lib/history.ts); without the API, or with that step
 * gone from it, the current step is written over (`apply`): it closes, and Back may show what it showed before.
 */
function closeSurface(depth: number, apply: () => void, landed?: () => void, adjacent = false) {
  const opened = openedAt(depth);
  if (adjacent && opened?.here && !opened.key) { goBack(); return; }
  if (!opened?.key || opened.key === currentStepKey()) { apply(); return; }
  // When the closing writes a URL, it replaces the entry even after asynchronous traversal.
  const replace = () => navigate(apply, { write: "over" });
  traverse(opened.key, opened.here ? landed : replace, replace);
}

/** Whether the reader's × comes back to something else it showed (an automation under a task it opened, or the reverse). */
export function readerReturns() {
  const opened = openedAt(readerDepth(location.search));
  const from = opened?.here && opened.key ? stepAddress(opened.key) : null;
  return !!from && surfacesOf(new URL(from).search).length > readerDepth(new URL(from).search);
}

/** A surface over the reader closed (a picture's ×, the viewer's ×): it and those over it. */
function closeOver(kind: OverReader, apply: () => void) {
  const depth = surfacesOf(location.search).findIndex(surface => surface.startsWith(`${kind}:`));
  navigate(() => {
    if (depth <= readerDepth(location.search)) apply();
    else closeSurface(depth, apply, undefined, kind === "panel");
  }, { bound: true, write: "over" });
}
export const closeImage = () => closeOver("image", () => useViewStore.getState().setImage(null));
export const closeView = () => closeOver("view", () => useViewStore.getState().setView(null));
export const closePhonePanel = () => closeOver("panel", () => {
  const state = useViewStore.getState();
  if (state.reader.pane === "task" && !state.image) state.setView(null);
  else state.setReaderPane("task");
});

/** The reader's ×, Esc, and every other way a person closes it (a finger sliding a phone's sheet away, a press behind it). */
export function closeReaderStep() {
  if (closeFaceReaderTab()) return;
  navigate(() => closeSurface(readerDepth(location.search), () => useViewStore.getState().closeReader(), readerFocusReturn()), { bound: true, write: "over" });
}

/** The run over the automation open closed, onto its results: also where one step opened the two together. */
export function closeAutomationRun() {
  navigate(() => {
    const depth = surfacesOf(location.search).length - 1, opened = currentEntry()?.opened, results = () => useViewStore.getState().setAutomationView(automationResults);
    const run = opened?.[depth], window = opened?.[depth - 1];
    // A URL opened straight on the results is the key of both too; there only the run was opened by a step of its own.
    if (run?.key === window?.key && run?.here === window?.here) results();
    else closeSurface(depth, results);
  }, { bound: true, write: "over" });
}

/** A layer of the analysis closed (its ×, the list's way back from a task's values): it and those over it. */
export function closeAnalysisLayer(depth: number) {
  navigate(() => closeSurface(depth, () => {
    const { analysis, showAnalysis } = useViewStore.getState();
    // What stands beside it is over its layers, and closes with them.
    if (analysis) showAnalysis(belowLayer(analysis, depth));
  }), { write: "over" });
}

/** What is open beside the face's own content closed (a phone's sheet put away, the face pressed again). */
export function closeBeside() {
  if (!useViewStore.getState().beside) return;
  navigate(() => closeSurface(readerDepth(location.search) - 1, () => useViewStore.getState().showBeside(null)), { write: "over" });
}

/** The page of the settings the open one was opened from, as the URL names it; null when it was opened on its own. */
export const settingsBehind = () => currentEntry()?.settingsBehind?.address ?? null;
/** Back in the settings (their Back, Esc): to the page the open one was opened from, past every step taken since, or out of them. */
export function backInSettings() {
  const behind = currentEntry()?.settingsBehind;
  if (!behind) { useDialogStore.getState().closeSettings(); return; }
  const { key, address } = behind;
  // Shown again from elsewhere, the page has no step of the other one just behind it.
  if (key) leaveSettingsDraft(() => navigate(() => traverse(key, undefined, goBack), { write: "over" }));
  else useDialogStore.getState().openSettingsPage(address);
}

// Back and Forward leave a page of How to use, and the settings' draft unless their tab is still on the desk they go to.
guardPersonMove((move) => {
  showApp();
  const page = settingsAddress(useDialogStore.getState().settings), named = new URLSearchParams(location.search).get("settings");
  const kept = named === null ? !isNarrow() && !!currentEntry()?.desk?.items.some(({ ref }) => ref.kind === "settings") : named === page;
  if (page === null || kept) move();
  else leaveSettingsDraft(move);
});

/**
 * The one decision of what a change of the screen is to the history: a step of its own when it opens a surface or
 * moves to another thing to read (another task, wherever it was pressed; a folder or document, in the Files tab or in
 * the viewer, by a row or by a link in what is read; a project; a search begun or ended). Anything else writes over the
 * current step: a picture turned, a row opened, a search typed on, a surface closed (its × goes back instead:
 * `closeSurface`).
 */
export function isStep(before: Navigation, after: Navigation, beforeUrl: URL, afterUrl: URL,
  write?: Write, beforeDesk?: DeskStep, afterDesk?: DeskStep): boolean {
  if (write && write !== "open") return write === "step";
  const was = surfacesOf(beforeUrl.search), now = surfacesOf(afterUrl.search);
  const opened = now.length > was.length && sameStack(now.slice(0, was.length), was);
  const selectedTab = !!beforeDesk && !!afterDesk && beforeDesk.task === afterDesk.task
    && (slots.some(at => beforeDesk.shown[at] !== afterDesk.shown[at]) || beforeDesk.maximized !== afterDesk.maximized);
  const moved = selectedTab || stepMoved(before, after);
  // What stood over the task it leads to has gone (a phone's panel), or another tab is in front (a desk of one column).
  const uncovered = write === "open" && (!sameStack(was, now) || beforeDesk?.front !== afterDesk?.front);
  return opened || moved || uncovered;
}
