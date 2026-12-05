import { Icon } from "./icon";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { duration, easing, reducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * One motion rule for every disclosure (History's reports, a Run's steps): its height goes from where it is drawn to its body's height, or
 * back to nothing, on the unfold curve, and open it follows its body's height. The height itself moves, so what
 * it shows is always all of its height: a grid row's fr did not, and left a band with nothing in it under the words on
 * the way. It moves as a transition, so the reader keeps its place by its events (reading-position). With `least`,
 * folded it still shows that many pixels of its top, read and pressed as they are (the Working row's lines, LeadNote).
 * With `swap`, open, what it holds taking another's place (a wait's placeholder giving way to what was read) moves its
 * height the same way, from the one to the other, rather than at once. With `release`, what it held goes once it has
 * folded (a long list, drawn only while it is looked at), never while it folds. What it holds stands in one box of its
 * own (flow-root) whose height is the body's: a margin at its foot is inside it, so the move goes to all of it whatever
 * the body clips with, rather than stopping short and growing by that margin once it ends.
 */
export function DisclosureBody({ open, least, swap, release, className, children }: { open: boolean; least?: number; swap?: string; release?: boolean; className?: string;
  children: ReactNode }) {
  const [seen, setSeen] = useState(open);
  // Latch before committing: the body's first opening must not cause a second commit just to remember it was seen.
  if (open && !seen) setSeen(true);
  const peeks = least !== undefined, hidden = !open && !peeks;
  const body = useRef<HTMLDivElement>(null), held = useRef<HTMLDivElement>(null), shown = useRef(open);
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
      const from = box.getBoundingClientRect().height, to = whole();
      if (Math.abs(to - Number.parseFloat(box.style.height)) < 1) return;
      box.style.transitionDuration = `${unfoldTime(Math.abs(to - from), duration("base"), duration("slow"))}ms`;
      box.style.height = `${to}px`;
    };
    const sizes = new ResizeObserver(follow);
    sizes.observe(inside);
    return () => sizes.disconnect();
  }, [open]);
  useLayoutEffect(() => {
    const box = body.current;
    if (!box) return;
    const folded = `${least ?? 0}px`;
    const moving = shown.current !== open;
    shown.current = open;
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
    const from = box.getBoundingClientRect().height, to = open ? whole() : least ?? 0;
    if (reducedMotion() || !glide(box, from, to)) { box.style.height = open ? "" : folded; if (!open && release) setSeen(false); }
  }, [open, least, release]);
  // Arrived open (or stopped on the way while open), it follows its body again.
  const arrived = (event: React.TransitionEvent<HTMLDivElement>) => {
    const box = event.currentTarget;
    // React leaves propertyName out of a transitioncancel's own event (only transitionend's has it): read the browser's.
    if (event.target !== box || event.nativeEvent.propertyName !== "height") return;
    // Folded, or the fold was cut short (an ancestor hidden) with nothing taking it on.
    if (!shown.current) { if (release && !moves(box)) setSeen(false); return; }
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

/** Whether the disclosure's own height is moving now. */
const moves = (box: HTMLElement) => box.getAnimations().some(move => move.playState === "running");

/**
 * Moves a disclosure's height from `from` (as drawn now) to `to`. It starts at once and settles (the unfold curve), so a
 * press is answered on its first frame, and it is as long as the way it goes (base for a few lines, up to slow for a
 * window's height), so a long body does not rush and a short one does not drag. False when it would not move.
 */
function glide(box: HTMLElement, from: number, to: number) {
  if (Math.abs(to - from) < 1) return false;
  box.style.transition = "none";
  box.style.height = `${from}px`;
  void box.offsetHeight;
  box.style.transition = "";
  box.style.transitionDuration = `${unfoldTime(Math.abs(to - from), duration("base"), duration("slow"))}ms`;
  box.style.transitionTimingFunction = easing("unfold");
  box.style.height = `${to}px`;
  return true;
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
  return <Icon name="down" className={`press-end size-3 flex-none [--edge-press:--spacing(3)] [--edge-icon:--spacing(3)] text-muted row-on:text-ink transition-transform duration-(--motion-base) ${open ? "rotate-180" : ""}`} />;
}
