import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { noteReaderPlace, noteReaderPosition, noteReaderScroll, readerHistoryPosition, showingNavigation } from "@/state/reader-position";
import { storedReaderTask, useViewStore, type ReaderPane } from "@/state/view-store";
import type { ReaderPosition } from "@/state/history-step";
import { isDisclosureMoving, onFoldSettled } from "@/components/ui/disclosure";
import { tint } from "@/lib/motion";
import { readerEventElement } from "./reader-event";
import { onReadingMove } from "./reading-move";
import { atHeldScrollLimit, cancelResetReadingScroll, resetReadingScroll, takeResumedPlace, writeReadingScroll } from "./reading-position";
import { cancelWorkAfterSend } from "./work-after-send";

/** The file the view shows, if its pane shows one: what both a read request and "here" hold a file place to. */
const shownFile = (view: ReturnType<typeof useViewStore.getState>) => view.reader.pane === "files" ? view.filePath?.path || null : null;

/** How long the column's height must stand still before its end is taken as where a held position is put back. */
const STILL_MS = 400;

type ReadRequest = { moved: boolean; key: string; event: string | null; position: NonNullable<ReturnType<typeof readerHistoryPosition>> };

const restoringByOwner = new Map<object, string>();
const restoringListeners = new Set<() => void>();
function setRestoringTask(owner: object, taskId: string | null) {
  const before = restoringByOwner.get(owner) ?? null;
  if (before === taskId) return;
  if (taskId === null) restoringByOwner.delete(owner);
  else restoringByOwner.set(owner, taskId);
  for (const listener of restoringListeners) listener();
}
function subscribeRestoring(listener: () => void) {
  restoringListeners.add(listener);
  return () => { restoringListeners.delete(listener); };
}
function isTaskRestoring(taskId: string) {
  for (const active of restoringByOwner.values()) if (active === taskId) return true;
  return false;
}
/**
 * True while `useReaderRestoration` is placing a saved reading position below the top for `taskId`: what stands above
 * it has to be drawn first. A position at the top stands within the first screen, which is drawn as any opening is.
 */
export function useRestoringReading(taskId: string): boolean {
  return useSyncExternalStore(subscribeRestoring, () => isTaskRestoring(taskId), () => false);
}

/** Owns the original reading request and the lifetime of each automatic restoration attempt.
 * Human movement cancels only the attempt. Explicit Retry can restart the same unfinished acquisition;
 * leaving its task/pane/event discards the request. Pixels are meaningful only within that captured target. */
