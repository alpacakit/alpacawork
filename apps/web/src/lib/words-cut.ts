import { flushSync } from "react-dom";

/**
 * Whether words clamped to a number of lines (line-clamp) are cut, told once they are first laid out and again whenever
 * their box changes (the column's width, the words' wrapping). Nothing is read on scroll:
 * - the first answer of every box watched in the same frame is read in one pass before that frame is painted, also for
 *   a box whose row is not drawn yet (content-visibility), so what depends on it is settled before it is seen or reached
 *   by the keys;
 * - after that one observer watches every box, and its callback runs after layout, so its reads cost no layout.
 * All reads finish before any listener runs, and only when at least one box's answer changes do listeners commit in one
 * synchronous render (`flushSync`), so no frame is painted with the old answer and steady resizes do not touch React.
 */
type Watched = { tell: (cut: boolean) => void; cut: boolean | null };
const watched = new Map<Element, Watched>();
let observer: ResizeObserver | null = null;
const fresh = new Set<Element>();
let frame = 0;

/** A pixel of slack: a line box's height rounds differently from the content's. */
const isCut = (box: Element) => box.scrollHeight > box.clientHeight + 1;
function read(boxes: Iterable<Element>) {
  const changed: Watched[] = [];
  for (const box of boxes) {
    fresh.delete(box);
    const each = watched.get(box);
    if (!each || !box.isConnected) continue;
    const cut = isCut(box);
    if (cut !== each.cut) { each.cut = cut; changed.push(each); }
  }
  if (changed.length) flushSync(() => { for (const each of changed) each.tell(each.cut!); });
}

export function watchCut(box: HTMLElement, tell: (cut: boolean) => void): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  observer ??= new ResizeObserver(entries => read(entries.map(entry => entry.target)));
  watched.set(box, { tell, cut: null });
  fresh.add(box);
  frame ||= requestAnimationFrame(() => { frame = 0; const boxes = [...fresh]; fresh.clear(); read(boxes); });
  observer.observe(box);
  return () => { watched.delete(box); fresh.delete(box); observer!.unobserve(box); };
}
