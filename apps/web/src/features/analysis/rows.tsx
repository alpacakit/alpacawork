import type { DrilldownSelection } from "./place";
import type { LaunchFilter } from "./series";
import { openHarnessChanges } from "./open";
import { isTokenUnit } from "@/domain/tokens";
import { createContext, Fragment, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useNarrow, useViewStore } from "@/state/view-store";
import { subscribeStep } from "@/state/history-step";
import { daysBetween, dayLabel, format, splitFigure, inUnit, monthLabel, numberText, spanLabel, ticks, unitOf, weekday } from "./format";
import { axisLabels } from "./charts";
import { useWidthBucket } from "@/lib/element-width";
import { LINE, MarkRoom, OpenMark, PRESS_ROW, tipAround, WAY } from "./parts";
import { PRESS } from "@/components/ui/disclosure";
import { ANALYSIS_GRID, ANALYSIS_GRID_BODY, ANALYSIS_LEADS, ANALYSIS_ROW } from "@/components/ui/skeleton";
import { Icon } from "@/components/ui/icon";
import { KIND_ICON, KIND_INK, kindLabel } from "@/features/change-history/format";
import { TextMark } from "@/components/ui/text-mark";
import type { Bucket, Group, ListSet, ListValue } from "./contract";

/**
 * The analysis laid out on one grid: 12 columns, 24px apart (a phone stacks them). A row gives its left 3 columns to a
 * name and its numbers and its right 9 to a chart; every chart of a group stands on the same days, so one day can be
 * read down all of them. Pointed at, a day lights in every chart of the group, and one small window beside it says
 * every row's value for it.
 */
export type Bin = { from: string; to: string; complete: boolean };
type Days = { from: string; to: string };

/**
 * The rows' grid: the left (names and numbers) and the chart. On a wide page the left is as wide as one of the four lead
 * numbers above (a quarter, less their gaps); narrower (a window beside it), a third. Below 36rem the chart and its
 * legend stack so each has room to be read.
 */
export const GRID = ANALYSIS_GRID;
const LEFT = "col-start-1";

/** Four numbers across the top, three columns each; on a phone two by two. */
export function Leads({ children }: { children: ReactNode }) {
  // Each number spans four shared rows (its name, value, its note, the span before), so neighbours' lines stand
  // level even where one of them wraps; a phone's second pair stands a step below the first.
  return <div className={ANALYSIS_LEADS}>{children}</div>;
}

/**
 * A lead number: its name, the value large on a line of one least height (the four share each line's height, so they stand
 * level), what the value holds that reads otherwise (`note`, as the tokens' cache) and the span before. The lines after
 * the value are in one small type.
 */
export function Lead({ name, value, note, compare }: { name: ReactNode; value: ReactNode; note?: ReactNode; compare?: ReactNode }) {
  return <div className="row-span-4 grid min-w-0 grid-rows-subgrid pb-0.5">
    {/* On a phone a name takes the small step so it stays on one line in a half column; where it still cannot (narrow
        panes, longer languages) it breaks in balanced phrases and stands on the number under it. */}
    <div className="flex min-w-0 flex-wrap items-end text-base text-balance text-muted [word-break:auto-phrase] narrow:text-sm">{name}</div>
    <div className="mt-1 flex min-w-0 flex-wrap content-start items-center gap-x-5 gap-y-1 narrow:gap-x-3">{value}</div>
    <div className="mt-2 min-w-0 text-xs text-soft">{note}</div>
    {/* Its line stays where there is no span before to compare with, so a change of span moves nothing below. */}
    {compare !== undefined && <div className="mt-0.5 min-h-lh min-w-0 text-xs">{compare}</div>}
  </div>;
}

/**
 * A part of a row's whole: its colour, name and number, its share of the whole where it means something, and the tasks
 * a press on it opens (`onOpen`; the whole line is the way in, its name as much as its number).
 */
export type PartItem = { color: string; name: string; value: ReactNode; share?: ReactNode; onOpen?: () => void; index?: number };
type LineName = { name: string; color?: string };
type LegendLine = LineName & { value: ReactNode; gap?: ReactNode; base?: ReactNode };
type Lines<T> = T | T[];
const linesOf = <T,>(lines: Lines<T> | undefined): T[] => Array.isArray(lines) ? lines : lines ? [lines] : [];
/**
 * The parts of a row's whole, then the row's per-task line (─●), its value and its gap to the span before (or, for a
 * day, its base under it). One grid for the span's numbers and a day's alike: the name, then the number at the end of a
 * column of its own, then what goes beside it (under the name where the column is narrow). The two number columns are as wide as the widest that any row of the
 * group says on any day (`--part-value`, `--part-share`, measured by ChartGroup from the span's numbers and each row's
 * room), so the numbers stand in one column down the rows and do not move when a day is pointed at.
 */
export function Parts({ items = [], line }: { items?: PartItem[]; line?: Lines<LegendLine> }) {
  const row = cn("col-span-3 grid grid-cols-subgrid content-center items-baseline", LINE);
  // Where the column is too narrow for a name beside its numbers (under 13rem: a window under about 900px), each name
  // takes a line of its own and its numbers stand under it, in the same two columns.
  const name = "flex min-w-0 items-baseline text-muted [overflow-wrap:anywhere] [word-break:auto-phrase] @max-[13rem]:col-span-3";
  const value = "justify-self-end ps-2 text-end whitespace-nowrap @max-[13rem]:col-start-2";
  // What goes beside the number, then the mark of a part that opens, so every mark stands at the row's end. Its room
  // before it is its words' own: a row that says nothing here keeps only the mark's.
  const beside = (words: ReactNode, mark: ReactNode, look?: string) =>
    <span data-part-col="share" className="inline-flex items-baseline gap-0.5 justify-self-end text-end whitespace-nowrap">
      <span className={cn("ps-2 text-xs empty:p-0", look)}>{words}</span>{mark}</span>;
  return <div className="@container mt-3 text-base">
    <div className="grid w-full grid-cols-[minmax(0,1fr)_var(--part-value,auto)_var(--part-share,auto)]">
      {items.map(item => {
        const cells = <>
          <span className={name}>{item.color && <TextMark className="me-2"><i aria-hidden className={cn("inline-block size-2 flex-none rounded-mark", item.color)} /></TextMark>}<PartName>{item.name}</PartName></span>
          <span data-part-col="value" className={value}>{item.value}</span>
          {beside(item.share, item.onOpen ? <OpenMark /> : <MarkRoom />, "text-soft tabular-nums")}
        </>;
        // A part that opens its tasks: the whole line takes the press and the keys, as one way in.
        return item.onOpen ? <button key={item.name} type="button" data-part-index={item.index} onClick={item.onOpen}
          className={cn(row, PRESS_ROW)}>{cells}</button>
          : <div key={item.name} className={row}>{cells}</div>;
      })}
      {linesOf(line).map((item, index) => <Fragment key={item.name}>
        <div className={cn(row, index === 0 && items.length > 0 && "mt-2")}>
          <span className={name}><LineMark color={item.color} />{item.name}</span>
          <span data-part-col="value" className={value}>{item.value}</span>
          {beside(item.gap, <MarkRoom />)}
        </div>
        {item.base && <span className="col-span-3 ps-6 text-xs text-soft">{item.base}</span>}
      </Fragment>)}
    </div>
  </div>;
}

/**
 * A part's name. An identifier (a model's name: letters and marks without a space) stays on one line, and where that is
 * too short it is cut before its last piece, so names that differ only there (`-5-5`, `-5-6`) still tell apart; pointed
 * at while cut, it says itself whole. Words wrap.
 */
