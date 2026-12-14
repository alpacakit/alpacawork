import { Icon } from "./icon";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { duration, easing, reducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * One motion rule for every disclosure (History's reports, a Run's steps): its height goes from where it is drawn to its body's height, or
 * back to nothing, on the unfold curve, and open it follows its body's height. The height itself moves, so what
 * it shows is always all of its height: a grid row's fr did not, and left a band with nothing in it under the words on
 * the way. Moving a height lays the page out on every frame: an exception kept once its cost was measured against keeping
 * the rows' nesting and reading position another way (e2e/perf/README.md). It moves as a transition, so the reader keeps
 * its place by its events (reading-position). With `least`,
 * folded it still shows that many pixels of its top, read and pressed as they are (the Working row's lines, LeadNote).
 * A preview that needs its DOM to measure can supply that measurement for the first layout.
 * With `swap`, open, what it holds taking another's place (a wait's placeholder giving way to what was read) moves its
 * height the same way, from the one to the other, rather than at once. With `release`, what it held goes once it has
 * folded (a long list, drawn only while it is looked at), never while it folds. What it holds stands in one box of its
 * own (flow-root) whose height is the body's: a margin at its foot is inside it, so the move goes to all of it whatever
 * the body clips with, rather than stopping short and growing by that margin once it ends.
 */
export function DisclosureBody({ open, least, swap, release, className, children }: { open: boolean; least?: number | (() => number); swap?: string; release?: boolean; className?: string;
  children: ReactNode }) {
  const [seen, setSeen] = useState(open);
  // Latch before committing: the body's first opening must not cause a second commit just to remember it was seen.
  if (open && !seen) setSeen(true);
  const peeks = least !== undefined, hidden = !open && !peeks;
  const body = useRef<HTMLDivElement>(null), held = useRef<HTMLDivElement>(null), shown = useRef(open);
  const cancelRelease = useRef<(() => void) | null>(null);
  useEffect(() => () => { cancelRelease.current?.(); cancelRelease.current = null; }, []);
  // The height of what it holds, however tall the body is drawn.
  const whole = () => held.current?.offsetHeight ?? 0;
  // The height drawn last, kept only while open where what it holds can take another's place.
  const drawn = useRef<number | null>(null), swapped = useRef(swap);
  const swaps = swap !== undefined;
  useLayoutEffect(() => {
    const box = body.current;
    if (!swaps || !open || !box || typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(() => { drawn.current = box.getBoundingClientRect().height; });
    sizes.observe(box);
    return () => sizes.disconnect();
  }, [swaps, open]);
  useLayoutEffect(() => {
    const box = body.current;
    if (!box || swapped.current === swap) return;
    swapped.current = swap;
    // Still unfolding, the move already goes on to the new height (below).
    if (!open || shown.current !== open || reducedMotion() || moves(box)) return;
    const from = drawn.current, to = whole();
    if (from === null || Math.abs(to - from) < 1) return;
    if (!glide(box, from, to)) box.style.height = "";
  }, [swap, open]);
  // Unfolding, it goes to its body's height as that height is drawn, not as it was when the press came: what lays itself
  // out only once in sight (rows drawn as they are seen, words measured for where they are cut) or comes in on the way
  // changes it, and the move then goes on from where it is to the new height rather than stopping short and jumping.
  useLayoutEffect(() => {
    const box = body.current, inside = held.current;
    if (!open || !box || !inside || typeof ResizeObserver === "undefined") return;
    const follow = () => {
      if (!shown.current || !moves(box)) return;
      const to = whole();
      if (Math.abs(to - Number.parseFloat(box.style.height)) < 1) return;
      // Already drawn at it (its body shrank to where the move had got), it stops there, open.
      if (!glide(box, box.getBoundingClientRect().height, to)) box.style.height = "";
    };
    const sizes = new ResizeObserver(follow);
    sizes.observe(inside);
    return () => sizes.disconnect();
  }, [open]);
  useLayoutEffect(() => {
    const box = body.current;
    if (!box) return;
    const preview = typeof least === "function" ? least() : least ?? 0;
    const folded = `${preview}px`;
    const moving = shown.current !== open;
    shown.current = open;
    if (open || !release) {
      cancelRelease.current?.();
      cancelRelease.current = null;
    }
    // Not turned: folded, it keeps to what it still shows, at once (first measured, or its words changed), as words in
    // a row change; a fold under way goes on to it. Open, it follows its body.
    if (!moving) {
      if (open || box.style.height === folded) return;
      // First drawn, it stands at its own height (auto), which nothing glides from: no reflow to hold the glide back.
      // History draws a hundred of these at once, and a reflow for each laid the whole reader out that many times.
      if (box.style.height === "") { box.style.height = folded; return; }
      const folding = moves(box);
      if (!folding) box.style.transition = "none";
      box.style.height = folded;
      if (!folding) { void box.offsetHeight; box.style.transition = ""; }
      return;
    }
    // From where it is drawn, a move turned back on the way included.
    const from = box.getBoundingClientRect().height, to = open ? whole() : preview;
    if (reducedMotion() || !glide(box, from, to)) {
      box.style.height = open ? "" : folded;
      if (!open && release) setSeen(false);
      return;
    }
    if (!open && release) {
      cancelRelease.current?.();
      cancelRelease.current = waitToRelease(box, () => {
        cancelRelease.current = null;
        if (!shown.current) setSeen(false);
      });
    }
  }, [open, least, release]);
  // Arrived open (or stopped on the way while open), it follows its body again.
  const arrived = (event: React.TransitionEvent<HTMLDivElement>) => {
    const box = event.currentTarget;
    // React leaves propertyName out of a transitioncancel's own event (only transitionend's has it): read the browser's.
    if (event.target !== box || event.nativeEvent.propertyName !== "height") return;
    if (!shown.current) return;
    // A move stopped because it was turned back, or sent on to another height, is taken over by the move that did so.
    if (event.type === "transitioncancel" && moves(box)) return;
    box.style.height = "";
  };
  // The clip reaches 12px past the body's right edge (the reader's own room there), so a press ending on that edge is whole.
  return <div ref={body} data-disclosure-body data-open={open} aria-hidden={hidden} inert={hidden} onTransitionEnd={arrived} onTransitionCancel={arrived}
    className={cn("-mr-3 overflow-hidden pr-3 transition-[height]", className)}>
    <div ref={held} className="flow-root">{open || seen || peeks ? children : null}</div>
  </div>;
}

/** Height transitions currently running on `box`. */
const heightMoves = (box: HTMLElement) => (box.getAnimations?.() ?? []).filter(move =>
  move.playState === "running" && (!("transitionProperty" in move) || move.transitionProperty === "height"));

/** Whether the disclosure's own height is moving now. */
const moves = (box: HTMLElement) => heightMoves(box).length > 0;

/**
 * Waits for a started fold transition to finish (via Animation.finished, not transitionend events), then releases
 * during idle time so DOM teardown does not land on the closing animation's final frame. If no height transition
 * actually started (e.g. hidden or off-screen), releases immediately on the first checked frame.
 */
function waitToRelease(box: HTMLElement, release: () => void): () => void {
  let active = true;
  let animated = false;
  let cancelIdle: (() => void) | null = null;
  const finish = () => {
    if (!active) return;
    const running = heightMoves(box);
    if (running.length) {
      void Promise.allSettled(running.map(move => move.finished)).then(finish);
      return;
    }
    if (!animated) { release(); return; }
    cancelIdle = scheduleIdle(() => { if (active) release(); });
  };
  const frame = requestAnimationFrame(() => {
    if (!active) return;
    animated = heightMoves(box).length > 0;
    finish();
  });
  return () => { active = false; cancelAnimationFrame(frame); cancelIdle?.(); };
}

function scheduleIdle(run: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(() => run(), { timeout: 500 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 0);
  return () => clearTimeout(id);
}

/**
 * Moves a disclosure's height from `from` (as drawn now) to `to`. It starts at once and settles (the unfold curve), so a
 * press is answered on its first frame, and it is as long as the way it goes (base for a few lines, up to slow for a
 * window's height), so a long body does not rush and a short one does not drag. Sent on while it moves the same way (its
 * body grew on the way), it goes on at the speed it had rather than starting again from rest. False when it would not move.
 */
function glide(box: HTMLElement, from: number, to: number) {
  if (Math.abs(to - from) < 1) return false;
  const time = unfoldTime(Math.abs(to - from), duration("base"), duration("slow")), was = going.get(box);
  const run = box.getAnimations().find(move => move.playState === "running");
  const speed = was && run ? (was.to - was.from) * slope(was.curve, Number(run.currentTime ?? performance.now() - was.at) / was.time) / was.time : 0;
  // Its speed at the start, as the curve's slope: the speed it had toward `to`, none if it went the other way.
  const unfold = easing("unfold"), [x1, , x2, y2] = bezier(unfold) ?? [];
  const start = Math.max(0, speed * Math.sign(to - from)) * time / Math.abs(to - from);
  const curve = start > 0 && x1 !== undefined ? `cubic-bezier(${x1}, ${Math.min(1, x1 * start).toFixed(3)}, ${x2}, ${y2})` : unfold;
  box.style.transition = "none";
  box.style.height = `${from}px`;
  void box.offsetHeight;
  box.style.transition = "";
  box.style.transitionDuration = `${time}ms`;
  box.style.transitionTimingFunction = curve;
  box.style.height = `${to}px`;
  going.set(box, { from, to, at: performance.now(), time, curve });
  return true;
}
/** Each disclosure's last move: from and to what height, when it started, how long, on which curve. */
const going = new WeakMap<HTMLElement, { from: number; to: number; at: number; time: number; curve: string }>();
/** The four numbers of a cubic-bezier() curve, if it is one. */
const bezier = (curve: string) => /^cubic-bezier\(([^)]+)\)$/.exec(curve.trim())?.[1]!.split(",").map(Number);
/** How steep `curve` is `x` of the way through its time: 1 is the pace of a move at one speed. */
function slope(curve: string, x: number) {
  const [x1, y1, x2, y2] = bezier(curve) ?? [];
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined || x >= 1) return 0;
  const at = (a: number, b: number, t: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
  const rate = (a: number, b: number, t: number) => 3 * (1 - t) ** 2 * a + 6 * (1 - t) * t * (b - a) + 3 * t ** 2 * (1 - b);
  let low = 0, high = 1, t = Math.max(0, x);
  for (let step = 0; step < 24; step++) { t = (low + high) / 2; if (at(x1, x2, t) < x) low = t; else high = t; }
  const dx = rate(x1, x2, t);
  return dx > 1e-6 ? rate(y1, y2, t) / dx : 0;
}
/**
 * Runs `then` once no disclosure moves in `scope` (itself and those inside it), on the next frame when none moves: how
 * long one moves depends on how far it goes, so what waits for one waits for this rather than for a length of time. A
 * move cut short or taken over by another (turned back, its words changed on the way) is waited out too. Returns a way
 * to call it off.
 */
export function onArrival(scope: Element | null | undefined, then: () => void) {
  let live = true;
  const moving = () => (scope?.getAnimations({ subtree: true }) ?? []).filter(move => move.playState === "running" && "transitionProperty" in move
    && move.transitionProperty === "height" && move.effect instanceof KeyframeEffect && !!move.effect.target?.matches("[data-disclosure-body]"));
  const wait = () => {
    if (!live) return;
    const moves = moving();
    if (!moves.length) { then(); return; }
    void Promise.allSettled(moves.map(move => move.finished)).then(wait);
  };
  const frame = requestAnimationFrame(wait);
  return () => { live = false; cancelAnimationFrame(frame); };
}
/** How long a disclosure takes to move `distance` px: up to SHORT px, `base`; LONG px or more, `slow`; between, in proportion. */
export function unfoldTime(distance: number, base: number, slow: number) {
  const span = Math.min(1, Math.max(0, (distance - SHORT) / (LONG - SHORT)));
  return Math.round(base + (slow - base) * span);
}
const SHORT = 160, LONG = 640;

/** The disclosure's icon is centred with the other parts of its row's head. */
export function DisclosureChevron({ open }: { open: boolean }) {
  // Rotating an HTML wrapper instead added a height retarget and forced layout when opening work history in Chromium.
  return <Icon name="down" className={`press-end size-3 flex-none [--edge-press:--spacing(3)] [--edge-icon:--spacing(3)] text-muted row-on:text-ink transition-transform duration-(--motion-base) ${open ? "rotate-180" : ""}`} />;
}
