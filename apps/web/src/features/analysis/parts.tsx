import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { InlineAgentMark } from "@/components/ui/agent-mark";
import { PRESS } from "@/components/ui/disclosure";
import { cn } from "@/lib/utils";
import { ReadFailure, ReadNote, useReadAppearance } from "@/components/ui/loadable";
import { useOfflineShown } from "@/data/reach";
import { Icon } from "@/components/ui/icon";
import { TextMark } from "@/components/ui/text-mark";
import { subscribeStep } from "@/state/history-step";
import { comparison, parts, type Kind } from "./format";
import type { AnalysisModel } from "@alpacawork/contract/analysis";
import { Shown } from "./today";

/**
 * A model as the analysis names it: its name as it is, then the effort it ran at, small and faint as a unit is, with
 * no brackets. The card writes it the same way (card-draw.ts).
 */
export const ModelName = ({ model }: { model: AnalysisModel }) =>
  <><InlineAgentMark model={model.name} />{model.name}{model.effort && <>{" "}<span className="text-xs text-soft">{model.effort}</span></>}</>;

/**
 * A breakdown's row by its name: a task no AI was given says so, a model is named as `ModelName` names it, any other
 * by its label, with the AI's mark before a model or (`agent`, a breakdown by agent) an agent. The tables and the list a
 * row opens name it so alike.
 */
export const rowName = (row: { label: string; model?: { name: string } | AnalysisModel; noOwnerRun?: true }, noAgent: string, agent = false): ReactNode =>
  row.noOwnerRun ? noAgent : row.model && "effort" in row.model ? <ModelName model={row.model} />
    : row.model || agent ? <><InlineAgentMark name={row.model ? undefined : row.label} model={row.model?.name} />{row.label}</>
    : row.label;

/** A small square of a chart's colour before a name: the legend and the name at once. */
export const Square = ({ className }: { className: string }) =>
  <i aria-hidden className={cn("me-1.5 inline-block size-2 flex-none rounded-mark", className)} />;

/** The height of a line among names and numbers, pressed or not, so the lines of a list keep one rhythm. */
export const LINE = "min-h-7 pointer-coarse:min-h-9";
/**
 * A line that is pressed as a whole, its name as much as its number, to its very ends: its ground reaches --hang past its
 * words. What it opens is said by the mark at its end: › goes on to something else (beside the page, or over it on a
 * phone), ⌄ opens in its place.
 */
export const PRESS_ROW = `hang group/open rounded-control text-start ${PRESS}`;
/** A number that opens its tasks where it stands apart from a line (a lead number, a table's cell): the same answer, › after it. */
export const OPEN = "group/open inline-flex items-baseline gap-0.5 whitespace-nowrap rounded-control -mx-1 px-1 " + PRESS;
/**
 * The › of what opens tasks: muted at rest, in ink while pointed at (`OPEN`'s group), centred on the capitals of the
 * number before it (TextMark); `type` is that number's size where it is not the line's own.
 */
export const OpenMark = ({ big, type }: { big?: boolean; type?: string }) =>
  <TextMark className={type}><Icon name="right" className={cn("flex-none text-muted group-hover/open:text-ink group-focus-visible/open:text-ink", big ? "size-4" : "size-3.5")} /></TextMark>;

/**
 * The room of OpenMark, kept where nothing opens: the numbers down a face end on one line, the mark's place past them.
 */
export const MarkRoom = ({ big }: { big?: boolean }) =>
  <i aria-hidden className={cn("inline-block flex-none", big ? "size-4" : "size-3.5")} />;

/**
 * A value with its unit drawn small beside it; pressed, it opens the tasks behind it. Its sizes are the analysis's
 * steps of type: a lead number (`big`, 36px), a row's number (20px), and one among names (`small`, 13px).
 */
