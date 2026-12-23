import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { duration, easing, elapsed, reducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { afterDrawn, takeOver } from "@/lib/scroll-hub";
import { foldMoves, onFoldSettled } from "./fold-motion";

export type HandOver = {
  /** The line handed over: what the row says while it is closed. */
  line: RefObject<HTMLElement | null>;
  /** The line's words are said by what takes them over. */
  handed: boolean;
  /** The change is no move of the row, and is taken at once. */
  still: boolean;
  /** Takes the line away once it has faded; its HandedLine's own, so the row is not drawn again for it. */
  away: RefObject<(() => void) | null>;
  /** The line's height with its margins; 0 where the change is taken at once. */
  room: () => number;
  /** Starts the dissolve between the line and `body`, whose fold has just started. */
  start: (body: HTMLElement, opening: boolean) => void;
  /** No fold carries the change: the line is there or gone at once. */
  land: () => void;
};

/**
 * A line a row hands over as it opens, to its body or to a heading over it (a History row's words, the first line a done
 * person's report opens onto). What takes it over (`DisclosureBody`'s `takes`) unfolds from the line's own room and folds
 * back into it. Words drawn alike in both dissolve on one place; words that differ (a bolder heading, another line first,
 * a narrower wrap beside a picture) take turns, one gone before the other shows, so two sets are never read through each
 * other. The line stands in a HandedLine.
 * `still`: the change is no move of the row (its first measure came), and is taken at once.
 */
export function useHandOver(handed: boolean, still = false): HandOver {
  const line = useRef<HTMLElement>(null), away = useRef<(() => void) | null>(null);
  const fade = useRef<Fade | null>(null), moves = useRef(false);
  const hand = useMemo<HandOver>(() => ({
    line, handed, still, away,
    room: () => line.current && !still && !reducedMotion() ? outerHeight(line.current) : 0,
    start: (body, opening) => {
      if (!line.current) return;
      moves.current = true;
      if (!fade.current?.running) {
        fade.current?.drop();
        fade.current = dissolve(line.current, body, () => away.current?.());
      }
      fade.current.go(opening);
    },
    land: () => {
      fade.current?.drop();
      fade.current = null;
      if (handed) away.current?.();
    },
  }), [handed, still]);
  // What takes it over did not move (too far off the screen, drawn open at once): the line is there or gone at once too. React
  // runs the layout effects of what a component draws before its own, so a body that moved has called `start` by now.
  useLayoutEffect(() => {
    if (!moves.current) hand.land();
    moves.current = false;
    // `still` alone is no turn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handed]);
  useEffect(() => () => fade.current?.drop(), []);
  return hand;
}

/** The place of a handed line: while it leaves, it takes no room and stays drawn where it stood, over what took its words. */
export function HandedLine({ hand: { handed, still, away }, className, children }: { hand: HandOver; className?: string; children: ReactNode }) {
  const [was, setWas] = useState(handed);
  const [leaving, setLeaving] = useState(false);
  if (was !== handed) {
    setWas(handed);
    setLeaving(handed && !still && !reducedMotion());
  }
  useLayoutEffect(() => {
    away.current = () => setLeaving(false);
    return () => { away.current = null; };
  }, [away]);
  if (handed && !leaving) return null;
  return <span data-leaving={leaving || undefined} aria-hidden={leaving || undefined}
    className={cn("block min-w-0", className, leaving && "pointer-events-none h-0")}>{children}</span>;
}

/**
 * A fade between a line and what takes it over. `go` starts it, and turns it back on the way; `drop` lets go of all of
 * it at once, wherever it has got to.
 */
type Fade = { running: boolean; go: (opening: boolean) => void; drop: () => void };

/** `opened` is told once the body stands open and the line is to be taken away. */
function dissolve(line: HTMLElement, body: HTMLElement, opened: () => void): Fade {
  let opens = false, going = false, moves: Animation[] = [], unwait: (() => void) | null = null;
  const begin = (lead = 0) => {
    unwait = null;
    going = opens;
    moves = cross(line, body, opens, moves, lead);
  };
  // Settled closed, nothing of the fade outlives the fold. Settled open, the line keeps its fade until it is taken away:
  // let go any sooner, it would be drawn once more over the open body.
  const unsubscribe = onFoldSettled(body, settled => {
    if (settled !== body) return;
    if (!opens) { fade.drop(); return; }
    fade.running = false;
    unsubscribe();
    moves.pop()?.cancel();
    opened();
  });
  const fade: Fade = {
    running: true,
    go: opening => {
      opens = opening;
      unwait?.();
      unwait = null;
      if (!moves.length) { begin(); return; }
      if (opening === going) return;
      // The compositor carries the fade on while the page draws the press, which for a long body takes many frames. What
      // is read before that is out of date by the time it shows, so it turns on the frame after, from what is on screen.
      // The fold it goes along with is waited for too, and turns after the same time.
      unwait = afterDrawn(begin, [...moves, ...foldMoves(body)]);
    },
    drop: () => {
      fade.running = false;
      unsubscribe();
      unwait?.();
      unwait = null;
      for (const move of moves) move.cancel();
      moves = [];
    },
  };
  return fade;
}

/**
 * Fades `line` and `body` over: words drawn alike into each other, both moving by the distance between them so they stay
 * on one place; words that differ one after the other, each where it stands. It draws `last`, the fade it turns back,
 * on for `lead` ms and turns from there. Returns the line's move, then the body's.
 */
function cross(line: HTMLElement, body: HTMLElement, opening: boolean, last: Animation[], lead: number): Animation[] {
  const now = performance.now(), gone = last.map(elapsed);
  // One that has ended draws nothing more.
  const ahead = last.some((move, n) => gone[n]! < Number(move.effect?.getComputedTiming().endTime ?? Infinity)) ? lead : 0;
  const steps = Math.round(ahead / 16);
  const paths = last.length > 0 && [line, body].map((part, n) => Array.from({ length: steps + 1 }, (_, step): Keyframe => {
    last[n]!.currentTime = gone[n]! + (steps && ahead * step / steps);
    const { opacity, transform } = getComputedStyle(part);
    return { opacity, transform };
  }));
  const drawn = paths && paths.map(path => path.pop()!);
  for (const move of last) move.cancel();
  const said = words(line), taking = words(body), alike = !!said && !!taking && drawnAlike(said, taking);
  const apart = alike ? taking.lines[0]!.top - said.lines[0]!.top : 0;
  const seen = { opacity: "1", transform: "translateY(0px)" };
  const lineAway = { opacity: "0", transform: `translateY(${apart}px)` };
  const bodyAway = { opacity: "0", transform: `translateY(${-apart}px)` };
  const [lineFrom, bodyFrom] = drawn || (opening ? [seen, bodyAway] : [lineAway, seen]);
  const [lineTo, bodyTo] = opening ? [lineAway, seen] : [seen, bodyAway];
  // Taking turns, one is gone half the way through and the other comes from there; turned back before the other showed,
  // there is nothing to wait for.
  const turns = !alike && Number((opening ? lineFrom : bodyFrom)!.opacity) > 0;
  // Both on one curve, so their words stay on one place. Closing, it keeps to the fold's pace: the room the body still
  // holds never stands empty. Each half of a turn runs the fold's own curve whole: neither goes in a blink, and the line
  // is faint by the time what is under it comes up.
  const curve = easing(turns ? "unfold" : opening ? "out" : "in-out");
  const lasts = duration(opening && !turns ? "base" : "unfold"), whole = ahead + lasts;
  const go = (n: number, part: HTMLElement, from: Keyframe, to: Keyframe, half: Keyframe) => {
    const before = paths ? paths[n]!.map((frame, step) => ({ ...frame, offset: ahead * step / steps / whole })) : [];
    return part.animate([...before, { ...from, offset: ahead / whole, easing: ahead ? easing("in-out") : curve },
      ...(turns ? [{ ...half, offset: (ahead + lasts / 2) / whole, easing: curve }] : []), to], { duration: whole, fill: "both" });
  };
  const moves = [go(0, line, lineFrom!, lineTo!, opening ? lineTo! : lineFrom!),
    go(1, body, bodyFrom!, bodyTo!, opening ? bodyFrom! : bodyTo!)];
  if (ahead) takeOver(moves, now, ahead);
  return moves;
}

type Line = { left: number; right: number; top: number; bottom: number };
type Words = { text: string; type: string; lines: Line[] };

/** The first paragraph a box draws: its text, its type and the lines it is broken into. */
function words(box: HTMLElement): Words | null {
  let block = textIn(box).nextNode()?.parentElement;
  if (!block) return null;
  const { fontWeight, fontSize } = getComputedStyle(block);
  while (block !== box && getComputedStyle(block).display.startsWith("inline")) block = block.parentElement!;
  const lines: Line[] = [], foot = block.getBoundingClientRect().bottom, range = document.createRange(), texts = textIn(block);
  // By its text alone: a link or a piece of code has a box of another height around its words.
  while (texts.nextNode()) {
    range.selectNodeContents(texts.currentNode);
    for (const { left, right, top, bottom } of range.getClientRects()) {
      // Words cut to a few lines keep the rest laid out under their box, undrawn.
      if (top >= foot - 1) break;
      const last = lines.at(-1);
      if (last && top < (last.top + last.bottom) / 2) { last.left = Math.min(last.left, left); last.right = Math.max(last.right, right); }
      else lines.push({ left, right, top, bottom });
    }
  }
  return { text: block.textContent.replace(/\s+/g, ""), type: `${fontWeight} ${fontSize}`, lines };
}

const textIn = (box: HTMLElement) => document.createTreeWalker(box, NodeFilter.SHOW_TEXT,
  node => node.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP);

/** Whether `body` begins with what `line` says, in the same type and broken into the same lines (its last may be cut short). */
function drawnAlike(line: Words, body: Words): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) < 2;
  return line.lines.length > 0 && line.type === body.type && (line.text.startsWith(body.text) || body.text.startsWith(line.text))
    && line.lines.every((each, n) => {
      const other = body.lines[n];
      return !!other && near(each.left, other.left) && (n === line.lines.length - 1 || near(each.right, other.right));
    });
}

function outerHeight(box: HTMLElement): number {
  const { marginTop, marginBottom } = getComputedStyle(box);
  return box.offsetHeight + (Number.parseFloat(marginTop) || 0) + (Number.parseFloat(marginBottom) || 0);
}