function PartName({ children: name }: { children: string }) {
  if (!/^[\x21-\x7e]+$/.test(name)) return name;
  const end = identifierEnd(name);
  return <span data-tip={name} data-tip-cut="" className="flex min-w-0 whitespace-nowrap">
    <span className="truncate">{name.slice(0, end)}</span>{end < name.length && <span className="flex-none">{name.slice(end)}</span>}</span>;
}
/** Where an identifier's last piece begins: at the first mark among its last 8 letters, or at its very end. */
export function identifierEnd(name: string) {
  const from = Math.max(1, name.length - 8), mark = name.slice(from).search(/[-_:/[]/);
  return mark < 0 ? name.length : from + mark;
}

/**
 * The widths of the parts' number columns: the widest each takes in the group, the live legend over a row left out (it
 * says one of the days its row's room already holds). Measured again only when what the cells say has changed (their
 * words are read without laying the page out) or when `force`d (the group's width or type changed); every width is read
 * before any is written. They are written on the rows' lefts (`data-part-room`), the only places that read them, and
 * only where they move: the charts beside them, most of the page, are not styled again for them.
 */
const measuredParts = new WeakMap<HTMLElement, { said: string; widths: Record<"value" | "share", string> }>();
function measureParts(root: HTMLElement, force = false) {
  const cells = [...root.querySelectorAll<HTMLElement>("[data-part-col]")].filter(cell => !cell.closest("[data-day-legend]"));
  const said = cells.map(cell => `${cell.dataset.partCol}\u0000${cell.textContent}`).join("\u0001");
  let measured = measuredParts.get(root);
  if (force || measured?.said !== said) {
    const most: Record<string, number> = { value: 0, share: 0 };
    for (const cell of cells) most[cell.dataset.partCol!] = Math.max(most[cell.dataset.partCol!] ?? 0, cell.getBoundingClientRect().width);
    const width = (column: string) => most[column] ? `${Math.ceil(most[column]!)}px` : "auto";
    measuredParts.set(root, measured = { said, widths: { value: width("value"), share: width("share") } });
  }
  // A left drawn since the words were measured (a day's legend) takes them too.
  for (const room of root.querySelectorAll<HTMLElement>("[data-part-room]"))
    for (const column of ["value", "share"] as const)
      if (room.style.getPropertyValue(`--part-${column}`) !== measured.widths[column]) room.style.setProperty(`--part-${column}`, measured.widths[column]);
}

/**
 * A row of the grid: a rule above it, its name and numbers on the left, its chart on the right. On a computer, while a
 * day of its chart (`row`, its number in the group) is pointed at or chosen from the keys, the left says that day in
 * place of the span: it is the chart's legend, and its parts open that day's tasks. The span's numbers keep their room,
 * so nothing below moves. The day stays while the pointer or the focus is within the row (straight from the chart to
 * its legend), and goes when they leave it.
 */
export function Row({ row, left, children, className }: { row?: number; left: ReactNode; children?: ReactNode; className?: string }) {
  const group = useContext(GroupContext);
  const leave = (to: EventTarget | null) => {
    const pointed = group?.pointedNow();
    if (!group || group.narrow || row === undefined || pointed?.row !== row) return;
    if (to instanceof Node && (self.current?.contains(to) || to instanceof Element && to.closest("[data-day-column]"))) return;
    group.point(null);
  };
  const self = useRef<HTMLDivElement>(null);
  return <div ref={self} data-row={row} className={cn(GRID, ANALYSIS_ROW, className)}
    onMouseLeave={event => leave(event.relatedTarget)} onBlur={event => leave(event.relatedTarget)}>
    {/* Each in its own place on the grid, so the day's legend (placed over the left) moves neither. The left holds,
        from the first, the room of the tallest of the span's numbers and every day's legend (each unseen but the one
        shown), so pointing at a day never makes the row taller nor runs it into the next. */}
    <RowSpanLeft row={row} left={left} />
    {children && <div className={cn("relative", ANALYSIS_GRID_BODY)}>{children}{row === 0 && <ChangeTip />}</div>}
    {/* After the chart, so the keys go from the chart to its day's parts; drawn over the left's room. Escape there
        lets go of the day and gives the focus to the chart. */}
    <RowDayOverlay row={row} />
  </div>;
}

function RowSpanLeft({ row, left }: { row?: number; left: ReactNode }) {
  const group = useContext(GroupContext), pointed = useContext(PointedRowContext);
  const active = !!group && !group.narrow && row !== undefined && pointed?.row === row;
  return <div data-part-room="" className={cn(LEFT, "row-start-1 grid min-w-0")}>
    <div className={cn("col-start-1 row-start-1 min-w-0", active && "invisible")}>{left}</div>
    {group && !group.narrow && row !== undefined && group.rows[row] && <LegendRoom say={group.rows[row]!} names={group.names} />}
  </div>;
}

function RowDayOverlay({ row }: { row?: number }) {
  const group = useContext(GroupContext), pointed = useContext(PointedRowContext);
  const day = group && !group.narrow && row !== undefined && pointed?.row === row ? pointed.at : null;
  if (day === null || !group) return null;
  return <div data-part-room="" style={group.partStyle()} className={cn(LEFT, "relative row-start-1 min-w-0")}
    onKeyDown={event => { if (event.key !== "Escape") return; event.preventDefault(); group.point(null); group.chartOf(row!)?.focus({ preventScroll: true }); }}>
    <DayLegend say={group.rows[row!]!} at={day} day={group.dayName(day)} onList={list => group.openDay(list)} />
  </div>;
}

/**
 * The room a row keeps: one legend, unseen and out of reach, in the left's place, made of the widest words each of its
 * lines takes on any day (`legendRoom`). Each line of a legend is a line of its own, and wider words never make one
 * shorter, so it is as tall as the tallest day's. Made when the row's days or what it says change, never as a day is
 * chosen.
 */
const LegendRoom = memo(function LegendRoom({ say, names }: { say: RowSay; names: string[] }) {
  const room = legendRoom(say, names);
  return <div aria-hidden inert className="invisible col-start-1 row-start-1 min-w-0">
    <DayLegend still say={room.say} at={0} day={room.day} onList={() => {}} /></div>;
}, (a, b) => a.say === b.say && a.names === b.names);

/** How wide words stand: a full-width letter (Japanese, Chinese) as two. */
const breadth = (words: string) => {
  let sum = 0;
  for (let i = 0; i < words.length; i++) {
    const code = words.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < words.length) { sum += 1; i++; continue; }
    sum += code >= 0x2e80 && code <= 0xffef ? 2 : 1;
  }
  return sum;
};
const widest = (all: string[]) => {
  let most = "", room = 0;
  for (const words of all) { const each = breadth(words); if (each > room) { most = words; room = each; } }
  return most;
};
/** A row's legend made of the widest words each of its lines takes over its days (`names`): its room. */
export function legendRoom(say: RowSay, names: string[]): { day: string; say: Omit<RowSay, "line"> & { line: RowLine[] } } {
  const days = names.map((_, at) => at);
  const parts = days.map(at => say.parts?.(at) ?? []);
  const count = Math.max(0, ...parts.map(each => each.length));
  const room = Array.from({ length: count }, (_, index) => {
    const of = parts.map(each => each[index]).filter(part => !!part);
    return { color: of[0]?.color ?? "", name: widest(of.map(part => part.name)), value: widest(of.map(part => part.value)),
      share: of.some(part => part.share) ? widest(of.map(part => part.share ?? "")) : undefined,
      list: of.find(part => part.list)?.list };
  });
  const line = linesOf(say.line).map(({ value, base, ...item }) => {
    const width = widest(days.map(value)), baseWidth = base && widest(days.map(base));
    return { ...item, value: () => width, base: baseWidth === undefined ? undefined : () => baseWidth };
  });
  const total = widest(days.map(at => say.total(at)));
  return { day: widest(names), say: { name: say.name, total: () => total, parts: () => room, line } };
}

/** A row's name, in the small grey type of every name. */

/* ── one group of charts on the same days: what is pointed at, and the window that says it ── */
/**
 * What a row says of one of its days, in the window beside it: the row's name and total, its parts in the colours it
 * draws them in (with their share where it means something), its per-task line and that line's base, and the tasks a
 * press opens (`list`, for the bin's days).
 */
type RowLine = LineName & { value: (at: number) => string; base?: (at: number) => string };
export type RowSay = {
  name: string; total: (at: number) => string;
  /** Its parts, each with the tasks of that part a press opens (`list`, for the bin's days). */
  parts?: (at: number) => { color: string; name: string; value: string; share?: string; list?: (bin: Bin) => DayList }[];
  line?: Lines<RowLine>;
  list?: (bin: Bin, at: number) => DayList | null;
};
/** The tasks behind a row on one bin: its list, for the bin's days (`from`–`to`). */
export type DayList = { drill: DrilldownSelection; from: string; to: string } | { set: ListSet; value: ListValue | null; group?: Group | null; member?: string | null; from: string; to: string; filter?: LaunchFilter | null };
type Box = { left: number; right: number; top: number; bottom: number };
/** The day pointed at, its row, and (under a finger) the box of the bin pressed, the window's place. */
type Pointed = { at: number; row: number; box: Box | null };
/** The kinds of the harness's settings whose changes the charts say, in this order. */
export const CHANGED_KINDS = ["policy", "model-rule", "check", "automation"] as const;
export type ChangeCount = { kind: typeof CHANGED_KINDS[number]; count: number };
/** What changed on each day (YYYY-MM-DD; a day without a change is absent); "reading" until read, "failed" when it could not be. */
export type DayChanges = ReadonlyMap<string, readonly ChangeCount[]> | "reading" | "failed";
/** Every kind that changed, with the most settings of it that did on a day. */
const mostChanges = (changes: ReadonlyMap<string, readonly ChangeCount[]>) => CHANGED_KINDS.flatMap(kind => {
  const count = Math.max(0, ...[...changes.values()].map(of => of.find(each => each.kind === kind)?.count ?? 0));
  return count ? [{ kind, count }] : [];
});
const changesOn = (changes: DayChanges | undefined, day: string): readonly ChangeCount[] => typeof changes === "object" && changes.get(day) || [];
/** The ground of days on which nothing was on record yet: nothing drawn there means nothing. */
const UNRECORDED = "bg-[repeating-linear-gradient(135deg,var(--line)_0_1px,transparent_1px_6px)]";
/**
 * What the group's charts are drawn from, the same while a day is pointed at, so pointing redraws none of their bars.
 * `pointedNow`: the day pointed at as of now, for what a key or a press does.
 */
type GroupState = { bins: Bin[]; span: Days; bucket: Bucket; rows: RowSay[]; narrow: boolean; stacked: boolean;
  pointedNow: () => Pointed | null; dayName: (at: number) => string; names: string[]; openDay: (list: (bin: Bin) => DayList) => void;
  /** Shows a day (null: none) at once, dropping a day waiting to be shown. */
  point: (at: number | null, row?: number, box?: Box) => void;
  /** Shows a day after a moment (the pointer passing on its way to the legend), unless anything else comes first. */
  pointSoon: (at: number, row: number) => void; cancel: () => void;
  press: (at: number, row: number, part?: number) => void;
  /** Whether a press there opens a list (`press`). */
  opens: (at: number, row: number, part?: number) => boolean; chartOf: (row: number) => HTMLElement | null;
  partStyle: () => CSSProperties | undefined };
