import type { z } from "zod";
import type { automationCalendarSchema } from "@alpacawork/contract/automation-program";
import { formatClock } from "@/domain/time";
import { automationResults, runsView, type AutomationView, type CalendarPeriod, type OpenAutomation } from "./place";
import { dayTime, localDay } from "./results";

/**
 * How the days of the calendar are laid out, whatever stretch of them is shown: which days those are, and what stands on
 * each. Nothing here is drawn or read. A day is its local date (YYYY-MM-DD).
 */
export type Calendar = z.infer<typeof automationCalendarSchema>;
export type Entry = Calendar["entries"][number];
export type BusyDay = Calendar["busyDays"][number];

/** `day` moved by a number of days. */
export const moved = (day: string, by: number) => {
  const at = new Date(dayTime(day));
  at.setDate(at.getDate() + by);
  return localDay(at.getTime());
};
export const startOf = (day: string) => new Date(`${day}T00:00:00`).toISOString();
export const dayOf = ({ at }: Pick<Entry, "at">) => localDay(Date.parse(at));
const monthOf = (day: string) => day.slice(0, 7);
const daysFrom = (first: string, count: number) => Array.from({ length: count }, (_, index) => moved(first, index));

/** The weekday a week starts on in a language, as `Date` counts them. */
function weekStart(locale: string): number {
  const week = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
  return (week.getWeekInfo?.() ?? week.weekInfo ?? { firstDay: 7 }).firstDay % 7;
}

/**
 * The days read for a place: whole weeks around the month, or the seven days with today, or the day a number of weeks
 * from it, in their middle: what ran lately and what comes next.
 */
export function daysOf(period: CalendarPeriod, day: string, today: string, locale: string): string[] {
  if (period !== "month") {
    const away = Math.round((dayTime(day) - dayTime(today)) / 86_400_000);
    return daysFrom(moved(today, Math.floor((away + 3) / 7) * 7 - 3), 7);
  }
  const first = `${monthOf(day)}-01`, lead = (new Date(dayTime(first)).getDay() - weekStart(locale) + 7) % 7;
  const length = new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0).getDate();
  return daysFrom(moved(first, -lead), Math.ceil((lead + length) / 7) * 7);
}

/** The day one stretch before or after: the same day of the next month, or its last one. */
export function stepped(period: CalendarPeriod, day: string, by: 1 | -1): string {
  if (period !== "month") return moved(day, period === "week" ? by * 7 : by);
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const last = new Date(year, month + by, 0, 12);
  return localDay(last.setDate(Math.min(date, last.getDate())));
}
export const inMonth = (day: string, of: string) => monthOf(day) === monthOf(of);

export const unresolved = ({ outcome, run }: { outcome: Entry["outcome"]; run: { recoveredAt: string | null } | null }) => outcome === "failed" && run?.recoveredAt === null;

/** Whether a day of an automation holds a failure nothing has worked since. */
export const isFailing = ({ lead }: Pick<DayRow, "lead">) => lead !== null && unresolved(lead);

/** What stands at one minute. */
export function slotsOf(entries: readonly Entry[]) {
  const slots: { clock: string; at: number; entries: Entry[] }[] = [];
  for (const entry of entries) {
    const clock = formatClock(entry.at), last = slots.at(-1);
    if (last?.clock === clock) last.entries.push(entry);
    else slots.push({ clock, at: Date.parse(entry.at), entries: [entry] });
  }
  return slots;
}

/** Runs told by how many they are. */
export type Count = { count: number; failed: number; unresolved: number };
/**
 * One automation on one day: its runs and the times ahead of it. It is read by `lead`: a failure nothing has worked
 * since, else its latest run, else what is ahead. Where it runs many times (`busy`), only a failure or a run still going leads, and the count speaks otherwise.
 */
export type DayRow = { id: string; name: string; day: string; entries: Entry[]; busy: Count | null; lead: Entry | null; ran: boolean };
/** An automation that runs many times a day, over the days shown. */
export type OftenRow = { id: string; name: string } & Count;