export function useReaderRestoration(content: RefObject<HTMLDivElement | null>, open: boolean, task: string | undefined,
  pane: ReaderPane, shownPath: string | null, readyTask: string | undefined, viewSettled: boolean, resetHeader: () => void,
  onStart: (scrolled: boolean) => void, placing: RefObject<string | null>) {
  const request = useRef<ReadRequest | null>(null);
  const restoredScroll = useRef<number | null>(null);
  // While a position is being put back, the column says so, and every History record is drawn at its own height
  // (reader.css): a pixel is the same place only over the same heights. The mark stays until the frame that put it back
  // has been drawn, so each record out of sight keeps the height it was drawn at, not the room one never drawn holds.
  // The wait for the sizes of the records last put back: a newer one (a quick Back, Forward and Back) replaces it.
  const reported = useRef<{ sizes: ResizeObserver | null; frame: number } | null>(null);
  const restoringOwner = useRef<object>({});
  const holdPlace = useCallback((key: string | null, position?: ReaderPosition) => {
    placing.current = key;
    setRestoringTask(restoringOwner.current, key !== null && position && position.scroll > 0 ? position.task : null);
    const area = content.current;
    if (reported.current) { reported.current.sizes?.disconnect(); cancelAnimationFrame(reported.current.frame); reported.current = null; }
    if (key !== null) { area?.setAttribute("data-placing", ""); return; }
    if (!area?.hasAttribute("data-placing")) return;
    // The browser keeps a record's height for when it is out of sight once it has reported the record's size.
    const rows = [...area.querySelectorAll("li.history-row")];
    if (!rows.length || typeof ResizeObserver === "undefined") { area.removeAttribute("data-placing"); return; }
    const wait = { sizes: null as ResizeObserver | null, frame: 0 };
    wait.sizes = new ResizeObserver(() => {
      wait.sizes?.disconnect(); wait.sizes = null;
      wait.frame = requestAnimationFrame(() => { if (reported.current === wait) { reported.current = null; area.removeAttribute("data-placing"); } });
    });
    reported.current = wait;
    for (const row of rows) wait.sizes.observe(row);
  }, [placing, content]);
  const acquired = useEffectEvent(() => viewSettled);
  const recheck = useRef<(() => void) | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    const original = request.current;
    if (!original) return;
    // Retry is the existing failed acquisition's explicit new attempt, not a new destination: the whole original
    // position is chosen again, the reference followed from it included.
    noteReaderPlace();
    noteReaderPosition(original.position);
    original.moved = false;
    holdPlace(original.key, original.position);
    setAttempt(value => value + 1);
  }, [holdPlace]);
  const saveScroll = useCallback((scroll: number) => {
    if (!task) return;
    const area = content.current;
    if (pane === "task" && area && atHeldScrollLimit(area, scroll))
      noteReaderPosition({ task, pane, path: shownPath, scroll, heldRange: true });
    else noteReaderScroll(task, pane, shownPath, scroll);
  }, [task, pane, shownPath, content]);
  const noteScroll = useCallback((scroll: number) => {
    // A cap stops automatic placement; native focus/layout scrolls still do not choose
    // a different position for an unfinished read. Vertical intent owns that choice.
    if (placing.current || request.current && !request.current.moved || scroll === restoredScroll.current) return;
    restoredScroll.current = null;
    saveScroll(scroll);
  }, [placing, saveScroll]);
  useEffect(() => {
    restoredScroll.current = null;
    noteReaderPlace();
    const placeKey = open && task ? `${task}/${pane}/${shownPath ?? ""}` : null;
    const area = content.current;
    // Showing the same mounted place again (e.g. returning from another tab via `<Activity>`) keeps the live
    // anchored position owned by `useReaderReportPosition` instead of re-running initial history restoration.
    const resumedTop = takeResumedPlace(area, placeKey);
    const resumed = resumedTop !== null;
    const position = open && task && !resumed ? readerHistoryPosition(task, pane, shownPath) : null;
    request.current = position ? { moved: false, key: placeKey!,
      event: useViewStore.getState().event, position: { ...position } } : null;
    holdPlace(request.current?.key ?? null, request.current?.position);
    let cancelReset: (() => void) | null = null;
    if (resumed) {
      onStart(resumedTop > 0);
      resetHeader();
      if (resumedTop > 0) saveScroll(resumedTop);
    } else {
      cancelReset = area ? resetReadingScroll(area) : null;
      onStart(false);
      resetHeader();
    }
    if (!area) return;
    const taken = () => { if (placing.current) { holdPlace(null); resetHeader(); } };
    const offMove = onReadingMove(area, () => {
      cancelResetReadingScroll(area);
      cancelWorkAfterSend();
      restoredScroll.current = null;
      if (!request.current) return;
      request.current.moved = true;
      taken();
      // A move at the native scroll boundary may emit no scroll event. It still supersedes Retry's saved choice.
      saveScroll(area.scrollTop);
    });
    // Invalidate synchronously, including an away-and-back before React paints another place.
    let event = useViewStore.getState().event;
    const offView = useViewStore.subscribe((view, before) => {
      if (view.project !== before.project || view.reader.open !== before.reader.open || view.selected !== before.selected
        || view.reader.pane !== before.reader.pane || view.reader.opening !== before.reader.opening
        || view.event !== before.event || view.image !== before.image || view.view !== before.view) cancelWorkAfterSend();
      const original = request.current;
      if (original && (!view.reader.open || view.selected !== original.position.task
        || view.reader.pane !== original.position.pane || view.event !== original.event
        || shownFile(view) !== original.position.path)) {
        request.current = null; taken();
      }
      // Another row the person opened in the same place (its URL's event) is a step written over this one without the
      // position: where the reader actually stands now is chosen again, so it is kept without waiting for the next
      // scroll. A browser entry or URL shown here brings its own position, which the place left must not overwrite.
      const here = storedReaderTask(view) === task && view.reader.pane === pane
        && shownFile(view) === shownPath;
      if (here && task && view.event !== event && !request.current && !showingNavigation())
        saveScroll(area.scrollTop);
      event = view.event;
    });
    return () => { cancelReset?.(); offMove(); offView(); cancelWorkAfterSend(); request.current = null; holdPlace(null); };
  }, [open, task, pane, shownPath, resetHeader, onStart, content, placing, holdPlace, retry, saveScroll]);
  // Back on a place the reader left (Back, the browser's Back): it stands where it was read. What it shows may still be
  // coming (a file's text read after the task, older reports, pictures): it is placed again whenever that grows, until it
  // stands there, the person moves it themselves, or it leaves the place.
  useEffect(() => {
    if (!readyTask || !content.current) return;
    const original = request.current;
    if (!original || original.position.task !== readyTask) return;
    const { position: place, key } = original;
    const area = content.current;
    const settle = () => {
      if (!acquired()) return;
      request.current = null; holdPlace(null); resetHeader();
      restoredScroll.current = area.scrollTop;
      noteReaderPosition({ ...place, scroll: area.scrollTop });
      stop();
    };
    // The reference followed from here, marked once it is drawn (it is counted inside the row the URL's event names,
    // the one it was read in).
    let marked = place.referenceId === undefined;
    // The column's height while a held position waits at its end, and the wait for it to stand still.
    let still: { height: number; timer: ReturnType<typeof setTimeout> } | null = null;
    // It is put back when it stands where it was read, whatever else it found on the way.
    const restore = () => {
      // Only the common move owner ends restoration for a person. Late acquisition must not put them back.
      if (request.current !== original) { stop(); return; }
      if (area.querySelector('[data-held-hidden="true"]')) return;
      // Observe growth before readiness checks, including files whose images have not supplied their height yet.
      for (const child of area.children) sizes?.observe(child);
      // A pixel is meaningful only after the same reading target and its disclosure have come. ReportFeed owns
      // acquiring that row (also for a saved position); reaching this pixel in an earlier page is not restoration.
      const feed = pane === "task" ? area.querySelector("[data-report-feed]") : null;
      if (pane === "task" && feed?.getAttribute("data-history-ready") !== "true") return;
      const event = feed || !marked ? useViewStore.getState().event : null;
      const target = event ? readerEventElement(area, event) : area;
      if (feed && event) {
        if (!target && feed.getAttribute("data-history-exhausted") === "true") {
          // History exhausted this address. An absent target is a completed lookup, not a latent retry intent.
          settle(); return;
        }
        if (!target || target.closest('[data-disclosure-body][data-open="false"]')
          || target.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded') === 'false') return;
      }
      // Acquisition can finish after the person moved. Retire the old request without moving them.
      if (placing.current !== key) {
        if (!acquired()) return;
        if (pane !== "task" && area.scrollHeight - area.clientHeight < place.scroll) return;
        request.current = null; stop(); return;
      }
      writeReadingScroll(area, place.scroll);
      const reference = place.referenceId === undefined ? undefined
        : target?.querySelectorAll<HTMLElement>(`[data-task-reference="${CSS.escape(place.referenceId)}"]`)[place.occurrence ?? 0];
      if (!marked && reference) { tint(reference, "turn", true); marked = true; }
      // Disclosure folds still change where that pixel falls. Their settled callback also retries restore.
      const unfolding = isDisclosureMoving(area);
      if (!marked || unfolding) return;
      if (!acquired()) return;
      const finish = () => {
        const body = reference?.closest<HTMLElement>("[data-turn-whole]");
        if (body && place.referenceScroll !== undefined) body.scrollTop = place.referenceScroll;
        settle();
      };
      if (Math.abs(area.scrollTop - place.scroll) <= 1) { finish(); return; }
      // A held position stood in room lent under the end, and what it was lent for may be shorter now: that room is not
      // lent again, and the column stands at its end. Rows still being drawn move the end, so it waits for a still height.
      if (!place.heldRange || !feed || still?.height === area.scrollHeight) return;
      clearTimeout(still?.timer);
      still = { height: area.scrollHeight, timer: setTimeout(() => {
        still = null;
        // A fold under way is not still: its settled callback restores again.
        if (request.current === original && placing.current === key && !isDisclosureMoving(area)) finish();
      }, STILL_MS) };
    };
    const observer = new MutationObserver(restore);
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(restore);
    // Nothing more comes for long: it stays where it got to.
    const cap = setTimeout(() => {
      // End this automatic attempt; a failed read can still be explicitly retried later.
      if (placing.current === key) { holdPlace(null); resetHeader(); }
      // Keep watching acquisition only: a late success retires the request without restoring its pixels.
    }, 30_000);
    let stopFolds: (() => void) | null = null;
    function stop() {
      observer.disconnect(); sizes?.disconnect(); clearTimeout(cap); clearTimeout(still?.timer);
      stopFolds?.(); stopFolds = null;
    }
    observer.observe(area, { childList: true, subtree: true, attributes: true });
    // A sheet can make a previously clamped position reachable without changing the content.
    sizes?.observe(area);
    stopFolds = onFoldSettled(area, restore);
    recheck.current = restore;
    const frame = requestAnimationFrame(restore);
    return () => { recheck.current = null; cancelAnimationFrame(frame); stop(); };
  }, [open, task, readyTask, pane, shownPath, resetHeader, attempt, content, placing, holdPlace]);
  // A read result may change without any DOM growth. Recheck it without restarting the attempt's 30-second cap.
  useEffect(() => { recheck.current?.(); }, [viewSettled]);
  return { retry, noteScroll };
}