const GroupContext = createContext<GroupState | null>(null);
const ChangesContext = createContext<DayChanges | undefined>(undefined);
/** Provides the changes independently so their arrival redraws only what says them, not the charts' bars. */
export function ChartChanges({ value, children }: { value: DayChanges; children: ReactNode }) {
  return <ChangesContext value={value}>{children}</ChangesContext>;
}
/** The kinds that changed on a day and how many settings of each did, in a line that wraps between kinds. */
function ChangeCounts({ of, className }: { of: readonly ChangeCount[]; className?: string }) {
  const { t } = useTranslation("changes");
  return <span className={cn("flex flex-wrap items-baseline gap-x-3 text-sm", className)}>{of.map(({ kind, count }) =>
    <span key={kind} className="flex items-baseline whitespace-nowrap text-muted"><TextMark className="me-1"><Icon name={KIND_ICON[kind]} className={cn("size-3.5", KIND_INK[kind])} /></TextMark>
      {kindLabel(t, kind)}<b className="ms-1 font-semibold text-ink tabular-nums">{count}</b></span>)}</span>;
}
/**
 * What changed in the harness on the day pointed at (a computer's), over the row's charts, straight above the day so the
 * pointer goes up into it: pressed, it opens those changes. Where the charts' top is scrolled away it stays in sight,
 * over them. Nothing stands there on a day without a change.
 */
function ChangeTip() {
  const group = useGroup(), pointed = useContext(PointedRowContext), changes = useContext(ChangesContext);
  const { t } = useTranslation("analysis");
  if (group.narrow || !pointed) return null;
  const day = group.bins[pointed.at]!.from, of = changesOn(changes, day), place = (pointed.at + 0.5) / group.bins.length * 100;
  if (!of.length) return null;
  return <div className="pointer-events-none absolute inset-0 z-3"><div className="sticky top-[calc(var(--stick-top,0px)+--spacing(20))]">
    <button type="button" data-change-tip="" onClick={() => openHarnessChanges(day)} style={{ left: `${place}%`, transform: `translateX(-${place}%)` }}
      onKeyDown={event => { if (event.key !== "Escape") return; event.preventDefault(); group.chartOf(pointed.row)?.focus({ preventScroll: true }); group.point(null); }}
      className="group/open surface-raised pointer-events-auto absolute bottom-full flex w-max max-w-full cursor-pointer items-baseline gap-3 rounded-box border border-lit-line px-3 py-1.5 text-start text-sm shadow-float">
      <span className="whitespace-nowrap text-ink">{t("change.title")}</span><ChangeCounts of={of} /><OpenMark /></button>
  </div></div>;
}
/**
 * The day pointed at, split into hover (`hovered`/`chosen`, read by Dots) and the settled row legend
 * (`PointedRowContext`, read only by each row's left column) so passing over bins redraws neither charts nor legends.
 */
type PointedState = { hovered: number | null; chosen: number | null };
const PointedContext = createContext<PointedState>({ hovered: null, chosen: null });
const PointedRowContext = createContext<Pointed | null>(null);
const usePointed = () => useContext(PointedContext);

/**
 * The charts drawn on the same days (`bins`), and what each row says of a day (`rows`, by the row's number). A day is
 * read, never chosen, from a chart. On a computer nothing is laid over the charts: the day pointed at lights its column
 * through every row and the pointed row's left says that day; a press opens that row's tasks of that day, or, on a
 * part of a stacked bar, that part's. Under a finger a press opens a window over or under the bin that says the day and
 * leads to its tasks. The span changes only from the period's switch. Between two charts the row last pointed at
 * stays. Another step of time, a scroll or a move to another step lets go of the day.
 */
