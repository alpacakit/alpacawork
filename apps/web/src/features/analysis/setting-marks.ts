import type { ChangeDatesView } from "@alpacawork/contract/change-results";
import { useMemo } from "react";
import type { Head } from "./contract";
import { useChangeDates } from "./data";
import type { Span } from "./place";
import type { SettingMarks } from "./rows";

type Read = Pick<ChangeDatesView, "changes">;
type Shown = Pick<Head, "project" | "period">;
/** The changes read for the days a chart shows: an answer for other days or another project is still on its way. */
export function marksFor(read: { data: Read & { head: Shown } | undefined; isError: boolean }, head: Shown): Read | "reading" | "failed" {
  const of = read.data?.head;
  if (of && of.project === head.project && of.period.from === head.period.from && of.period.to === head.period.to) return read.data!;
  return read.isError ? "failed" : "reading";
}
/**
 * The harness's settings whose edits this read ties to the change history. The history also follows the files of skills
 * and instructions (AGENTS.md); a day on which only those changed has no mark.
 */
const MARKED = ["policy", "check", "automation", "model-rule"] as const;
/**
 * The days a chart marks for these changes, as the server's zone has them. Only changes the history holds: a mark opens
 * its day there, and one from before the history would open empty.
 */
export function markedDays(changes: Pick<Read["changes"][number], "editsInHistory">[], timeZone: string) {
  // en-CA writes YYYY-MM-DD.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  return [...new Set(changes.flatMap(change => change.editsInHistory.map(at => day.format(new Date(at)))))];
}
/** The days on which the harness's settings changed, as the charts' marks. */
export function useSettingMarks(project: string | null, span: Span, head: Head): SettingMarks {
  const read = marksFor(useChangeDates(project, span, MARKED), head);
  return useMemo(() => typeof read === "string" ? read : markedDays(read.changes, head.timeZone), [read, head.timeZone]);
}
