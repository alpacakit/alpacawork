import { useLayoutEffect, type RefObject } from "react";
import { duration, easing, reducedMotion } from "@/lib/motion";
import { observeSubtree } from "./observe-subtree";

const SENTINEL = "[data-sticky-sentinel]";
const HEAD_BAND_SLACK = 2;
const LANE_BAND_SLACK = 48;

type AreaState = {
  inset: number;
  apply?: (inset: number) => void;
  flips: Map<HTMLElement, Animation>;
};

const areaStates = new WeakMap<HTMLElement, AreaState>();

function getAreaState(area: HTMLElement): AreaState {
  let state = areaStates.get(area);
  if (!state) {
    state = { inset: 0, flips: new Map() };
    areaStates.set(area, state);
  }
  return state;
}

/**
 * Updates the top sticky-edge inset (e.g. the phone reading header height while shown)
 * for `area`, rebuilding its IntersectionObserver only when the inset actually changes.
 */
export function setStickyHeadInset(area: HTMLElement, inset: number): void {
  const next = Math.max(0, inset);
  const state = getAreaState(area);
  if (Math.abs(state.inset - next) < 0.01) return;
  state.inset = next;
  state.apply?.(next);
}

function nextDayHead(area: HTMLElement, after: HTMLElement | null): HTMLElement | null {
  if (!after) return area.querySelector<HTMLElement>("[data-day-head]");
  let day = after.closest("[data-day]")?.nextElementSibling ?? null;
  while (day) {
    const head = day.querySelector<HTMLElement>(":scope > [data-day-head]");
    if (head) return head;
    day = day.nextElementSibling;
  }
  return null;
}

/**
 * Runs a header visibility mutation and applies a one-shot composited `transform` FLIP
 * only to sticky headings currently stuck (or sitting inside the header band), avoiding
 * both `transition: top` per-frame layouts and measuring every non-stuck heading in `area`.
 */
export function flipStickyHeads(area: HTMLElement, hidden: boolean, headerHeight: number, mutate: () => void): void {
  if (typeof matchMedia === "function" && reducedMotion()) {
    mutate();
    return;
  }
  const { flips } = getAreaState(area);
  const band = Math.max(0, headerHeight);
  const moving = new Map<HTMLElement, number>();
  let areaTop: number | null = null;
  const topOfArea = () => (areaTop ??= area.getBoundingClientRect().top);

  const inspect = (el: HTMLElement, slack = HEAD_BAND_SLACK): number => {
    const existing = moving.get(el);
    if (existing !== undefined) return existing;
    const top = el.getBoundingClientRect().top;
    const origin = topOfArea();
    if (flips.has(el) || (top >= origin - HEAD_BAND_SLACK && top <= origin + band + slack)) {
      moving.set(el, top);
    }
    return top;
  };

  // Carry over any running FLIP animations so rapid toggles hand off cleanly.
  for (const [el, anim] of flips) {
    if (el.isConnected) inspect(el);
    else {
      anim.cancel();
      flips.delete(el);
    }
  }

  // Day headings: skip earlier scrolled-past days by starting at the active stuck heading
  // (plus the preceding stuck one when hiding, if its day ends inside the header band), then
  // advance forward only while headings sit at or above the header band — catching a fast
  // scroll that reached the sticky edge before IntersectionObserver delivered `data-stuck`.
  const stuckDays = area.querySelectorAll<HTMLElement>("[data-day-head][data-stuck]");
  const lastStuck = stuckDays.length > 0 ? stuckDays[stuckDays.length - 1]! : null;
  if (hidden && stuckDays.length >= 2) inspect(stuckDays[stuckDays.length - 2]!);
  if (lastStuck) inspect(lastStuck);
  let cursor = nextDayHead(area, lastStuck);
  while (cursor) {
    const top = inspect(cursor);
    if (top > topOfArea() + band + HEAD_BAND_SLACK) break;
    cursor = nextDayHead(area, cursor);
  }

  for (const lane of area.querySelectorAll<HTMLElement>("[data-lane-head]")) {
    inspect(lane, LANE_BAND_SLACK);
  }
  const nav = area.querySelector<HTMLElement>('[data-phone-reading="inline"] [data-phone-nav]');
  if (nav) inspect(nav);
  const titleHead = area.querySelector<HTMLElement>(":scope > [data-head-title]");
  if (titleHead?.querySelector('[data-phone-reading="page"]')) inspect(titleHead);

  for (const el of moving.keys()) {
    flips.get(el)?.cancel();
    flips.delete(el);
  }
  mutate();
  if (moving.size === 0) return;
  const ms = duration("base");
  if (ms <= 0) return;
  const deltas: { el: HTMLElement; dy: number }[] = [];
  for (const [el, before] of moving) {
    if (typeof el.animate !== "function") continue;
    deltas.push({ el, dy: before - el.getBoundingClientRect().top });
  }
  const ease = easing(hidden ? "in-out" : "out");
  for (const { el, dy } of deltas) {
    if (Math.abs(dy) < 0.5) continue;
    const anim = el.animate(
      [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
      { duration: ms, easing: ease },
    );
    flips.set(el, anim);
    const clear = () => { if (flips.get(el) === anim) flips.delete(el); };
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
    const state = getAreaState(area);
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
  }, [content, active]);
}