export function Value({ kind, value, big, small, onOpen }: { kind: Kind; value: number | null; big?: boolean; small?: boolean; onOpen?: () => void }) {
  const written = value === null ? { value: "—", unit: "" } : parts(kind, value);
  const type = big ? "text-figure narrow:text-figure-compact" : small ? "text-base" : "text-xl";
  const body = <>
    <b className={cn("font-semibold tabular-nums", type)}>{written.value}</b>
    {written.unit && <span className="text-base text-muted">{written.unit}</span>}
  </>;
  // One that could open tasks but has none (0) keeps the room of the mark, so a column of numbers stays one column.
  if (!onOpen || !value) return <span className="inline-flex items-baseline gap-0.5 whitespace-nowrap">{body}{onOpen && <MarkRoom big={big} />}</span>;
  return <button type="button" onClick={onOpen} className={cn(OPEN, "pointer-coarse:min-h-9")}>{body}<OpenMark big={big} type={type} /></button>;
}

/**
 * The line under a number: the same span just before, and the gap; nothing when there is no span before to compare with.
 * A gap whose direction says better or worse (`better`: which way is better) is green that way and orange the other.
 */
export function Compare({ kind, value, previous, length, better }: { kind: Kind; value: number; previous: number | null; length: number; better?: "up" | "down" }) {
  const line = comparison(kind, value, previous, length);
  if (!line) return null;
  return <Before gap={line.gap && <span className={gapTone(value, previous!, better)}>{line.gap}</span>}>{line.before}</Before>;
}
/** The line under a number that tells the span before it and the gap to it: apart from the number that comes next. */
export const Before = ({ gap, children }: { gap?: ReactNode; children: ReactNode }) => <div className="mb-2 flex flex-wrap gap-x-2 text-xs text-soft">
  <span className="whitespace-nowrap">{children}</span>{gap && <b className="font-normal whitespace-nowrap text-muted">{gap}</b>}</div>;
/** The colour of a gap: green toward better, orange toward worse, grey when the direction says neither (or no change). */
export const gapTone = (value: number, previous: number, better?: "up" | "down") =>
  !better || value === previous ? "text-muted" : (value > previous) === (better === "up") ? "text-done" : "text-turn";

export const tip = (words: string) => ({ "data-tip": words, "aria-label": words });
/**
 * A button drawn as a mark: it says its value and opens what stands behind it. Where there is a pointer to say the value,
 * a press opens; under a finger a press says it, in a window that holds the way there (`way`).
 */
export const tipOpens = (words: string, way: string, open: () => void) => ({ ...tip(words), type: "button" as const, "data-tip-way": way, onClick: open });
/** For the box of marks that stand so close that a finger's reach of one lies over another: a press there is the nearest one's (`tipNearest`). */
export const TIP_NEAREST = { "data-tip-nearest": "" };
const TIP_PRESSED = "[data-tip-tap][data-tip],[data-tip-way]";
/** The mark a press is for: the one pressed, or among those of such a box the one whose middle is nearest. */
function tipNearest(pressed: HTMLElement | null, { clientX, clientY }: MouseEvent) {
  const box = pressed?.closest("[data-tip-nearest]");
  if (!box) return pressed;
  const away = (mark: HTMLElement) => {
    const { left, top, width, height } = mark.getBoundingClientRect();
    return Math.hypot(left + width / 2 - clientX, top + height / 2 - clientY);
  };
  return [...box.querySelectorAll<HTMLElement>(TIP_PRESSED)].reduce((near, mark) => away(mark) < away(near) ? mark : near, pressed!);
}
/** A way out of a window beside a mark. */
export const WAY = "group/open flex min-h-9 items-baseline gap-0.5 pt-1.5 whitespace-nowrap text-muted hover:text-ink";

/** Words that say themselves (`data-tip-cut`) have nothing to add while none of them is cut. */
const isWhole = (words: HTMLElement) => "tipCut" in words.dataset && [...words.children].every(piece => piece.scrollWidth <= piece.clientWidth);

