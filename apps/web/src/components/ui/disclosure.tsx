import { Icon } from "./icon";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  cancelFold,
  currentFoldHeight,
  foldMoves,
  isDisclosureMoving,
  isFolding,
  onArrival,
  onFoldSettled,
  registerFoldAnchor,
  startFold,
  syncFoldsToPinnedRow,
  unfoldTime,
} from "./fold-motion";
import { reducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";

export { isDisclosureMoving, onArrival, onFoldSettled, registerFoldAnchor, syncFoldsToPinnedRow, unfoldTime };

/**
 * One compositor-only motion rule for every disclosure (History's reports and instructions, right-column widgets, a
 * Run's steps): layout happens once at the target height (on open) or once on completion (on close), while the visible
 * clip glides on the unfold curve via two-layer `translate3d` (`fold-motion.ts`) so text never stretches and no
 * per-frame layout runs. With `least`, folded it still shows that many pixels of its top, read and pressed as they are
 * (the Working row's lines, LeadNote). A preview that needs its DOM to measure can supply that measurement for the
 * first layout. With `swap`, open, what it holds taking another's place (a wait's placeholder giving way to what was
 * read) glides from the prior height to the new height on the same compositor rule. With `release`, what it held is
 * unmounted during idle time once the closing fold finishes (a long list, drawn only while it is looked at), never
 * while it folds. What it holds stands in one `flow-root` box so foot margins stay inside its measured height.
 */
export function DisclosureBody({ open, least, swap, release, className, children }: { open: boolean; least?: number | (() => number); swap?: string; release?: boolean; className?: string;
  children: ReactNode }) {
  const [seen, setSeen] = useState(open);
  // Latch before committing: the body's first opening must not cause a second commit just to remember it was seen.
  if (open && !seen) setSeen(true);
  const peeks = least !== undefined, hidden = !open && !peeks;
  const body = useRef<HTMLDivElement>(null), clip = useRef<HTMLDivElement>(null), held = useRef<HTMLDivElement>(null);
  const shown = useRef(open);
  const target = useRef<number | null>(null);
  const cancelRelease = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    cancelRelease.current?.();
    cancelRelease.current = null;
    if (body.current) cancelFold(body.current);
  }, []);
  // Translation leaves this height intact. Keep subpixels so the clip and following rows land at the natural height.
  const whole = () => held.current?.getBoundingClientRect().height ?? 0;
  // The height drawn last, kept only while open where what it holds can take another's place.
  const drawn = useRef<number | null>(null), swapped = useRef(swap);
  const swaps = swap !== undefined;
  useLayoutEffect(() => {
    const box = body.current;
    if (!swaps || !open || !box) { drawn.current = null; return; }
    const record = () => {
      if (!isDisclosureMoving(box)) drawn.current = box.getBoundingClientRect().height;
    };
    const sizes = typeof ResizeObserver !== "undefined" ? new ResizeObserver(record) : null;
    sizes?.observe(box);
    // Compositor folds lay out `box` at its final height on open start, so ResizeObserver does not fire again when the
    // fold finishes; record the settled height once the fold completes so a subsequent `swap` starts from it.
    const stopSettled = onFoldSettled(box, settled => { if (settled === box) record(); });
    return () => { sizes?.disconnect(); stopSettled(); drawn.current = null; };
  }, [swaps, open]);
  useLayoutEffect(() => {
    const box = body.current, innerClip = clip.current, inside = held.current;
    if (!box || !innerClip || !inside || swapped.current === swap) return;
    swapped.current = swap;
    // Still unfolding, the move already goes on to the new height (below).
    if (!open || shown.current !== open || reducedMotion() || isDisclosureMoving(box)) return;
    const from = drawn.current, to = whole();
    if (from === null || Math.abs(to - from) < 1) return;
    target.current = to;
    const session = startFold({ body: box, clip: innerClip, held: inside, from, to, finalHeight: "" });
    if (!session) target.current = null;
  }, [swap, open]);
  // Unfolding, it goes to its body's height as that height is drawn, not as it was when the press came: what lays itself
  // out only once in sight (rows drawn as they are seen, words measured for where they are cut) or comes in on the way
  // changes it, and the move then goes on from where it is to the new height rather than stopping short and jumping.
  // Only its own move is sent on: a disclosure it holds that unfolds on its own grows it, as laid out, by itself.
  useLayoutEffect(() => {
    const box = body.current, innerClip = clip.current, inside = held.current;
    if (!open || !box || !innerClip || !inside || typeof ResizeObserver === "undefined") return;
    const follow = () => {
      if (!shown.current || !isFolding(box)) return;
      const to = whole();
      if (target.current !== null && Math.abs(to - target.current) < 1) return;
      const from = currentFoldHeight(box);
      target.current = to;
      // Already drawn at or past it (its body shrank to where the move had got): stop open at its natural height.
      if (to <= from + 1) {
        cancelFold(box);
        box.style.height = "";
        target.current = null;
        return;
      }
      const session = startFold({ body: box, clip: innerClip, held: inside, from, to, finalHeight: "" });
      if (!session) target.current = null;
    };
    const sizes = new ResizeObserver(follow);
    sizes.observe(inside);
    return () => sizes.disconnect();
  }, [open]);
  useLayoutEffect(() => {
    const box = body.current, innerClip = clip.current, inside = held.current;
    if (!box || !innerClip || !inside) return;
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
      if (box.style.height === "") { box.style.height = folded; return; }
      if (isDisclosureMoving(box)) {
        const from = currentFoldHeight(box);
        target.current = preview;
        startFold({ body: box, clip: innerClip, held: inside, from, to: preview, finalHeight: folded });
        return;
      }
      box.style.height = folded;
      return;
    }
    // From where it is drawn, a move turned back on the way included.
    const from = currentFoldHeight(box);
    const to = open ? whole() : preview;
    const finalHeight = open ? "" : folded;
    target.current = to;
    const scheduleRelease = !open && release;
    const session = startFold({
      body: box,
      clip: innerClip,
      held: inside,
      from,
      to,
      finalHeight,
    });
    if (!session) {
      target.current = null;
      if (scheduleRelease) setSeen(false);
      return;
    }
    if (scheduleRelease) {
      cancelRelease.current?.();
      cancelRelease.current = waitToRelease(box, () => {
        cancelRelease.current = null;
        if (!shown.current) setSeen(false);
      });
    }
  }, [open, least, release]);
  // The clip reaches 12px past the body's right edge (the reader's own room there), so a press ending on that edge is whole;
  // where a caller widens the body's padding (rows that hang out past their column), the clip widens with it. The inner
  // clip, which glides with the fold, clips only top and bottom so the sides stay the body's padding box. It clips
  // without becoming a scroll container, so where the body clips too (`overflow-clip`), a sticky heading inside (a turn's
  // lane heading) still sticks to the reader's scroller.
  return <div ref={body} data-disclosure-body data-open={open} aria-hidden={hidden} inert={hidden}
    className={cn("-mr-3 overflow-hidden pr-3", className)}>
    <div ref={clip} data-disclosure-clip className="h-full overflow-x-visible overflow-y-clip">
      <div ref={held} className="flow-root">{open || seen || peeks ? children : null}</div>
    </div>
  </div>;
}

