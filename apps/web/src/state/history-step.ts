import { currentStepKey, goBack, navigate, previousStep, pushStep, replaceStep, traverse, type Write } from "@/lib/history";
import { phonePanelFor } from "@/features/inbox/desk-layout";
import { tabAddress, type InboxTab } from "@/features/inbox/tab-kinds";
import { NARROW_QUERY, gathering, readerFocusReturn, readerOn, useViewStore, type Navigation, type ReaderPane, type ReaderPlace } from "./view-store";
import { automationsMoved, readOpenAutomation } from "@/features/automations/place";
import { analysisMoved, analysisSurfaces, belowLayer, readAnalysis } from "@/features/analysis/place";

const HISTORY_KEY = "alpacaworkNavigation";
/**
 * Where the reader was in a place it left: its scroll, and, when a task reference was followed, which one (Back tints
 * it). Every step taken inside the open reader writes it into the step it leaves, so Back lands where the person was
 * reading. The row it was read in is the URL's `event`, kept in the same entry.
 */
/** `rows`: on a Task's reports, the History rows the person opened or closed there, so the pixel lands on the same layout. */
export type ReaderPosition = { task: string; pane: ReaderPane; path: string | null; scroll: number; referenceId?: string; occurrence?: number;
  rows?: Record<string, boolean>;
  /** The saved pixel was at the end of the scroll range held for the report being read. */
  heldRange?: true;
  /** The inner scroll of the report containing the followed reference. */
  referenceScroll?: number };
/**
 * `opened`, for each surface of the step's stack (`surfacesOf`), the step to go back to when it closes: its Navigation
 * API entry key (`key`), with `here` when this page opened the surface by a step of its own (the key is the step before
 * that one) or not (a URL opened straight on it: the key is the first step showing it, written over without it).
 */
type Opened = { key: string | null; here: boolean };
export type ReaderBehind = ReaderPlace | "list" | null;
/**
 * What this page keeps in a step of the browser's. Each step taken while the reader stays open keeps the place it left
 * (`behind`): the reader's Back goes back to it. An opening from the list records that as its place.
 */
export type ViewerPosition = { scroll?: number; pages?: string[]; commits?: boolean; checks?: Record<string, number | null> };
type ViewerEntry = { id: string; position?: ViewerPosition };
type PhonePanelTab = { tab: InboxTab; viewer?: ViewerEntry };
type PhonePanel = {
  task: string;
  base: string | null;
  opened: boolean;
  tabs: PhonePanelTab[];
};

export type HistoryEntry = { [HISTORY_KEY]: 1; behind?: ReaderBehind; readerPosition?: ReaderPosition; viewer?: ViewerEntry;
  turnSequence?: boolean; opened?: Opened[]; phonePanel?: PhonePanel };