export function ChartGroup({ bins, span, today, bucket, rows, open, apart, children }: {
  /** Its charts do not fill the rows' right: each has day columns of its own. */
  apart?: boolean;
  bins: Bin[]; span: Days; today: string; bucket: Bucket; rows: RowSay[]; open: (list: DayList) => void; children: ReactNode;
}) {
  const [pointed, setPointed] = useState<Pointed | null>(null);
  // The day the pointer is passing over while the legend's day waits for it (`pointSoon`): the band stands on it.
  const [passing, setPassing] = useState<number | null>(null);
  const narrow = useNarrow();
  const binName = useBinName();
  // The one place that says which day is shown. The last thing done wins, on the whole screen: a day waiting for the
  // pointer (`pointSoon`) is dropped by any other change here and by any input that is not the pointer's anywhere (a
  // key, a move of the focus, a scroll or a wheel), and by another span or step of time.
  const waiting = useRef<ReturnType<typeof setTimeout> | null>(null);
  // One function for the whole life of the group, so the listeners it adds are the ones it takes away whichever render
  // drops the day.
  const [cancel] = useState(() => {
    const drop = () => {
      setPassing(null);
      if (!waiting.current) return;
      clearTimeout(waiting.current); waiting.current = null;
      for (const kind of OTHER_INPUT) removeEventListener(kind, drop, true);
    };
    return drop;
  });
  useEffect(() => cancel, []);
  const show = (at: number | null, row = -1, box?: Box) => setPointed(previous => {
    if (at === null) return null;
    // Between two charts the row last pointed at stays; the same day and row stay as they are.
    const next = row >= 0 ? row : previous?.row ?? 0;
    return previous && previous.at === at && previous.row === next ? previous : { at, row: next, box: box ?? null };
  });
  const point = (at: number | null, row = -1, box?: Box) => { cancel(); show(at, row, box); };
  const pointSoon = (at: number, row: number) => {
    cancel();
    setPassing(at);
    waiting.current = setTimeout(() => { cancel(); show(at, row); }, INTENT_MS);
    for (const kind of OTHER_INPUT) addEventListener(kind, cancel, true);
  };
  const close = () => point(null);
  useLayoutEffect(() => subscribeStep(close), []);
  // The days are other days now (another step of time, another span of record): what was pointed at is gone.
  const days = `${bucket}:${bins.length}:${bins[0]?.from ?? ""}`;
  useLayoutEffect(close, [days]);
  useLayoutEffect(cancel, [span.from, span.to]);
  useEffect(() => {
    if (!pointed) return;
    addEventListener("scroll", close, true);
    // Under a finger the window stays until a press elsewhere (its own way into the tasks is inside it).
    const away = (event: PointerEvent) => { if (!(event.target as Element | null)?.closest?.("[data-day-column], [data-day-window]")) close(); };
    if (narrow) addEventListener("pointerdown", away, true);
    return () => { removeEventListener("scroll", close, true); removeEventListener("pointerdown", away, true); };
  }, [pointed, narrow]);
  const self = useRef<HTMLDivElement>(null);
  const [narrowPane, setNarrowPane] = useState(false), stacked = narrowPane || !!apart;
  // The first resize observation has the group's layout. Later commits also measure when the chart content changes
  // (never when only the hovered day moves).
  useLayoutEffect(() => {
    const root = self.current;
    if (root && measuredParts.has(root)) measureParts(root);
  }, [bins, span, bucket, rows, narrow, children]);
  useLayoutEffect(() => {
    const root = self.current;
    if (!root) return;
    let width: number | undefined;
    const watch = new ResizeObserver(([entry]) => {
      const next = entry!.contentRect.width;
      // Growing or replacing the charts can change the group's height without affecting the number columns.
      if (next === width) return;
      width = next;
      // The same container query as the row grid decides where day columns can receive the pointer.
      if (!narrow) setNarrowPane(getComputedStyle(root).getPropertyValue("--analysis-stacked") === "1");
      measureParts(root, true);
    });
    watch.observe(root);
    // Only type still loading can change the widths already measured during the first drawing.
    let live = true;
    if (document.fonts?.status === "loading")
      void document.fonts.ready.then(() => { if (live) measureParts(root, true); });
    return () => { live = false; watch.disconnect(); };
  }, [narrow]);
  const chartOf = (row: number) => self.current?.querySelector<HTMLElement>(`[data-row="${row}"] [data-chart-row]`) ?? null;
  // A list gives the focus back to what opened it, as every window does (Layers: only when the focus was in it or is
  // gone, never taking it from where the person moved it). What opens a list from here is a chart: it takes the focus
  // as the list opens (pressed with the pointer too), so the focus comes back to it; given back to it, the focus goes
  // on to what in it opened the list, the same part of the same day's legend (the day shown again). On a phone nothing
  // of it is left to take the focus: the day's window opens again with the focus on what opened the list.
  type Opener = { at: number; row: number; part: number | "list" | null; box: Box | null };
  const opener = useRef<Opener | null>(null), refocus = useRef<Opener | null>(null);
  const remember = (at: number, row: number) => {
    const from = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const part = from?.closest<HTMLElement>("[data-part-index]")?.dataset.partIndex, list = !!from?.closest("[data-window-list]");
    const ours = !!from && (!!self.current?.contains(from) || !!from.closest("[data-day-window]"));
    opener.current = { at, row, part: ours && part !== undefined ? Number(part) : ours && list ? "list" : null, box: now.current?.box ?? null };
    if (!narrow) chartOf(row)?.focus({ preventScroll: true });
  };
  const layerOpen = useViewStore(state => !!(state.analysis?.list || state.analysis?.drill));
  useLayoutEffect(() => {
    const back = opener.current;
    if (layerOpen || !back) return;
    opener.current = null;
    // After the step that closed the list (a step lets go of the day) and after the focus was given back.
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      const given = narrow ? !active || active === document.body : active === chartOf(back.row);
      if (!given || back.part === null) return;
      refocus.current = back;
      point(back.at, back.row, back.box ?? undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [layerOpen]);
  useLayoutEffect(() => {
    const back = refocus.current;
    if (!back) return;
    refocus.current = null;
    const within = narrow ? "[data-day-window]" : `[data-row="${back.row}"] [data-day-legend]`;
    const target = back.part === "list" ? "[data-window-list]" : `[data-part-index="${back.part}"]`;
    const host = narrow ? document : self.current;
    host?.querySelector<HTMLElement>(`${within} ${target}`)?.focus({ preventScroll: true });
  }, [pointed]);
  const listOf = (at: number, row: number) => rows[row]?.list?.(bins[at]!, at) ?? null;
  // A part of a stacked bar opens that part's tasks of the day; elsewhere the column opens the row's.
  const pressed = (at: number, row: number, part?: number) => {
    const ofPart = part === undefined ? undefined : rows[row]?.parts?.(at)[part]?.list;
    return ofPart ? ofPart(bins[at]!) : listOf(at, row);
  };
  const press = (at: number, row: number, part?: number) => {
    const list = pressed(at, row, part);
    if (list) { remember(at, row); close(); open(list); }
  };
  const shown = pointed && bins[pointed.at] && rows[pointed.row] ? pointed : null;
  const now = useRef(shown);
  now.current = shown;
  const listDays = useViewStore(state => state.analysis?.drill?.days ?? state.analysis?.list?.days ?? null);
  const chosen = listDays ? bins.findIndex(bin => bin.from === listDays.from && bin.to === listDays.to) : -1;
  // The days' names, made when the days change (not as a day is chosen).
  const { i18n } = useTranslation();
  const names = useMemo(() => bins.map(bin => binName(bin, today)), [bins, today, i18n.language]);
  const dayName = (at: number) => names[at]!;
  // A row's room (legendRoom) is made once for its days and words, not again at each day a finger steps to.
  const rooms = useMemo(() => new WeakMap<RowSay, ReturnType<typeof legendRoom>>(), [names]);
  const roomOf = (say: RowSay) => { let room = rooms.get(say); if (!room) rooms.set(say, room = legendRoom(say, names)); return room; };
  const openDay = (list: (bin: Bin) => DayList) => { const day = now.current; if (!day) return; remember(day.at, day.row); close(); open(list(bins[day.at]!)); };
  // What the day chosen says, read out as it changes (the keys move it a day at a time).
  const changes = useContext(ChangesContext), { t: changeWords } = useTranslation("changes"), { t } = useTranslation("analysis");
  const changed = shown ? changesOn(changes, bins[shown.at]!.from) : [];
  const said = shown ? [dayName(shown.at), rows[shown.row]!.name, rows[shown.row]!.total(shown.at),
    ...(rows[shown.row]!.parts?.(shown.at) ?? []).map(part => `${part.name} ${part.value}`),
    ...linesOf(rows[shown.row]!.line).map(line => `${line.name} ${line.value(shown.at)}`),
    ...changed.length ? [t("change.title"), ...changed.map(({ kind, count }) => `${kindLabel(changeWords, kind)} ${count}`)] : []].join(", ") : "";
  // What the charts are drawn from changes with their days and rows, not with the day pointed at; what acts reads the
  // latest of the group through `acts`, so the one value stays the same while a day is pointed at.
  const acts = useRef({ point, pointSoon, press, pressed, openDay });
  acts.current = { point, pointSoon, press, pressed, openDay };
  const partStyle = (): CSSProperties | undefined => {
    const widths = self.current && measuredParts.get(self.current)?.widths;
    return widths ? { "--part-value": widths.value, "--part-share": widths.share } as CSSProperties : undefined;
  };
  const group = useMemo<GroupState>(() => ({ bins, span, bucket, rows, narrow, stacked, names, dayName: (at: number) => names[at]!,
    pointedNow: () => now.current, cancel, chartOf: (row: number) => self.current?.querySelector<HTMLElement>(`[data-row="${row}"] [data-chart-row]`) ?? null,
    partStyle,
    point: (...args) => acts.current.point(...args), pointSoon: (...args) => acts.current.pointSoon(...args),
    press: (...args) => acts.current.press(...args), opens: (...args) => !!acts.current.pressed(...args), openDay: list => acts.current.openDay(list) }), [bins, span, bucket, rows, narrow, stacked, names, cancel]);
  const hover = useMemo<PointedState>(() => ({ hovered: passing ?? shown?.at ?? null, chosen: chosen < 0 ? null : chosen }), [passing, shown, chosen]);
  // Index chart `[data-bin]` nodes once per bin/content commit, so following the pointer toggles only the previously and
  // newly lit bin elements with zero querySelectorAll walks.
  const binIndex = useRef<Map<number, HTMLElement[]>>(new Map());
  const litNodes = useRef<HTMLElement[]>([]);
  const chosenNodes = useRef<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const root = self.current;
    const index = new Map<number, HTMLElement[]>();
    if (root) {
      for (const element of root.querySelectorAll<HTMLElement>("[data-bin]")) {
        const at = Number(element.dataset.bin);
        const list = index.get(at);
        if (list) list.push(element); else index.set(at, [element]);
      }
    }
    binIndex.current = index;
  }, [bins, narrow, stacked, children]);
  useLayoutEffect(() => {
    const apply = (name: string, kept: { current: HTMLElement[] }, days: number[]) => {
      for (const element of kept.current) element.removeAttribute(name);
      const next: HTMLElement[] = [];
      for (const at of days) {
        const list = binIndex.current.get(at);
        if (!list) continue;
        for (const element of list) { element.setAttribute(name, ""); next.push(element); }
      }
      kept.current = next;
    };
    const litDays = hover.hovered === null ? (hover.chosen === null ? [] : [hover.chosen])
      : hover.chosen === null || hover.chosen === hover.hovered ? [hover.hovered] : [hover.hovered, hover.chosen];
    apply("data-lit", litNodes, litDays);
    apply("data-chosen", chosenNodes, hover.chosen === null ? [] : [hover.chosen]);
  }, [hover.hovered, hover.chosen, bins, narrow, stacked, children]);
  return <GroupContext value={group}><PointedContext value={hover}><PointedRowContext value={shown}>
    {!narrow && <span aria-live="polite" className="sr-only">{said}</span>}
    <div ref={self} className="relative @max-pane-sm/analysis:[--analysis-stacked:1]" onMouseLeave={narrow ? undefined : close} onKeyDownCapture={cancel} onFocusCapture={cancel}>
      {!narrow && !stacked && <Columns layer="back" />}
      <div className="relative">{children}</div>
      {!narrow && !stacked && <Columns layer="front" />}
    </div>
    {narrow && shown?.box && <DayWindow date={bins[shown.at]!.from} day={dayName(shown.at)} say={rows[shown.row]!} room={roomOf(rows[shown.row]!)} at={shown.at} box={shown.box}
      onList={listOf(shown.at, shown.row) ? () => press(shown.at, shown.row) : null}
      onPart={openDay}
      // The window steps to the day before or after, as if that day were pressed.
      onStep={step => { const box = shown.box!, width = box.right - box.left, next = shown.at + step;
        if (bins[next]) point(next, shown.row, { ...box, left: box.left + step * width, right: box.right + step * width }); }}
      first={shown.at === 0} last={shown.at === bins.length - 1} />}
  </PointedRowContext></PointedContext></GroupContext>;
}
const useGroup = () => useContext(GroupContext)!;

/** What is under a point of the screen: the chart row (its `data-chart-row`, -1 between charts) and the part of a stacked bar (`data-part`). */
function under(x: number, y: number, self: Element) {
  const all = (document.elementsFromPoint?.(x, y) ?? []).filter(element => element !== self && element instanceof HTMLElement) as HTMLElement[];
  const row = all.find(element => element.closest("[data-chart-row]"))?.closest<HTMLElement>("[data-chart-row]")?.dataset.chartRow;
  const part = all.find(element => element.dataset.part !== undefined)?.dataset.part;
  return { row: Number(row ?? -1), part: part === undefined ? undefined : Number(part) };
}

/**
 * Day columns run through the group when charts sit beside their legends. When they stack, each chart gets its
 * own columns so the front layer cannot cover the metric buttons above it.
 */
