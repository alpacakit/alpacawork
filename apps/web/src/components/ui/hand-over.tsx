import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { duration, easing, reducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { onFoldSettled } from "./fold-motion";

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
  const line = useRef<HTMLElement>(null), away = useRef<(() => void) | null>(null), stopLast = useRef<(() => void) | null>(null);
  const hand = useMemo<HandOver>(() => ({
    line, handed, still, away,
    room: () => line.current && !still && !reducedMotion() ? outerHeight(line.current) : 0,
    start: (body, opening) => {
      if (!line.current) return;
      stopLast.current = dissolve(line.current, body, opening, stopLast.current, () => { stopLast.current = null; away.current?.(); });
    },
  }), [handed, still]);
  // What takes it over did not move (too far off the screen, drawn open at once): the line is gone at once too. React
  // runs the layout effects of what a component draws before its own, so a body that moved has called `start` by now.
  useLayoutEffect(() => { if (handed && !stopLast.current) away.current?.(); }, [handed]);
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
 * Fades `line` and `body` over: words drawn alike into each other, both moving by the distance between them so they stay
 * on one place; words that differ one after the other, each where it stands. A turn on the way goes on from what is drawn. `ended` is told once nothing of it is left. Returns
 * how to drop it.
 */
function dissolve(line: HTMLElement, body: HTMLElement, opening: boolean, stopLast: (() => void) | null, ended: () => void): () => void {
  const drawn = stopLast && [line, body].map(part => {
    const { opacity, transform } = getComputedStyle(part);
    return { opacity, transform };
  });
  stopLast?.();
  const said = words(line), taking = words(body), alike = !!said && !!taking && drawnAlike(said, taking);
  const apart = alike ? taking.lines[0]!.top - said.lines[0]!.top : 0;
  const seen = { opacity: "1", transform: "translateY(0px)" };
  const lineAway = { opacity: "0", transform: `translateY(${apart}px)` };
  const bodyAway = { opacity: "0", transform: `translateY(${-apart}px)` };
  // Both on one curve, so their words stay on one place. Closing, it keeps to the fold's pace: the room the body still
  // holds never stands empty. What faded stays so until the fold ends, and nothing of the fade outlives it.
  const timing: KeyframeAnimationOptions = { duration: duration(opening ? "base" : "unfold"), easing: easing(opening ? "out" : "in-out"), fill: "forwards" };
  const lineFrom = drawn?.[0] ?? (opening ? seen : lineAway), bodyFrom = drawn?.[1] ?? (opening ? bodyAway : seen);
  const [goes, comes] = opening ? [lineFrom, bodyFrom] : [bodyFrom, lineFrom];
  const [gone, come] = opening ? [lineAway, seen] : [bodyAway, seen];
  // Taking turns, one is gone half the way through and the other comes from there; turned back before the other showed,
  // there is nothing to wait for.
  const turns = !alike && Number(goes.opacity) > 0;
  const leave = [goes, ...(turns ? [{ ...gone, offset: 0.5 }] : []), gone];
  const enter = [comes, ...(turns ? [{ ...comes, offset: 0.5 }] : []), come];
  const fades = [line.animate(opening ? leave : enter, timing), body.animate(opening ? enter : leave, timing)];
  const unsubscribe = onFoldSettled(body, settled => { if (settled === body) stop(); });
  const stop = () => { unsubscribe(); for (const fade of fades) fade.cancel(); ended(); };
  return stop;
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
