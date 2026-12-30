import { createContext, useContext, useLayoutEffect, type RefObject } from "react";
import { duration, easing, reducedMotion, syncStartTimes } from "@/lib/motion";
import { observeSubtree } from "./observe-subtree";

const SENTINEL = "[data-sticky-sentinel]";
const STICKY_HEADS = '[data-day-head], [data-lane-head], [data-panel-sticky]';

type InsetState = {
  inset: number;
  apply?: (inset: number) => void;
};

/** The inset now, for a scroller drawn after the header over it was measured (a phone panel's content comes later). */
export const StickyInsetContext = createContext<RefObject<number> | null>(null);

const insetStates = new WeakMap<HTMLElement, InsetState>();
const carrying = new WeakMap<HTMLElement, Animation>();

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
 *
 * The scroll goes on during the move. A heading that can come to the edge, leave it or be pushed out by the next one
 * meanwhile moves by the edge it sticks to (`top`): only the browser's own sticking places it right on each of those
 * frames, and a transform set beforehand drew it up to 60px off. That is a layout per frame of the move, measured at
 * about 1 ms on a CPU slowed four times, and it waits while the page is busy. So a heading with half a screen of its section
 * on both sides, which stays stuck at any scroll up to about 2400 px/s, moves by a transform, which goes on by itself.
 */
export function carryStickyHeads(area: HTMLElement, layer: HTMLElement, hidden: boolean, mutate: () => void): void {
  const candidates = [...area.querySelectorAll<HTMLElement>(STICKY_HEADS)]
    .filter(el => !el.closest("li.history-row:not([data-near]):not([data-open-work])"));
  const still = typeof area.animate !== "function" || (typeof matchMedia === "function" && reducedMotion());
  if (candidates.length === 0 || still) {
    mutate();
    return;
  }
  const shift = new DOMMatrix(getComputedStyle(layer).transform).m42;
  for (const el of candidates) {
    carrying.get(el)?.cancel();
    carrying.delete(el);
  }
  const edges = () => candidates.map(el => Number.parseFloat(getComputedStyle(el).top));
  const before = edges();
  mutate();
  const after = edges();
  const { move, pace } = moveOf(layer, hidden);
  if (pace.duration <= 0) return;
  // Every place is read before the first move starts: a read after one lays the page out again, once per heading.
  const view = area.getBoundingClientRect();
  const boxes = candidates.map(el => ({ box: el.getBoundingClientRect(), section: el.parentElement!.getBoundingClientRect() }));
  for (const [at, el] of candidates.entries()) {
    const edge = after[at]!, travel = edge - before[at]!;
    if (!(Math.abs(travel) >= 0.5)) continue;
    const { box, section } = boxes[at]!;
    // One out of sight can be scrolled in before the move ends.
    if (box.bottom <= view.top - view.height || box.top >= view.bottom + view.height) continue;
    const staysStuck = Math.min(box.top - section.top, section.bottom - box.bottom) > view.height / 2;
    // How far the header is from where it goes: all of the way, or what is left of it when it turns back.
    const lag = shift - (hidden ? travel : 0);
    // Backwards: a frame drawn before its clock has started shows its first place, not its last.
    const anim = el.animate(staysStuck ? [{ transform: `translateY(${lag}px)` }, { transform: "translateY(0)" }] : [{ top: `${edge + lag}px` }, { top: `${edge}px` }],
      { ...pace, fill: "backwards" });
    carrying.set(el, anim);
    // The browser may start two moves asked for together a frame apart.
    move?.ready.then(() => { if (carrying.get(el) === anim) syncStartTimes([anim], move.startTime); }, () => {});
    const clear = () => { if (carrying.get(el) === anim) carrying.delete(el); };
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
