import { useLayoutEffect, useRef, type RefObject } from "react";
import { preserveClampedScroll } from "./reading-position";

/** The rows reader.css skips off the screen and draws near it: a History record, a turn's own work row inside one, and a
 * conversation's message. */
const ROW = "li.history-row, .turn-row, li[data-coordinator-message]";
/** How far above and below the reading column a row counts as near, in screens: the observer's margin and the
 * first-paint band both come from it, so the two cannot disagree. */
const NEAR_SCREENS = 1;
const NEAR = `${NEAR_SCREENS * 100}% 0px`;
/** motion.ts sets this on an item it draws anew in sight. */
const PLACING = "data-placing-row";
/** A row skipped by the browser stands at the height it was last drawn at: sized, and not near. */
const KEPT = "[data-sized]:not([data-near])";
/** How long in ms the list's width stays as it is before the rows are drawn for it: a window's edge being dragged gives
 * a new width every frame. */
const WIDTH_RESTS = 150;

/**
 * Marks the rows (History records and the work rows inside them, a conversation's messages) standing in what they scroll
 * in or within a screen of it (`data-near`), which reader.css draws: a row the browser skips off the screen takes no
 * pointer, so a link or button in it could not be pressed, and one it has not drawn yet stands at a stand-in height until
 * seen. Rows further off keep the browser's own skip.
 *
 * A row the observer has reported on has been drawn as it now stands, and is marked so (`data-sized`): a list that
 * cannot absorb a row changing height as it comes back (a conversation keeps its own reading place) lets only such a row
 * be skipped. Whatever may change the height a row out of reach would be drawn at (what is in it rewritten, an image of
 * it loaded, a new width, a list with no box) takes the mark back, so the row is drawn and reported on again. For a new
 * width that is done once the width rests (WIDTH_RESTS), not on each of a drag's: every row would be marked anew every
 * frame, and the observer brings near what comes near meanwhile all the same.
 *
 * `list` holds the rows (ReportFeed's feed, a conversation's thread) and `root` is what they scroll in. Rows drawn
 * initially or added later are checked against the root's near band before the first paint (one batched read before
 * writes) so visible rows — open questions, reports, requests, and work rows — lay out at their real height on frame 1
 * instead of jumping from their stand-in height a frame later, while rows far below stay skipped. The observer
 * reconciles every watched row as layout and scroll change, and a row taken off the page is let go; moving a row within
 * the list keeps it watched.
 *
 * A row the list motion draws anew in sight (it holds `data-placing-row` for two frames, see motion.ts) is marked near at
 * once, with the work rows inside it: the motion shows the row by taking the browser's skip off it, and a row it skips
 * again before the observer has marked it near can stay blank and take no clicks. Any entries the observer has queued are
 * applied before the mark is set, so a stale one cannot undo it, and later entries see the placed row. A row added under a
 * row being placed is marked the same way, an entry for a row no longer watched is ignored, and the observer still clears
 * the mark when the row is far off.
 */
