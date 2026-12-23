import { useLayoutEffect, useRef } from "react";
import { glyphs } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Answer } from "./next-question";

/** Each operation's own colors (its line while it is drawn, its disc once it is done) and glyph. */
const marks: Record<Answer, { line: string; disc: string; glyph: string }> = {
  send: { line: "text-stamp-send", disc: "text-stamp-send-disc", glyph: glyphs.plane },
  done: { line: "text-stamp-done", disc: "text-stamp-done-disc", glyph: glyphs.check },
  hold: { line: "text-stamp-hold", disc: "text-stamp-hold-disc", glyph: glyphs.held },
  stop: { line: "text-stamp-stop", disc: "text-stamp-stop-disc", glyph: glyphs.bars },
};

/** Where a stamp stands over the card, under a finger and after it is let go alike: it never moves. */
export const stampPlace = "absolute top-[30%] left-1/2 -translate-x-1/2 narrow:top-[21%]";
/**
 * An undrawn line's dash offset, past its whole length so the round cap does not show as a dot; drawn is 0. A line being
 * drawn has no transform or opacity that shows it, so the ring and the glyph move by this: it repaints their own 96px and
 * lays nothing out (the longest frame of a swipe let go measured the same with it as before it, 60ms and 63ms).
 */
export const LINE_OPEN = 1.1;

/**
 * The one look of a stamp on a reader's card: what letting a swipe go would do (Send, Hold), and the admitted
 * operation (Sent, Held, Done, Stopped). A ring closes round the operation's glyph as it is drawn (`[data-stamp-outline]`),
 * then a filled disc (`[data-stamp-disc]`) says it is done, over its word (`[data-stamp-words]`). Built without React,
 * since the leaving card's is made at once, outside a render (departure.ts); whole here, the outline unseen.
 */
export function stampLabel(answer: Answer, words: string) {
  const { line, disc, glyph } = marks[answer];
  const label = document.createElement("span");
  label.className = "relative flex w-max flex-col items-center gap-3 text-seal font-semibold whitespace-nowrap text-ink";
  const path = (attributes: string, stroke: number) => `<path ${attributes} d="${glyph}" transform="translate(48 48) scale(2.2) translate(-12 -12)" stroke-width="${stroke}" />`;
  const draws = `pathLength="1" stroke-dasharray="1 1.2"`;
  const svg = (name: string, className: string, drawn: string) => `<svg ${name} viewBox="0 0 96 96" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" class="${cn("absolute inset-0 size-full", className)}">${drawn}</svg>`;
  // Only this file's own constants go in as markup; the words are text.
  label.innerHTML = `<span data-stamp-halo class="absolute -inset-x-15 -inset-y-11"></span><span class="relative block size-24">`
    + `<span data-stamp-outline class="absolute inset-0">${svg("", line, `<circle cx="48" cy="48" r="45" stroke-width="5" opacity=".25" />`
      + `<circle data-stamp-ring cx="48" cy="48" r="45" stroke-width="5" ${draws} transform="rotate(-90 48 48)" />`
      + path(`opacity=".28"`, 2.3) + path(`data-stamp-line ${draws}`, 2.3))}</span>`
    + `${svg("data-stamp-disc", disc, `<circle cx="48" cy="48" r="48" fill="currentColor" stroke="none" /><g class="text-on-stamp">${path(`data-stamp-glyph ${draws}`, 2.5)}</g>`)}</span>`
    + `<span data-stamp-words class="relative"></span>`;
  label.querySelector("[data-stamp-words]")!.append(words);
  return label;
}

const between = (value: number) => Math.min(1, Math.max(0, value));
/**
 * How a stamp drawn `way` (0..1) of the finger's way to the line looks: its ring closes all the way along and its glyph
 * is drawn over the later part, so each step of the way shows something new and both are whole exactly at the line.
 * `whole`: the line was passed, and it answers until the finger has come back a little from it.
 * The one description of it, for the finger (swipe-answer.tsx) and for what is left once let go (departure.ts).
 */
export const stampDrawn = (way: number, whole = false) => ({
  ring: LINE_OPEN * (1 - way),
  line: LINE_OPEN * (1 - between((way - 0.3) / 0.7)),
  scale: 0.72 + 0.12 * way,
  // A brush of the finger shows nothing yet.
  seen: between((way - 0.06) / 0.1),
  words: whole ? 1 : 0.55 + 0.2 * way,
  // The card's own words dim under it.
  veil: whole ? 0.94 : 0.55 * between(way / 0.25) + 0.13 * between((way - 0.25) / 0.75),
});

/** The same stamp on a page React draws. */
export function Stamp({ answer, words }: { answer: Answer; words: string }) {
  const place = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => place.current?.replaceChildren(stampLabel(answer, words)), [answer, words]);
  return <span ref={place} className="block" />;
}
