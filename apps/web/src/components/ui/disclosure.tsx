import { Icon } from "./icon";
import { readInk } from "./new-mark";
import { useWaited } from "./loadable";
import { OpeningWait } from "./skeleton";
import { TextMark } from "./text-mark";
import { useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState, type ComponentProps, type ReactNode, type Ref } from "react";
import {
  cancelFold,
  currentFoldHeight,
  foldMoves,
  holdFold,
  isDisclosureClosing,
  isDisclosureMoving,
  isFolding,
  letFoldGo,
  onArrival,
  onFoldFrame,
  onFoldSettled,
  registerFoldAnchor,
  startFold,
  syncFoldsToPinnedRow,
} from "./fold-motion";
import type { HandOver } from "./hand-over";
import { findScrollContainer, reducedMotion, shrinkOwners, type Step } from "@/lib/motion";
import { afterDrawn } from "@/lib/scroll-hub";
import type { DataAttributes } from "@/lib/data-attributes";
import { cn } from "@/lib/utils";

export { isDisclosureClosing, isDisclosureMoving, onArrival, onFoldFrame, onFoldSettled, registerFoldAnchor, syncFoldsToPinnedRow };

/**
 * One compositor-only motion rule for every disclosure (History's reports and instructions, right-column widgets, a
 * Run's steps): layout happens once at the target height (on open) or once on completion (on close), while the visible
 * clip glides on the unfold curve via two-layer `translate3d` (`fold-motion.ts`) so text never stretches and no
 * per-frame layout runs. With `least`, folded it still shows that many pixels of its top, read and pressed as they are
 * (the Working row's lines, LeadNote). A preview that needs its DOM to measure can supply that measurement for the
 * first layout. With `swap`, open, what it holds taking another's place (a wait's placeholder giving way to what was
 * read), and so does what arrives later into an open body at rest (a picture decoding, a lazy block), gliding from the
 * height drawn last to the height it now holds on the same compositor rule, over `swapStep` where what it holds moves
 * by itself over that time. With `release`, what it held is
 * unmounted during idle time once the closing fold finishes (a long list, drawn only while it is looked at), never
 * while it folds. What it holds is first mounted as it opens; with `eager`, from the start, closed and out of reach
 * (fields a draft registers, places a jump looks for). With `scrollBack`, a close whose top is scrolled out of sight ends in sight: as it starts, it scrolls the
 * list back and returns by how much, and the body folds from the height still seen, its content staying where it is drawn
 * (with `least`, drawn from its top).
 * With `takes`, it takes over the words of a line above it (`useHandOver`): it unfolds from that line's room and folds back
 * into it. With `unclipped`, open, it does not clip: its rows and those around it are one list, whose moves cross its edges.
 * What it holds stands in one `flow-root` box so foot margins stay inside its measured height.
 */