/**
 * Waits for a started fold animation to finish (via Animation.finished, not transitionend events), then releases
 * during idle time so DOM teardown does not land on the closing animation's final frame. If no fold animation
 * actually started (e.g. hidden or off-screen), releases immediately on the first checked frame.
 */
function waitToRelease(box: HTMLElement, release: () => void): () => void {
  let active = true;
  let animated = false;
  let cancelIdle: (() => void) | null = null;
  const finish = () => {
    if (!active) return;
    const running = foldMoves(box);
    if (running.length) {
      void Promise.allSettled(running.map(move => move.finished)).then(finish);
      return;
    }
    if (!animated) { release(); return; }
    cancelIdle = scheduleIdle(() => { if (active) release(); });
  };
  const frame = requestAnimationFrame(() => {
    if (!active) return;
    animated = foldMoves(box).length > 0;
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
 * The disclosure's icon is centred with the other parts of its row's head. `busy`: what it opens is still being read past
 * the unseen wait, so the turning ring stands in its place, in the same box, and nothing beside it moves.
 */
export function DisclosureChevron({ open, busy = false }: { open: boolean; busy?: boolean }) {
  const box = "press-end size-3 flex-none [--edge-press:--spacing(3)] [--edge-icon:--spacing(3)] text-muted";
  if (busy) return <Icon name="pending" className={`${box} animate-spin`} />;
  // Rotating an HTML wrapper instead added a height retarget and forced layout when opening work history in Chromium.
  return <Icon name="down" className={`${box} row-on:text-ink transition-transform duration-(--motion-base) ${open ? "rotate-180" : ""}`} />;
}
