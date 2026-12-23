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
 * back into it, while the two dissolve into each other with their first lines on one place, so the words are never
 * swapped in a frame nor drawn one above the other. The line stands in a HandedLine.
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
  // What takes it over did not move (too far off the screen, drawn open at once): the line is gone at once too.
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
 * Fades `line` and `body` into each other, both moving by the distance between their first lines so the words stay on one
 * place on the way. A turn on the way goes on from what is drawn. `ended` is told once nothing of it is left. Returns
 * how to drop it.
 */
function dissolve(line: HTMLElement, body: HTMLElement, opening: boolean, stopLast: (() => void) | null, ended: () => void): () => void {
  const drawn = stopLast && [line, body].map(part => {
    const { opacity, transform } = getComputedStyle(part);
    return { opacity, transform };
  });
  stopLast?.();
  const apart = firstLineTop(body) - firstLineTop(line);
  const seen = { opacity: "1", transform: "translateY(0px)" };
  const lineAway = { opacity: "0", transform: `translateY(${apart}px)` };
  const bodyAway = { opacity: "0", transform: `translateY(${-apart}px)` };
  // Both on one curve, so their words stay on one place. Closing, it keeps to the fold's pace: the room the body still
  // holds never stands empty. What faded stays so until the fold ends, and nothing of the fade outlives it.
  const timing: KeyframeAnimationOptions = { duration: duration(opening ? "base" : "unfold"), easing: easing(opening ? "out" : "in-out"), fill: "forwards" };
  const fades = [
    line.animate([drawn?.[0] ?? (opening ? seen : lineAway), opening ? lineAway : seen], timing),
    body.animate([drawn?.[1] ?? (opening ? bodyAway : seen), opening ? seen : bodyAway], timing),
  ];
  const unsubscribe = onFoldSettled(body, settled => { if (settled === body) stop(); });
  const stop = () => { unsubscribe(); for (const fade of fades) fade.cancel(); ended(); };
  return stop;
}

function firstLineTop(box: HTMLElement): number {
  const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT, node => node.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP);
  const first = texts.nextNode();
  if (!first) return box.getBoundingClientRect().top;
  const range = document.createRange();
  range.selectNodeContents(first);
  return range.getClientRects()[0]?.top ?? box.getBoundingClientRect().top;
}

function outerHeight(box: HTMLElement): number {
  const { marginTop, marginBottom } = getComputedStyle(box);
  return box.offsetHeight + (Number.parseFloat(marginTop) || 0) + (Number.parseFloat(marginBottom) || 0);
}