/** The step the browser stands on, when this page wrote it. */
export function currentEntry(): HistoryEntry | null {
  const entry = history.state as Partial<HistoryEntry> | null;
  return entry?.[HISTORY_KEY] === 1 ? entry as HistoryEntry : null;
}
export const stepEntry = (fields: Omit<HistoryEntry, typeof HISTORY_KEY | "opened" | "phonePanel"> = {}): HistoryEntry => ({ [HISTORY_KEY]: 1, ...fields });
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
  // A chosen row is discrete and must survive an immediate reload. Scrolling writes once it settles.
  if (move.scroll === undefined) saveViewerPosition();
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
 * - Back, Forward and a reload apply the URL, and nothing else.
 * - The store's part that the URL holds is what the URL shows: a change of it is an intent (`navigate`, lib/history.ts),
 *   written into the URL as it applies (`change`, state/bootstrap.ts), and the URL is shown into the store (`show`),
 *   never the other way round later.
 * - Closing one (×, Esc, a finger, a press behind it) undoes its opening (`closeSurface`): when this page wrote the
 *   step that opened it, it goes back to the step before, so a later Back opens none of them again; when it did not (a
 *   URL opened straight on it), it goes back to the first step showing it and writes the URL without it over it. Each
 *   step keeps where its surfaces were opened (`opened`, `writeStep`).
 * What is open for a moment only (a menu, a dialog, the coordinator's card) is not in the URL; Back closes it with the
 * page's step (`useCloseOnBack`).
 */
export function surfacesOf(search: string): string[] {
  const url = new URLSearchParams(search);
  const face = faceSurfaces(url), task = url.get("task");
  // The reader's window shows a task, or else an automation (`Navigation.automation`), over the face's own surfaces.
  const automation = task ? null : readOpenAutomation(url);
  if (automation) return [...face, `automation:${automation.id}`];
  if (!task) return face;
  return [...face, task, ...overReader(url).map(([kind, value]) => `${kind}:${value}`)];
}
/** The face's own surfaces, under the reader's window: on the analysis face, its layers (a list, a task's values, the card). */
const faceSurfaces = (url: URLSearchParams): string[] => analysisSurfaces(readAnalysis(url));
/** How many of a navigation's surfaces are its face's own (`faceSurfaces`). */
const faceDepth = (navigation: Navigation) => navigation.analysis ? analysisSurfaces(navigation.analysis).length : 0;
/** Where the reader's window stands in the stack (`surfacesOf`): over the face's own surfaces. */
const readerDepth = (search: string) => faceSurfaces(new URLSearchParams(search)).length;
/**
 * The surfaces over the reader, bottom first, as the URL names them: a picture, or the viewer. The
 * one order `surfacesOf` stacks and `belowSurface` takes them away in.
 */
const OVER_READER = ["image", "view"] as const;
type OverReader = typeof OVER_READER[number];
const overReader = (url: URLSearchParams): [OverReader, string][] =>
  OVER_READER.flatMap(kind => { const value = url.get(kind); return value ? [[kind, value] as [OverReader, string]] : []; });
/** What a surface is (`surfacesOf`): its name before the colon (`automation`, `image`…), an analysis layer, or a task's reader. */
const surfaceKind = (surface: string) => {
  const kind = surface.includes(":") ? surface.slice(0, surface.indexOf(":")) : surface === "card" ? surface : "task";
  // The analysis's layers are one kind: one stands where another stood (analysisSurfaces).
  return ANALYSIS_LAYERS.has(kind) ? "analysis" : kind;
};
const ANALYSIS_LAYERS = new Set(["list", "unit", "card"]);
const sameStack = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, at) => item === b[at]);

const STEP_WRITTEN = "alpacawork-history-changed";
/** Calls `notify` whenever the browser stands on another step, or the one it stands on is written anew. */
export function subscribeStep(notify: () => void) {
  window.addEventListener(STEP_WRITTEN, notify);
  window.addEventListener("popstate", notify);
  return () => { window.removeEventListener(STEP_WRITTEN, notify); window.removeEventListener("popstate", notify); };
}

export const currentPhonePanel = () => currentEntry()?.phonePanel;

function phoneTabAt(url: URLSearchParams) {
  if (typeof matchMedia !== "function" || !matchMedia(NARROW_QUERY).matches) return null;
  const pane = url.get("tab");
  return phonePanelFor(url.get("task") ?? undefined,
    pane === "files" || pane === "stats" || pane === "about" ? pane : "task",
    url.get("view"), url.get("path") ?? undefined);
}

function selectPhoneTab(task: string, tab: InboxTab) {
  const reader = useViewStore.getState();
  const { pane, view, path } = tabAddress(task, tab);
  if (view) reader.setView(view, pane);
  else {
    reader.setReaderPane(pane);
    if (path !== undefined) reader.setFilePath(task, path);
  }
}

export function activatePhoneTab(task: string, id: string) {
  navigate(() => {
    const panel = currentPhonePanel();
    if (panel?.task !== task) return;
    const item = panel.tabs.find(({ tab }) => tab.id === id);
    if (item) selectPhoneTab(task, item.tab);
  }, { bound: true, write: "over" });
}

export function closePhoneTab(task: string, id: string) {
  navigate(() => {
    const entry = currentEntry(), panel = entry?.phonePanel;
    if (!panel || panel.task !== task) { closePhonePanel(); return; }
    const at = panel.tabs.findIndex(({ tab }) => tab.id === id);
    if (at < 0) return;
    if (panel.tabs.length === 1) { closePhonePanel(); return; }
    const tabs = panel.tabs.filter(({ tab }) => tab.id !== id);
    replaceStep({ ...entry, phonePanel: { ...panel, tabs } }, location.href);
    if (phoneTabAt(new URLSearchParams(location.search))?.id === id) {
      selectPhoneTab(task, (tabs[at] ?? tabs[at - 1])!.tab);
    } else {
      window.dispatchEvent(new Event(STEP_WRITTEN));
    }
  }, { bound: true, write: "over" });
}

