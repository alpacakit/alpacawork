import type { z } from "zod";
import type { automationCalendarSchema } from "@alpacawork/contract/automation-program";
import { formatClock } from "@/domain/time";
import type { CalendarPeriod } from "./place";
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

/** One automation on one day: its runs and the times ahead of it, and the one of them it is read by. */
export type DayRow = { id: string; name: string; day: string; entries: Entry[]; lead: Entry; ran: boolean };
/**
 * What stands on each day, one row an automation, by the time it first runs. It is read by a failure nothing has worked
 * since, else by its latest run, else by what is ahead. An automation that runs many times on a day has its row over the days instead (`oftenRows`).
 */
export function rowsByDay({ entries, busyDays }: Calendar): ReadonlyMap<string, DayRow[]> {
  const busy = new Set(busyDays.map(({ automationId, day }) => `${automationId} ${day}`));
  const days = new Map<string, Map<string, Entry[]>>();
  for (const entry of entries) {
    const day = dayOf(entry), id = entry.automationId;
    if (busy.has(`${id} ${day}`)) continue;
    const rows = days.get(day) ?? days.set(day, new Map()).get(day)!;
    const own = rows.get(id);
    if (own) own.push(entry); else rows.set(id, [entry]);
  }
  return new Map([...days].map(([day, rows]) => [day, [...rows].map(([id, own]): DayRow => {
    const newest = [...own].reverse(), latest = newest.find(({ run }) => run !== null);
    return { id, name: own[0]!.name, day, entries: own, lead: newest.find(unresolved) ?? latest ?? own[0]!, ran: latest !== undefined };
  })]));
}

/** An automation that runs many times a day, over the days shown. */
export type OftenRow = { id: string; name: string; count: number; failed: number; unresolved: number };
export function oftenRows(busyDays: readonly BusyDay[], days: readonly string[]): OftenRow[] {
  const shown = new Set(days), rows = new Map<string, OftenRow>();
  for (const { automationId: id, name, day, count, failed, unresolved: open } of busyDays) {
    if (!shown.has(day)) continue;
    const row = rows.get(id);
    if (row) { row.count += count; row.failed += failed; row.unresolved += open; }
    else rows.set(id, { id, name, count, failed, unresolved: open });
  }
  return [...rows.values()];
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
 * day is read once; a failure nothing has worked since stands on its own day besides. A day with more than its lines says how many are left.
 */
export function monthWeek(days: string[], byDay: ReadonlyMap<string, DayRow[]>): MonthWeek {
  const rows = days.map(day => byDay.get(day) ?? []);
  const bars: Omit<Bar, "lane">[] = [], alone: DayRow[][] = days.map(() => []), last = new Map<string, DayRow[]>();
  const close = (own: DayRow[]) => {
    const from = days.indexOf(own[0]!.day);
    if (own.length === 1) { alone[from]!.push(own[0]!); return; }
    bars.push({ rows: own, from, to: from + own.length - 1, ran: own.filter(row => row.ran).length });
    for (const row of own) if (unresolved(row.lead)) alone[days.indexOf(row.day)]!.push(row);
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
  const ends: Omit<Bar, "lane">[][] = [];
  const laid = bars.map((bar): Bar => {
    let lane = ends.findIndex(own => own.every(({ from, to }) => to < bar.from || from > bar.to));
    if (lane < 0) lane = ends.push([]) - 1;
    ends[lane]!.push(bar);
    return { ...bar, lane };
  });
  const lanes = ends.length < LINES ? ends.length : LINES - 2;
  return { days, lanes, bars: laid.filter(bar => bar.lane < lanes), cells: alone.map((own, column) => {
    const hidden = laid.filter(bar => bar.lane >= lanes && bar.from <= column && column <= bar.to).map(bar => bar.rows[column - bar.from]!);
    // A failed day of a bar with no lane is in both.
    const held = [...new Set([...own, ...hidden])].sort((a, b) => Number(unresolved(b.lead)) - Number(unresolved(a.lead)));
    const left = LINES - lanes, room = held.length > left ? left - 1 : left;
    return { rows: held.slice(0, room), more: held.slice(room) };
  }) };
}
