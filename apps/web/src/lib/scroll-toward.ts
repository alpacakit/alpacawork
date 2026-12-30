import { duration, frameClock, glide, reducedMotion, type Moving } from "./motion";
import { subscribeScroll } from "./scroll-hub";

/** What tells that the hand has taken a scroll over. */
const HAND = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
/** The scroll each scroller was last sent on: how to end it, and how fast it goes. */
const sent = new WeakMap<HTMLElement, { end: () => void; moving: Moving }>();

/**
 * Scrolls `scroller` to where `to` says a thing stands in it (null once it is gone), and lands on it. `to` is asked on
 * each frame, so a place that moves on the way bends the path, and a scroll sent elsewhere goes on from the speed it has.
 * `list`, all that the scroller holds, is lent the height a thing near its end needs to come up there; it is
 * given back once none of it is in sight. Its sheet takes it as `min-height: var(--scroll-lent, 0)`. The hand takes the scroll over.
 */
export function scrollToward(scroller: HTMLElement, list: HTMLElement, to: () => number | null, smooth: boolean): void {
  const before = sent.get(scroller);
  before?.end();
  let lent = 0, frame = 0;
  const lend = (top: number) => {
    const next = Math.max(0, Math.ceil(top));
    if (next === lent) return;
    lent = next;
    if (lent) list.style.setProperty("--scroll-lent", `calc(100% + ${lent}px)`);
    else list.style.removeProperty("--scroll-lent");
  };
  const move = { end: () => {}, moving: { at: scroller.scrollTop, speed: before?.moving.speed ?? 0 } };
  const inSight = () => list.isConnected && !!list.lastElementChild
    && list.lastElementChild.getBoundingClientRect().bottom < scroller.getBoundingClientRect().bottom;
  const stand = () => {
    move.end();
    move.moving.speed = 0;
    if (!inSight()) { lend(0); return; }
    lend(scroller.scrollTop);
    move.end = subscribeScroll(scroller, () => {
      if (inSight()) return;
      lend(0);
      move.end();
    });
  };
  move.end = () => {
    cancelAnimationFrame(frame);
    for (const type of HAND) scroller.removeEventListener(type, stand);
  };
  sent.set(scroller, move);

  let written = scroller.scrollTop, last = 0, clock: ((stamp: number) => number) | null = null;
  const step = (stamp: number) => {
    const goal = to(), top = scroller.scrollTop;
    if (goal === null) { stand(); return; }
    // What it scrolls back over is held too, or the column would be cut short under it. It gives nothing back on the way,
    // which would lay the list out on every frame.
    lend(Math.max(lent, top, goal));
    // Moved meanwhile by another, to keep what is read in its place: the path moves along.
    if (Math.abs(top - written) >= 1) move.moving.at += top - written;
    const now = clock?.(stamp) ?? stamp;
    if (clock) move.moving = glide(move.moving, goal, now - last, duration("slow"));
    clock ??= frameClock(stamp);
    last = now;
    const over = !smooth || reducedMotion() || Math.abs(move.moving.at - goal) < 0.5 && Math.abs(move.moving.speed) < 0.02;
    scroller.scrollTop = over ? goal : move.moving.at;
    written = scroller.scrollTop;
    if (over) stand(); else frame = requestAnimationFrame(step);
  };
  for (const type of HAND) scroller.addEventListener(type, stand, { passive: true });
  step(performance.now());
}