const Columns = memo(function Columns({ layer }: { layer: "back" | "front" }) {
  const group = useGroup();
  const last = useRef<Trace | null>(null);
  // A day of the same row the pointer passes on its way to the legend waits (`dayIntent`); any other is shown at once.
  const move = (at: number, row: number, trace: Trace) => {
    const from = last.current;
    last.current = trace;
    const pointed = group.pointedNow(), same = pointed && (row < 0 || row === pointed.row);
    if (pointed?.at === at && same) { group.cancel(); return; }
    if (same && dayIntent(from, trace) === "wait") group.pointSoon(at, row);
    else group.point(at, row);
  };
  return <div aria-hidden={layer === "back"} className={cn("pointer-events-none absolute",
    group.stacked ? "inset-0 grid" : cn(GRID, "inset-x-0 top-6 bottom-6"), layer === "front" && "z-1")}>
    {/* Leaving the day columns lets go of the day, unless for the same row (its legend, on the left). */}
    <div className={cn("grid min-w-0 auto-cols-[minmax(0,1fr)] grid-flow-col", !group.stacked && "col-start-2")} onMouseLeave={layer === "front" ? event => {
      group.cancel();
      const row = group.pointedNow()?.row, to = event.relatedTarget;
      if (!(to instanceof Element && row !== undefined && to.closest(`[data-row="${row}"]`))) group.point(null);
    } : undefined}>
      {group.bins.map((bin, at) => layer === "back"
        // The day whose list is open is boxed, so it stays apart from the day pointed at.
        ? <i key={bin.from} data-bin={at} className="block data-lit:bg-day-band data-chosen:outline data-chosen:outline-1 data-chosen:-outline-offset-1 data-chosen:outline-ink/50" />
        : <span key={bin.from} data-day-column="" className="pointer-events-auto"
          onMouseMove={event => {
            const { row, part } = under(event.clientX, event.clientY, event.currentTarget);
            event.currentTarget.style.cursor = group.opens(at, row, part) ? "pointer" : "";
            move(at, row, { x: event.clientX, y: event.clientY, time: event.timeStamp });
          }}
          onClick={event => { const { row, part } = under(event.clientX, event.clientY, event.currentTarget); if (row >= 0) group.press(at, row, part); }} />)}
    </div>
  </div>;
});

/** Where the pointer was last, and the day it is heading for (`move`), deferred or not (`dayIntent`). */
type Trace = { x: number; y: number; time: number };
/**
 * Whether a move to another day of the same row waits: the pointer going left fast and mostly sideways (or starting
 * that way from rest) is on its way to the row's legend (the days it crosses are not chosen); slower, or any other
 * way, it takes the day at once.
 */
export function dayIntent(from: Trace | null, to: Trace) {
  if (!from) return "now";
  const dx = to.x - from.x, dy = to.y - from.y, gap = to.time - from.time;
  if (!(dx < 0 && Math.abs(dx) > 2 * Math.abs(dy))) return "now";
  // The first move after the pointer rested has no speed yet: a long one waits too (a slow one is taken a moment
  // later); a small one (over a column's edge) is taken at once.
  return gap > 100 ? (-dx > 4 ? "wait" : "now") : -dx / Math.max(1, gap) > 0.5 ? "wait" : "now";
}
/** The inputs that are not the pointer's: any of them drops a day the pointer left waiting. */
const OTHER_INPUT = ["keydown", "focusin", "scroll", "wheel"] as const;
/** How long a day passed on the way to the legend waits before it is taken (the pointer stopped over it). */
const INTENT_MS = 120;

/** What a bin covers: its days, and how much of it there is when it is not whole. */
function useBinName() {
  const { t } = useTranslation("analysis");
  return (bin: Bin, today: string) => {
    const name = spanLabel(bin.from, bin.to);
    if (bin.complete) return name;
    return `${name}${t("sep")}${bin.to >= today ? t("bucket.ongoing") : t("bucket.partial", { count: daysBetween(bin.from, bin.to) })}`;
  };
}

/**
 * The window of a pressed day under a finger: the day (with ‹ › to the days beside it), the row's name and total
 * (large), its parts with their colours, each with tasks opening that part's tasks of the day, its per-task line and
 * base, and the ways to its tasks and to what changed that day. It stands over or under the bin, where there is room, so the bins beside it stay in
 * sight; only where neither has room, beside it. Kept on the screen.
 */
function DayWindow({ day, date, say, room, at, box, onList, onPart, onStep, first, last }: { day: string; date: string; say: RowSay; room: { day: string; say: RowSay }; at: number; box: Box;
  onList: (() => void) | null; onPart: (list: (bin: Bin) => DayList) => void; onStep: (step: -1 | 1) => void; first: boolean; last: boolean }) {
  const { t } = useTranslation("analysis");
  const changes = useContext(ChangesContext);
  const changed = changesOn(changes, date), changedMost = typeof changes === "object" ? mostChanges(changes) : [];
  const self = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const window = self.current;
    if (!window) return;
    window.style.maxHeight = "";
    const place = tipAround({ ...box, width: window.offsetWidth, height: window.offsetHeight, screenWidth: innerWidth, screenHeight: innerHeight });
    window.style.left = `${place.left}px`; window.style.top = `${place.top}px`;
    if (place.maxHeight !== null) window.style.maxHeight = `${place.maxHeight}px`;
  }, [day, say, at, box]);
  const parts = say.parts?.(at) ?? [];
  const lines = linesOf(say.line);
  const step = (to: -1 | 1, off: boolean) => <Button type="button" variant="quiet" size="icon" disabled={off} onClick={() => onStep(to)}
    aria-label={t(to < 0 ? "window.before" : "window.after")} className="-my-1">
    <Icon name={to < 0 ? "left" : "right"} className="size-3.5" /></Button>;
  return <div ref={self} role="presentation" data-day-window=""
    className="surface-raised fixed z-(--layer-popover) w-max max-w-[calc(100vw-8px)] overflow-y-auto rounded-box border border-lit-line px-3 py-2 text-base shadow-float">
    <div className="-mx-1 flex items-center justify-between gap-2 text-soft">{step(-1, first)}<span>{day}</span>{step(1, last)}</div>
    <div className="mt-1 flex items-baseline justify-between gap-6"><span className="text-muted">{say.name}</span><Total className="text-ink" written={say.total(at)} /></div>
    {/* As wide, and its columns as wide, as the widest any of the row's days takes (legendRoom): stepping to another day
        moves nothing. The room is laid out unseen and of no height. */}
    <div aria-hidden className="invisible h-0 overflow-hidden whitespace-nowrap">
      <div className="flex gap-2"><span className="w-(--control)" />{room.day}<span className="w-(--control)" /></div>
      <div className="flex gap-6"><span>{room.say.name}</span><Total written={room.say.total(0)} /></div>
      {linesOf(room.say.line).map(line => <Fragment key={line.name}>
        <div className="flex gap-6 ps-6"><span>{line.name}</span><b className="font-semibold">{line.value(0)}</b></div>
        {line.base && <div className="ps-5">{line.base(0)}</div>}
      </Fragment>)}
    </div>
    {parts.length > 0 && <div className="-mx-2 mt-2 grid grid-cols-[auto_auto_auto] gap-x-4">
      {(room.say.parts?.(0) ?? []).map((part, index) => <div key={`room-${index}`} aria-hidden className="invisible col-span-3 grid h-0 grid-cols-subgrid overflow-hidden px-2">
        <span className="flex items-baseline whitespace-nowrap">{part.color && <TextMark className="me-2"><i className="inline-block size-2" /></TextMark>}{part.name}</span>
        <span className="font-semibold whitespace-nowrap tabular-nums">{part.value}</span>
        <span className="flex items-baseline gap-0.5 text-xs whitespace-nowrap tabular-nums">{part.share ?? ""}{part.list && <OpenMark />}</span>
      </div>)}
      {parts.map(part => {
        const cells = <>
          <span className="flex items-baseline whitespace-nowrap text-muted">{part.color && <TextMark className="me-2"><i className={cn("inline-block size-2 rounded-mark", part.color)} /></TextMark>}{part.name}</span>
          <span className="text-end font-semibold whitespace-nowrap text-ink tabular-nums">{part.value}</span>
          <span className="flex items-baseline justify-end gap-0.5 text-xs whitespace-nowrap text-soft tabular-nums">{part.share ?? ""}{part.list && <OpenMark />}</span>
        </>;
        const row = "group/open col-span-3 grid grid-cols-subgrid items-center rounded-control px-2 py-1";
        return part.list ? <button key={part.name} type="button" data-part-index={parts.indexOf(part)} onClick={() => onPart(part.list!)} className={cn(row, "text-start", PRESS)}>{cells}</button>
          : <div key={part.name} className={row}>{cells}</div>;
      })}
    </div>}
    {lines.length > 0 && <div className="mt-2 border-t border-line pt-2">
      {lines.map(line => <Fragment key={line.name}>
        <div className="flex items-baseline justify-between gap-6"><span className="flex items-baseline text-muted"><LineMark color={line.color} />{line.name}</span>
          <b className="font-semibold text-ink tabular-nums">{line.value(at)}</b></div>
        {line.base && <div className="ps-5 text-soft">{line.base(at)}</div>}
      </Fragment>)}
    </div>}
    {onList && <div className="mt-2 flex justify-between gap-6 border-t border-line pt-1">
      <button type="button" data-window-list="" disabled={!onList} onClick={() => onList?.()} className={cn(WAY, "disabled:invisible")}>{t("window.list")}<OpenMark /></button>
    </div>}
    {/* The room of the most any day says stays, so stepping to another day moves nothing. */}
    {changedMost.length > 0 && <div className={cn("mt-1 border-t border-line pt-1", !changed.length && "invisible")}>
      <button type="button" data-window-changes="" onClick={() => openHarnessChanges(date)} className={cn("group/open -mx-2 grid w-[calc(100%+--spacing(4))] gap-y-1 rounded-control px-2 py-1 text-start", PRESS)}>
        <span className="flex items-baseline justify-between text-muted">{t("change.title")}<OpenMark /></span>
        <ChangeCounts of={changed} className="col-start-1 row-start-2" />
        <span aria-hidden className="invisible col-start-1 row-start-2"><ChangeCounts of={changedMost} /></span></button>
    </div>}
  </div>;
}