export function DisclosureBody({ open, least, swap, swapStep, unclipped, release, eager, scrollBack, takes, id, className, children }: { open: boolean; least?: number | (() => number); swap?: string; swapStep?: Step; unclipped?: boolean; release?: boolean;
  eager?: boolean; scrollBack?: (body: HTMLElement) => number; takes?: HandOver; id?: string; className?: string;
  children: ReactNode }) {
  const [seen, setSeen] = useState(open);
  // Latch before committing: the body's first opening must not cause a second commit just to remember it was seen.
  if (open && !seen) setSeen(true);
  const peeks = least !== undefined, hidden = !open && !peeks;
  const body = useRef<HTMLDivElement>(null), clip = useRef<HTMLDivElement>(null), held = useRef<HTMLDivElement>(null);
  const shown = useRef(open);
  const target = useRef<number | null>(null);
  const cancelRelease = useRef<(() => void) | null>(null), cancelTurn = useRef<(() => void) | null>(null);
  const cancelRetarget = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    cancelTurn.current?.();
    cancelRelease.current?.();
    cancelRelease.current = null;
    if (body.current) cancelFold(body.current);
  }, []);
  const releaseOnceFolded = (box: HTMLElement) => {
    cancelRelease.current?.();
    cancelRelease.current = waitToRelease(box, () => {
      cancelRelease.current = null;
      if (!shown.current) setSeen(false);
    });
  };
  // Translation leaves this height intact. Keep subpixels so the clip and following rows land at the natural height.
  const whole = () => held.current?.getBoundingClientRect().height ?? 0;
  // The height drawn last, kept only while open where what it holds can take another's place.
  const drawn = useRef<number | null>(null), swapped = useRef(swap);
  // The settled height an open body's content last had, so a later change of what it holds (pictures arriving, text rewrapping within the same width) moves by the same fold rather than snapping.
  const steady = useRef<number | null>(null), restWidth = useRef<number | null>(null);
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
    // fold finishes; record the settled height once the fold completes, its own or one it holds, so a subsequent `swap`
    // starts from it.
    const stopSettled = onFoldSettled(box, record);
    return () => { sizes?.disconnect(); stopSettled(); drawn.current = null; };
  }, [swaps, open]);
  // Open and following what it holds, it also owns the shrink of a list in it (`shrinkOwners`).
  useLayoutEffect(() => {
    const box = body.current, innerClip = clip.current, inside = held.current;
    if (!swaps || !open || !box || !innerClip || !inside) return;
    shrinkOwners.set(box, taken => {
      if (!shown.current || reducedMotion()) return false;
      // From where it is drawn: one still folding goes on from there.
      const from = isFolding(box) ? currentFoldHeight(box) : drawn.current, to = whole();
      if (from === null || from - to < 1) return false;
      if (!startFold({ body: box, clip: innerClip, held: inside, from, to, taken, swapped: true, swapStep, finalHeight: "" })) return false;
      target.current = steady.current = to;
      return true;
    });
    return () => { shrinkOwners.delete(box); };
  }, [swaps, open]);
  useLayoutEffect(() => {
    const box = body.current, innerClip = clip.current, inside = held.current;
    if (!box || !innerClip || !inside || swapped.current === swap) return;
    swapped.current = swap;
    if (!open || shown.current !== open || reducedMotion() || cancelTurn.current) return;
    // A swap can coincide with the last frame of our fold, before ResizeObserver can see it.
    // Take over that fold now, leaving a nested disclosure's own motion alone.
    const moving = isFolding(box);
    // Kept as tall as it was drawn until the fold keeps it so: laid out shorter first, a column at its end would be scrolled at once.
    if (!moving && drawn.current !== null) box.style.height = `${drawn.current}px`;
    const to = whole(), from = moving ? currentFoldHeight(box) : drawn.current;
    const destination = moving ? target.current : from;
    if (!moving && isDisclosureMoving(box) || from === null || destination !== null && Math.abs(to - destination) < 1) {
      if (!moving) box.style.height = "";
      return;
    }
    cancelRetarget.current?.();
    cancelRetarget.current = null;
    target.current = to;
    const session = startFold({ body: box, clip: innerClip, held: inside, from, to, swapped: true, swapStep, finalHeight: "" });
    if (!session) { target.current = null; steady.current = to; }
  }, [swap, open]);
  // Unfolding, it goes to its body's height as that height is drawn, not as it was when the press came: what lays itself
  // out only once in sight (rows drawn as they are seen, words measured for where they are cut) or comes in on the way
  // changes it, and the move then goes on from where it is to the new height rather than stopping short and jumping.
  // Only its own move is sent on: a disclosure it holds that unfolds on its own grows it, as laid out, by itself.
  useLayoutEffect(() => {
    const box = body.current, innerClip = clip.current, inside = held.current;
    if (!open || !box || !innerClip || !inside || typeof ResizeObserver === "undefined") return;
    restWidth.current = null;
    const retarget = (lead: number) => {
      cancelRetarget.current = null;
      // Measured first: the move goes on while a long body is laid out.
      const to = whole(), from = currentFoldHeight(box);
      target.current = to;
      // Settle only at the new edge. A target behind the moving edge reverses the fold.
      if (Math.abs(to - from) < 1) {
        cancelFold(box);
        box.style.height = "";
        target.current = null;
        steady.current = to;
        return;
      }
      const session = startFold({ body: box, clip: innerClip, held: inside, from, to, lead, finalHeight: "" });
      if (!session) target.current = null;
    };
    const follow = () => {
      if (!shown.current) return;
      const width = inside.getBoundingClientRect().width;
      const to = whole();
      if (isFolding(box)) {
        restWidth.current = width;
        if (cancelTurn.current || cancelRetarget.current || target.current !== null && Math.abs(to - target.current) < 1) return;
        // What came in is drawn first, as a press is (below): the move goes on meanwhile.
        holdFold(box);
        cancelRetarget.current = afterDrawn(retarget, foldMoves(box));
        return;
      }
      // Open and settled, what it holds can still change height later: pictures decoding, a lazy block arriving, a
      // failed one giving way to words. A new width is a layout change, not content arriving, and is taken as laid out.
      if (restWidth.current !== null && Math.abs(width - restWidth.current) > 0.5) {
        restWidth.current = width;
        steady.current = to;
        return;
      }
      restWidth.current = width;
      // Only a body whose content replaces what it held (swap) follows late height changes by its own fold; elsewhere an
      // open body grows as laid out under the motion of the row or section around it.
      if (!swaps) { steady.current = to; return; }
      // A disclosure it holds moves on its own clock, as laid out: the outer body does not fold a second time for it.
      if (inside.querySelector("[data-disclosure-body]")) { steady.current = to; return; }
      const from = steady.current;
      if (from === null || Math.abs(to - from) < 0.5) { steady.current = to; return; }
      steady.current = to;
      target.current = to;
      const session = startFold({ body: box, clip: innerClip, held: inside, from, to, swapped: true, swapStep, finalHeight: "" });
      if (!session) target.current = null;
    };
    const sizes = new ResizeObserver(follow);
    sizes.observe(inside);
    const stopSettled = onFoldSettled(box, settled => {
      if (settled === box && shown.current) steady.current = box.getBoundingClientRect().height;
    });
    return () => {
      sizes.disconnect();
      stopSettled();
      cancelRetarget.current?.();
      cancelRetarget.current = null;
      restWidth.current = null;
    };
  }, [open]);
  useLayoutEffect(() => {
    const box = body.current, innerClip = clip.current, inside = held.current;
    if (!box || !innerClip || !inside) return;
    const preview = typeof least === "function" ? least() : least ?? 0;
    // Out of the document (a closed panel's thread) no preview can be measured: its content stands as tall as it is
    // until it is measured in it.
    const folded = peeks && !box.isConnected ? "" : `${preview}px`;
    const moving = shown.current !== open, waited = cancelTurn.current;
    waited?.();
    cancelTurn.current = null;
    if (open || !release) {
      cancelRelease.current?.();
      cancelRelease.current = null;
    }
    // Not turned: folded, it keeps to what it still shows, at once (first measured, or its words changed), as words in
    // a row change; a fold under way goes on to it. Open, it follows its body.
    if (!moving) {
      // Turned twice before the first turn was taken: the move under way already goes there.
      if (waited) {
        const line = takes?.room() ?? 0;
        if (line) takes?.start(box, open);
        letFoldGo(box, open ? 0 : line);
        if (!open && release) releaseOnceFolded(box);
        return;
      }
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
    const turned = isFolding(box) && !reducedMotion();
    const turn = (lead?: number) => {
      const since = performance.now();
      cancelTurn.current = null;
      shown.current = open;
      const back = open ? 0 : scrollBack?.(box) ?? 0;
      const line = takes?.room() ?? 0;
      const to = open ? whole() : preview + line;
      // From where it is drawn, a move turned back on the way included, by the time all is measured.
      const from = (currentFoldHeight(box) || (open ? line : 0)) - back;
      const finalHeight = open ? "" : folded;
      target.current = to;
      const session = startFold({
        body: box,
        clip: innerClip,
        held: inside,
        from,
        to,
        // What stays shown folded is its top: it is drawn there from the start, rather than changed at the end.
        contentShift: peeks ? 0 : back,
        over: open ? 0 : line,
        carries: line > 0,
        lead,
        since,
        finalHeight,
      });
      if (session && line && !turned) takes?.start(box, open);
      if (!session) {
        if (turned) takes?.land();
        target.current = null;
        steady.current = open ? to : null;
        if (!open && release) setSeen(false);
        return;
      }
      if (!open && release) releaseOnceFolded(box);
    };
    if (!turned) { turn(); return; }
    // The compositor carries the move on while the page draws the press, which for a long body takes many frames: it
    // turns once that is drawn, from where it stands on the screen by then.
    const line = takes?.room() ?? 0;
    if (line) takes?.start(box, open);
    holdFold(box, open ? 0 : line);
    cancelTurn.current = afterDrawn(turn, foldMoves(box));
    // `scrollBack` is read as the close starts; a new function is not a turn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, least, release]);
  // Clip only top and bottom so outlines, focus rings, hanging press edges (`press-end`), and row highlights stay
  // intact horizontally on both sides without becoming a scroll container (so sticky headings inside still stick to
  // the reader's scroller). Callers that need horizontal corner clipping (such as a rounded footer tray) can override
  // this with `overflow-clip` in `className`. Open, it does not clip while a list's rows glide up into it from past its
  // foot (`CLOSING_UP`); closed again, it does at once.
  return <div ref={body} id={id} data-disclosure-body data-open={open} aria-hidden={hidden} inert={hidden} data-disclosure-unclipped={unclipped && open || undefined}
    className={cn("overflow-x-visible overflow-y-clip data-disclosure-unclipped:overflow-y-visible data-[open=true]:data-rows-closing-up:overflow-y-visible", className)}>
    <div ref={clip} data-disclosure-clip className="h-full overflow-x-visible overflow-y-clip [:is([data-open=true][data-rows-closing-up],[data-disclosure-unclipped])>&]:overflow-y-visible">
      <div ref={held} className="flow-root">{open || seen || peeks || eager ? children : null}</div>
    </div>
  </div>;
}

/**
 * Opened, a line unfolds once what it holds is read (or could not be), moving once to its whole height rather than to a
 * placeholder and on again when the words arrive. Its chevron turns at once; a read that goes past the unseen wait shows
 * as the turning ring in the chevron's place (`waited`, for a mark drawn otherwise), so the press is seen to be taken.
 */
export function useReadLine(open: boolean, waiting: boolean) {
  const busy = open && waiting, waited = useWaited(busy);
  return { shown: open && !waiting, busy, waited, mark: <DisclosureChevron open={open} busy={waited} /> };
}

/**
 * A `useReadLine` whose body (`OpeningBody`) reads for itself: it waits as long as anything drawn in the body says it is
 * waited for (`useHoldsOpening`; every placeholder does), one read after another. Nothing waited for, it unfolds with the
 * press. Unfolded, it stays so until it is closed: what is asked again there is its own to show, and what is open from
 * the start is drawn as it comes.
 */
export function useOpening(open: boolean) {
  const outer = useContext(OpeningWait);
  const [whole, setWhole] = useState(open), waits = useRef(0);
  const [, look] = useReducer((count: number) => count + 1, 0);
  if (!open && whole) setWhole(false);
  const wait = useCallback(() => {
    waits.current++;
    const outerOver = outer?.();
    // Looked at once the drawing that ended this wait is on the page, since that may have begun the next one.
    return () => { waits.current--; outerOver?.(); look(); };
  }, [outer]);
  useLayoutEffect(() => { if (open && !waits.current) setWhole(true); });
  return { ...useReadLine(open, !whole), open, wait };
}

/** The body of a `useOpening`: drawn from the press on, closed and out of reach until it unfolds; released once folded away. */
export function OpeningBody({ opening, children, ...body }: { opening: ReturnType<typeof useOpening> }
  & Omit<ComponentProps<typeof DisclosureBody>, "open" | "eager" | "release">) {
  return <DisclosureBody {...body} open={opening.shown} eager={opening.open} release>
    <OpeningWait value={opening.wait}>{children}</OpeningWait>
  </DisclosureBody>;
}

export type SwapBodyHandle = { hold: () => void };
/**
 * One thing taking another's place, moved as a disclosure's height: `hold()` before the change keeps the height it stands
 * at, and the change of `turn` glides from there to the height of what it holds then. Unlike a `DisclosureBody` with
 * `swap`, it watches and clips nothing between turns: for places there are many of (the conversation's rows), and for
 * ones something else already follows as they grow.
 */
export function SwapBody({ turn, ref, children }: { turn: number; ref: Ref<SwapBodyHandle>; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null), clip = useRef<HTMLDivElement>(null), held = useRef<HTMLDivElement>(null);
  const from = useRef<number | null>(null);
  useImperativeHandle(ref, () => ({ hold: () => {
    const box = body.current;
    if (!box || reducedMotion()) return;
    from.current = currentFoldHeight(box);
    box.style.height = `${from.current}px`;
  } }), []);
  useLayoutEffect(() => {
    const box = body.current, innerClip = clip.current, inside = held.current, was = from.current;
    from.current = null;
    if (!box || !innerClip || !inside || was === null) return;
    const to = inside.getBoundingClientRect().height;
    // A shorter one closes from no lower than its scroller's foot: what follows would travel up unseen from there,
    // leaving blank what is seen until it arrived.
    const foot = to < was ? findScrollContainer(box)?.getBoundingClientRect().bottom : undefined;
    const start = foot === undefined ? was : Math.max(to, Math.min(was, foot - box.getBoundingClientRect().top));
    // Clear of the last turn's clip first. Where nothing moves, the height is let go at once.
    box.style.overflowY = innerClip.style.overflowY = "";
    if (!startFold({ body: box, clip: innerClip, held: inside, from: start, to, finalHeight: "" })) return;
    box.style.overflowY = innerClip.style.overflowY = "clip";
    const stop = onFoldSettled(box, settled => {
      if (settled !== box || isFolding(box)) return;
      box.style.overflowY = innerClip.style.overflowY = "";
      stop();
    });
    return stop;
  }, [turn]);
  useEffect(() => () => { if (body.current) cancelFold(body.current); }, []);
  return <div ref={body}>
    <div ref={clip} className="h-full">
      <div ref={held} className="flow-root">{children}</div>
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
  // The turning box is HTML: Chromium restyles every frame of a turn on the SVG itself, and composites it on a box.
  // It turns with the fold it opens: on the fold's curve and shortest length (a taller fold runs to --motion-slow).
  return <span className={`${box} block row-on:text-ink transition-transform duration-(--motion-unfold) ease-(--ease-unfold) ${open ? "rotate-180" : ""}`}>
    <Icon name="down" className="block size-full" />
  </span>;
}

/** The mark at the end of a disclosure that is words in a sentence (a `ref` button, an `inline-link`): centred on them. */
export function InlineDisclosureMark({ open, busy }: { open: boolean; busy?: boolean }) {
  return <TextMark className="ms-1"><DisclosureChevron open={open} busy={busy} /></TextMark>;
}

/**
 * The pressed line of a disclosure: what it says, its count in faint figures, and its ⌄ at the far end, so a fold is
 * found on one edge wherever it stands. Two kinds stand otherwise: a row whose far end holds counts or actions (a
 * list's section heading) has its mark right after the title (`DisclosureLabel`), and a small button
 * in a sentence or a band ends with its mark inside itself (`InlineDisclosureMark` in words). Opening changes no ground.
 * What stands against the mark at the far end takes the room before it (`flex-1` on what precedes), not an auto margin of
 * its own, which would share the free room with the mark's and leave it in the middle. `markBox`: the width of the icon
 * buttons the row stands under, in whose column its mark is centred. `busy`: as `DisclosureChevron`'s.
 */
export function DisclosureRow({ open, busy, count, markBox, className, children, ...button }: { open: boolean; busy?: boolean; count?: ReactNode; markBox?: string }
  & Omit<ComponentProps<"button">, "type" | "aria-expanded">) {
  return <button type="button" aria-expanded={open} {...button}
    className={cn("focus-inset flex cursor-pointer items-center gap-2 rounded-control text-start", className)}>
    {children}
    {count !== undefined && <span className="flex-none font-normal text-muted tabular-nums">{count}</span>}
    <span className={cn("ms-auto flex flex-none", markBox && `justify-center *:me-0 ${markBox}`)}><DisclosureChevron open={open} busy={busy} /></span>
  </button>;
}

/**
 * A `DisclosureRow` over what it opens. What is held is mounted while open and released once folded away, and unfolds
 * once it is read (`useOpening`); with `eager` it stays mounted throughout. It keeps its own state unless `open` is given.
 */
export function Disclosure({ summary, count, open, onOpenChange, eager, swap, rowClassName, bodyClassName, children, ...box }: {
  summary: ReactNode;
  count?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  eager?: boolean;
  /** As `DisclosureBody`'s: given, content that arrives or changes while open glides to its new height. */
  swap?: string;
  rowClassName?: string;
  bodyClassName?: string;
} & Omit<ComponentProps<"div">, "onToggle">) {
  const [own, setOwn] = useState(false);
  const pressed = open ?? own, opening = useOpening(pressed);
  const id = useId(), body = { id, swap, children: <div className={bodyClassName}>{children}</div> };
  return <div {...box}>
    <DisclosureRow open={pressed} busy={opening.waited} aria-busy={opening.busy || undefined} count={count} aria-controls={id} className={cn("hang min-h-6 narrow:min-h-8", rowClassName)}
      onClick={() => { setOwn(!pressed); onOpenChange?.(!pressed); }}>{summary}</DisclosureRow>
    {eager ? <DisclosureBody {...body} open={pressed} eager /> : <OpeningBody {...body} opening={opening} />}
  </div>;
}


/** How a row or a word that is pressed answers: a ground under the pointer, a deeper one while pressed. */
export const PRESS = "transition-[background-color,color] duration-(--motion-fast) ease-out hover:bg-hover active:bg-press active:transition-none";

/**
 * The look of the line that shows the rest of a list ("n more", "earlier …"), wherever it stands: a row's height (a
 * finger's on a phone), small soft words on the line of the words around it, its ground reaching --hang past them, and
 * the mark at the far end. Where rows are inset from their box, the line stands in the same inset.
 */
export const MORE_LINE = "hang touch-target-y flex-none gap-1 min-h-8 narrow:min-h-11 py-1 text-xs text-soft " + PRESS;

/** The line that shows the rest of a list's rows, or the rows folded under their own name (`ground`, a faint one); `fresh`: one of them is unread. */
export function MoreLine({ label, count, open, fresh, ground, ...button }: { label: string; count?: ReactNode; open: boolean; fresh?: boolean; ground?: boolean }
  & Omit<ComponentProps<"button">, "type" | "aria-expanded" | "className"> & DataAttributes) {
  return <DisclosureRow {...button} data-widget-more open={open} count={count} className={cn(MORE_LINE, ground && "bg-hover/70")}>
    <span data-unread={fresh || undefined} className={cn("on-words min-w-0 truncate tabular-nums", fresh && readInk(true))}>{label}</span>
  </DisclosureRow>;
}

/** A widget subsection: its name on a `MoreLine`, and what unfolds below it; `fresh`: something there is unread. */
export function WidgetDisclosure({ label, count, fresh, children, ...heading }: { label: string; count?: ReactNode; fresh?: boolean; children: ReactNode } & DataAttributes) {
  const [open, setOpen] = useState(false);
  return <div className="mt-2 flex flex-col">
    <MoreLine {...heading} ground label={label} count={count} open={open} fresh={fresh && !open} onClick={() => setOpen(value => !value)} />
    <DisclosureBody open={open} release>
      <div className="pt-1">{children}</div>
    </DisclosureBody>
  </div>;
}

/** The left-hand arrow for folding a row's children. */
export function TreeDisclosureChevron({ open }: { open: boolean }) {
  return <Icon name="right" className={`size-3.5 flex-none motion-safe:transition-transform ${open ? "rotate-90" : ""}`} />;
}