/** The tabbed sheet occupies one browser step. Its Back exits to the task underneath. */
export function closePhonePanel() {
  const requested = currentPhonePanel();
  navigate(() => {
    const panel = currentPhonePanel();
    if (panel !== requested) return;
    const clear = () => {
      const reader = useViewStore.getState();
      if (reader.reader.pane === "task") reader.setView(null);
      else reader.setReaderPane("task");
    };
    if (!panel?.opened) clear();
    else if (panel.base) traverse(panel.base, undefined, clear);
    else goBack();
  }, { bound: true, write: "over" });
}

/** The viewer can go one step back while its surface stays open. */
export function viewerBackStep(): string | null {
  const current = new URL(location.href);
  const stack = surfacesOf(current.search);
  const viewer = stack.at(-1);
  if (!viewer?.startsWith("view:")) return null;
  const opened = currentEntry()?.opened?.[stack.length - 1];
  if (!opened || opened.key === currentStepKey()) return null;
  const preceding = previousStep();
  if (!preceding?.url || opened.here && opened.key === preceding.key) return null;
  const before = new URL(preceding.url);
  if (current.origin !== before.origin || current.pathname !== before.pathname
    || current.searchParams.get("tab") !== before.searchParams.get("tab")) return null;
  const prior = surfacesOf(before.search);
  const previousViewer = prior.at(-1);
  return previousViewer?.startsWith("view:") && previousViewer !== viewer && sameStack(prior.slice(0, -1), stack.slice(0, -1))
    ? preceding.key : null;
}

export function backInViewer() {
  const target = viewerBackStep();
  if (!target) return;
  navigate(() => { if (viewerBackStep() === target) traverse(target); }, { bound: true });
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
  const task = after.get("task");
  const tab = phoneTabAt(after);
  const formerPanel = previous?.phonePanel;
  const panel = !push && formerPanel?.task === task ? formerPanel : undefined;
  const previousTab = tab && !push && before.get("task") === task ? phoneTabAt(before) : null;
  const panelTabs = panel?.tabs.map((item) =>
    item.tab.id === previousTab?.id ? { ...item, viewer: previous?.viewer } : item)
    ?? (previousTab ? [{ tab: previousTab, viewer: previous?.viewer }] : []);
  const existing = tab && panelTabs.find((item) => item.tab.id === tab.id);
  const tabView = task && existing ? tabAddress(task, existing.tab).view : null;
  // The viewer's reading belongs to a browser entry, even when the same document is opened twice.
  const viewer = after.has("view")
    ? (!push && before.get("view") === after.get("view") && before.get("task") === after.get("task") && previous?.viewer)
      || (tabView === after.get("view") && existing && existing.viewer)
      || { id: crypto.getRandomValues(new Uint32Array(4)).join("-") }
    : undefined;
  const was = surfacesOf(location.search);
  const now = surfacesOf(new URL(url, location.href).search);
  // The step written over keeps its key; a pushed one comes after it.
  const here = currentStepKey();
  const opened = now.map((surface, depth): Opened => {
    // A surface stands where one of its own kind stood (another task in the reader, another automation): one of
    // another kind (an automation opened from a task, a task from an automation) is opened by this step.
    const standing = depth < was.length && surfaceKind(was[depth]!) === surfaceKind(surface) && sameStack(was.slice(0, depth), now.slice(0, depth));
    if (standing && prior[depth]) return prior[depth]!;
    return push ? { key: here, here: true } : { key: here, here: false };
  });
  const phonePanel = task && tab ? {
    task, base: panel ? panel.base : here, opened: panel ? panel.opened : push,
    tabs: existing
      ? panelTabs.map((item) => item === existing ? { tab, viewer } : item)
      : [...panelTabs, { tab, viewer }],
  } : undefined;
  if (push) pushStep({ ...entry, opened, viewer, phonePanel }, url);
  else replaceStep({ ...entry, opened, viewer, phonePanel }, url);
  window.dispatchEvent(new Event(STEP_WRITTEN));
}

/**
 * Closes the surface at `depth` of the stack and every one over it (0: the reader). When this page opened it, the page
 * goes to the step before the one that opened it, past every step taken while it stayed open (`landed` runs there).
 * When it did not (a URL opened straight on it), it goes to the first step that showed it and `apply` writes the stack
 * below over that step. Either way no step showing it is left behind for Back to open again. The browser goes there
 * and says when it is there (the Navigation API, by `traverse` in lib/history.ts); without the API, or with that step
 * gone from it, the current step is written over (`apply`): it closes, and Back may show what it showed before.
 */