/**
 * The left of a row while one of its days is pointed at or chosen (a computer's): the day and the row's name, its total
 * large, its parts with their colours and shares, each with tasks a way into that part's tasks of the day, and its
 * per-task line with its base. Laid over the span's numbers, which keep their room; within the column at any width
 * (its names wrap, its type is a step smaller than the span's).
 */
function DayLegend({ say, at, day, onList, still }: { say: RowSay; at: number; day: string; onList: (list: (bin: Bin) => DayList) => void;
  /** Laid in the flow (the room a row keeps), not over the left. */
  still?: boolean }) {
  // A day's numbers as the span's are written (Parts adds the › of what opens tasks).
  const figure = (value: string) => <b className="font-semibold tabular-nums">{value}</b>;
  return <div data-day-legend={still ? undefined : ""} className={cn(!still && "absolute inset-x-0 top-0")}>
    {/* One line, so the legend keeps to the row's room at a narrow width (the row's name is read out in full). */}
    <div title={`${day} ${say.name}`} className="mb-1 truncate text-base text-muted"><b className="me-2 font-semibold text-ink">{day}</b>{say.name}</div>
    <div><Total written={say.total(at)} /></div>
    <Parts items={(say.parts?.(at) ?? []).map((part, index) => ({ color: part.color, name: part.name, share: part.share, index,
      value: figure(part.value), onOpen: part.list ? () => onList(part.list!) : undefined }))}
      line={linesOf(say.line).map(line => ({ ...line,
        value: figure(line.value(at)), base: line.base?.(at) }))} />
  </div>;
}

/** A day's total, large, its unit (k, M, 時間, h) at the body's step beside it, as every number with a unit is drawn. */
export function Total({ written, className }: { written: string; className?: string }) {
  const { value, unit } = splitFigure(written);
  return <span className={cn("inline-flex items-baseline gap-0.5 whitespace-nowrap", className)}>
    <b className="text-xl font-semibold tabular-nums">{value}</b>{unit && <span className="text-base text-muted">{unit}</span>}</span>;
}

const TREND_COLOR = "var(--trend)";
/** The mark of a chart line (─●), centred on the name's capitals. */
export const LineMark = ({ color = TREND_COLOR }: { color?: string }) => <TextMark className="me-2"><svg viewBox="0 0 16 8" style={{ color }} className="h-2 w-4 flex-none overflow-visible">
  <line x1="0" y1="4" x2="16" y2="4" className="stroke-current [stroke-width:1.5]" /><circle cx="8" cy="4" r="2.5" className="fill-current stroke-surface [stroke-width:1]" />
</svg></TextMark>;

/* ── a chart: the scale's one mark over its top line, a line across its middle, bins over the group's days ── */
type Scale = { top: number; label: string };
/** The round mark a chart's top line stands for, written with its unit once. */
export function useScale(largest: number, unit: number, unitName: string, wholeOnly: boolean): Scale {
  const { t } = useTranslation("analysis");
  const marks = ticks(Math.max(0, largest), unit, wholeOnly), top = marks[marks.length - 1] || unit;
  const written = numberText(Math.round(top / unit * 100) / 100);
  return { top, label: !unitName ? written : isTokenUnit(unitName) ? `${written}${unitName}`
    : t(unit === 1 ? "unit.join" : "unit.joinTight", { value: written, unit: unitName }) };
}

/** The span's last bin: where the keys start in a chart. */
const lastLit = (bins: Bin[], span: Days) => { for (let at = bins.length - 1; at >= 0; at--) if (lit(bins[at]!, span)) return at; return Math.max(0, bins.length - 1); };
/** Whether a bin meets the chosen span at all (a week or month it falls inside, partly or whole). */
const lit = (bin: Bin, span: Days) => bin.from <= span.to && bin.to >= span.from;
/** Whether a chart also draws days outside the chosen span: only then is the span framed on it. */
export const drawnPast = (bins: readonly Bin[], span: Days) => bins.some(bin => !lit(bin, span));
/** The chosen days, framed over the height of a chart. */
function SpanFrame() {
  const { bins, span } = useGroup();
  const first = bins.findIndex(bin => lit(bin, span)), count = bins.filter(bin => lit(bin, span)).length;
  if (!count || !drawnPast(bins, span)) return null;
  return <i aria-hidden data-span-frame="" style={{ left: `${first / bins.length * 100}%`, width: `${count / bins.length * 100}%` }}
    className="pointer-events-none absolute inset-y-0 rounded-mark bg-span-band outline outline-lit-line" />;
}
/**
 * The frame every chart is drawn in: its height, the scale's mark over its top left, its lines' names over its top
 * right. Charts of one row stand on each other, each on its own scale; those that `follow` the first leave it the keys.
 */
function Frame({ row, scale, lines = [], height, follow, amounts, children }: { row: number; scale: string; /** Amounts stand over the bars: room for one over the top. */ amounts?: boolean; lines?: { label: string; color?: string }[]; height: string; follow?: boolean; children: ReactNode }) {
  const group = useGroup(), first = row === 0 && !follow, unread = useContext(ChangesContext) === "failed" && first;
  const { t } = useTranslation("analysis");
  // On a computer a chart takes the focus once: the arrows (Home, End) choose its day, starting from the span's last,
  // and its legend says it; Enter opens that day's tasks; Escape lets go.
  const keys = group.narrow || follow ? {} : {
    tabIndex: 0, role: "group", "aria-label": `${group.rows[row]?.name ?? ""}${t("sep")}${t("chart.keys")}`,
    onKeyDown: (event: React.KeyboardEvent) => {
      const pointed = group.pointedNow(), at = pointed?.row === row ? pointed.at : null, last = group.bins.length - 1, start = lastLit(group.bins, group.span);
      const to = { ArrowLeft: at === null ? start : at - 1, ArrowRight: at === null ? start : at + 1, Home: 0, End: last }[event.key];
      if (to !== undefined) { event.preventDefault(); group.point(Math.max(0, Math.min(last, to)), row); }
      else if (event.key === "Enter" && at !== null) { event.preventDefault(); group.press(at, row); }
      else if (event.key === "Escape" && pointed) { event.preventDefault(); group.point(null); }
    },
  };
  return <div data-chart-row={row} {...keys} className={cn("relative rounded-mark", follow && "mt-3")}>
    <div aria-hidden className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-soft">
      <span className="whitespace-nowrap">{scale}</span>
      {(unread || lines.length > 0) && <span className="ms-auto flex flex-wrap justify-end gap-x-3">
        {unread && <span>{t("change.failed")}</span>}
        {lines.map(({ label, color }, index) => <span key={index} className="flex items-baseline"><LineMark color={color} />{label}</span>)}
      </span>}
    </div>
    <div className={cn("relative", amounts && "mt-4", height)}>
      <i aria-hidden className="pointer-events-none absolute inset-x-0 top-0 border-t border-line" />
      <i aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-line" />
      <SpanFrame />
      {!group.narrow && group.stacked && <Columns layer="back" />}
      <div className="absolute inset-0 border-b border-lit-line">{children}</div>
      {!group.narrow && group.stacked && <Columns layer="front" />}
    </div>
  </div>;
}

/**
 * The bins of a chart over its group's days: lit within the chosen span and pale outside it (40%, paler than any bar
 * inside), a dashed box when the bin is not whole, lit while pointed at. Under a finger a bin is the press that says its
 * day. `uncounted` bins (before counting began) lie on a hatched ground, with nothing drawn on them, and open nothing.
 */
function Bins({ row, uncounted, drawn }: { row: number; uncounted?: (at: number) => boolean;
  /** Each bin's bars, made by the chart: the same while a day is pointed at, so only the bins' own lighting is drawn again. */
  drawn: ReactNode[] }) {
  const group = useGroup();
  const { t } = useTranslation("analysis");
  const wide = group.bucket !== "day";
  return <div className="grid h-full auto-cols-[minmax(0,1fr)] grid-flow-col items-end">
    {group.bins.map((bin, at) => {
      const off = uncounted?.(at) ?? false;
      const edge = off && !(uncounted?.(at + 1) ?? true);
      const look = cn("relative flex h-full flex-col-reverse gap-0.5 opacity-40 transition-opacity duration-(--motion-base) ease-out",
        wide ? "px-[max(min(3px,20%),calc(50%-26px))]" : "px-[clamp(1px,12%,6px)]",
        lit(bin, group.span) && "opacity-100", "data-lit:opacity-100",
        // Under a finger the pressed day is drawn in each chart (a phone's rows stack their names between).
        group.narrow && "data-lit:bg-day-band",
        !bin.complete && "outline outline-dashed outline-lit-line -outline-offset-1",
        off && UNRECORDED,
        edge && "border-e border-lit-line");
      if (!group.narrow || off) return <div key={bin.from} data-bin={at} className={look}>{!off && drawn[at]}</div>;
      return <button key={bin.from} type="button" data-day-column="" aria-label={t("chart.binLabel", { day: spanLabel(bin.from, bin.to), name: group.rows[row]?.name ?? "", value: group.rows[row]?.total(at) ?? "" })}
        onClick={event => { const box = event.currentTarget.getBoundingClientRect();
          group.point(group.pointedNow()?.at === at ? null : at, row, { left: box.left, right: box.right, top: box.top, bottom: box.bottom }); }}
        data-bin={at} className={look}>{drawn[at]}</button>;
    })}
  </div>;
}

