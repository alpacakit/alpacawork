import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { findScrollContainer } from "@/lib/motion";
import { viewTop } from "@/lib/reading-scroll";
import { useScrollMore } from "@/lib/scroll-more";
import { CHANGE_INK } from "@/components/ui/tone";
import { cn } from "@/lib/utils";
import type { DiffSpan } from "../diff/diff-types";

/**
 * A line of a file as the viewer shows it, a file's text and a diff's rows alike: its numbers (one column for a file;
 * the old file's and the new one's for a diff, of which a phone shows only the last column), its letters, and for a diff the
 * line's +/− and its ground. `id` names the line within its page: where a line is chosen or remarked on, this is what
 * names it.
 */
export type Line = {
  kind: "line";
  id: string;
  numbers: readonly (number | null)[];
  tone?: "add" | "del" | "change" | "raw";
  flag?: "ng" | "ok";
  /** Allows programmatic focus (for example, moving focus to the first line revealed when expanding a fold). */
  focusable?: boolean;
  text: ReactNode;
};
/** A band across the rows: a hunk's start, or an interactive fold band when `onClick` is provided. */
export type Band = { kind: "band"; id: string; content: ReactNode; onClick?: () => void };

/** A line changed within itself has none: its own words say what went and what came. */
const SIGN = { add: "+", del: "−" } as const;
const GROUND = { add: "bg-diff-add", del: "bg-diff-del" } as const;
/** A changed row's number and +/−, a step deeper than its letters' ground, so a run of changes reads down the edge. */
const EDGE = { add: "bg-diff-add-number", del: "bg-diff-del-number" } as const;
const FLAG_GROUND = { ng: "bg-verdict-ng-wash", ok: "bg-verdict-ok-wash" } as const;
const FLAG_EDGE = { ng: "border-l-2 border-(--sent-back)", ok: "border-l-2 border-done" } as const;
const NUMBER = "select-none pe-2 text-end font-mono text-aside tabular-nums";
const BAND_BASE = "col-span-full min-w-0 border-y border-line bg-well py-1 text-xs text-aside first:border-t-0";
const BAND_LINE = `${BAND_BASE} px-(--pad)`;
const BAND_SIDE = `${BAND_BASE} px-pane`;
const BAND_INTERACTIVE = cn(
  BAND_LINE,
  "group flex w-full cursor-pointer items-center gap-1.5 bg-bg py-2 text-left text-ink transition-colors last:border-b-0 hover:bg-hover active:bg-press focus-inset narrow:min-h-10",
);

export type DiffSigns = "gutter" | "patch";

/**
 * A long run of lines comes on screen in parts of this many: the first is laid out with the run, each of the others in a
 * frame after it (or as soon as it is near), so a long file is not one long wait before anything of it shows.
 */
const PART_LINES = 100;
/** A part laid out stays so. Until then its height is a guess (one line a row, less than wrapped lines take). */
const layOut = (part: HTMLElement) => { if (!part.style.contentVisibility) part.style.contentVisibility = "visible"; };
/**
 * Lays out, at once, every part in `area` that starts less than `below` px under its top edge, and keeps what stands at
 * that edge there: a part above it takes more room than was guessed, and not every browser scrolls to make up for that
 * (scroll anchoring). A position in px means a line only against real heights: whoever puts one back calls this first.
 */
export function layOutLines(area: HTMLElement, below: number) {
  const parts = [...area.querySelectorAll<HTMLElement>("[data-line-part]")];
  const top = viewTop(area);
  const held = parts.find(part => part.getBoundingClientRect().bottom > top);
  // With every part above the edge, what stands there follows the last one.
  const edge = () => held ? held.getBoundingClientRect().top : parts.at(-1)?.getBoundingClientRect().bottom ?? 0;
  const was = edge();
  for (const part of parts) {
    if (part.getBoundingClientRect().top - (edge() - was) - top >= below) break;
    layOut(part);
  }
  const moved = edge() - was;
  if (moved) area.scrollTop += moved;
}