export function watchNearRows(feed: HTMLElement, root: HTMLElement | null) {
  if (typeof IntersectionObserver === "undefined") return null;
  const watched = new Set<HTMLElement>();
  const apply = (entries: IntersectionObserverEntry[]) => {
    for (const { target, isIntersecting, boundingClientRect } of entries)
      if (target instanceof HTMLElement && watched.has(target)) {
        target.toggleAttribute("data-near", isIntersecting);
        if (boundingClientRect.height > 0) target.setAttribute("data-sized", "");
      }
  };
  const sight = new IntersectionObserver(apply, { root, rootMargin: NEAR });
  const rowsOf = (node: Element) => [
    ...(node.matches(ROW) ? [node as HTMLElement] : []),
    ...node.querySelectorAll<HTMLElement>(ROW),
  ];
  const collectWatch = (node: Element, added: HTMLElement[]) => {
    for (const row of rowsOf(node)) if (!watched.has(row)) { watched.add(row); sight.observe(row); added.push(row); }
  };
  // Mark newly mounted rows that already fall within the observer's near band (NEAR_SCREENS each way) before the
  // first paint, reading every rect before writing `data-near` so the batch causes no read-write thrashing.
  const markVisibleNear = (rows: readonly HTMLElement[]) => {
    if (!root || !rows.length) return;
    const bounds = root.getBoundingClientRect();
    if (bounds.height <= 0) return;
    const reach = bounds.height * NEAR_SCREENS;
    const top = bounds.top - reach;
    const bottom = bounds.bottom + reach;
    const near: HTMLElement[] = [];
    for (const row of rows) {
      if (!row.isConnected || row.hasAttribute("data-near")) continue;
      const rect = row.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.bottom >= top && rect.top <= bottom) near.push(row);
    }
    if (!near.length) return;
    preserveClampedScroll(root, () => {
      for (const row of near) row.setAttribute("data-near", "");
    });
  };
  const report = (row: HTMLElement) => {
    sight.unobserve(row);
    sight.observe(row);
  };
  // Rows drawn now in sight: apply what the observer already queued, then mark them and watch them afresh, so the
  // observer's next word says where each now stands (a work row far down a tall row is let go).
  const drawnNow = (rows: Set<HTMLElement>) => {
    apply(sight.takeRecords());
    for (const row of rows) {
      if (!row.isConnected) continue;
      watched.add(row);
      report(row);
      row.setAttribute("data-near", "");
    }
  };
  const changed = (node: Node) => {
    const element = node instanceof Element ? node : node.parentElement;
    for (let row = element?.closest<HTMLElement>(KEPT); row; row = row.parentElement?.closest<HTMLElement>(KEPT)) {
      if (!watched.has(row)) continue;
      row.removeAttribute("data-sized");
      report(row);
    }
  };
  const process = (records: MutationRecord[]) => {
    // A row both added and placed in one batch is drawn once.
    const placed = new Set<HTMLElement>();
    const added: HTMLElement[] = [];
    for (const record of records) {
      changed(record.target);
      // A row being placed is drawn now; if the browser skips it again before the observer sees it, it can stay blank.
      if (record.type === "attributes") {
        const node = record.target;
        if (record.attributeName === PLACING && node instanceof Element && node.hasAttribute(PLACING))
          for (const row of rowsOf(node)) placed.add(row);
        continue;
      }
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        // A row added under one being placed is drawn by that row's motion until the placement ends.
        if (node.closest(`[${PLACING}]`)) for (const row of rowsOf(node)) placed.add(row);
        else collectWatch(node, added);
      }
      for (const node of record.removedNodes) {
        // A row moved within the list is taken out and put back: it is still ours to watch.
        if (!(node instanceof Element) || node.isConnected) continue;
        for (const row of rowsOf(node)) {
          watched.delete(row);
          sight.unobserve(row);
          row.removeAttribute("data-near");
          row.removeAttribute("data-sized");
        }
      }
    }
    if (placed.size) drawnNow(placed);
    if (added.length) markVisibleNear(placed.size ? added.filter(row => !placed.has(row)) : added);
  };
  const arrivals = new MutationObserver(process);
  arrivals.observe(feed, { childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: [PLACING, "style", "hidden", "open"] });
  // An image or a video takes its room as it loads, with nothing in the list rewritten.
  const loaded = (event: Event) => { if (event.target instanceof Node) changed(event.target); };
  feed.addEventListener("load", loaded, true);
  feed.addEventListener("loadedmetadata", loaded, true);
  const unsize = () => { for (const row of watched) row.removeAttribute("data-sized"); };
  let width = feed.clientWidth, resting: ReturnType<typeof setTimeout> | undefined;
  const widths = new ResizeObserver(() => {
    if (feed.clientWidth === width) return;
    width = feed.clientWidth;
    clearTimeout(resting);
    resting = setTimeout(() => {
      unsize();
      watched.forEach(report);
    }, WIDTH_RESTS);
  });
  widths.observe(feed);
  const initial: HTMLElement[] = [];
  for (const row of feed.querySelectorAll<HTMLElement>(ROW)) collectWatch(row, initial);
  markVisibleNear(initial);
  return {
    /** Takes in what was added or removed since the last look, without waiting for the observer's turn. */
    flush() {
      const pending = arrivals.takeRecords();
      if (pending.length) process(pending);
    },
    // Leave `data-near` in place: on a real unmount the rows leave the DOM anyway, and on `<Activity mode="hidden">`
    // preserving the marks keeps rendered heights intact for the first visible frame on return; `sight.observe(row)`
    // reconciles every row's `data-near` immediately on reconnect. A hidden list keeps no heights, so none stays sized.
    stop() {
      clearTimeout(resting);
      unsize();
      widths.disconnect();
      arrivals.disconnect();
      sight.disconnect();
      feed.removeEventListener("load", loaded, true);
      feed.removeEventListener("loadedmetadata", loaded, true);
    },
  };
}

/** Has `row` drawn at its own height now, for what measures a new row before the list has looked at it: until it is marked
 * near it stands at its stand-in height. The observer takes the mark back where the row is far off. */
export const drawNear = (row: HTMLElement) => row.setAttribute("data-near", "");

/** The History's rows, marked near in the reading column (watchNearRows). */
export function useNearRows(list: RefObject<HTMLElement | null>) {
  const syncRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const feed = list.current;
    const near = feed && watchNearRows(feed, feed.closest<HTMLElement>("[data-reader-content]"));
    if (!near) return;
    syncRef.current = near.flush;
    return () => {
      syncRef.current = null;
      near.stop();
    };
  }, [list]);
  // Flush DOM additions committed by this render synchronously before sibling layout effects (e.g. list motion) measure.
  useLayoutEffect(() => {
    syncRef.current?.();
  });
}
