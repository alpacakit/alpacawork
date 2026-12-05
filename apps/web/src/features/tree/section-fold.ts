import { HOME_SECTIONS, type HomeSection } from "@alpacawork/contract";
import { calendarDayOffset, calendarDays } from "@/domain/time";
import { deviceValue, jsonCodec } from "@/lib/device-storage";

/**
 * How each home section starts on a device where the reader has not opened or closed it yet. `rows`: how many rows an
 * open section shows before "N more". `days`: an open section shows its rows by day (sectionDays), by when they have
 * stood there since, which its order must be by too (contract's homeRowAt).
 */
export const SECTION_START: Readonly<Record<HomeSection, { open: boolean } & ({ rows?: number; days?: never } | { rows?: never; days?: true })>> = {
  doing: { open: true, rows: 4 }, error: { open: true }, review: { open: true, days: true },
  awaited: { open: false }, todo: { open: true }, held: { open: false }, done: { open: false },
};

/** What the reader opens and closes on the list: a section, or its fold of the days before (earlierFoldOf). `start`: how it starts. */
export type Fold = { readonly key: string; readonly start: boolean };
export const foldOf = (section: HomeSection): Fold => ({ key: section, start: SECTION_START[section].open });
/**
 * A section of days (SECTION_START's `days`) shows its rows of today and yesterday each under its day's line, drawn though
 * it holds no row, so a day with none is told from one not shown. Its rows from before stand together in one fold, which
 * starts folded and is drawn only while it holds any.
 */
export const OWN_DAYS = 2;
export const earlierFoldOf = (section: HomeSection): Fold => ({ key: `${section}/earlier`, start: false });
const FOLD_KEYS: ReadonlySet<string> = new Set(HOME_SECTIONS.flatMap((section) =>
  SECTION_START[section].days ? [section, earlierFoldOf(section).key] : [section]));

/** A day this old or older is not told apart from the days before it. */
export const OLD_DAYS = 7;

/** Only the folds the reader set otherwise than they start; the rest follow their start. */
export type FoldsOpen = Readonly<Record<string, boolean>>;
export const foldsOpen = deviceValue<FoldsOpen>("alpacawork.homeSections", jsonCodec((value) => {
  if (typeof value !== "object" || value === null) return null;
  return Object.fromEntries(Object.entries(value).filter(([key, open]) => typeof open === "boolean" && FOLD_KEYS.has(key)));
}), {});

/** What the reader sees. `opened`: opened for this visit only, for the task open in the detail. */
export type FoldState = { stored: FoldsOpen; opened: ReadonlySet<string>; more: ReadonlySet<HomeSection> };

export const isOpen = (fold: Fold, { stored, opened }: Pick<FoldState, "stored" | "opened">) =>
  opened.has(fold.key) || (stored[fold.key] ?? fold.start);

/** The stored choices after the reader sets `fold` to `open`; a choice equal to how it starts is not kept. */
export function storedWith(stored: FoldsOpen, fold: Fold, open: boolean): FoldsOpen {
  const next = { ...stored };
  if (open === fold.start) delete next[fold.key]; else next[fold.key] = open;
  return next;
}

/**
 * What the reader sees of one section. `shown`: how many of its `length` rows are drawn. `hidden`: rows behind "N more"
 * (0 while they are all shown); null when there is no such button, as on a closed section or one within its first rows.
 */
export function sectionFold(section: HomeSection, length: number, state: FoldState): { open: boolean; shown: number; hidden: number | null } {
  const open = isOpen(foldOf(section), state);
  if (!open) return { open, shown: 0, hidden: null };
  const first = SECTION_START[section].rows;
  if (first === undefined || length <= first) return { open, shown: length, hidden: null };
  const shown = state.more.has(section) ? length : first;
  return { open, shown, hidden: length - shown };
}

/** One day, its rows latest first. `at`: its start, the same whichever rows it holds; null for the old days, which stand together. */
export type Day<R> = { key: string; at: number | null; age: number; rows: R[] };

/** A section's rows by day: its own days (OWN_DAYS), then the fold of the days before; null when there are none before. */
export type SectionDays<R> = { days: Day<R>[]; earlier: { fold: Fold; count: number; days: Day<R>[] } | null };

const startOf = (now: number, age: number) => { const day = new Date(now); day.setHours(0, 0, 0, 0); day.setDate(day.getDate() - age); return day.getTime(); };

/** A section's rows by day; null when the section is not divided, no days when it holds no row. */
export function sectionDays<R>(section: HomeSection, rows: readonly R[], at: (row: R) => number, now: number): SectionDays<R> | null {
  if (!SECTION_START[section].days) return null;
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
  return { days, earlier: count ? { fold: earlierFoldOf(section), count, days: before } : null };
}