function dayRow(id: string, name: string, day: string, entries: Entry[], busy: Count | null): DayRow {
  const newest = [...entries].reverse(), latest = newest.find(({ run }) => run !== null), failure = newest.find(unresolved);
  return { id, name, day, entries, busy, ran: busy ? busy.count > 0 : latest !== undefined,
    lead: failure ?? (busy ? newest.find(({ outcome }) => outcome === "active") : latest ?? entries[0]) ?? null };
}
const countOf = ({ entries, busy }: DayRow): Count => busy ?? entries.reduce((sum, entry) => entry.run ? {
  count: sum.count + entry.count, failed: sum.failed + (entry.outcome === "failed" ? entry.count : 0), unresolved: sum.unresolved + (unresolved(entry) ? entry.count : 0),
} : sum, { count: 0, failed: 0, unresolved: 0 });

/**
 * What stands on each day, one row an automation, by the time it first runs. An automation that runs many times on
 * most of `days`, the stretch looked at, has one row over them instead, which counts those days alone: each automation is in one place, with all it did.
 */
export function laidOut({ entries, busyDays }: Calendar, days: readonly string[]): { byDay: ReadonlyMap<string, DayRow[]>; often: OftenRow[] } {
  const stretch = new Set(days), stands = new Map<string, Map<string, { name: string; entries: Entry[]; busy: Count | null }>>(), busyOn = new Map<string, number>();
  const at = (day: string, id: string, name: string) => {
    const rows = stands.get(day) ?? stands.set(day, new Map()).get(day)!;
    return rows.get(id) ?? rows.set(id, { name, entries: [], busy: null }).get(id)!;
  };
  for (const entry of entries) at(dayOf(entry), entry.automationId, entry.name).entries.push(entry);
  for (const { automationId: id, name, day, count, failed, unresolved: open } of busyDays) {
    at(day, id, name).busy = { count, failed, unresolved: open };
    if (stretch.has(day)) busyOn.set(id, (busyOn.get(id) ?? 0) + 1);
  }
  const often = new Map<string, OftenRow>(), byDay = new Map<string, DayRow[]>();
  for (const [day, rows] of stands) for (const [id, { name, entries: own, busy }] of rows) {
    const row = dayRow(id, name, day, own, busy);
    if ((busyOn.get(id) ?? 0) * 2 <= days.length) byDay.set(day, [...byDay.get(day) ?? [], row]);
    else if (stretch.has(day)) {
      const sum = often.get(id) ?? { id, name, count: 0, failed: 0, unresolved: 0 }, { count, failed, unresolved: open } = countOf(row);
      often.set(id, { ...sum, count: sum.count + count, failed: sum.failed + failed, unresolved: sum.unresolved + open });
    }
  }
  return { byDay, often: [...often.values()] };
}

/** An automation on days in a row (`from` and `to`: columns), of which it ran on the first `ran`. */
export type Bar = { rows: DayRow[]; from: number; to: number; ran: number; lane: number };
export type MonthWeek = {
  days: string[]; bars: Bar[]; lanes: number;
  /** What stands on one day alone, by column, and what the day holds besides what is shown: the bars that found no lane are in there too. */
  cells: { rows: DayRow[]; more: DayRow[] }[];
};
/** The lines one day of the month shows, of which the bars leave it one: for the one thing more it holds, or for how many are left. */
const LINES = 5;

/**
 * One week of the month. An automation on two days in a row or more is one bar through them, so that what runs every
 * day is read once; a failure nothing has worked since stands on its own day besides. A day with more than its lines says how many are left:
 * those of `off`, the automations that are off, stand under the rest and take no place from it.
 */
