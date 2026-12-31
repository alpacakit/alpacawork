import { frameClock } from "./motion";

/** A way along which a scroller goes to a goal that is read again every frame. Times are in ms. */
export type ScrollPath = {
  /** Something else moved the scroller by `by` on the way. */
  moved(by: number): void;
  /** Where to stand at `now`, and whether the way is over (standing on the goal). */
  at(goal: number, now: number): { at: number; over: boolean };
};

/** What tells that the hand has taken a scroll over. */
const HAND = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
/** The longest a goal that never stays put keeps the scroller going, in ms: it stops where it is. */
const LONGEST = 1800;
const pending = new WeakMap<HTMLElement, (replaced: boolean) => void>();

/**
 * Takes `scroller` along `path` to `goal` and lands on it: it stands still there for a frame before it is over, so
 * whatever moves the goal on the way is followed to its end. The hand takes the scroll over; a later one replaces it.
 * It writes scrollTop, as only that moves what is scrolled, and the goal is known only from frame to frame.
 *
 * `goal`: where to go, null to stop here; `final` is false while it still may move though it stands. `first`: nothing
 * has been written yet; `stood`: the last frame stood on the goal. `wrote` is told after each write, and `landed` once,
 * when the scroll is over in any of these ways: `replaced` when a later one goes on from here. Returns a way to stop it.
 */
export function scrollToward(scroller: HTMLElement, { goal, path, wrote, landed }: {
  goal: (seen: { first: boolean; stood: boolean }) => { at: number; final: boolean } | null;
  path: (from: number, goal: number, now: number) => ScrollPath;
  wrote?: () => void;
  landed?: (replaced: boolean) => void;
}): () => void {
  pending.get(scroller)?.(true);
  let way: ScrollPath | null = null, written = scroller.scrollTop, stood = Number.NaN, frame = 0, over = false, clock: ((stamp: number) => number) | null = null, began = 0;
  const end = (replaced: boolean) => {
    if (over) return;
    over = true;
    cancelAnimationFrame(frame);
    for (const event of HAND) scroller.removeEventListener(event, stop);
    pending.delete(scroller);
    landed?.(replaced);
  };
  const stop = () => end(false);
  const step = (time: number) => {
    if (over) return;
    // Each frame is a frame later, even where frames are called with no time between them or Safari stamps them unevenly.
    const now = clock?.(time) ?? time;
    clock ??= frameClock(time);
    const to = goal({ first: !way, stood: Number.isFinite(stood) });
    if (to === null) { stop(); return; }
    // It stood on the goal last frame, and the goal stayed there: the scroll is over.
    if (Math.abs(to.at - stood) < 0.5 && Math.abs(scroller.scrollTop - to.at) < 1) { stop(); return; }
    // It sets out from where the scroller is at its first frame, so what moved it before then is already in it.
    if (!way) { way = path(scroller.scrollTop, to.at, now); began = now; }
    // Something else moved the scroller since the last frame (what is read is kept in place): the way moves with it.
    else if (Math.abs(scroller.scrollTop - written) >= 1) way.moved(scroller.scrollTop - written);
    if (now - began > LONGEST) { stop(); return; }
    const next = way.at(to.at, now);
    stood = next.over && to.final ? to.at : Number.NaN;
    scroller.scrollTop = next.at;
    wrote?.();
    written = scroller.scrollTop;
    frame = requestAnimationFrame(step);
  };
  pending.set(scroller, end);
  for (const event of HAND) scroller.addEventListener(event, stop, { once: true, passive: true });
  frame = requestAnimationFrame(step);
  return stop;
}
