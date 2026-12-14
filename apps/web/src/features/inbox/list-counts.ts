import { useEffect, type RefObject } from "react";
import { create } from "zustand";
import { useSheetCover } from "@/state/sheets";

/** The two counts the list's headings say: the tasks being worked on, and the ones waiting for the person. */
export type ListCount = "working" | "waiting";
const COUNTS: readonly ListCount[] = ["working", "waiting"];

/**
 * Where a count is read. Each has one place at a time: its heading while that can be read in the list, the controls of
 * what stands over the list (the open conversation) while that is there, and otherwise the list's entry in the header.
 */
export type CountPlace = "heading" | "cover" | "elsewhere";

type Sight = {
  /** The headings as they stand in the page: the list hands them in. */
  headings: Record<ListCount, HTMLElement | null>;
  /** What stands over the list and shows the counts it hides, while it does. */
  cover: HTMLElement | null;
  /** Whether each heading's line can be read in the list. A heading just drawn is taken as read until it is looked at,
   *  so its count never shows twice; one that is not drawn is never read. */
  read: Record<ListCount, boolean>;
};
const useSight = create<Sight>(() => ({ headings: { working: null, waiting: null }, cover: null, read: { working: false, waiting: false } }));
const heading = (count: ListCount) => (element: HTMLElement | null) => {
  useSight.setState(state => ({ headings: { ...state.headings, [count]: element }, read: { ...state.read, [count]: !!element } }));
  return () => useSight.setState(state => state.headings[count] === element
    ? { headings: { ...state.headings, [count]: null }, read: { ...state.read, [count]: false } } : state);
};
/** The list's refs for the heading that says each count. */
export const COUNT_HEADING: Record<ListCount, (element: HTMLElement | null) => () => void> = { working: heading("working"), waiting: heading("waiting") };

/** At least this share of a heading's line shows for its count to be read there. */
const READ = 0.5;

/**
 * Where a cover's top edge is laid out in the window, whatever move it is drawn with (its entrance): from what holds it
 * (the conversation in its column), or from the window itself for one fixed there (a phone's sheet).
 */
function laidOutTop(cover: HTMLElement) {
  const holder = cover.offsetParent;
  return holder ? holder.getBoundingClientRect().top + holder.clientTop + cover.offsetTop : cover.offsetTop;
}

/**
 * The list's watch over its own count headings, kept by the list that draws them: a heading is read while its line
 * shows in the list's box, not scrolled out of it and not under what stands over the list's foot (the cover, a phone's
 * task sheet). Watched without a scroll listener.
 */
export function useCountHeadingsWatch() {
  const headings = useSight(state => state.headings);
  const cover = useSight(state => state.cover);
  const sheet = useSheetCover(state => state.height);
  useEffect(() => {
    const drawn = COUNTS.filter(count => headings[count]);
    const list = headings[drawn[0]!]?.closest<HTMLElement>("[data-inbox-list-scroll]");
    if (!list || typeof IntersectionObserver === "undefined") return;
    let watcher: IntersectionObserver | null = null, placed = "";
    // The list's box in sight: from under its bar down to the top edge of what stands over its foot. Read as the
    // cover's size settles (laid out, not as an entrance draws it).
    const watch = () => {
      const box = list.getBoundingClientRect();
      const top = Math.round(box.top + (Number.parseFloat(getComputedStyle(list).scrollPaddingTop) || 0));
      const bottom = Math.round(Math.min(box.bottom, cover ? laidOutTop(cover) : Infinity, innerHeight - sheet));
      const now = `${top}|${bottom}|${innerHeight}`;
      if (now === placed) return;
      placed = now;
      watcher?.disconnect();
      watcher = new IntersectionObserver(entries => useSight.setState(state => {
        const read = { ...state.read };
        for (const entry of entries) for (const count of COUNTS) if (state.headings[count] === entry.target) read[count] = entry.intersectionRatio >= READ;
        return read.working === state.read.working && read.waiting === state.read.waiting ? state : { read };
      }), { rootMargin: `${-top}px 0px ${-Math.max(0, innerHeight - bottom)}px 0px`, threshold: READ });
      for (const count of drawn) watcher.observe(headings[count]!);
    };
    const sized = new ResizeObserver(watch);
    sized.observe(list);
    if (cover) sized.observe(cover);
    watch();
    return () => { sized.disconnect(); watcher?.disconnect(); };
  }, [headings, cover, sheet]);
}

/** What stands over the list says so while it does: the counts whose headings it hides are read among its controls. */
export function useCountsCover(cover: RefObject<HTMLElement | null>, covering: boolean) {
  useEffect(() => {
    const element = covering ? cover.current : null;
    if (!element) return;
    useSight.setState({ cover: element });
    return () => useSight.setState(state => state.cover === element ? { cover: null } : state);
  }, [cover, covering]);
}

/** Where `count` is read now. */
export function useCountPlace(count: ListCount): CountPlace {
  return useSight(state => state.read[count] ? "heading" : state.cover ? "cover" : "elsewhere");
}