function closeSurface(depth: number, apply: () => void, landed?: () => void) {
  const opened = surfacesOf(location.search).length > depth ? currentEntry()?.opened?.[depth] : undefined;
  if (!opened?.key || opened.key === currentStepKey()) { apply(); return; }
  traverse(opened.key, opened.here ? landed : apply, apply);
}

/** A surface over the reader closed (a picture's ×, the viewer's ×): it and those over it. */
function closeOver(kind: OverReader, apply: () => void) {
  const depth = surfacesOf(location.search).findIndex(surface => surface.startsWith(`${kind}:`));
  if (depth <= readerDepth(location.search)) { apply(); return; }
  navigate(() => closeSurface(depth, apply), { bound: true });
}
export const closeImage = () => closeOver("image", () => useViewStore.getState().setImage(null));
export const closeView = () => closeOver("view", () => useViewStore.getState().setView(null));

/** The reader's ×, Esc, and every other way a person closes it (a finger sliding a phone's sheet away, a press behind it). */
export function closeReaderStep() {
  navigate(() => closeSurface(readerDepth(location.search), () => useViewStore.getState().closeReader(), readerFocusReturn()), { bound: true });
}

/** A layer of the analysis closed (its ×, the list's way back from a task's values): it and those over it. */
export function closeAnalysisLayer(depth: number) {
  navigate(() => closeSurface(depth, () => {
    const { analysis, showAnalysis } = useViewStore.getState();
    if (analysis) showAnalysis(belowLayer(analysis, depth));
  }));
}

/** The navigation with only its `depth` bottom surfaces open (`surfacesOf`). */
export function belowSurface(navigation: Navigation, depth: number): Navigation {
  // The face's own surfaces first (the analysis's layers), then the reader's window and what is over it.
  const face = faceDepth(navigation);
  if (depth < face && navigation.analysis) navigation = { ...navigation, analysis: belowLayer(navigation.analysis, depth) };
  depth -= face;
  if (depth <= 0) return { ...navigation, task: null, taskAddress: null, automation: null, image: null, view: null, event: null, path: null, pane: "task" };
  // The surfaces over the reader the navigation shows, bottom first (`overReader`): those below `depth` stay.
  const shown = new URLSearchParams();
  for (const kind of OVER_READER) if (navigation[kind]) shown.set(kind, navigation[kind]);
  const kept = new Set(overReader(shown).slice(0, depth - 1).map(([kind]) => kind));
  return { ...navigation, image: kept.has("image") ? navigation.image : null, view: kept.has("view") ? navigation.view : null };
}

/**
 * The one decision of what a change of the screen is to the history: a step of its own when it opens a surface or
 * moves to another thing to read (another task, wherever it was pressed; a folder or document, in the Files tab or in
 * the viewer, by a row or by a link in what is read; a project; a search begun or ended). Anything else writes over the
 * current step: a picture turned, a row opened, a search typed on, a surface closed (its × goes back instead:
 * `closeSurface`).
 */
export function isStep(before: Navigation, after: Navigation, beforeUrl: URL, afterUrl: URL, write?: Write): boolean {
  const was = surfacesOf(beforeUrl.search), now = surfacesOf(afterUrl.search);
  const sameTask = !!after.task && before.task === after.task && before.project === after.project
    && sameStack(was.slice(0, readerDepth(beforeUrl.search)), now.slice(0, readerDepth(afterUrl.search)));
  if (sameTask && before.image === after.image && phoneTabAt(afterUrl.searchParams)) {
    return !phoneTabAt(beforeUrl.searchParams);
  }
  if (write) return write === "step";
  const opened = now.length > was.length && sameStack(now.slice(0, was.length), was);
  const moved = before.project !== after.project
    || automationsMoved(before.automations, after.automations)
    || after.automation?.id !== before.automation?.id && !!after.automation || !!after.automation && before.automation?.pane !== after.automation.pane
    || analysisMoved(before.analysis, after.analysis)
    || !before.automations && !after.automations && gathering(before) !== gathering(after)
    || !!readerOn(after) && (readerOn(before) !== readerOn(after) || before.pane !== after.pane || before.path !== after.path
      || !!before.view && !!after.view && before.view !== after.view);
  return opened || moved;
}
