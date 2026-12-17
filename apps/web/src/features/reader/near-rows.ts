import { useLayoutEffect, useRef, type RefObject } from "react";
import { preserveClampedScroll } from "./reading-position";

/** The rows reader.css skips off the screen and draws near it: a History record and a turn's own work row inside one. */
const ROW = "li.history-row, .turn-row";
/** How far above and below the reading column a row counts as near, in screens: the observer's margin and the
 * first-paint band both come from it, so the two cannot disagree. */
const NEAR_SCREENS = 1;
const NEAR = `${NEAR_SCREENS * 100}% 0px`;
/** motion.ts sets this on an item it draws anew in sight. */
const PLACING = "data-placing-row";

/**
 * Marks the History rows, and the work rows inside them, standing in the reading column or within a screen of it
 * (`data-near`), which reader.css draws: a row the browser skips off the screen takes no pointer, so a link or button in
 * it could not be pressed, and one it has not drawn yet stands at a stand-in height until seen. Rows further off keep
 * the browser's own skip.
 *
 * `list` is the list that holds the rows (ReportFeed's feed). Rows drawn initially or added later are checked against
 * the reading column's near band before the first paint (one batched read before writes) so visible rows — open
 * questions, reports, requests, and work rows — lay out at their real height on frame 1 instead of jumping from their
 * stand-in height a frame later, while rows far below stay skipped. The observer reconciles every watched row as layout
 * and scroll change, and a row taken off the page is let go; moving a row within the list keeps it watched.
 *
 * A row the list motion draws anew in sight (it holds `data-placing-row` for two frames, see motion.ts) is marked near at
 * once, with the work rows inside it: the motion shows the row by taking the browser's skip off it, and a row it skips
 * again before the observer has marked it near can stay blank and take no clicks. Any entries the observer has queued are
 * applied before the mark is set, so a stale one cannot undo it, and later entries see the placed row. A row added under a
 * row being placed is marked the same way, an entry for a row no longer watched is ignored, and the observer still clears
 * the mark when the row is far off.
 */
export function useNearRows(list: RefObject<HTMLElement | null>) {
  const syncRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const feed = list.current;
    if (!feed || typeof IntersectionObserver === "undefined") return;
    const root = feed.closest<HTMLElement>("[data-reader-content]");
    const watched = new Set<HTMLElement>();
    const apply = (entries: IntersectionObserverEntry[]) => {
      for (const { target, isIntersecting } of entries)
        if (target instanceof HTMLElement && watched.has(target))
          target.toggleAttribute("data-near", isIntersecting);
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
    // Rows drawn now in sight: apply what the observer already queued, then mark them and watch them afresh, so the
    // observer's next word says where each now stands (a work row far down a tall row is let go).
    const drawnNow = (rows: Set<HTMLElement>) => {
      apply(sight.takeRecords());
      for (const row of rows) {
        if (!row.isConnected) continue;
        watched.add(row);
        sight.unobserve(row);
        sight.observe(row);
        row.setAttribute("data-near", "");
      }
    };
    const process = (records: MutationRecord[]) => {
      // A row both added and placed in one batch is drawn once.
      const placed = new Set<HTMLElement>();
      const added: HTMLElement[] = [];
      for (const record of records) {
        // A row being placed is drawn now; if the browser skips it again before the observer sees it, it can stay blank.
        if (record.type === "attributes") {
          const node = record.target;
          if (node instanceof Element && node.hasAttribute(PLACING)) for (const row of rowsOf(node)) placed.add(row);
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
          }
        }
      }
      if (placed.size) drawnNow(placed);
      if (added.length) markVisibleNear(placed.size ? added.filter(row => !placed.has(row)) : added);
    };
    const arrivals = new MutationObserver(process);
    arrivals.observe(feed, { childList: true, subtree: true, attributes: true, attributeFilter: [PLACING] });
    const initial: HTMLElement[] = [];
    for (const row of feed.querySelectorAll<HTMLElement>(ROW)) collectWatch(row, initial);
    markVisibleNear(initial);
    syncRef.current = () => {
      const pending = arrivals.takeRecords();
      if (pending.length) process(pending);
    };
    return () => {
      // Leave `data-near` in place on teardown: on a real unmount the rows leave the DOM anyway, and on
      // `<Activity mode="hidden">` preserving the marks keeps rendered heights intact for the first visible
      // frame on return; `sight.observe(row)` reconciles every row's `data-near` immediately on reconnect.
      syncRef.current = null;
      arrivals.disconnect();
      sight.disconnect();
    };
  }, [list]);
  // Flush DOM additions committed by this render synchronously before sibling layout effects (e.g. list motion) measure.
  useLayoutEffect(() => {
    syncRef.current?.();
  });
}
