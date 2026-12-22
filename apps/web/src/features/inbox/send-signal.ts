import { beam, distance, duration, easing, reducedMotion } from "@/lib/motion";
import { isNarrow } from "@/state/view-store";

/** How long a message waits for both its ends to be in sight before it arrives unseen. */
const PATIENCE = 8000;
/** How long a new row's words wait for the dot to set off before they come in without it. */
const TITLE_PATIENCE = 1000;

/** Whether `element` is what is drawn at its middle: laid out, in view and not under a sheet or a header. */
function inSight(element: Element) {
  const { left, top, width, height } = element.getBoundingClientRect();
  return width > 0 && element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

/**
 * Where a message to a task arrives: its row, or the In progress heading while that section is closed; on a phone, where
 * the open task covers the list, that task's title.
 */
export function signalPlace(list: HTMLElement | null, id: string, heading: boolean): HTMLElement | null {
  const place = list?.querySelector<HTMLElement>(heading ? "[data-inbox-doing-head]" : `[data-row="${id}"]`) ?? null;
  if (!isNarrow() || place && inSight(place)) return place;
  return document.querySelector<HTMLElement>(`[data-reader-title="${id}"]`) ?? place;
}

/** Where the conversation was spoken from: the line over its input while it is folded, else the input. */
const spokenFrom = () => document.querySelector("[data-coordinator-fold-area]:not([inert]) [data-coordinator-pill]")
  ?? document.querySelector("[data-coordinator-panel]:not([inert]) [data-one-input]")
  ?? document.querySelector("[data-one-input]");

/** The moves now under way that carry either end with them. */
const moving = (ends: readonly Element[]) => (document.getAnimations?.() ?? []).filter(animation => {
  const effect = animation.effect as KeyframeEffect | null, target = effect?.target;
  return !!target && animation.playState === "running" && Number(effect.getComputedTiming().endTime) !== Infinity
    && ends.some(end => target.contains(end))
    && effect.getKeyframes().some(frame => "transform" in frame || "translate" in frame || "scale" in frame);
});

/**
 * One message on its way to one task. Once both ends are in sight and at rest, a dot runs from the conversation up to the
 * task's place and `arrived` is called with it (with reduced motion, at once). A new row's words (`made`) stay unseen
 * until then, unless the dot is slow to set off. It watches the screen itself, at most once a frame; never in sight
 * within its patience, it arrives unseen (null). Nothing of it, a held title included, outlives `cancel`.
 */
export function sendSignal(place: () => HTMLElement | null, made: boolean, arrived: (at: HTMLElement | null) => void) {
  let words: Element | null = null, held: Animation | undefined, stop: (() => void) | undefined, over = false;
  let holding = made && !reducedMotion(), frame = 0;
  const watching = new AbortController(), { signal } = watching;
  // Every change on the screen asks for a look; one look a frame measures it.
  const look = () => { frame ||= requestAnimationFrame(() => { frame = 0; check(); }); };
  const changes = new MutationObserver(look);
  const unwatch = () => { watching.abort(); changes.disconnect(); cancelAnimationFrame(frame); clearTimeout(patience); clearTimeout(titleWait); };
  const cancel = () => { over = true; unwatch(); stop?.(); held?.cancel(); };
  const hold = (at: HTMLElement | null) => {
    const found = holding && at?.matches("[data-row]") ? at.querySelector("[data-row-label]") : null;
    if (found === words) return;
    held?.cancel();
    words = found;
    held = found?.animate?.([{ opacity: 0 }, { opacity: 0 }], { fill: "forwards" });
  };
  /** Lets the held words come in. */
  const reveal = () => {
    const shown = words;
    holding = false;
    hold(null);
    if (shown?.isConnected) shown.animate?.([{ opacity: 0, transform: `translateX(${-distance("shift")}px)` }, { opacity: 1, transform: "none" }],
      { duration: duration("slow"), easing: easing("out") });
  };
  const land = (at: HTMLElement | null) => {
    reveal();
    cancel();
    arrived(at);
  };
  const check = () => {
    if (over) return;
    const to = place(), from = spokenFrom();
    hold(to);
    if (stop || !to || !from || !inSight(to) || !from.getBoundingClientRect().width) return;
    const under = moving([from, to]);
    if (under.length) { void Promise.allSettled(under.map(animation => animation.finished)).then(look); return; }
    if (reducedMotion()) return land(to);
    const source = from.getBoundingClientRect(), target = to.getBoundingClientRect();
    if (target.bottom > source.top) return;
    unwatch();
    // Up the left edge of the In progress card; elsewhere, of the row, or just left of a title.
    const edge = to.closest("[data-inbox-doing-card]")?.getBoundingClientRect().left ?? (to.matches("[data-row]") ? target.left : target.left - 8);
    stop = beam(Math.max(edge, 5), target.top + target.height / 2, source.top + source.height / 2, () => land(place()));
  };
  const patience = setTimeout(() => land(null), PATIENCE);
  const titleWait = setTimeout(reveal, TITLE_PATIENCE);
  document.addEventListener("scroll", look, { capture: true, signal });
  document.addEventListener("transitionend", look, { capture: true, signal });
  document.addEventListener("animationend", look, { capture: true, signal });
  window.addEventListener("resize", look, { signal });
  changes.observe(document.body, { childList: true, subtree: true, attributes: true });
  hold(place());
  look();
  return { cancel };
}