/** The box a run of lines stands in: kept whole, the lines scroll sideways in it, their numbers and signs with them. */
export function DiffCode({ wrap, className, children }: { wrap: boolean; className?: string; children: ReactNode }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  return <div ref={setBox} data-diff-code="" data-more={useScrollMore(wrap ? null : box)} className={cn(!wrap && "overflow-x-auto scroll-more-x", className)}>{children}</div>;
}

/**
 * Lines wrap at the frame's edge by default. Numbers and gutter signs are excluded from selection.
 * Patch signs are selectable ASCII prefixes, in the same grid cell as the text so they copy on the same line.
 */
export function LineRows({
  rows,
  signs,
  wrap = true,
  maxNumber,
  hideNumbersOnNarrow = false,
  frame,
  className,
}: {
  rows: readonly (Line | Band)[];
  signs?: DiffSigns;
  wrap?: boolean;
  /** Reserves number-column width for folded lines not yet in `rows` so expanding a fold never shifts columns. */
  maxNumber?: number;
  /** Hides line-number columns on narrow viewports so prose diffs keep maximum reading width. */
  hideNumbersOnNarrow?: boolean;
  frame?: Ref<HTMLDivElement>;
  className?: string;
}) {
  const lines = rows.filter((row): row is Line => row.kind === "line");
  const columns = lines[0]?.numbers.length ?? 1;
  const narrowColumns = hideNumbersOnNarrow ? 0 : Math.min(1, columns);
  const widest = Math.max(maxNumber ?? 0, lines.reduce((most, line) => Math.max(most, ...line.numbers.map(number => number ?? 0)), 0));
  const numbers = (count: number) => Array.from({ length: count }, (_, at) => at ? "calc(var(--digits) + 1rem)" : "calc(var(--digits) + var(--pad) + 0.5rem)").join(" ");
  const gutter = signs === "gutter";
  const patch = signs === "patch";
  const signFor = (count: number) => gutter ? (count === 0 ? " calc(var(--pad) + 2ch)" : " 2ch") : "";
  // Unwrapped lines keep their own widest letters, so only wrapped ones, all under one column template, can be parted.
  const parted = wrap && lines.length === rows.length && rows.length > PART_LINES;
  const partCount = parted ? Math.ceil(rows.length / PART_LINES) : 0;
  const parts = useRef<(HTMLDivElement | null)[]>([]);
  useEffect(() => {
    if (!partCount) return;
    // A diff's rows stand in a box of their own (DiffCode), which can read as a scroller too: the lines move up and down
    // in the one around it.
    const first = parts.current[0]!;
    const area = findScrollContainer(first.closest<HTMLElement>("[data-diff-code]") ?? first)!;
    const unlaid = () => parts.current.slice(0, partCount).find(part => part && !part.style.contentVisibility);
    // A reader who moves past what is laid out gets all of it up to what they see, at once.
    const reach = () => { if (unlaid()) layOutLines(area, area.clientHeight); };
    const next = () => {
      const part = unlaid();
      if (!part) return;
      layOutLines(area, part.getBoundingClientRect().top - viewTop(area) + 1);
      frame = requestAnimationFrame(next);
    };
    // Two frames first: the run's first paint holds only the first part.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(next); });
    area.addEventListener("scroll", reach);
    return () => { cancelAnimationFrame(frame); area.removeEventListener("scroll", reach); };
  }, [rows, partCount]);
  const drawn = (row: Line | Band) => {
    if (row.kind === "band") {
      return row.onClick ? (
        <button
          key={row.id}
          type="button"
          data-line-band=""
          data-line-band-id={row.id}
          aria-expanded={false}
          onClick={row.onClick}
          className={BAND_INTERACTIVE}
        >
          {row.content}
        </button>
      ) : (
        <div key={row.id} data-line-band="" className={BAND_LINE}>{row.content}</div>
      );
    }
    const { tone } = row;
    const diffTone = tone === "add" || tone === "del" ? tone : undefined;
    const signColour = tone === "add" ? CHANGE_INK.added : tone === "del" ? CHANGE_INK.removed : undefined;
    return <div
      key={row.id}
      tabIndex={row.focusable ? -1 : undefined}
      data-line={tone ?? "ctx"}
      data-line-id={row.id}
      data-diff-flagged={row.flag}
      className={cn(
        "col-span-full grid min-h-[1lh] grid-cols-subgrid",
        row.flag ? cn(FLAG_GROUND[row.flag], FLAG_EDGE[row.flag]) : tone === "raw" ? "text-aside" : diffTone && GROUND[diffTone],
        row.focusable && "focus-inset",
      )}
    >
      {tone !== "raw" && <>
        {row.numbers.map((number, i) => <span key={i} className={cn(NUMBER, "py-(--row-py)", diffTone && EDGE[diffTone], i < columns - narrowColumns && "narrow:hidden")}>{number}</span>)}
        {gutter && <span aria-hidden="true" className={cn("select-none py-(--row-py) text-center font-mono", columns === 0 ? "ps-(--pad)" : narrowColumns === 0 && "narrow:ps-(--pad)", diffTone && EDGE[diffTone],
          signColour)}>{diffTone && SIGN[diffTone]}</span>}
      </>}
      <span className={cn("min-w-0 py-(--row-py) pe-(--pad)", tone === "raw" ? "col-span-full ps-(--pad)" : !columns && !gutter ? "ps-(--pad)" : patch && columns > 0 && "ps-2",
        wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre")}>
        {patch && diffTone && <span className={signColour}>{diffTone === "del" ? "-" : "+"}</span>}
        {/* An empty grid cell contributes no line break to a selection. */}
        {patch && !tone && row.text === "" ? <br /> : row.text}
      </span>
    </div>;
  };
  // The first column reaches from the frame's edge: its widest number starts at the room the viewer's head and headings
  // keep at the left (--pad, the surface's words' line), so a line's number lines up under the title; the others are a number and its room apart.
  return <div ref={frame} data-line-rows="" style={{ "--digits": `${String(widest).length}ch`,
    "--wide": `${numbers(columns)}${signFor(columns)} 1fr`, "--narrow": `${numbers(narrowColumns)}${signFor(narrowColumns)} 1fr` } as CSSProperties}
    className={cn("grid grid-cols-(--wide) font-mono text-sm [--pad:var(--pane-inset,--spacing(4))] [--row-py:0px] narrow:grid-cols-(--narrow)", !wrap && "w-max min-w-full", className)}>
    {parted
      ? Array.from({ length: partCount }, (_, at) => {
          const part = rows.slice(at * PART_LINES, (at + 1) * PART_LINES);
          return <div key={part[0]!.id} ref={element => { parts.current[at] = element; }} data-line-part=""
            style={{ "--height": `${part.length}lh` } as CSSProperties}
            // The first run is always drawn: a panel that is still rising would otherwise show its top lines a frame late.
            className={cn("col-span-full grid min-w-0 grid-cols-(--wide) narrow:grid-cols-(--narrow)",
              at > 0 && "[contain-intrinsic-block-size:auto_var(--height)] [content-visibility:auto]")}>
            {part.map(drawn)}
          </div>;
        })
      : rows.map(drawn)}
  </div>;
}

/** One side of a row side by side: its number in its file, its +/− and ground, its letters. */
export type Half = { number: number | null; tone?: "add" | "del"; flag?: "ng" | "ok"; text: ReactNode };
/** A row side by side: the old file's line at the left, the new one's at the right; null where that side has none. */
export type SideLine = { kind: "side"; id: string; left: Half | null; right: Half | null };

/**
 * A diff's lines side by side (a computer's split view), laid out as LineRows lays out its lines: each side its number,
 * its +/− and its letters, the two halves parted by a rule; a side with no line is filled grey. Lines wrap in their own
 * half; kept whole (`wrap` off), each half scrolls sideways by itself, and every row is one line high on both sides, so
 * the two stay level.
 */
export function SideRows({ rows, wrap, frame, className }: { rows: readonly (SideLine | Band)[]; wrap: boolean; frame?: Ref<HTMLDivElement>; className?: string }) {
  const widest = rows.reduce((most, row) => row.kind === "side" ? Math.max(most, row.left?.number ?? 0, row.right?.number ?? 0) : most, 0);
  const half = (side: Half | null, at: "left" | "right") => {
    const ground = side?.flag ? FLAG_GROUND[side.flag] : side?.tone ? GROUND[side.tone] : side ? "" : "bg-well";
    const number = side?.flag ? FLAG_GROUND[side.flag] : side?.tone ? EDGE[side.tone] : ground;
    const edge = wrap && at === "right" ? "border-s border-line" : "";
    return <>
      <span className={cn(NUMBER, number, edge, at === "left" && "ps-4", side?.flag && FLAG_EDGE[side.flag])}>{side?.number}</span>
      <span aria-hidden="true" className={cn("select-none text-center", number, side?.tone === "add" ? CHANGE_INK.added : side?.tone === "del" ? CHANGE_INK.removed : "")}>{side?.tone ? SIGN[side.tone] : " "}</span>
      <span data-diff-flagged={side?.flag} className={cn("min-w-0 pe-3", wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre", ground)}>{side?.text}</span>
    </>;
  };
  const digits = { "--digits": `${String(widest).length}ch` } as CSSProperties;
  if (!wrap) {
    const side = (at: "left" | "right") => <DiffCode wrap={false} className={at === "right" ? "border-s border-line" : undefined}>
      <div className={cn("grid w-max min-w-full", at === "left" ? "grid-cols-[calc(var(--digits)+1.5rem)_2ch_1fr]" : "grid-cols-[calc(var(--digits)+1rem)_2ch_1fr]")}>
        {rows.map(row => row.kind === "band"
          // A band runs across both: its words at the left, no wider than what is in sight there. Its height is set (a line,
          // its padding and its two rules), so the empty half at the right is as tall.
          ? <div key={row.id} data-line-band="" className={cn(BAND_SIDE, "h-[calc(1lh+--spacing(2)+2px)] w-0 min-w-full")}>{at === "left" && row.content}</div>
          : <div key={row.id} data-line-id={row.id} className="col-span-full grid h-[1lh] grid-cols-subgrid">{half(row[at], at)}</div>)}
      </div>
    </DiffCode>;
    return <div ref={frame} data-line-rows="" data-side-rows="" style={digits}
      className={cn("grid grid-cols-[repeat(2,minmax(0,1fr))] font-mono text-sm", className)}>{side("left")}{side("right")}</div>;
  }
  return <div ref={frame} data-line-rows="" data-side-rows="" style={digits}
    className={cn("grid grid-cols-[calc(var(--digits)+1.5rem)_2ch_1fr_calc(var(--digits)+1rem)_2ch_1fr] font-mono text-sm", className)}>
    {rows.map(row => row.kind === "band"
      ? <div key={row.id} data-line-band="" className={BAND_SIDE}>{row.content}</div>
      : <div key={row.id} data-line-id={row.id} className="col-span-full grid min-h-[1lh] grid-cols-subgrid">{half(row.left, "left")}{half(row.right, "right")}</div>)}
  </div>;
}

/**
 * A line's letters from `from` (1 past a diff row's +/-, 0 for a file's line): in its letters' colours (the spans, both
 * themes') and, on the words that changed, the changed ground. Spans and words that do not fit
 * the line leave its letters as they are.
 */
export function paint(line: string, spans: readonly DiffSpan[] | null, words: readonly (readonly [number, number])[] | null, changed: string, from: 0 | 1): ReactNode[] {
  const cuts = new Set([from, line.length]);
  const colour = (spans ?? []).filter(([start, end]) => start >= from && end <= line.length && start < end);
  const marked = (words ?? []).filter(([start, end]) => start >= from && end <= line.length && start < end);
  for (const [start, end] of [...colour, ...marked]) { cuts.add(start); cuts.add(end); }
  const at = [...cuts].sort((a, b) => a - b);
  const parts: ReactNode[] = [];
  for (let i = 0; i < at.length - 1; i++) {
    const start = at[i]!, end = at[i + 1]!;
    if (start >= end) continue;
    const span = colour.find(([from, to]) => from <= start && end <= to);
    const word = marked.some(([from, to]) => from <= start && end <= to);
    const letters = line.slice(start, end);
    parts.push(span || word ? <span key={start} className={cn(span && "text-(--code-light) dark:text-(--code-dark)", word && changed)}
      style={span ? { "--code-light": span[2], "--code-dark": span[3] } as CSSProperties : undefined}>{letters}</span> : letters);
  }
  return parts;
}
