import { useSyncExternalStore } from "react";
import { atHeldScrollLimit } from "@/features/reader/reading-position";
import { goBack, navigate, replaceStep, showScreen } from "@/lib/history";
import { closeReaderStep, currentEntry, samePlace, subscribeStep, type HistoryEntry, type ReaderBehind, type ReaderPosition } from "./history-step";
import { setUrlValue } from "./screen-settings";
import { readerPlace, screenNavigation, storedReaderTask, useViewStore, type Navigation, type ReaderPane, type ReaderPlace } from "./view-store";

/**
 * Where the person last read in the place the reader shows (Reader tells it as they scroll; never the scrolls it makes
 * itself while putting the reader back). A new place starts with none (`noteReaderPlace`).
 */
let readerScroll: ReaderPosition | null = null;
/** The task reference being followed, for the one step its intent takes (`followReference`, `takeFollowedReference`). */
type ReferencePosition = Pick<ReaderPosition, "referenceId" | "occurrence" | "referenceScroll">;
let pendingReference: ({ task: string } & ReferencePosition) | null = null;
let keepTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * The History rows opened or closed by hand on the Task whose reports are shown (ReportFeed tells it as they change):
 * kept in the step with where the reader stands, as one position, so Back, Forward and a reload lay the rows out as
 * they were read before putting the pixel back.
 */
let readerRows: { task: string; rows: Record<string, boolean> } | null = null;
export function noteReaderRows(task: string, rows: ReadonlyMap<string, boolean>) {
  readerRows = { task, rows: Object.fromEntries(rows) };
  // Rows changed where the person reads (not while the reader is put back): kept as a move is.
  if (readerScroll?.task === task) { clearTimeout(keepTimer); keepTimer = setTimeout(keepReaderPosition, 200); }
}
const rowsOf = (place: ReaderPlace, kept: ReaderPosition | null | undefined) =>
  place.pane === "task" ? readerRows?.task === place.task ? readerRows.rows : kept?.rows : undefined;
const sameRows = (a?: Record<string, boolean>, b?: Record<string, boolean>) =>
  a === b || JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
const samePosition = (a: ReaderPosition, b: ReaderPosition) => samePlace(a, b) && a.scroll === b.scroll
  && a.referenceId === b.referenceId && a.occurrence === b.occurrence && a.referenceScroll === b.referenceScroll
  && a.heldRange === b.heldRange && sameRows(a.rows, b.rows);
/**
 * Where the reader stands is kept in the step it stands on, once it has stopped moving (and before Back leaves it), so
 * Back and Forward land where it was last read, not where it was first left.
 */
export function noteReaderScroll(task: string, pane: ReaderPane, path: string | null, scroll: number) {
  noteReaderPosition({ task, pane, path, scroll });
}
/** The whole position chosen again, with the reference followed from it (Retry re-chooses its original request). */
export function noteReaderPosition(position: ReaderPosition) {
  readerScroll = { ...position };
  clearTimeout(keepTimer);
  keepTimer = setTimeout(keepReaderPosition, 200);
}
/** The reader shows another place: nothing is read in it yet. */
export function noteReaderPlace() {
  clearTimeout(keepTimer);
  readerScroll = null;
}
function keepReaderPosition() {
  clearTimeout(keepTimer);
  const noted = readerScroll;
  if (!noted) return;
  navigate(() => {
    const entry = currentEntry();
    const place = readerPlace(screenNavigation());
    if (!entry || !place || !samePlace(place, noted)) return;
    const kept = entry.readerPosition;
    const rows = rowsOf(noted, kept && samePlace(kept, noted) ? kept : null);
    const { rows: _rows, ...position } = noted;
    writeReaderPosition(entry, { ...position, ...rows ? { rows } : {} }, location.href);
  });
}

/** The position the step the browser stands on keeps for this place, if any. */
export function readerHistoryPosition(task: string, pane: ReaderPane = "task", path: string | null = null): ReaderPosition | null {
  const position = currentEntry()?.readerPosition;
  return position && samePlace(position, { task, pane, path }) ? position : null;
}

/**
 * True while a URL or a browser entry is being shown: the row its event names is the entry's, not one the person
 * opened, so where the reader stood before it is not chosen for it.
 */
let shownEntry = false;
export const showingNavigation = () => shownEntry;
export function whileShowingEntry(show: () => void) {
  shownEntry = true;
  try { show(); } finally { shownEntry = false; }
}

/**
 * A task reference followed from the reader, `follow` opening its task, as one intent: the step it takes keeps where
 * the reader was and which reference it was (Back tints it), and writes the row it was read in into the step it leaves
 * (the URL's `event`, so Back opens that row again). A press that moves nothing keeps nothing; one given while the
 * reader moved on (a × under way) only follows.
 */
