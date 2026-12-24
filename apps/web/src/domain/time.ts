/** ISO timestamps are displayed in the browser's time zone. */
const two = (value: number) => String(value).padStart(2, "0");
const clockOf = (date: Date) => `${two(date.getHours())}:${two(date.getMinutes())}`;
const dayOf = (date: Date, locale: string) => dates(locale).long.format(localCalendarTime(date));
// Format the same local calendar day as clockOf, even after the browser's time zone changes.
const localCalendarTime = (date: Date) => date.getTime() - date.getTimezoneOffset() * 60_000;
/** One set of formats per language: making one costs far more than using it, and lists say a date on every row. */
const dateFormats = new Map<string, {
  short: Intl.DateTimeFormat;
  withYear: Intl.DateTimeFormat;
  padded: Intl.DateTimeFormat;
  long: Intl.DateTimeFormat;
  weekday: Intl.DateTimeFormat;
  zero: string;
}>();
function dates(locale: string) {
  const cached = dateFormats.get(locale);
  if (cached) return cached;
  const formats = {
    short: new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", timeZone: "UTC" }),
    withYear: new Intl.DateTimeFormat(locale, { year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC" }),
    padded: new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", timeZone: "UTC" }),
    long: new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", timeZone: "UTC" }),
    weekday: new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }),
    zero: new Intl.NumberFormat(locale).format(0),
  };
  dateFormats.set(locale, formats);
  return formats;
}
function logDayOf(date: Date, locale: string): string {
  const { padded, zero } = dates(locale);
  // Some date patterns leave single-digit fields even when asked for two digits.
  return padded.formatToParts(localCalendarTime(date)).map(({ type, value }) =>
    (type === "month" || type === "day") && [...value].length === 1 ? zero + value : value).join("");
}
function logTimeOf(date: Date, locale: string): string {
  return `${logDayOf(date, locale)} ${clockOf(date)}`;
}
const sameDayOf = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Calendar comparisons use the reader's local day, including across DST and year boundaries. */
export function sameCalendarDay(at: number, other: number): boolean {
  return sameDayOf(new Date(at), new Date(other));
}

export function calendarDayOffset(at: number, other: number): number {
  const a = new Date(at), b = new Date(other);
  return (Date.UTC(a.getFullYear(), a.getMonth(), a.getDate()) - Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())) / 86_400_000;
}

/** Rows in their own order, divided where the reader's calendar day turns; a row without a time stands alone. */
export function calendarDays<R>(rows: readonly R[], at: (row: R) => number): { key: string; at: number; rows: R[] }[] {
  const days: { key: string; at: number; rows: R[] }[] = [];
  for (const row of rows) {
    const time = at(row), date = new Date(time);
    const key = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    const day = days.at(-1);
    if (day && Number.isFinite(time) && day.key === key) day.rows.push(row);
    else days.push({ key, at: time, rows: [row] });
  }
  return days;
}

/** "Mon": the weekday of `at`'s local calendar day. */
export const formatWeekday = (at: number, locale: string): string => dates(locale).weekday.format(localCalendarTime(new Date(at)));

/** A date says its year only when it differs from the reference year's. */
export function formatCalendarDate(at: number, reference: number, locale: string): string {
  const date = new Date(at), today = new Date(reference);
  const formats = dates(locale);
  return (date.getFullYear() === today.getFullYear() ? formats.short : formats.withYear).format(localCalendarTime(date));
}

/** "14:12" */
export function formatClock(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return clockOf(date);
}

/** A `datetime-local` field's value for an instant, in the reader's time zone; empty for none. */
export function localInputOf(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(localCalendarTime(date)).toISOString().slice(0, 16);
}

/** The instant a `datetime-local` field names in the reader's time zone; empty while it is incomplete. */
export function isoOfLocalInput(value: string): string {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

/** "14:12" on the day of `now`, otherwise "09/25 14:12" (notification rows). */
export function formatNoticeTime(iso: string, locale: string, now = new Date()): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return sameDayOf(date, now) ? clockOf(date) : logTimeOf(date, locale);
}

/** "14:12" today, otherwise "09/25": the time that takes the least room, for a line whose tab gives it in full. */
export function formatGlanceTime(iso: string, locale: string, now = new Date()): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return sameDayOf(date, now) ? clockOf(date) : logDayOf(date, locale);
}

/** "09/25 14:12" (history entries) */
export function formatLogTime(iso: string, locale: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return logTimeOf(date, locale);
}

/** "09/25": the day of a history entry's time, for a heading over that day's times. */
export function formatLogDay(iso: string, locale: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return logDayOf(date, locale);
}

/** The localized month and day followed by a 24-hour clock time. */
export function formatDayTime(iso: string, locale: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return " ";
  return `${dayOf(date, locale)} ${clockOf(date)}`;
}

/** Whole minutes from `iso` to `now`; null when the time is not known or lies ahead. */
export function minutesSince(iso: string | null, now: number): number | null {
  if (iso === null) return null;
  const start = Date.parse(iso);
  if (!Number.isFinite(start)) return null;
  // The shared clock ticks every 30 seconds, so what happened since its last tick is newer than its now: just now.
  return Math.max(0, Math.floor((now - start) / 60_000));
}
