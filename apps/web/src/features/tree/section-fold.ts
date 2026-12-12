import { useTranslation } from "react-i18next";
import { dayAge, dayHeading } from "@/domain/day-clock";
import { useToday } from "@/state/clock";
import { useLayoutEffect, useMemo, useState } from "react";
import { calendarDayOffset, calendarDays } from "@/domain/time";
import { deviceValue, jsonCodec, useDeviceValue } from "@/lib/device-storage";

const defaults = {
  doing: false, review: true, awaited: true, todo: true, held: true, done: false, "review/earlier": false,
};
type Section = keyof typeof defaults;
type Choices = Partial<Record<Section, boolean>>;
export type ListLayout = { layout: "phone" } | {
  layout: "inbox"; mode: "inbox" | "other"; show: (mode: "inbox" | "other") => void;
};
const rules = {
  inbox: { defaults, accumulate: false },
  phone: { defaults: { ...defaults, doing: true, awaited: false, held: false }, accumulate: true },
};

export const foldsOpen = deviceValue<Choices>("alpacawork.homeSections", jsonCodec((value) => {
  if (typeof value !== "object" || value === null) return null;
  return Object.fromEntries(Object.entries(value).filter(([key, open]) => typeof open === "boolean" && Object.hasOwn(defaults, key)));
}), {});

/** Revealing a linked task changes this visit only. Only an explicit toggle changes the device preference. */
export function useSections(layout: ListLayout, target: Section | undefined) {
  const { defaults, accumulate } = rules[layout.layout];
  const show = layout.layout === "inbox" ? layout.show : undefined;
  const stored = useDeviceValue(foldsOpen);
  const [revealed, reveal] = useState<Choices>({});
  useLayoutEffect(() => {
    if (!target) return;
    const earlier = target === "review/earlier";
    const section = earlier ? "review" : target;
    show?.(section === "review" || section === "doing" ? "inbox" : "other");
    const opened = earlier ? { review: true, "review/earlier": true } : { [section]: true };
    reveal(current => accumulate ? { ...current, ...opened } : opened);
  }, [target, show, accumulate]);
  const openSections = useMemo(() => ({ ...defaults, ...stored, ...revealed }), [defaults, stored, revealed]);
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

const OWN_DAYS = 2;
export const isEarlier = (at: number, now: number) => calendarDayOffset(now, at) >= OWN_DAYS;
export const OLD_DAYS = 7;

/** One day, its rows latest first. `at`: its start, the same whichever rows it holds; null for the old days, which stand together. */
export type Day<R> = { key: string; at: number | null; age: number; rows: R[] };

/** A section's rows by day: its own days (OWN_DAYS), then the fold of the days before; null when there are none before. */
export type SectionDays<R> = { days: Day<R>[]; earlier: { count: number; days: Day<R>[] } | null };

const startOf = (now: number, age: number) => { const day = new Date(now); day.setHours(0, 0, 0, 0); day.setDate(day.getDate() - age); return day.getTime(); };

/** A section's rows by day, no days when it holds no row. */
export function sectionDays<R>(rows: readonly R[], at: (row: R) => number, now: number): SectionDays<R> {
  if (!rows.length) return { days: [], earlier: null };
  // An own day's key is its age, so its line stays as the day turns.
  const days = Array.from({ length: OWN_DAYS }, (_, age): Day<R> => ({ key: `${age}`, at: startOf(now, age), age, rows: [] }));
  const before: Day<R>[] = [];
  // A server clock a little ahead does not make a day after today.
  for (const day of calendarDays(rows, (row) => Math.min(at(row), now))) {
    const age = calendarDayOffset(now, day.at), old = age >= OLD_DAYS, last = before.at(-1);
    if (age < OWN_DAYS) days[age]!.rows.push(...day.rows);
    else if (old && last?.at === null) last.rows.push(...day.rows);
    else before.push({ key: old ? "old" : day.key, at: old ? null : new Date(day.at).setHours(0, 0, 0, 0), age, rows: day.rows });
  }
  const count = before.reduce((sum, { rows }) => sum + rows.length, 0);
  return { days, earlier: count ? { count, days: before } : null };
}

export function useDayWords(day?: Day<unknown>) {
  const { t, i18n } = useTranslation("people");
  const today = useToday();
  const name = !day ? t("day.earlier") : day.at === null ? t("day.agoOrMore", { count: OLD_DAYS }) : dayAge(day.age, t);
  const date = day?.at != null ? dayHeading(day.at, today, t, i18n.language).date : null;
  return { name, date };
}
