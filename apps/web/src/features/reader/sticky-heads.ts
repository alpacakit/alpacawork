import { createContext, useContext, useLayoutEffect, type RefObject } from "react";
import { observeSubtree } from "./observe-subtree";

const SENTINEL = "[data-sticky-sentinel]";

type InsetState = {
  inset: number;
  apply?: (inset: number) => void;
};

/** The inset now, for a scroller drawn after the header over it was measured (a phone panel's content comes later). */
export const StickyInsetContext = createContext<RefObject<number> | null>(null);

const insetStates = new WeakMap<HTMLElement, InsetState>();

function getInsetState(area: HTMLElement): InsetState {
  let state = insetStates.get(area);
  if (!state) {
    state = { inset: 0 };
    insetStates.set(area, state);
  }
  return state;
}

/**
 * Updates the top sticky-edge inset (e.g. the phone reading header height while shown)
 * for `area`, rebuilding its IntersectionObserver only when the inset actually changes.
 */
export function setStickyHeadInset(area: HTMLElement, inset: number): void {
  const next = Math.max(0, inset);
  const state = getInsetState(area);
  if (Math.abs(state.inset - next) < 0.01) return;
  state.inset = next;
  state.apply?.(next);
}

/**
 * Tracks sticky day headings (`[data-day-head]`) inside one reading scrollport with
 * a single IntersectionObserver on their stationary 1px sentinels positioned right
 * above each heading (`top: -1px`), toggling `data-stuck` directly on each heading.
 *
 * The observer's top `rootMargin` tracks the active sticky edge inset (0px when the
 * phone header is hidden or on desktop; `-headerH` while the phone header is shown),
 * so stuck styling matches the exact sticky boundary in both directions without
 * per-frame `scroll-state` container re-evaluation.
 */
export function useStickyHeads(content: RefObject<HTMLElement | null>, active = true) {
  const over = useContext(StickyInsetContext);
  useLayoutEffect(() => {
    const area = content.current;
    if (!active || !area || typeof IntersectionObserver === "undefined") return;
    const watched = new Set<HTMLElement>();
    const headingOf = (sentinel: Element) => {
      const sibling = sentinel.nextElementSibling;
      return sibling instanceof HTMLElement && sibling.hasAttribute("data-day-head") ? sibling : null;
    };
    const apply = (entries: IntersectionObserverEntry[]) => {
      for (const entry of entries) {
        if (!(entry.target instanceof HTMLElement) || !watched.has(entry.target)) continue;
        const heading = headingOf(entry.target);
        if (!heading) continue;
        const stuck = !entry.isIntersecting
          && entry.rootBounds !== null
          && entry.boundingClientRect.bottom <= entry.rootBounds.top + 0.5;
        heading.toggleAttribute("data-stuck", stuck);
      }
    };
    const createObserver = (inset: number) => {
      const top = Number(inset.toFixed(2));
      return new IntersectionObserver(apply, {
        root: area,
        rootMargin: top > 0 ? `${-top}px 0px 0px 0px` : "0px",
        threshold: 0,
      });
    };
    const state = getInsetState(area);
    if (over) state.inset = over.current;
    let observer = createObserver(state.inset);
    state.apply = (inset: number) => {
      observer.disconnect();
      observer = createObserver(inset);
      for (const sentinel of watched) observer.observe(sentinel);
    };
    const sentinelsOf = (node: Element) => [
      ...(node.matches(SENTINEL) ? [node as HTMLElement] : []),
      ...node.querySelectorAll<HTMLElement>(SENTINEL),
    ];
    const watch = (node: Element) => {
      for (const sentinel of sentinelsOf(node)) {
        if (watched.has(sentinel)) continue;
        watched.add(sentinel);
        observer.observe(sentinel);
      }
    };
    const unwatch = (node: Element) => {
      for (const sentinel of sentinelsOf(node)) {
        if (!watched.has(sentinel)) continue;
        watched.delete(sentinel);
        observer.unobserve(sentinel);
        headingOf(sentinel)?.removeAttribute("data-stuck");
      }
    };
    for (const sentinel of area.querySelectorAll<HTMLElement>(SENTINEL)) watch(sentinel);
    const stopMutations = observeSubtree(area, records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element) watch(node);
        }
        for (const node of record.removedNodes) {
          if (node instanceof Element && !node.isConnected) unwatch(node);
        }
      }
    });
    return () => {
      if (state.apply) state.apply = undefined;
      stopMutations();
      observer.disconnect();
      for (const sentinel of watched) headingOf(sentinel)?.removeAttribute("data-stuck");
      watched.clear();
    };
  }, [content, active, over]);
}
