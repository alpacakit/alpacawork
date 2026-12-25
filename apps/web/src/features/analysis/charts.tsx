import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { addDays, dayWithWeekday, monthLabel, weekdayLabel } from "./format";
import { tip, tipOpens } from "./parts";

/** The calendar of finished tasks, and which days a chart's axis names (the charts themselves: rows.tsx). */
type Days = { from: string; to: string };
/** How wide a bin's name is drawn (a day "10/15", a month), and the least room between two names. */
const LABEL_PX = 34, LABEL_GAP_PX = 8;
/**
 * Which bins are named under a chart `width` pixels wide, so that no two names touch at any width or length of record:
 * a day chart names its first day, its last (drawn at the chart's end) and the Mondays between that have room; a week or
 * month chart names every bin that has room, each centred under its bin. The last is always named.
 */
export function axisLabels(count: number, wide: boolean, candidate: (at: number) => boolean, width: number): number[] {
  if (count <= 1) return count ? [0] : [];
  const bin = width / count;
  const extent = (at: number): [number, number] => {
    if (wide) return [(at + 0.5) * bin - LABEL_PX / 2, (at + 0.5) * bin + LABEL_PX / 2];
    // A day's name starts at its day, and one that would run past the end ends at it instead (as the last day's does).
    const from = Math.min(at * bin, width - LABEL_PX);
    return [from, from + LABEL_PX];
  };
  const last = extent(count - 1);
  const kept: number[] = [];
  let end = -Infinity;
  for (let at = 0; at < count - 1; at++) {
    if (at !== 0 && !candidate(at)) continue;
    const span = extent(at);
    if (span[0] >= end + LABEL_GAP_PX && span[1] + LABEL_GAP_PX <= last[0]) { kept.push(at); end = span[1]; }
  }
  return [...kept, count - 1];
}

/** Levels of a day on the calendar: none, then four steps by the quarters of the days that had any. */
export function grassLevels(counts: number[]): (count: number) => number {
  const some = counts.filter(Boolean).sort((a, b) => a - b);
  const quarters = [0.25, 0.5, 0.75].map(q => some[Math.floor(q * (some.length - 1))] ?? 0);
  return count => count ? 1 + quarters.filter(q => count > q).length : 0;
}
const LEVEL = ["bg-grass-0", "bg-grass-1", "bg-grass-2", "bg-grass-3", "bg-grass-4"];

/** How many days each arrow key moves on the calendar: a column is a week. */
const DAY_KEYS: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 };

/**
 * The calendar of finished tasks: a cell a day, a column a week from Monday, deeper with more finished. A day with some
 * opens them (`open`). The keys reach the calendar once, on its last day, and the arrows go from day to day.
 */
export const Grass = memo(function Grass({ from, counts, firstDay, today, span, open }: { from: string; counts: number[]; firstDay: string | null; today: string; span: Days; open: (day: string) => void }) {
  const { t } = useTranslation("analysis");
  const level = useMemo(() => grassLevels(counts), [counts]);
  // The chosen days are ringed, unless they are all the days there are.
  const marked = span.from > (firstDay && firstDay > from ? firstDay : from);
  const weeks = useMemo(() => {
    const list: string[][] = [];
    // Whole weeks: the days after today close the last one, drawn as the days before the record are.
    const shown = Math.ceil(counts.length / 7) * 7;
    for (let at = 0; at < shown; at++) (list[Math.floor(at / 7)] ??= []).push(addDays(from, at));
    return list;
  }, [from, counts.length]);
  // A month is named over its first week; the first column names its own only when the next does not name the next month.
  const monthStarts = (column: number) => !!weeks[column] && Number(weeks[column]![0]!.slice(8)) <= 7;
  const names = useMemo(() => [0, 3, 6].map(day => [day, weekdayLabel(addDays(from, day))] as const), [from]);
  const cell = "block size-3.5 rounded-mark";
  const [stop, setStop] = useState<string | null>(null);
  const move = (event: KeyboardEvent<HTMLElement>) => {
    const step = DAY_KEYS[event.key], days = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-day]")];
    const next = step && days[days.indexOf(event.target as HTMLElement) + step];
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  // A long record is wider than the room: the calendar scrolls inside itself, and shows its latest weeks first.
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (box.current) box.current.scrollLeft = box.current.scrollWidth; }, [from, counts.length]);
  return <div ref={box} className="max-w-full min-w-0 overflow-x-auto pb-1 [scrollbar-width:thin]">
    <div role="group" aria-label={t("tasks.grass")} onKeyDown={move} className="grid w-max grid-flow-col grid-rows-[16px_repeat(7,14px)] gap-0.75">
      <em />
      {[0, 1, 2, 3, 4, 5, 6].map(day => <em key={day} className="flex h-3.5 items-center justify-end pe-1 text-xs not-italic text-soft">{names.find(([at]) => at === day)?.[1] ?? ""}</em>)}
      {weeks.map((week, column) => [
        <em key={`m${column}`} className="flex h-3.5 w-3.5 items-center overflow-visible text-xs whitespace-nowrap not-italic text-soft">
          {monthStarts(column) || column === 0 && !monthStarts(1) ? monthLabel(week[0]!) : ""}</em>,
        ...week.map((day, row) => {
          const count = counts[column * 7 + row] ?? 0;
          // A day outside the record (before it began, after today) is a small dot: where the record runs is seen.
          if (firstDay && day < firstDay || day > today) return <span key={day} aria-hidden className={cn(cell, "grid place-items-center")}><i className="block size-0.5 rounded-full bg-lit-line" /></span>;
          const chosen = day >= span.from && day <= span.to;
          const words = t("tasks.grassTip", { day: dayWithWeekday(day), count });
          return <button key={day} data-day={day} tabIndex={day === (stop ?? today) ? 0 : -1} onFocus={() => setStop(day)}
            className={cn(cell, LEVEL[level(count)], count > 0 && "cursor-pointer", "hover:outline-[1.5px] hover:outline-ink hover:outline-offset-1 hover:outline-solid",
              marked && chosen && "ring-1 ring-ink")}
            {...count ? tipOpens(words, t("window.list"), () => open(day)) : { ...tip(words), type: "button", "data-tip-tap": "" }} />;
        }),
      ])}
    </div>
    <p aria-hidden className="mt-2 flex items-center gap-0.75 text-xs text-soft">
      {t("tasks.grassFew")}<span className="w-1" />{LEVEL.slice(1).map(color => <i key={color} className={cn("block size-2.5 rounded-mark", color)} />)}<span className="w-1" />{t("tasks.grassMany")}
    </p>
  </div>;
});
