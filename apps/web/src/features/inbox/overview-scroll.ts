import { duration, glide, reducedMotion, usualFrame, type Moving } from "@/lib/motion";
import { lendScroll, returnScroll } from "@/lib/scroll-hub";
import { scrollToward } from "@/lib/scroll-toward";

/** How fast each column still goes along its last scroll: one sent elsewhere on its way goes on from there. */
const speeds = new WeakMap<HTMLElement, number>();

/**
 * Scrolls the Overview's column to `card`, which lands as far under the panel's heading as the first card stands: one
 * near the end, with too little under it to come up by itself, is lent the height. `smooth`: past what lies between,
 * slowing down into its place.
 */
export function scrollToCard(scroll: HTMLElement, list: HTMLElement, card: HTMLElement, smooth: boolean): void {
  const speed = speeds.get(scroll) ?? 0;
  const over = Number.parseFloat(getComputedStyle(card).scrollMarginTop) || 0;
  const goal = () => {
    // Scrolling the card into view (scrollIntoView) can also scroll the page while the panel slides in.
    const at = Math.max(0, scroll.scrollTop + card.getBoundingClientRect().top - scroll.getBoundingClientRect().top - over);
    // Where it stands is held too: the column would be cut short under it on its way back up.
    lendScroll(scroll, list, Math.max(at, scroll.scrollTop));
    return at;
  };
  scrollToward(scroll, {
    goal: () => card.isConnected ? { at: goal(), final: true } : null,
    path: (from, _goal, began) => {
      // One already on its way has gone on for a frame by its first: it would stand still for one otherwise.
      let moving: Moving = { at: from, speed }, last = speed ? began - usualFrame() : began;
      return {
        moved(by) { moving = { ...moving, at: moving.at + by }; },
        at(to, now) {
          moving = glide(moving, to, now - last, duration("slow"));
          last = now;
          const landed = !smooth || reducedMotion() || Math.abs(moving.at - to) < 0.5 && Math.abs(moving.speed) < 0.02;
          speeds.set(scroll, landed ? 0 : moving.speed);
          return { at: landed ? to : moving.at, over: landed };
        },
      };
    },
    landed: replaced => {
      speeds.delete(scroll);
      // One sent elsewhere still runs on a little the way it went, on the height it was lent.
      if (!replaced) returnScroll(scroll);
    },
  });
}