/** The small window beside a mark, for every mark inside the analysis that says its value (`tip`, `tipOpens`). */
export function PointerTip({ root }: { root: HTMLElement | null }) {
  const [shown, setShown] = useState<{ mark: HTMLElement; words: string; x: number; top: number; bottom: number } | null>(null);
  const [touched, setTouched] = useState(false);
  const tip = useRef<HTMLDivElement>(null);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stay = () => { if (leaving.current) clearTimeout(leaving.current); leaving.current = null; };
  // Closing waits a moment, so the pointer can cross from a mark to its window (to scroll a tall one) without losing it.
  const hideSoon = () => { stay(); leaving.current = setTimeout(() => { leaving.current = null; setShown(null); }, TIP_LEAVE_MS); };
  useEffect(() => {
    if (!root) return;
    let mark: HTMLElement | null = null;
    const hide = () => { stay(); mark = null; setShown(null); };
    // A move to another step (Back, a row opened) takes away what it said: it was about what is no longer shown.
    const stopStep = subscribeStep(hide);
    const place = (next: HTMLElement) => {
      stay(); mark = next;
      const box = next.getBoundingClientRect();
      setShown({ mark: next, words: next.dataset.tip!, x: box.left + box.width / 2, top: box.top, bottom: box.bottom });
    };
    // The screen resized: the window is placed again by its mark where it now stands.
    const resized = () => { if (mark?.isConnected) place(mark); else if (mark) hide(); };
    addEventListener("resize", resized);
    const stop = () => { stay(); stopStep(); removeEventListener("resize", resized); };
    // Under a finger there is no pointing: a mark that says only its value (`data-tip-tap`) says it when pressed, and one
    // that opens (`data-tip-way`) says it before it opens. A press that no pointer made (a key, the window's way) opens it.
    const byFinger = matchMedia("(hover: none)").matches;
    setTouched(byFinger);
    if (byFinger) {
      const press = (event: MouseEvent) => {
        const at = event.target as Element | null;
        if (tip.current?.contains(at)) return;
        const pressed = at?.closest?.<HTMLElement>(TIP_PRESSED) ?? null;
        if (!pressed || pressed.dataset.tipWay && !event.detail) return hide();
        const next = tipNearest(pressed, event)!;
        if (next.dataset.tipWay) event.stopPropagation();
        place(next);
      };
      const scrolled = (event: Event) => { if (mark && !tip.current?.contains(event.target as Node)) hide(); };
      root.addEventListener("click", press, true);
      addEventListener("scroll", scrolled, true);
      return () => { stop(); root.removeEventListener("click", press, true); removeEventListener("scroll", scrolled, true); };
    }
    const over = (event: MouseEvent) => {
      const next = (event.target as Element | null)?.closest?.<HTMLElement>("[data-tip]");
      if (next?.dataset.tip && !isWhole(next)) place(next); else hideSoon();
    };
    // Leaving for the window itself keeps it (its own enter may come first, so this one must not undo it).
    const leave = (event: MouseEvent) => { if (!tip.current?.contains(event.relatedTarget as Node | null)) hideSoon(); };
    // A mark reached from the keys says its value too.
    const focused = (event: FocusEvent) => { const next = event.target as HTMLElement; if (next.dataset.tip && next.matches(":focus-visible")) place(next); };
    root.addEventListener("mouseover", over);
    root.addEventListener("mouseleave", leave);
    root.addEventListener("focusin", focused);
    root.addEventListener("focusout", hideSoon);
    return () => { stop(); root.removeEventListener("mouseover", over); root.removeEventListener("mouseleave", leave);
      root.removeEventListener("focusin", focused); root.removeEventListener("focusout", hideSoon); };
  }, [root]);
  if (!shown) return null;
  const { mark, ...said } = shown, way = touched ? mark.dataset.tipWay : undefined;
  return <TipBox {...said} tipRef={tip} onEnter={stay} onLeave={hideSoon}>
    {way && <button type="button" onClick={() => { setShown(null); mark.click(); }} className={WAY}>{way}<OpenMark /></button>}</TipBox>;
}
export const TIP_LEAVE_MS = 200;
/**
 * Where a small window stands, the one rule for all of them (the time band, the calendar, the charts): above its mark
 * where it fits, else under it, else on the side with more room, its height held to that room (the rest scrolls inside
 * it). It never reaches past the screen.
 */