/** Each bin's amount over its bar where the bins have room. */
function Amounts({ row, shares }: { row: number; shares: number[] }) {
  const group = useGroup();
  return <div aria-hidden className="pointer-events-none absolute inset-0 grid auto-cols-[minmax(0,1fr)] grid-flow-col text-center text-xs whitespace-nowrap tabular-nums">
    {group.bins.map((bin, at) => <span key={bin.from} className="relative min-w-0">
      {shares[at]! > 0 && <span style={{ bottom: `${shares[at]! * 100}%` }} className="absolute inset-x-0 text-muted"><span className="bg-surface px-0.5">{group.rows[row]?.total(at)}</span></span>}
    </span>)}
  </div>;
}

/** The amount of a bar cut at the top, over it and within the chart. */
function CutAmounts({ row, cut }: { row: number; cut: number[] }) {
  const group = useGroup();
  return cut.map(at => {
    const place = (at + 0.5) / group.bins.length * 100;
    return <span key={at} aria-hidden style={{ left: `${place}%`, transform: `translateX(-${place}%)` }}
      className="pointer-events-none absolute bottom-full text-xs whitespace-nowrap text-muted tabular-nums">{group.rows[row]?.total(at)}</span>;
  });
}

/** A line: its name ("" where the row's own name says it), values (null bins break it), colour, and the points resting on too few to lean on. */
export type DrawnLine = { label: string; values: (number | null)[]; color?: string; faint?: (at: number) => boolean };
/** Lines read against each other, on one scale: its top where it is not theirs to set (a share's whole). */
export type Lane = { scale: LineScale; top?: number; lines: DrawnLine[] };

/** A bar's colour for a one-colour row: its tone, deeper the taller it stands (45% at the foot to the full colour at the top). */
const toneOf = (tone: Tone, share: number) => `color-mix(in oklab, var(--${tone}) ${Math.round(45 + 55 * Math.max(0, Math.min(1, share)))}%, var(--surface))`;
export type Tone = "turn" | "working" | "muted";

/** How much a bin has room for: a line's points, a bar's parts, or neither. */
function useDensity() {
  const group = useGroup();
  const box = useRef<HTMLDivElement>(null);
  const density = useWidthBucket<"thin" | "mid" | "points" | "roomy">(
    box,
    (width) => {
      // Before clientWidth is measured, start dense records directly in "thin" to avoid mounting per-part bars only to
      // replace them on the first layout pass.
      const effective = width || (group.narrow ? 360 : 840);
      const perBin = effective / Math.max(1, group.bins.length);
      if (width > 0 && perBin >= ROOMY_BIN_PX) return "roomy";
      if (width > 0 && perBin >= 12) return "points";
      if (perBin < 4) return "thin";
      return "mid";
    },
    { source: "client" },
  );
  return { box, density };
}

/** A line on a chart's bins: strong within the chosen span, thin and pale outside it, with its points where they fit. */
function Line({ values, top, faint, color = TREND_COLOR, points }: DrawnLine & { top: number; points: boolean }) {
  const group = useGroup();
  const inSpan = (at: number) => lit(group.bins[at]!, group.span);
  const { dots, lines } = lineDots(values, top, faint);
  const { withinD, outsideD } = linePaths(lines, inSpan);
  return <div aria-hidden style={{ color }} className="pointer-events-none absolute inset-0">
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
      {outsideD && <path d={outsideD} vectorEffect="non-scaling-stroke"
        className="fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1] [stroke-opacity:.68] dark:[stroke-opacity:.45]" />}
      {withinD && <path d={withinD} vectorEffect="non-scaling-stroke"
        className="fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:2]" />}
    </svg>
    <Dots dots={dots} points={points} inSpan={inSpan} />
  </div>;
}

/** A row's lines, each scale a chart of its own over the bars: a line is never drawn across them on a second scale. */
export const LineLanes = ({ row, height, lanes }: { row: number; height: string; lanes: readonly Lane[] }) =>
  lanes.map((lane, index) => <LineChart key={index} row={row} height={height} follow={index > 0} {...lane} />);

function LineChart({ row, height, scale, top: given, lines, follow }: Lane & { row: number; height: string; follow: boolean }) {
  const group = useGroup(), lineLabel = useLineLabel();
  const { box, density } = useDensity();
  const inSpan = (at: number) => lit(group.bins[at]!, group.span);
  const top = given ?? Math.max(...lines.map(({ values, faint }) => lineTop(scale, values, at => !faint?.(at), inSpan)));
  return <div ref={box}><Frame row={row} scale={lineLabel(scale, top)} lines={lines.filter(({ label }) => label)} height={height} follow={follow}>
    <Bins row={row} drawn={[]} />
    {lines.map((line, index) => <Line key={index} {...line} top={top} points={density === "points" || density === "roomy"} />)}
  </Frame></div>;
}

/** Among how many bars one can stand out, and how many times the next it then is. */
const PEAK_AMONG = 8, PEAK_OVER = 3;
/**
 * The amount a bar chart's scale is made for: its largest, or the next one where a single bar is so far over all the
 * others that they would lie flat. That one is cut at the top and has its amount written over it.
 */
export function barPeak(amounts: readonly number[]): number {
  const some = amounts.filter(amount => amount > 0).sort((a, b) => b - a), [most = 0, next = 0] = some;
  return some.length >= PEAK_AMONG && most > PEAK_OVER * next ? next : most;
}

/**
 * A row's chart: the bin's amount as bars (stacked parts in their colours, or one colour deeper with the amount). A bar
 * over the scale's top (`barPeak`) is cut there, with its amount over it. `follow`: it stands under the row's lines.
 */
export function BarChart({ row, height, scale, values, tone, uncounted, grow, proportional, follow, partLabel }: {
  row: number; follow?: boolean; height: string; scale: Scale;
  /** A bin's bar: its parts, each its colour, amount and (stacked) the number of the row's part it draws, which a press on it opens. */
  values: (at: number) => [string, number, number?][]; tone?: Tone;
  uncounted?: (at: number) => boolean;
  grow?: boolean; proportional?: boolean;
  /** What a part of a stacked bar says inside it, where the bins have room (null: nothing). */
  partLabel?: (at: number, part: number) => string | null;
}) {
  const group = useGroup();
  const { box, density } = useDensity();
  const thin = density === "thin", roomy = density === "roomy" && !proportional;
  const sumOf = (all: ReturnType<typeof values>) => all.reduce((total, [, value]) => total + Math.max(0, value), 0);
  const isCut = (at: number) => !proportional && !uncounted?.(at) && sumOf(values(at)) > scale.top;
  const over = roomy ? [] : group.bins.flatMap((_, at) => isCut(at) ? [at] : []);
  // A bin over the scale's top stands to the top, its parts in their shares of it, and is cut there with a small break
  // across it.
  const bars = (at: number) => {
    const all = values(at), sum = sumOf(all);
    const cut = isCut(at), last = all.reduce((found, [, value], part) => value > 0 ? part : found, -1);
    // A bar stands as high as its amount on the scale (to the top where it is cut), its gaps between parts taken from
    // its parts, not added to it: a bar of more parts is never taller than one of a larger amount. A gap is 2px, or less
    // on a short bar, all of them a quarter of it at most, so its parts always keep their colours; they share the rest
    // in their amounts' shares.
    const shown = all.filter(([, value]) => value > 0), whole = `${proportional && sum ? 100 : Math.min(100, sum / scale.top * 100)}%`;
    const paint = (color: string) => color ? `var(--${color.replace(/^bg-/, "")})`
      : tone ? toneOf(tone, sum / scale.top) : undefined;
    const gap = shown.length > 1 ? `min(2px, ${25 / (shown.length - 1)}%)` : "0px", gaps = `(${shown.length - 1} * ${gap})`;
    // Where a bin is only a few pixels wide (days over a long record), its parts are one element painted in their
    // colours with the same gaps, not one element each: the same picture at a fraction of the page to lay out.
    // Too narrow to press a part, the bin opens the row's tasks.
    if (thin && !cut && shown.length > 1) {
      let below = 0;
      const stops = shown.map(([color, value], part) => {
        const from = `calc((100% - ${gaps}) * ${below / sum} + ${part} * ${gap})`; below += value;
        const to = `calc((100% - ${gaps}) * ${below / sum} + ${part} * ${gap})`, fill = paint(color) ?? "transparent";
        return `${fill} ${from}, ${fill} ${to}${part < shown.length - 1 ? `, transparent ${to}, transparent calc(${to} + ${gap})` : ""}`;
      });
      return <i style={{ height: whole, background: `linear-gradient(to top, ${stops.join(", ")})` }}
        className={cn("relative block min-w-px flex-none origin-bottom rounded-t-mark", grow && "animate-bar")} />;
    }
    // A bar of several parts stands as one column of them, its own height, and grows as one: a stacked chart moves as
    // many things as its bins, not its parts (each that moves is its own layer for the browser to put together).
    const stacked = shown.length > 1;
    const parts = all.map(([color, value, of], part) => value > 0 &&
      <i key={part} data-part={of} style={{ ...stacked ? { flex: `${value} 1 0px` } : { height: whole },
        background: paint(color) }}
        className={cn("relative block origin-bottom", !stacked && "flex-none", part === last && "rounded-t-mark", grow && !stacked && "animate-bar")}>
        {partLabel && density === "roomy" && <PartLabel>{partLabel(at, part)}</PartLabel>}
        {cut && part === last && <b data-cut="" className="absolute inset-x-0 top-1 block h-0.75 -skew-y-12 bg-surface" />}
      </i>);
    return stacked ? <span style={{ height: whole, gap }}
      className={cn("flex flex-none origin-bottom flex-col-reverse overflow-hidden", grow && "animate-bar")}>{parts}</span> : parts;
  };
  return <div ref={box}><Frame row={row} scale={scale.label} height={height} follow={follow} amounts={roomy || over.length > 0}>
    <Bins row={row} uncounted={uncounted} drawn={group.bins.map((_, at) => bars(at))} />
    {roomy && <Amounts row={row} shares={group.bins.map((_, at) => uncounted?.(at) ? 0 : Math.min(1, sumOf(values(at)) / scale.top))} />}
    <CutAmounts row={row} cut={over} />
  </Frame></div>;
}

