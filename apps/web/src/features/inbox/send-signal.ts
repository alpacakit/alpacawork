import { beam, distance, duration, easing, reducedMotion } from "@/lib/motion";
import { isNarrow } from "@/state/view-store";

/** How long a signal waits for both its ends to be in sight before it arrives unseen. */
const PATIENCE = 8000;
/** How long a new row's words wait for the dot to set off before they come in without it. */
const TITLE_PATIENCE = 1000;

/** Whether what is drawn at the middle of `element` is part of `within`: laid out, in view and not under a sheet or a header. */
export function inSight(element: Element, within = element) {
  const { left, top, width, height } = element.getBoundingClientRect();
  return width > 0 && within.contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

/** Where the home list has a task: in the In progress card, open or folded; waiting for the person; or elsewhere. */
export type Listing = "doing" | "folded" | "waiting" | "other";

/**
 * Where a signal about a task arrives: its row, or what stands for the row while it is not drawn (the folded In progress
 * heading, the button over the folded rest, the tab of the waiting list); on a phone, where the open task covers the list, that task's title.
 */
export function signalPlace(list: HTMLElement | null, id: string, listing: Listing): HTMLElement | null {
  const find = (selector: string) => list?.querySelector<HTMLElement>(selector) ?? null;
  // A row that has just left a section is still drawn there for a moment: look only where the task is listed now.
  const row = () => find(`${listing === "doing" ? "[data-inbox-doing-body]" : "[data-inbox-view]"} [data-row="${id}"]:not([inert])`);
  const place = listing === "folded" ? find("[data-inbox-doing-head]")
    : row() ?? (listing === "waiting" ? find('[data-inbox-mode-bar] [data-seg="inbox"]')
      : listing === "doing" ? find("[data-inbox-doing-rest]") : null);
  if (!isNarrow() || place && inSight(place)) return place;
  return document.querySelector<HTMLElement>(`[data-reader-title="${id}"]`) ?? place;
}

/**
 * Where the conversation speaks of a task from: the line over its input while it is folded; open, the line of the task it
 * is at work on, while that is in sight, or else its input.
 */
export function spokenFrom(task: string) {
  const pill = document.querySelector("[data-coordinator-fold-area]:not([inert]) [data-coordinator-pill]");
  if (pill) return pill;
  const panel = document.querySelector("[data-coordinator-panel]:not([inert])");
  const line = panel?.querySelector(`[data-handoff-live="${task}"]`);
  return line && inSight(line) ? line : panel?.querySelector("[data-one-input]") ?? document.querySelector("[data-one-input]");
}

/** The moves now under way that carry either end with them, or are still uncovering it. */
const moving = (ends: readonly Element[]) => (document.getAnimations?.() ?? []).filter(animation => {
  const effect = animation.effect as KeyframeEffect | null, target = effect?.target;
  return !!target && animation.playState === "running" && Number(effect.getComputedTiming().endTime) !== Infinity
    && ends.some(end => target.contains(end))
    && effect.getKeyframes().some(frame => "transform" in frame || "translate" in frame || "scale" in frame || "clipPath" in frame);
});

/**
 * Words on their way between the conversation and a task. Once its place is in sight and both ends are at rest, a dot in
 * `colour` runs from `from` (an element, or where something stood) to it, and `arrived` is called with it; with no way to
 * run (no start, or the two level with each other) or with reduced motion, at once. A new row's words (`made`) stay
 * unseen until then, unless the dot is slow to set off. It watches the screen itself, at most once a frame; its place
 * never in sight within its patience, it arrives unseen (null). Nothing of it, a held title included, outlives `cancel`.
 */
export function sendSignal(place: () => HTMLElement | null, from: () => Element | DOMRect | null, colour: string, made: boolean,
  arrived: (at: HTMLElement | null) => void) {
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
    const to = place(), source = from();
    hold(to);
    if (stop || !to) return;
    // Waited for before the place is looked at: the end of one is no change on the screen, so nothing else would look.
    const under = moving(source instanceof Element ? [source, to] : [to]);
    if (under.length) { void Promise.allSettled(under.map(animation => animation.finished)).then(look); return; }
    if (!inSight(to)) return;
    const start = source instanceof Element ? source.getBoundingClientRect() : source, end = to.getBoundingClientRect();
    if (reducedMotion() || !start?.width || start.top < end.bottom && start.bottom > end.top) return land(to);
    unwatch();
    // Along the left edge of the In progress card; elsewhere, of the row, or just left of a tab or a title.
    const edge = to.closest("[data-inbox-doing-card]")?.getBoundingClientRect().left ?? (to.matches("[data-row]") ? end.left : end.left - 8);
    stop = beam(Math.max(edge, 5), start.top + start.height / 2, end.top + end.height / 2, colour, () => land(place()));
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