export function followReference(button: HTMLElement, id: string, follow: () => void) {
  const content = button.closest<HTMLElement>("[data-reader-content]");
  const task = useViewStore.getState().selected;
  // The row the reference was read in (a folded report counts as its own row) is the one Back opens again, and the
  // reference is counted inside it, so a closed row above does not shift which one it was.
  const scope = button.closest<HTMLElement>("[data-folded-report]") ?? button.closest<HTMLElement>("[data-report-key]");
  const row = scope?.dataset.foldedReport ?? scope?.dataset.reportKey ?? null;
  const occurrence = content ? [...(scope ?? content).querySelectorAll<HTMLElement>(`[data-task-reference="${CSS.escape(id)}"]`)].indexOf(button) : -1;
  navigate(() => {
    const view = useViewStore.getState();
    const entry = currentEntry();
    if (content && task && storedReaderTask(view) === task && entry) {
      const place = readerPlace(screenNavigation());
      if (place) {
        const scroll = content.scrollTop;
        noteReaderPosition({ ...place, scroll, ...atHeldScrollLimit(content, scroll) ? { heldRange: true as const } : {} });
      }
      const referenceScroll = button.closest<HTMLElement>("[data-turn-whole]")?.scrollTop;
      pendingReference = { task, referenceId: id, occurrence, ...referenceScroll ? { referenceScroll } : {} };
      replaceStep(entry, setUrlValue("event", row));
      showScreen();
    }
    follow();
  });
}
/**
 * A way to another Task from the reader that is no reference in what is read (a reply's slip in History opens its
 * Task as the conversation's does): the step it leaves keeps where the reader was, and marks no reference on Back, not
 * even one followed from there before.
 */
export function followAway(follow: () => void) {
  const task = useViewStore.getState().selected;
  navigate(() => {
    if (task && storedReaderTask(useViewStore.getState()) === task) pendingReference = { task };
    follow();
  });
}
/** A reference followed belongs to one intent's step alone, whether it takes one or not. */
export function takeFollowedReference() {
  const followed = pendingReference;
  pendingReference = null;
  return followed;
}

/**
 * The reader's place before and after a step written, and what its Back goes back to: a step that moves the reader
 * (another task, tab, folder or file) keeps the place it left, and writes into the step left where the reader was in it.
 * A step over the same place (a picture opened on it) keeps what was behind. An opening keeps the list as its origin.
 */
export function leavePlace(prior: HistoryEntry | null, from: ReaderPlace | null, to: ReaderPlace | null, push: boolean,
  followed: ReturnType<typeof takeFollowedReference>, url: URL): ReaderBehind {
  if (push && !from && to) return "list";
  const leaving = push && from && to && !samePlace(from, to) ? from : null;
  if (leaving && prior) keepPlaceLeft(prior, leaving, followed, url);
  return leaving ?? (!push || from && to && samePlace(from, to) ? prior?.behind ?? null : null);
}

/** A step in the viewer leaves the same reader underneath. Keep its place on both browser entries. */
export function carryReaderPosition(prior: HistoryEntry | null, before: Navigation, after: Navigation, push: boolean, url: URL) {
  const from = readerPlace(before), to = readerPlace(after);
  if (!prior || !from || !to || !samePlace(from, to) || before.event !== after.event) return undefined;
  if (before.view !== after.view) {
    keepPlaceLeft(prior, from, null, url);
    return currentEntry()?.readerPosition;
  }
  return push ? undefined : prior.readerPosition;
}
/**
 * What the person read in the place left, and the reference followed from it, go into the step left. Read nothing new
 * and followed nothing (still being put back, or left untouched), what the step kept stands whole.
 */
function keepPlaceLeft(prior: HistoryEntry, leaving: ReaderPlace, followed: ReturnType<typeof takeFollowedReference>, url: URL) {
  clearTimeout(keepTimer);
  const reference = followed?.task === leaving.task ? followed : null;
  const kept = prior.readerPosition && samePlace(prior.readerPosition, leaving) ? prior.readerPosition : null;
  const read = readerScroll && samePlace(readerScroll, leaving) ? readerScroll : null;
  // Read nothing new, only rows opened or closed: the step's own reference stands with its pixel.
  const source = reference ?? read ?? kept;
  const from: ReferencePosition = source?.referenceId === undefined ? {} : {
    referenceId: source.referenceId, occurrence: source.occurrence,
    ...source.referenceScroll !== undefined ? { referenceScroll: source.referenceScroll } : {},
  };
  const rows = rowsOf(leaving, kept);
  const heldRange = (read ?? kept)?.heldRange;
  if (read || reference || !kept || !sameRows(kept.rows, rows))
    writeReaderPosition(prior, { ...leaving, scroll: read?.scroll ?? kept?.scroll ?? 0, ...from, ...rows ? { rows } : {}, ...heldRange ? { heldRange } : {} }, url);
}

/** Replacing an unchanged browser entry can synchronously lay out the reader during navigation. */
function writeReaderPosition(entry: HistoryEntry, position: ReaderPosition, url: string | URL) {
  if (entry.readerPosition && samePosition(entry.readerPosition, position)) return;
  replaceStep({ ...entry, readerPosition: position }, url);
}

/**
 * The reader's one Back: to the place the step left (`behind`), whatever it was — a report a file link was
 * pressed in, a list a file was opened from, another task, another tab. A reader opened straight on a tab or a file
 * (a link, a reload) has nothing behind it in this reader: its Back goes to the task's reports. A reader opened from
 * the list or over analysis closes back to that surface.
 */
const readerBehind = () => currentEntry()?.behind ?? null;
export const useReaderBehind = () => useSyncExternalStore(subscribeStep, readerBehind, () => null);
/** The browser's Back asked for from the reader (a sideways swipe over it): the place read is kept first, as the
 * reader's own Back keeps it, so Forward comes back to it. */
export function browserBack() {
  keepReaderPosition();
  navigate(goBack);
}
export function readerBack() {
  keepReaderPosition();
  const behind = readerBehind();
  if (behind === "list" || !behind && useViewStore.getState().analysis) closeReaderStep();
  else if (behind) navigate(goBack, { bound: true });
  // Nothing behind it in this reader: the reports take this step's place, so no Back leads back to what was left.
  else navigate(() => useViewStore.getState().setReaderPane("task"), { bound: true, write: "over" });
}
