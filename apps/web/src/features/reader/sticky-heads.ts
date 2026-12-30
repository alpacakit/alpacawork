import { createContext, useContext, useLayoutEffect, type RefObject } from "react";
import { duration, easing, reducedMotion } from "@/lib/motion";
import { observeSubtree } from "./observe-subtree";

const SENTINEL = "[data-sticky-sentinel]";
const STICKY_FLIP_TARGETS = '[data-day-head], [data-lane-head], [data-panel-sticky]';

type InsetState = {
  inset: number;
  apply?: (inset: number) => void;
};

/** The inset now, for a scroller drawn after the header over it was measured (a phone panel's content comes later). */
export const StickyInsetContext = createContext<RefObject<number> | null>(null);

const insetStates = new WeakMap<HTMLElement, InsetState>();
const activeFlips = new WeakMap<HTMLElement, Animation>();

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
 * Runs a header visibility mutation and applies a one-shot composited `transform` FLIP
 * to any sticky headings whose visual top moved across the toggle — avoiding `transition: top`
 * per-frame layouts while keeping stuck headings gliding with the phone reading header.
 */
export function flipStickyHeads(area: HTMLElement, hidden: boolean, mutate: () => void): void {
  const candidates = [...area.querySelectorAll<HTMLElement>(STICKY_FLIP_TARGETS)]
    .filter(el => !el.closest("li.history-row:not([data-near]):not([data-open-work])"));
  if (candidates.length === 0 || (typeof matchMedia === "function" && reducedMotion())) {
    mutate();
    return;
  }
  const before = candidates.map(el => el.getBoundingClientRect().top);
  for (const el of candidates) {
    activeFlips.get(el)?.cancel();
    activeFlips.delete(el);
  }
  mutate();
  const ms = duration("base");
  if (ms <= 0) return;
  const ease = easing(hidden ? "in-out" : "out");
  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i]!;
    if (typeof el.animate !== "function") continue;
    const after = el.getBoundingClientRect().top;
    const dy = before[i]! - after;
    if (Math.abs(dy) < 0.5) continue;
    const anim = el.animate(
      [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
      // Backwards: a frame drawn before its clock has started shows its first place, not its last.
      { duration: ms, easing: ease, fill: "backwards" },
    );
    activeFlips.set(el, anim);
    const clear = () => { if (activeFlips.get(el) === anim) activeFlips.delete(el); };
    anim.addEventListener?.("finish", clear, { once: true });
    anim.addEventListener?.("cancel", clear, { once: true });
  }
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
