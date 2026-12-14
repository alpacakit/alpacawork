import { useLayoutEffect, type RefObject } from "react";

/** The rows reader.css skips off the screen and draws near it: a History record and a turn's own work row inside one. */
const ROW = "li.history-row, .turn-row";
/** How far above and below the reading column a row counts as near: a screen each way. */
const NEAR = "100% 0px";
/** motion.ts sets this on an item it draws anew in sight. */
const PLACING = "data-placing-row";

/**
 * Marks the History rows, and the work rows inside them, standing in the reading column or within a screen of it
 * (`data-near`), which reader.css draws: a row the browser skips off the screen takes no pointer, so a link or button in
 * it could not be pressed, and one it has not drawn yet stands at a stand-in height until seen. Rows further off keep
 * the browser's own skip.
 *
 * `list` is the list that holds the rows (ReportFeed's feed). Rows drawn later are watched as they arrive, and a row taken
 * off the page is let go; moving a row within the list keeps it watched, and the observer says where it now stands.
 *
 * A row the list motion draws anew in sight (it holds `data-placing-row` for two frames, see motion.ts) is marked near at
 * once, with the work rows inside it: the motion shows the row by taking the browser's skip off it, and a row it skips
 * again before the observer has marked it near can stay blank and take no clicks. Any entries the observer has queued are
 * applied before the mark is set, so a stale one cannot undo it, and later entries see the placed row. A row added under a
 * row being placed is marked the same way, an entry for a row no longer watched is ignored, and the observer still clears
 * the mark when the row is far off. Rows already on the page, and rows that arrive without being placed, wait for the
 * observer, so a long History opens as light as before.
 */
export function useNearRows(list: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const feed = list.current;
    if (!feed || typeof IntersectionObserver === "undefined") return;
    const watched = new Set<HTMLElement>();
    const apply = (entries: IntersectionObserverEntry[]) => {
      for (const { target, isIntersecting } of entries)
        if (target instanceof HTMLElement && watched.has(target))
          target.toggleAttribute("data-near", isIntersecting);
    };
    const sight = new IntersectionObserver(apply, { root: feed.closest("[data-reader-content]"), rootMargin: NEAR });
    const rowsOf = (node: Element) => [
      ...(node.matches(ROW) ? [node as HTMLElement] : []),
      ...node.querySelectorAll<HTMLElement>(ROW),
    ];
    const watch = (node: Element) => {
      for (const row of rowsOf(node)) if (!watched.has(row)) { watched.add(row); sight.observe(row); }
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
    for (const row of feed.querySelectorAll<HTMLElement>(ROW)) watch(row);
    const arrivals = new MutationObserver(records => {
      // A row both added and placed in one batch is drawn once.
      const placed = new Set<HTMLElement>();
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
          else watch(node);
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
    });
    arrivals.observe(feed, { childList: true, subtree: true, attributes: true, attributeFilter: [PLACING] });
    return () => {
      // Leave `data-near` in place on teardown: on a real unmount the rows leave the DOM anyway, and on
      // `<Activity mode="hidden">` preserving the marks keeps rendered heights intact for the first visible
      // frame on return; `sight.observe(row)` reconciles every row's `data-near` immediately on reconnect.
      arrivals.disconnect();
      sight.disconnect();
    };
  }, [list]);
}