export function tipPlace({ top, bottom, height, screen, margin = 4, gap = 6 }: { top: number; bottom: number; height: number; screen: number; margin?: number; gap?: number }) {
  const above = top - gap - margin, below = screen - bottom - gap - margin;
  if (height <= above) return { top: top - gap - height, maxHeight: null };
  if (height <= below) return { top: bottom + gap, maxHeight: null };
  return above > below ? { top: margin, maxHeight: Math.max(0, above) } : { top: bottom + gap, maxHeight: Math.max(0, below) };
}
/**
 * Where a day's window stands beside the bar pointed at (the same rule held sideways): right of it where it fits, else
 * left; level with the bar's top, moved up as far as it must to stay on the screen, its height held to the screen.
 */
export function tipBeside({ left, right, top, width, height, screenWidth, screenHeight, margin = 4, gap = 8 }: {
  left: number; right: number; top: number; width: number; height: number; screenWidth: number; screenHeight: number; margin?: number; gap?: number;
}) {
  const x = right + gap + width <= screenWidth - margin ? right + gap : Math.max(margin, left - gap - width);
  const room = screenHeight - 2 * margin;
  const y = Math.max(margin, Math.min(top, screenHeight - margin - Math.min(height, room)));
  return { left: x, top: y, maxHeight: height > room ? room : null };
}
/**
 * Where a pressed bin's window stands: over or under the bin, on the side with more room, centred on it and kept on the
 * screen, so the bins beside it stay in sight; only where neither side holds it, beside the bin (`tipBeside`).
 */
export function tipAround({ left, right, top, bottom, width, height, screenWidth, screenHeight, margin = 4, gap = 8 }: {
  left: number; right: number; top: number; bottom: number; width: number; height: number; screenWidth: number; screenHeight: number; margin?: number; gap?: number;
}) {
  const above = top - gap - margin, below = screenHeight - bottom - gap - margin;
  const x = Math.max(margin, Math.min(screenWidth - margin - width, (left + right) / 2 - width / 2));
  if (height <= Math.max(above, below)) return { left: x, top: above >= below ? top - gap - height : bottom + gap, maxHeight: null };
  return tipBeside({ left, right, top, width, height, screenWidth, screenHeight, margin, gap });
}
function TipBox({ words, x, top, bottom, tipRef, onEnter, onLeave, children }: { words: string; x: number; top: number; bottom: number; children?: ReactNode;
  tipRef: React.RefObject<HTMLDivElement | null>; onEnter: () => void; onLeave: () => void }) {
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const self = tipRef.current;
    if (!self) return;
    // Measured at the screen's left with no height held, so a mark near the right edge keeps the window its own width.
    self.style.maxHeight = ""; self.style.left = "0px";
    const width = self.offsetWidth, place = tipPlace({ top, bottom, height: self.offsetHeight, screen: innerHeight });
    self.style.left = `${Math.max(4, Math.min(innerWidth - width - 4, x - width / 2))}px`;
    self.style.top = `${place.top}px`;
    if (place.maxHeight !== null) self.style.maxHeight = `${place.maxHeight}px`;
    setScrolls(place.maxHeight !== null);
  }, [words, x, top, bottom, tipRef]);
  // One that scrolls or holds a way takes the pointer and the finger, so what is past its height or in it can be reached.
  return <div ref={tipRef} role="presentation" style={{ left: x, top }} onMouseEnter={onEnter} onMouseLeave={onLeave}
    className={cn("fixed z-(--layer-popover) max-w-[calc(100vw-8px)] overflow-y-auto overscroll-contain surface-raised rounded-control border border-line px-2 py-1 text-xs whitespace-pre-line shadow-float",
      !scrolls && !children && "pointer-events-none")}>{words}{children}</div>;
}

