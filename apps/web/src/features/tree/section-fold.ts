import { useTranslation } from "react-i18next";
import { dayAge, dayHeading } from "@/domain/day-clock";
import { useToday } from "@/state/clock";
import { useMemo, useState } from "react";
import { calendarDayOffset, calendarDays } from "@/domain/time";
import { deviceValue, jsonCodec, useDeviceValue } from "@/lib/device-storage";

const defaults = {
  doing: false, "doing/rest": false, awaited: true, todo: true, held: true, done: false,
};
type Section = keyof typeof defaults;
/** How many In progress rows show before the rest fold (`doing/rest`). */
export const FIRST_DOING = 5;
type Choices = Partial<Record<Section, boolean>>;
export const foldsOpen = deviceValue<Choices>("alpacawork.homeSections", jsonCodec((value) => {
  if (typeof value !== "object" || value === null) return null;
  return Object.fromEntries(Object.entries(value).filter(([key, open]) => typeof open === "boolean" && Object.hasOwn(defaults, key)));
}), {});

/** Revealing a linked task changes this visit only. Only an explicit toggle changes the device preference. */
export function useSections(target: Section | undefined) {
  const stored = useDeviceValue(foldsOpen);
  const [revealed, reveal] = useState<Choices>({});
  // Opened in the same commit as the row that comes in, so the section and what holds it unfold as one move.
  const [last, setLast] = useState<Section>();
  if (target !== last) {
    setLast(target);
    // The rest stands inside In progress: it opens with it, and going on to one of the first rows leaves it open.
    const fold = target === "doing/rest" ? "doing" : target;
    if (target && fold) reveal(current => ({ ...current[fold] && current, [fold]: true, [target]: true }));
  }
  const openSections = useMemo(() => ({ ...defaults, ...stored, ...revealed }), [stored, revealed]);
  const toggleSection = (key: Section) => {
    const next = { ...stored, [key]: !openSections[key] };
    if (next[key] === defaults[key]) delete next[key];
    foldsOpen.set(next);
    reveal(current => {
      const remaining = { ...current };
      delete remaining[key];
      return remaining;
    });
  };
  return { openSections, toggleSection };
}

/** Which waiting rows holding several tasks are open: none until pressed, and the one (`row`) holding the task being read. */
export function useOpenWaitingRows(row: string | undefined, task: string | null) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [last, setLast] = useState<string>();
  // Told by the task too: going on to another one in a row folded by hand shows it.
  const target = row && `${row} ${task}`;
  if (target !== last) {
    setLast(target);
    if (row && !open.has(row)) setOpen(new Set(open).add(row));
  }
  const toggle = (key: string) => setOpen(current => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  return { openRows: open, toggleRow: toggle };
}

const OLD_DAYS = 7;

/** One day, its rows latest first. `at`: its start, the same whichever rows it holds; null for the old days, which stand together. */
export type Day<R> = { key: string; at: number | null; age: number; rows: R[] };

/** A section's rows by day, latest first: only the days that hold a row. */
export function sectionDays<R>(rows: readonly R[], at: (row: R) => number, now: number): Day<R>[] {
  const days: Day<R>[] = [];
  // A server clock a little ahead does not make a day after today.
  for (const day of calendarDays(rows, (row) => Math.min(at(row), now))) {
    const age = calendarDayOffset(now, day.at), old = age >= OLD_DAYS, last = days.at(-1);
    if (old && last?.at === null) last.rows.push(...day.rows);
    else days.push({ key: old ? "old" : day.key, at: old ? null : new Date(day.at).setHours(0, 0, 0, 0), age, rows: day.rows });
  }
  return days;
}

export function useDayWords(day: Day<unknown>) {
  const { t, i18n } = useTranslation("people");
  const today = useToday();
  const name = day.at === null ? t("day.agoOrMore", { count: OLD_DAYS }) : dayAge(day.age, t);
  const date = day.at !== null ? dayHeading(day.at, today, t, i18n.language).date : null;
  return { name, date };
}
