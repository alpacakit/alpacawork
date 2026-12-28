import { keptScroll, subscribeScroll, type ScrollSource } from "./scroll-hub";

/** The direction of reading, shared by the list bar and the reader header. */
type ReadingWay = "down" | "up" | "top";
/** A finger's tremble does not change the reading direction. */
export const READING_THRESHOLD = 16;

/** The vertical layout offset, ignoring scroll and entrance transforms. */
export function layoutTop(element: HTMLElement): number {
  let top = element.offsetTop;
  // offsetTop is measured from the offset parent's padding edge. Include its border even when a fold temporarily
  // makes a bordered surface the offset parent.
  for (let parent = element.offsetParent as HTMLElement | null; parent; parent = parent.offsetParent as HTMLElement | null) {
    top += parent.clientTop + parent.offsetTop;
  }
  return top;
}

/** Where a scroller's text starts to show: under the header laid over it, whose room is its scroll-padding. */
export function viewTop(area: Element): number {
  return area.getBoundingClientRect().top + (Number.parseFloat(getComputedStyle(area).scrollPaddingTop) || 0);
}

/** `size`: the scroller's own observed dimensions; `room`: space reserved by a separate overlaid layer. */
type ReadingLayout = { size: readonly number[]; room?: readonly number[] };

/**
 * One direction tracker: bounces do not count, changes to layout establish a baseline, and only accepted steps add
 * to the run. The caller names the dimensions that can move its reading position: an overlaid header measures its
 * reserved room, so incoming report text can grow while read.
 * A document delegates to matching scrollers; an element starts with its current position already known.
 * All scrollport geometry reads run in `scroll-hub`'s read phase, while visibility mutations (`turn`) run in its
 * write phase so sibling scroll listeners never interleave DOM writes with layout reads.
 */
export function followReading({ source, accepts, topRoom, bottomRoom, turn, layoutSize }: {
  source: ScrollSource;
  accepts: (list: HTMLElement) => boolean;
  topRoom: () => number;
  bottomRoom?: () => number;
  turn: (way: ReadingWay) => void;
  layoutSize: (list: HTMLElement, height: number) => ReadingLayout;
}) {
  const initial = source instanceof HTMLElement ? source : undefined;
  // Where each scroller was at the last sample, with what had been scrolled by then to keep what is read (`keptScroll`):
  // that part of a step is no reading.
  const last = new WeakMap<Element, { top: number; kept: number; layout: ReadingLayout }>();
  const note = (list: HTMLElement, top: number, layout: ReadingLayout) => last.set(list, { top, kept: keptScroll(list), layout });
  let run = 0;
  let pendingTurn: ReadingWay | null = null;
  const reset = (list?: HTMLElement) => {
    run = 0;
    pendingTurn = null;
    if (list) note(list, list.scrollTop, layoutSize(list, list.clientHeight));
  };
  const different = (before: readonly number[] = [], after: readonly number[] = []) => before.length !== after.length || before.some((size, at) => size !== after[at]);
  const changed = (before: ReadingLayout, after: ReadingLayout) => different(before.size, after.size) || different(before.room, after.room);
  const inRevealZone = (top: number, max: number) => {
    // Leave enough room for a full directional run and a sample inside each edge.
    const readingRoom = READING_THRESHOLD + 2;
    if (max < readingRoom) return true;
    const start = topRoom(), end = bottomRoom?.();
    const total = start + (end ?? 0);
    const scale = total > max - readingRoom ? (max - readingRoom) / total : 1;
    return top <= start * scale || (end !== undefined && max - top <= end * scale);
  };
  // A resize can move the baseline without a scroll event. Refresh it now, so the next real step is still counted.
  const resized = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const list = target as HTMLElement;
      if (!list.isConnected) { resized.unobserve(list); last.delete(list); continue; }
      const previous = last.get(list), top = list.scrollTop, height = list.clientHeight;
      const layout = layoutSize(list, height);
      // A layer changing its reserved room can emit this observer without resizing the scrollport. Keep that old
      // room until its anchoring scroll rebases; otherwise that first layout movement would be counted as reading.
      // At the very top nothing anchors, so no such scroll comes and the new room is the baseline at once.
      if (!previous) note(list, top, layout);
      else if (different(previous.layout.size, layout.size) || top === 0) { run = 0; note(list, top, layout); }
      if (inRevealZone(top, list.scrollHeight - height)) { run = 0; turn("top"); }
    }
  });
  const sample = (list: HTMLElement, top: number) => {
    if (!accepts(list)) return;
    // One scrollport sample in the read phase feeds bounds, layout and visibility; no writes occur here.
    const height = list.clientHeight, max = Math.max(0, list.scrollHeight - height);
    if (top < 0 || top > max) return;
    const previous = last.get(list), layout = layoutSize(list, height);
    if (!previous) resized.observe(list);
    note(list, top, layout);
    if (inRevealZone(top, max)) { run = 0; pendingTurn = "top"; return; }
    if (!previous || changed(previous.layout, layout)) { run = 0; return; }
    const step = top - previous.top - (keptScroll(list) - previous.kept);
    if (step === 0) return;
    run = Math.sign(step) === Math.sign(run) ? run + step : step;
    if (run > READING_THRESHOLD) pendingTurn = "down";
    else if (run < -READING_THRESHOLD) pendingTurn = "up";
  };
  const commit = () => {
    if (!pendingTurn) return;
    const way = pendingTurn;
    pendingTurn = null;
    turn(way);
  };
  // The observer's first answer comes after the browser has laid the column out; reading scrollTop and computed
  // padding here (inside the reader's layout effect) would lay the whole freshly committed column out at once.
  if (initial) { resized.observe(initial); }
  const stopRead = subscribeScroll(source, sample, "read");
  const stopWrite = subscribeScroll(source, commit, "write");
  return { reset, stop: () => { resized.disconnect(); stopRead(); stopWrite(); } };
}
