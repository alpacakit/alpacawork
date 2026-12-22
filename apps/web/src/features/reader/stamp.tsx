import { useLayoutEffect, useRef } from "react";
import { glyphs } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Answer } from "./next-question";

/** Each operation's own color and glyph, the same while previewed under a finger and while its card leaves. */
const marks: Record<Answer, { ink: string; glyph: string }> = {
  send: { ink: "text-stamp-send", glyph: glyphs.plane },
  done: { ink: "text-stamp-done", glyph: glyphs.check },
  hold: { ink: "text-stamp-hold", glyph: glyphs.held },
  stop: { ink: "text-stamp-stop", glyph: glyphs.bars },
};

/** Where a stamp stands on the card and over it (the swipe's preview), so letting go does not move it. */
export const stampPlace = "absolute top-[30%] left-1/2";
/** The open ring's dash offset, past its whole length so the round cap does not show as a dot; closed is 0. parts.css reads it as `--ring-open`. */
export const RING_OPEN = 1.1;

/**
 * The one look of a stamp on a reader's card: what letting a swipe go would do (Send, Hold), and the admitted
 * operation (Sent, Held, Done, Stopped). A pill holds a ring that closes around the operation's glyph, and its word
 * beside it. Built without React, since the leaving card's copy is made at once, outside a render (departure.ts);
 * drawn closed and whole here. Its moving parts are `[data-stamp-ring]` and `[data-stamp-glyph]`.
 */
export function stampLabel(answer: Answer, words: string) {
  const { ink, glyph } = marks[answer];
  const label = document.createElement("span");
  label.className = "flex h-13 w-max items-center gap-2.75 rounded-full border border-ink/12 bg-stamp pr-6 pl-1.5 text-seal font-semibold whitespace-nowrap text-ink shadow-float";
  // Only this file's own constants go in as markup; the words are text.
  label.innerHTML = `<svg viewBox="0 0 38 38" aria-hidden="true" style="--ring-open: ${RING_OPEN}px" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" class="${cn("size-9.5 flex-none", ink)}">`
    + `<circle cx="19" cy="19" r="16.5" stroke-width="3" class="text-ink/17" />`
    + `<circle data-stamp-ring cx="19" cy="19" r="16.5" stroke-width="3" pathLength="1" stroke-dasharray="1 1.2" transform="rotate(-90 19 19)" />`
    + `<g data-stamp-glyph style="transform-origin: 19px 19px"><path d="${glyph}" transform="translate(9.4 9.4) scale(.8)" stroke-width="2.6" /></g></svg>`;
  label.append(words);
  return label;
}

/** The same stamp on a page React draws. */
export function Stamp({ answer, words }: { answer: Answer; words: string }) {
  const place = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => place.current?.replaceChildren(stampLabel(answer, words)), [answer, words]);
  return <span ref={place} className="block" />;
}
