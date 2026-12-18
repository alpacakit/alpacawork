import { useEffect, useState } from "react";
import { sizeObserver, useSurfaceDocument } from "./surface";

/**
 * Which ends of a scrolling axis have more content beyond them: "start", "end", "start end", or undefined when
 * nothing lies past either edge (within 1px of subpixel rounding).
 */
export function scrollMoreEdges(scrollPos: number, clientSize: number, scrollSize: number): string | undefined {
  const beyond = scrollSize - clientSize - scrollPos;
  return [scrollPos > 1 && "start", beyond > 1 && "end"].filter(Boolean).join(" ") || undefined;
}

function readScrollMore(box: HTMLElement, axis: "x" | "y"): string | undefined {
  return axis === "y"
    ? scrollMoreEdges(box.scrollTop, box.clientHeight, box.scrollHeight)
    : scrollMoreEdges(box.scrollLeft, box.clientWidth, box.scrollWidth);
}

function observeScrollContent(box: HTMLElement, onMeasure: () => void): () => void {
  const sizes = sizeObserver(box, onMeasure);
  const observed = new Set<Element>();
  const syncChildren = () => {
    const current = new Set(Array.from(box.children));
    for (const child of observed) {
      if (!current.has(child)) {
        sizes.unobserve?.(child);
        observed.delete(child);
      }
    }
    for (const child of current) {
      if (!observed.has(child)) {
        sizes.observe(child);
        observed.add(child);
      }
    }
  };
  sizes.observe(box);
  syncChildren();
  const win = box.ownerDocument.defaultView;
  const Mutation = win?.MutationObserver ?? (typeof MutationObserver !== "undefined" ? MutationObserver : undefined);
  const children = Mutation ? new Mutation(() => { syncChildren(); onMeasure(); }) : undefined;
  children?.observe(box, { childList: true });
  box.addEventListener("scroll", onMeasure, { passive: true });
  onMeasure();
  return () => {
    children?.disconnect();
    sizes.disconnect();
    box.removeEventListener("scroll", onMeasure);
  };
}

/**
 * Reflects which ends of `box` have more content beyond them directly onto `target`'s `data-more` attribute, avoiding
 * React state updates while scrolling large lists.
 */
export function watchScrollMore(box: HTMLElement, target: HTMLElement = box, axis: "x" | "y" = "x"): () => void {
  let prev: string | undefined = target.getAttribute("data-more") ?? undefined;
  const measure = () => {
    const next = readScrollMore(box, axis);
    if (next === prev) return;
    prev = next;
    if (next) target.setAttribute("data-more", next);
    else target.removeAttribute("data-more");
  };
  return observeScrollContent(box, measure);
}

/**
 * Which ends of a scrolling box have more beyond them: "start", "end", both, or none (undefined), for its
 * `data-more` (`scroll-more-x` or `scroll-more-y` fades those edges). Read again as it scrolls and as it or its
 * children change size, and when the same box moves to another surface document.
 */
export function useScrollMore(box: HTMLElement | null, axis: "x" | "y" = "x") {
  const at = useSurfaceDocument();
  const [more, setMore] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!box) return;
    return observeScrollContent(box, () => setMore(readScrollMore(box, axis)));
  }, [box, axis, at]);
  return more;
}

/**
 * Scrolls a row that scrolls sideways just enough to show `item`, kept `clear` pixels off a faded edge; an item already
 * in view leaves the row where it is, so a press never moves what was pressed.
 */
export function bringIntoRow(row: HTMLElement, item: Element, clear = 0) {
  const bounds = row.getBoundingClientRect(), place = item.getBoundingClientRect();
  if (place.left < bounds.left + clear) row.scrollLeft -= bounds.left + clear - place.left;
  else if (place.right > bounds.right - clear) row.scrollLeft += place.right - bounds.right + clear;
}