/** A read a part of the analysis draws from: its answer, or that it is on its way or could not be read. */
export type PartRead<T> = { data: T | undefined; isPlaceholderData: boolean; isError: boolean; error: Error | null; refetch: () => unknown };
/** Whether a read has its own answer for what is chosen now; a stand-in (a placeholder, the last choice's) is for an earlier one. */
const answered = (read: PartRead<unknown>) => read.data !== undefined && !read.isPlaceholderData;
/** Whether none of them is waited for any longer: each was answered or could not be read, or none can be, offline. */
export function useSettled(reads: readonly PartRead<unknown>[]) {
  const offline = useOfflineShown();
  return offline || reads.every(read => read.isError || answered(read));
}
/** `value` as it last stood while `now` held, or as it is until it did once: what is drawn from it changes when that does. */
export function useHeld<T>(value: T, now: boolean): T {
  const held = useRef<{ value: T; now: boolean } | null>(null);
  if (now || !held.current?.now) held.current = { value, now };
  return held.current.value;
}

/**
 * Every part of the analysis (the face, a breakdown, a list, a task's values) stands in its place by one rule, whatever
 * it waits for: drawn once every read has its own answer for what is chosen now. While another choice's answers come in,
 * what was drawn stands exactly as it was, its words and columns as much as its numbers (out of reach, `Shown`), and the
 * new one replaces it at once: nothing of one choice is ever drawn beside another's. Until it was drawn, its own shape
 * (`skeleton`), never nothing, so nothing is put in above what is drawn later; any read for what is chosen now that could
 * not be read said in its place as every read says it, with a way to ask again, even while an earlier one stands (it would
 * not be replaced); and, offline, what was never read said as the list of tasks says it (ReadNote), not a wait that cannot
 * end. A control whose choice is waited for stands outside the part, or reads its own value (`KeptSeg`), so it answers at once.
 */
export function ReadPart({ reads, skeleton, children }: { reads: readonly PartRead<unknown>[]; skeleton: ReactNode; children: (data: readonly unknown[]) => ReactNode }) {
  const offline = useOfflineShown();
  const current = reads.every(answered);
  const drawn = useHeld(current ? { node: children(reads.map(read => read.data)) } : null, current);
  const failed = current ? undefined : reads.find(read => read.isError);
  const appearance = useReadAppearance(drawn !== null && !failed);
  if (failed) return <ReadFailure error={failed.error} retry={() => {
    for (const read of reads) if (read.isError || !answered(read)) void read.refetch();
  }} />;
  if (drawn) return <Shown current={current} className={appearance.className}>{drawn.node}</Shown>;
  if (offline) return <ReadNote kind="absent" />;
  return <div data-first-read className="contents">{skeleton}</div>;
}

/**
 * Parts that one choice changes together (a tab under its filters): they stand as they were drawn until every one of
 * `reads` is settled for the new `choice`, then change at once, so none of them goes, comes or moves before the others.
 * What changes without the choice (a table's order, a part unfolded) is drawn as it comes. A read that failed, or cannot
 * be made offline, is waited for no longer: its part says so (`ReadPart`).
 */
export function ReadTogether({ choice, reads, children }: { choice: readonly unknown[]; reads: readonly PartRead<unknown>[]; children: ReactNode }) {
  const settled = useSettled(reads);
  const chosen = JSON.stringify(choice);
  const drawn = useRef<{ chosen: string; node: ReactNode } | null>(null);
  if (!drawn.current || drawn.current.chosen === chosen || settled)
    drawn.current = { chosen, node: children };
  return <Shown current={drawn.current.chosen === chosen}>{drawn.current.node}</Shown>;
}

/**
 * Where an answer is drawn: one not read for what is chosen now (`Answer.current`) is dimmed and out of reach until the
 * current one comes, so a press never opens something other than what is shown.
 */
export { Shown } from "./today";