export function monthWeek(days: string[], byDay: ReadonlyMap<string, DayRow[]>, off: ReadonlySet<string>): MonthWeek {
  const rows = days.map(day => byDay.get(day) ?? []);
  const bars: Omit<Bar, "lane">[] = [], alone: DayRow[][] = days.map(() => []), last = new Map<string, DayRow[]>();
  const close = (own: DayRow[]) => {
    const from = days.indexOf(own[0]!.day);
    if (own.length === 1) { alone[from]!.push(own[0]!); return; }
    bars.push({ rows: own, from, to: from + own.length - 1, ran: own.filter(row => row.ran).length });
    for (const row of own) if (isFailing(row)) alone[days.indexOf(row.day)]!.push(row);
  };
  rows.forEach((each, column) => {
    for (const row of each) {
      const own = last.get(row.id);
      if (own && own.at(-1)!.day === days[column - 1]) own.push(row);
      else { if (own) close(own); last.set(row.id, [row]); }
    }
  });
  last.forEach(close);
  bars.sort((a, b) => (b.to - b.from) - (a.to - a.from) || a.from - b.from);
  const isOff = ({ id }: DayRow) => off.has(id);
  const lay = (own: Omit<Bar, "lane">[], above: number) => {
    const ends: Omit<Bar, "lane">[][] = [];
    const laid = own.map((bar): Bar => {
      let lane = ends.findIndex(each => each.every(({ from, to }) => to < bar.from || from > bar.to));
      if (lane < 0) lane = ends.push([]) - 1;
      ends[lane]!.push(bar);
      return { ...bar, lane: above + lane };
    });
    return { laid, lanes: above + (ends.length < LINES ? ends.length : LINES - 2) };
  };
  const on = lay(bars.filter(({ rows }) => !isOff(rows[0]!)), 0), under = lay(bars.filter(({ rows }) => isOff(rows[0]!)), on.lanes);
  const hiddenBars = [...on.laid.filter(bar => bar.lane >= on.lanes), ...under.laid.filter(bar => bar.lane >= under.lanes)];
  return { days, lanes: under.lanes, bars: [...on.laid, ...under.laid].filter(bar => !hiddenBars.includes(bar)), cells: alone.map((own, column) => {
    const hidden = hiddenBars.filter(bar => bar.from <= column && column <= bar.to).map(bar => bar.rows[column - bar.from]!);
    // A failed day of a bar with no lane is in both.
    const held = [...new Set([...own, ...hidden])].sort((a, b) => Number(isFailing(b)) - Number(isFailing(a)));
    const fitting = (rows: DayRow[], left: number) => rows.slice(0, rows.length > left ? Math.max(left - 1, 0) : left);
    // A failure keeps its place, off or not.
    const first = held.filter(row => !isOff(row) || isFailing(row)), left = LINES - on.lanes, shown = fitting(first, left);
    const rows = [...shown, ...fitting(held.filter(row => !first.includes(row)), first.length > left ? 0 : left - shown.length)];
    return { rows, more: held.filter(row => !rows.includes(row)) };
  }) };
}

/** The automation open where the calendar stands, and which run or runs of it. */
export type Opened = Pick<OpenAutomation, "id" | "runs" | "run"> | null;
/** The runs and times ahead an entry stands for, and how many runs there were where only that is known. */
export type Stands = Pick<DayRow, "entries" | "busy">;
export const only = (entry: Entry): Stands => ({ entries: [entry], busy: null });
/** Where an entry leads: its own run, or what the automation does while that is ahead; several lead to what the automation's runs came to. */
export function viewOf({ entries, busy }: Stands): AutomationView {
  const ran = entries.filter(entry => entry.run);
  if (busy?.count) return automationResults;
  if (!ran.length) return { pane: "about" };
  return entries.length === 1 ? runsView(ran[0]!.run!.number, ran[0]!.count) : automationResults;
}
/** Whether what is open is here: the run open is among its own, or the automation is open as a whole. */
export function isOpened(id: string, entries: readonly Entry[], open: Opened): boolean {
  if (open?.id !== id) return false;
  const number = open.run ?? open.runs;
  return number === undefined || entries.some(({ run }) => run?.number === number);
}
