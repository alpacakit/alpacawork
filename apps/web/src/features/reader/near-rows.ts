import { useLayoutEffect, type RefObject } from "react";

/** The rows reader.css skips off the screen and draws near it: a History record and a turn's own work row inside one. */
const ROW = "li.history-row, .turn-row";
/** How far above and below the reading column a row counts as near: a screen each way. */
const NEAR = "100% 0px";

/**
 * Marks the History rows, and the work rows inside them, standing in the reading column or within a screen of it
 * (`data-near`), which reader.css draws: a row the browser skips off the screen takes no pointer, so a link or button in
 * it could not be pressed, and one it has not drawn yet stands at a stand-in height until seen. Rows further off keep
 * the browser's own skip.
 *
 * `list` is the list that holds the rows (ReportFeed's feed). Rows drawn later are watched as they arrive, and a row taken
 * off the page is let go; moving a row within the list keeps it watched, and the observer says where it now stands.
 */
export function useNearRows(list: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const feed = list.current;
    if (!feed || typeof IntersectionObserver === "undefined") return;
    const watched = new Set<HTMLElement>();
    const sight = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries)
        if (target instanceof HTMLElement) target.toggleAttribute("data-near", isIntersecting);
    }, { root: feed.closest("[data-reader-content]"), rootMargin: NEAR });
    const rowsOf = (node: Element) => [
      ...(node.matches(ROW) ? [node as HTMLElement] : []),
      ...node.querySelectorAll<HTMLElement>(ROW),
    ];
    const watch = (node: Element) => {
      for (const row of rowsOf(node)) if (!watched.has(row)) { watched.add(row); sight.observe(row); }
    };
    for (const row of feed.querySelectorAll<HTMLElement>(ROW)) watch(row);
    const arrivals = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) if (node instanceof Element) watch(node);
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
    });
    arrivals.observe(feed, { childList: true, subtree: true });
    return () => {
      arrivals.disconnect();
      sight.disconnect();
      for (const row of watched) row.removeAttribute("data-near");
    };
  }, [list]);
}
