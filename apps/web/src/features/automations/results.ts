import type { AutomationResultRow } from "@alpacawork/contract/automation-program";
import type { Run } from "./shape";

/**
 * How what the runs came to is laid out, the same for an automation that runs once a month and one that runs every
 * minute, and whatever starts it: a row is one result, and the runs of a day that came to the same one share it (the
 * server groups them). Here the days are joined and cut for reading.
 */
export type Result = Omit<AutomationResultRow, "run"> & { run: Run };
/** `day`: the newest day the section stands for; `from`: the oldest one, when several days in a row share its one row. */
export type ResultDay = { day: string; from: string | null; results: Result[] };

/** Rows a day shows before the rest of them are asked for. */
export const DAY_ROWS = 10;

/** Its own work is still going, or left something of its own to open: it never shares a row with another day's. */
const standsAlone = ({ outcome, run }: Result) => outcome === "active" || outcome === "result" || run.tasks.length > 0;
const withoutNumbers = (words: string | null) => words?.replace(/\d+(?:[.,:]\d+)*/g, "#") ?? null;
const saidBy = ({ run }: Result) => withoutNumbers(run.summary ?? run.error?.message ?? run.condition?.reason ?? run.reasonText);
const sameResult = (a: Result, b: Result) => a.automationId === b.automationId && a.outcome === b.outcome && a.run.kind === b.run.kind
  && a.run.reasonKind === b.run.reasonKind && !a.recoveredAt === !b.recoveredAt && saidBy(a) === saidBy(b);

/** A failure nothing has worked since, or a run still going: never folded away. */
const asksForALook = ({ outcome, recoveredAt }: Result) => outcome === "active" || outcome === "failed" && recoveredAt === null;

/** The local calendar day of `day` (YYYY-MM-DD), as a time of it. */
export const dayTime = (day: string) => new Date(`${day}T12:00:00`).getTime();
export const localDay = (at: number) => {
  const date = new Date(at), two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};
const dayBefore = (day: string) => localDay(dayTime(day) - 86_400_000);

/** Days in a row on which nothing but the same one thing happened read as one. Today is always its own. */
export function joinDays(days: readonly { day: string; results: Result[] }[], today: string): ResultDay[] {
  const joined: ResultDay[] = [];
  for (const { day, results } of days) {
    const last = joined.at(-1), [newer, other] = last?.results ?? [], [older, more] = results;
    if (last && newer && older && !other && !more && last.day !== today && dayBefore(last.from ?? last.day) === day
      && !standsAlone(newer) && !standsAlone(older) && sameResult(newer, older)) {
      last.from = day;
      last.results = [{ ...newer, runs: [...newer.runs, ...older.runs], count: newer.count + older.count,
        received: newer.received === null || older.received === null ? null : newer.received + older.received }];
    } else joined.push({ day, from: null, results: [...results] });
  }
  return joined;
}

/** The rows of a day shown at once: the first ones, and any further down that still ask for a look. */
export const shownOfDay = (results: readonly Result[], whole: boolean): readonly Result[] =>
  whole || results.length <= DAY_ROWS + 1 ? results : results.filter((result, index) => index < DAY_ROWS || asksForALook(result));

/** A row stays itself as later runs join it: it is named by its oldest run. */
export const resultKey = ({ automationId, runs }: Result) => `${automationId}:${runs.at(-1)![0]}`;

/** Read quieter than the results around it: nothing came of it, or it has been put right since. */
export const isQuiet = ({ outcome, recoveredAt }: Pick<Result, "outcome" | "recoveredAt">) => outcome === "quiet" || outcome === "skipped" || outcome === "stopped" || outcome === "failed" && recoveredAt !== null;

/** What the results are read for: everything, what something came of, or what failed. */
export const resultFilters = ["all", "result", "failed"] as const;
export type ResultFilter = typeof resultFilters[number];
/** The filters worth offering: one that would show nothing, or everything again, is no choice. */
export const offeredFilters = (counts: Record<ResultFilter, number> | null, chosen: ResultFilter): ResultFilter[] => {
  const offered = resultFilters.filter(filter => filter === "all" || filter === chosen || !!counts && counts[filter] > 0 && counts[filter] < counts.all);
  return offered.length > 1 ? offered : [];
};
