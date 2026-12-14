import { useEffect, useState, type RefObject } from "react";
import { create } from "zustand";
import { useSheetCover } from "@/state/sheets";

/** The two counts the list's headings say: the tasks being worked on, and the ones waiting for the person. */
export type ListCount = "working" | "waiting";
const COUNTS: readonly ListCount[] = ["working", "waiting"];

/** The headings as they stand in the page: the list hands them in, what stands over it asks whether they are read there. */
const useHeadings = create<Record<ListCount, HTMLElement | null>>(() => ({ working: null, waiting: null }));
const heading = (count: ListCount) => (element: HTMLElement | null) => {
  useHeadings.setState({ [count]: element });
  return () => useHeadings.setState(state => state[count] === element ? { [count]: null } : state);
};
/** The list's refs for the heading that says each count. */
export const COUNT_HEADING: Record<ListCount, (element: HTMLElement | null) => () => void> = { working: heading("working"), waiting: heading("waiting") };

/** At least this share of a heading's line shows for its count to be read there. */
const READ = 0.5;

/**
 * The counts that cannot be read in the list while `cover` stands over it: a heading scrolled out of the list's box,
 * lying under the cover (or under a phone's task sheet), or not drawn at all (another list or face is shown). Each count
 * has one place at a time: its heading while that is in sight, and otherwise what `cover` shows in its stead.
 */
export function useCountsOutOfSight(cover: RefObject<HTMLElement | null>, covering: boolean): Record<ListCount, boolean> {
  const headings = useHeadings();
  const sheet = useSheetCover(state => state.height);
  // Whether each heading is in sight. Before the first look under a new cover, a drawn heading is taken as in sight, so
  // its count never shows twice; one that is not drawn is never in sight.
  const [read, setRead] = useState<Record<ListCount, boolean>>({ working: true, waiting: true });
  useEffect(() => {
    const over = cover.current;
    const drawn = COUNTS.filter(count => headings[count]);
    const list = headings[drawn[0]!]?.closest<HTMLElement>("[data-inbox-list-scroll]");
    const looking = covering && !!over && !!list && typeof IntersectionObserver !== "undefined";
    setRead(was => {
      const next = { working: !!headings.working && (was.working || !looking), waiting: !!headings.waiting && (was.waiting || !looking) };
      return next.working === was.working && next.waiting === was.waiting ? was : next;
    });
    if (!looking) return;
    let watcher: IntersectionObserver | null = null, placed = "";
    // The list's box in sight: from under its bar down to the top edge of what stands over its foot. Read as the
    // cover's size settles (laid out, not as an entrance draws it), and watched from there without a scroll listener.
    const watch = () => {
      const box = list.getBoundingClientRect();
      const top = Math.round(box.top + (Number.parseFloat(getComputedStyle(list).scrollPaddingTop) || 0));
      const bottom = Math.round(Math.min(box.bottom, over.offsetTop, innerHeight - sheet));
      const now = `${top}|${bottom}|${innerHeight}`;
      if (now === placed) return;
      placed = now;
      watcher?.disconnect();
      watcher = new IntersectionObserver(entries => setRead(was => {
        const next = { ...was };
        for (const entry of entries) for (const count of COUNTS) if (headings[count] === entry.target) next[count] = entry.intersectionRatio >= READ;
        return next.working === was.working && next.waiting === was.waiting ? was : next;
      }), { rootMargin: `${-top}px 0px ${-Math.max(0, innerHeight - bottom)}px 0px`, threshold: READ });
      for (const count of drawn) watcher.observe(headings[count]!);
    };
    const sized = new ResizeObserver(watch);
    sized.observe(over); sized.observe(list);
    watch();
    return () => { sized.disconnect(); watcher?.disconnect(); };
  }, [cover, covering, headings, sheet]);
  return { working: covering && !read.working, waiting: covering && !read.waiting };
}
