import type { AutomationRecent, AutomationResultRow } from "@alpacawork/contract/automation-program";
import type { Run } from "./shape";

/**
 * How what the runs came to is laid out, the same for an automation that runs once a month and one that runs every
 * minute, and whatever starts it: a row is one result, and the runs that came to the same one share it. The server
 * makes the rows and the days; here they are cut for reading.
 */
export type Result = Omit<AutomationResultRow, "run"> & { run: Run };
/** `day`: the newest day the section stands for; `from`: the first one, the same but where days in a row share its one row. */
export type ResultDay = { day: string; from: string; rows: Result[] };

/** Rows a day shows before the rest of them are asked for. */
export const DAY_ROWS = 10;

/** A failure nothing has worked since, or a run still going: never folded away. */
const asksForALook = ({ outcome, run }: Result) => outcome === "active" || outcome === "failed" && run.recoveredAt === null;

/** The local calendar day of `day` (YYYY-MM-DD), as a time of it. */
export const dayTime = (day: string) => new Date(`${day}T12:00:00`).getTime();
export const localDay = (at: number) => {
  const date = new Date(at), two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};
/** The rows of a day shown at once: the first ones, and any further down that still ask for a look. */
export const shownOfDay = (results: readonly Result[], whole: boolean): readonly Result[] =>
  whole || results.length <= DAY_ROWS + 1 ? results : results.filter((result, index) => index < DAY_ROWS || asksForALook(result));

/** A row stays itself as later runs join it: it is named by its oldest run. */
export const resultKey = ({ automationId, runs }: Result) => `${automationId}:${runs.at(-1)![0]}`;

/** Read quieter than the results around it: nothing came of it, or it has been put right since. */
export const isQuiet = ({ outcome, run }: Pick<Result, "outcome" | "run">) => outcome === "quiet" || outcome === "skipped" || outcome === "stopped" || outcome === "failed" && run.recoveredAt !== null;

/** What the results are read for: everything, what something came of, or what failed. */
export const resultFilters = ["all", "result", "failed"] as const;
export type ResultFilter = typeof resultFilters[number];
/** The filters worth offering: one that would show nothing, or everything again, is no choice. */
export const offeredFilters = (counts: Record<ResultFilter, number> | null, chosen: ResultFilter): ResultFilter[] => {
  const offered = resultFilters.filter(filter => filter === "all" || filter === chosen || !!counts && counts[filter] > 0 && counts[filter] < counts.all);
  return offered.length > 1 ? offered : [];
};

export type RecentMark = AutomationRecent["marks"][number] | "active";
/**
 * The marks beside an automation's name, with what is under way at the end. A run still going is no mark of the
 * server's yet; one that went through while the task it handed the work to goes on turns where it stands. A failure or
 * a stop before it is never covered.
 */
export const shownMarks = ({ marks, running }: Pick<AutomationRecent, "marks" | "running">, working: boolean): RecentMark[] =>
  !working ? [...marks] : [...!running && marks.at(-1) === "done" ? marks.slice(0, -1) : marks.slice(-6), "active"];
