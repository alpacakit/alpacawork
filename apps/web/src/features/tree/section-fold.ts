import { HOME_SECTIONS, type HomeSection } from "@alpacawork/contract";
import { calendarDayOffset, calendarDays } from "@/domain/time";
import { deviceValue, jsonCodec } from "@/lib/device-storage";

/**
 * How each home section starts on a device where the reader has not opened or closed it yet. `rows`: how many rows an
 * open section shows before "N more". `days`: an open section is divided into the days its rows have stood there since,
 * which its order must be by too (contract's homeRowAt).
 */
export const SECTION_START: Readonly<Record<HomeSection, { open: boolean; rows?: number; days?: true }>> = {
  doing: { open: true, rows: 4 }, error: { open: true }, review: { open: true, days: true },
  awaited: { open: false }, todo: { open: true }, held: { open: false }, done: { open: false },
};

/** What the reader opens and closes on the list: a section, or one of a section's days. `start`: how it starts. */
export type Fold = { readonly key: string; readonly start: boolean };
export const foldOf = (section: HomeSection): Fold => ({ key: section, start: SECTION_START[section].open });

/** A day this old or older is not told apart from the days before it. */
export const OLD_DAYS = 7;
const DAY_KEY = /^(\w+)\/(\d+)-(\d+)-(\d+)$/;
/** Whether a stored key still names something the list draws: a section, or one of its days not yet among the old ones. */
function drawable(key: string, now: number): boolean {
  const section = HOME_SECTIONS.find((each) => each === key.split("/")[0]);
  if (!section) return false;
  if (key === section) return true;
  if (!SECTION_START[section].days) return false;
  const day = DAY_KEY.exec(key);
  return day ? calendarDayOffset(now, new Date(Number(day[2]), Number(day[3]) - 1, Number(day[4])).getTime()) < OLD_DAYS
    : key === `${section}/old`;
}

/** Only the folds the reader set otherwise than they start; the rest follow their start. */
export type FoldsOpen = Readonly<Record<string, boolean>>;
export const foldsOpen = deviceValue<FoldsOpen>("alpacawork.homeSections", jsonCodec((value) => {
  if (typeof value !== "object" || value === null) return null;
  const now = Date.now();
  return Object.fromEntries(Object.entries(value).filter(([key, open]) => typeof open === "boolean" && drawable(key, now)));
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

/** One day of a section's rows, latest first. `at`: its start, the same whichever rows it holds; null for the old days, which stand together. */
export type Day<R> = Fold & { at: number | null; age: number; open: boolean; rows: R[] };

/**
 * A section's rows by day, or null when it is not divided. Today and yesterday start open, and the newest day whichever
 * it is, so the section never starts with no row; the days before start closed.
 */
export function sectionDays<R>(section: HomeSection, rows: readonly R[], at: (row: R) => number, now: number, state: Pick<FoldState, "stored" | "opened">): Day<R>[] | null {
  if (!SECTION_START[section].days) return null;
  const days: { at: number | null; key: string; age: number; rows: R[] }[] = [];
  // A server clock a little ahead does not make a day after today.
  for (const day of calendarDays(rows, (row) => Math.min(at(row), now))) {
    const age = calendarDayOffset(now, day.at), old = age >= OLD_DAYS, last = days.at(-1);
    if (old && last?.at === null) last.rows.push(...day.rows);
    else days.push({ at: old ? null : new Date(day.at).setHours(0, 0, 0, 0), key: `${section}/${old ? "old" : day.key}`, age: old ? OLD_DAYS : age, rows: day.rows });
  }
  return days.map((day, index) => {
    const fold = { key: day.key, start: index === 0 || day.age <= 1 };
    return { ...day, ...fold, open: isOpen(fold, state) };
  });
}