/** A part of a stacked bar says its share from here on. */
export const TOLD_SHARE = 0.09;
const PartLabel = ({ children }: { children: string | null }) => children &&
  <span aria-hidden className="absolute inset-0 flex items-center justify-center text-xs not-italic"><span className="rounded-mark bg-surface px-1 text-ink">{children}</span></span>;

/**
 * The per-task line's points over a chart: within the chosen span, and the day pointed at (larger) anywhere. The only
 * part of a chart drawn again as a day is pointed at.
 */
function Dots({ dots, points, inSpan }: { dots: ReturnType<typeof lineDots>["dots"]; points: boolean; inSpan: (at: number) => boolean }) {
  const group = useGroup(), { hovered } = usePointed();
  return <div aria-hidden className="pointer-events-none absolute inset-0">
    {dots.map((dot, at) => {
      // On a computer a point over the top stands on it as a small caret up, in the span or out of it; under a finger
      // (and where bins are too narrow for points) the line only lies flat on the top where it is cut.
      if (!dot || !points) return null;
      if (dot.over) return !group.narrow && <svg key={at} data-cut="" viewBox="0 0 8 5" style={{ left: `${dot.x}%`, top: 0 }}
        className={cn("absolute h-1.25 w-2 -translate-x-1/2 -translate-y-full overflow-visible", !inSpan(at) && hovered !== at && "opacity-45")}>
        <path d="M0.5 4.5 L4 1 L7.5 4.5" className="fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.5]" /></svg>;
      return (inSpan(at) || hovered === at) && <em key={at} style={{ left: `${dot.x}%`, top: `${dot.y}%` }}
        className={cn("absolute -translate-1/2 rounded-full ring-2 ring-surface", hovered === at ? "size-2.25" : "size-1.75",
          dot.faint ? "border-2 border-current bg-surface" : "bg-current")} />;
    })}
  </div>;
}

/**
 * A level a bin, as points joined by a line (the share without fixes, a median, an amount per task): a bin with none has
 * no point and the line breaks there. A faint point (too few to lean on) is drawn hollow. A value over the top stands
 * on the top (`over`), where it is cut.
 */
export function lineDots(values: (number | null)[], top: number, faint: (at: number) => boolean = () => false) {
  const dots = values.map((value, at) => value === null ? null
    : { x: (at + 0.5) / values.length * 100, y: 100 - Math.min(1, value / top) * 100, faint: faint(at), over: value > top });
  const lines = dots.flatMap((dot, at) => {
    const before = at > 0 ? dots[at - 1] : null;
    return dot && before ? [{ from: before, to: dot, at }] : [];
  });
  return { dots, lines };
}

/** Combine contiguous line segments into at most two SVG path strings (within-span and outside-span). */
export function linePaths(lines: ReturnType<typeof lineDots>["lines"], inSpan: (at: number) => boolean) {
  let withinD = "", outsideD = "";
  let prevWithin: { x: number; y: number } | null = null;
  let prevOutside: { x: number; y: number } | null = null;
  for (const { from, to, at } of lines) {
    if (inSpan(at) && inSpan(at - 1)) {
      withinD += prevWithin === from ? `L${to.x} ${to.y}` : `${withinD ? " " : ""}M${from.x} ${from.y}L${to.x} ${to.y}`;
      prevWithin = to;
    } else {
      outsideD += prevOutside === from ? `L${to.x} ${to.y}` : `${outsideD ? " " : ""}M${from.x} ${from.y}L${to.x} ${to.y}`;
      prevOutside = to;
    }
  }
  return { withinD, outsideD };
}

/**
 * The top of a per-task line's scale: round, and the larger of the largest value within the chosen span (`inSpan`) and
 * the 90th percentile of every bin shown resting on ten tasks or more, so the line keeps its course outside the span
 * too; only a value over that is cut at the top, and marked so. The span's largest counts its bins on ten tasks or more
 * (one task's large value must not flatten every other day), or every bin of the span when none is.
 */
function lineTop(scale: LineScale, values: (number | null)[], steady: (at: number) => boolean, inSpan: (at: number) => boolean): number {
  const has = (at: number) => values[at] !== null && values[at] !== undefined;
  const pick = (keep: (at: number) => boolean) => values.filter((_, at) => has(at) && keep(at)) as number[];
  const spanSteady = pick(at => inSpan(at) && steady(at));
  const span = spanSteady.length ? spanSteady : pick(inSpan);
  const shown = pick(steady).sort((a, b) => a - b);
  const p90 = shown.length ? shown[Math.ceil(shown.length * 0.9) - 1]! : 0;
  const unit = scale === "hours" ? 3_600_000 : 1, marks = ticks(Math.max(0, p90, ...span), unit, false), top = marks[marks.length - 1] || unit;
  return scale === "percent" ? Math.min(1, top) : top;
}

export type LineScale = "hours" | "times" | "tasks" | "questions" | "tokens" | "percent" | "money";
/** A line scale's top as written over the chart's right: with as many places as it needs (0.25 stays 0.25). */
function useLineLabel() {
  useTranslation("analysis");
  return (kind: LineScale, top: number) => kind === "hours" || kind === "tokens" || kind === "money" ? format(kind, top)
    : kind === "percent" ? `${numberText(top * 100)}%`
      : inUnit(numberText(Math.round(top * 100) / 100), unitOf(kind));
}

/** From how many pixels a bin has room for its day's name under it and its amount over its bar. */
const ROOMY_BIN_PX = 44;
type DayAxisLayout = { centred: boolean; named: ReadonlySet<number>; atEnd: ReadonlySet<number> };

function sameNumberSet(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

const sameDayAxisLayout = (a: DayAxisLayout, b: DayAxisLayout) =>
  a.centred === b.centred && sameNumberSet(a.named, b.named) && sameNumberSet(a.atEnd, b.atEnd);

/** The days under a chart: as many names as its width holds, and, where each has its own, that a day still going on is not whole. */
export function DayAxis() {
  const group = useGroup();
  const { t } = useTranslation("analysis");
  const { bins, bucket } = group;
  const box = useRef<HTMLDivElement>(null);
  const { centred, named, atEnd } = useWidthBucket<DayAxisLayout>(
    box,
    (width) => {
      const room = width || bins.length * 68;
      // Weeks and months, and days with room for every name, are named under their middle.
      const wide = bucket !== "day" || room / bins.length >= ROOMY_BIN_PX;
      const shown = axisLabels(bins.length, wide, at => wide || weekday(bins[at]!.to) === 0, room);
      // A day's name that would run past the axis's end is drawn ending at it.
      const nextNamed = new Set<number>();
      const nextAtEnd = new Set<number>();
      for (const at of shown) {
        nextNamed.add(at);
        if (!wide && at > 0 && (at + 1) * room / bins.length > room - 34) nextAtEnd.add(at);
      }
      return { centred: wide, named: nextNamed, atEnd: nextAtEnd };
    },
    { source: "client", equal: sameDayAxisLayout },
  );
  // A day may stand for the days that end on it.
  const name = (bin: Bin) => bucket === "month" ? monthLabel(bin.from) : dayLabel(bucket === "day" ? bin.to : bin.from);
  return <div ref={box} aria-hidden className="mt-1.5 grid min-h-4.5 auto-cols-[minmax(0,1fr)] grid-flow-col">
    {bins.map((bin, at) => <span key={bin.from} className={cn("overflow-visible text-xs whitespace-nowrap text-soft",
      centred ? "w-full text-center" : atEnd.has(at) ? "flex w-full justify-end" : "w-0")}>
      {named.has(at) ? name(bin) : ""}
      {centred && bucket === "day" && !bin.complete && <span className="block">{t("chart.partial")}</span>}</span>)}
  </div>;
}

