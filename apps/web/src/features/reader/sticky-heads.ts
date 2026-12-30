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

/** `layer`'s own move, and how it goes: shorter than a full step when it turns back midway. */
function moveOf(layer: HTMLElement, hidden: boolean) {
  const move = layer.getAnimations().find(each => each instanceof CSSTransition && each.transitionProperty === "transform");
  const timing = move?.effect?.getTiming();
  return { move, pace: { duration: typeof timing?.duration === "number" ? timing.duration : duration("base"), easing: timing?.easing ?? easing(hidden ? "in-out" : "out") } };
}

/**
 * Runs a header visibility mutation and carries the sticky headings of `area` along with `layer`, the header over them:
 * a stuck heading keeps to the header's lower edge on every frame, also when the header turns back midway.
 * A heading stuck before and after moves by a composited transform, with no layout on the way. One that only comes to
 * the edge, or leaves it, during the move stands where the scroll has it by then, which no transform set beforehand
 * can follow: its edge (`top`) moves instead, at the cost of a small layout per frame for that one heading.
 */
export function flipStickyHeads(area: HTMLElement, layer: HTMLElement, hidden: boolean, mutate: () => void): void {
  const candidates = [...area.querySelectorAll<HTMLElement>(STICKY_FLIP_TARGETS)]
    .filter(el => !el.closest("li.history-row:not([data-near]):not([data-open-work])"));
  const still = typeof area.animate !== "function" || (typeof matchMedia === "function" && reducedMotion());
  if (candidates.length === 0 || still) {
    mutate();
    return;
  }
  const shift = new DOMMatrix(getComputedStyle(layer).transform).m42;
  for (const el of candidates) {
    activeFlips.get(el)?.cancel();
    activeFlips.delete(el);
  }
  const place = () => candidates.map(el => ({ at: el.getBoundingClientRect(), edge: Number.parseFloat(getComputedStyle(el).top) }));
  const before = place();
  mutate();
  const after = place();
  const { move, pace } = moveOf(layer, hidden);
  if (pace.duration <= 0) return;
  const view = area.getBoundingClientRect();
  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i]!, was = before[i]!, now = after[i]!, travel = now.edge - was.edge;
    if (!(Math.abs(travel) >= 0.5)) continue;
    if (![was.at, now.at].some(box => box.bottom > view.top && box.top < view.bottom)) continue;
    // How far the header is from where it goes: all of the way, or what is left of it when it turns back.
    const lag = shift - (hidden ? travel : 0);
    const carried = Math.abs(now.at.top - was.at.top - travel) < 0.5;
    const anim = el.animate(
      carried ? [{ transform: `translateY(${lag}px)` }, { transform: "translateY(0)" }]
        : [{ top: `${now.edge + lag}px` }, { top: `${now.edge}px` }],
      // Backwards: a frame drawn before its clock has started shows its first place, not its last.
      { ...pace, fill: "backwards" },
    );
    activeFlips.set(el, anim);
    // The browser may start two moves asked for together a frame apart.
    move?.ready.then(() => { if (activeFlips.get(el) === anim) anim.startTime = move.startTime; }, () => {});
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
