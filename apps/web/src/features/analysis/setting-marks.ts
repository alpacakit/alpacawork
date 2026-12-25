import type { ChangeDatesView } from "@alpacawork/contract/change-results";
import { useMemo } from "react";
import type { Head } from "./contract";
import { useChangeDates } from "./data";
import type { Span } from "./place";
import type { SettingMarks } from "./rows";

type Changes = ChangeDatesView["changes"];
type Shown = Pick<Head, "project" | "period">;
/** The changes read for the days a chart shows: an answer for other days or another project is still on its way. */
export function marksFor(read: { data: { head: Shown; changes: Changes } | undefined; isError: boolean }, head: Shown): Changes | "reading" | "failed" {
  const of = read.data?.head;
  if (of && of.project === head.project && of.period.from === head.period.from && of.period.to === head.period.to) return read.data!.changes;
  return read.isError ? "failed" : "reading";
}
const MARKED = ["model-rule", "policy"] as const;
/**
 * The days a chart marks for these changes, as the server's zone has them. Only those the change history holds: a mark
 * opens its day there, and one from before the history would open empty.
 */
export function markedDays(changes: Pick<Changes[number], "editsInHistory">[], timeZone: string): string[] {
  // en-CA writes YYYY-MM-DD.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  return [...new Set(changes.flatMap(change => change.editsInHistory.map(at => day.format(new Date(at)))))];
}
/** The days on which how the AI is picked (the model rules) or told to work (the policies) changed, as the charts' marks. */
export function useSettingMarks(project: string | null, span: Span, head: Head): SettingMarks {
  const changes = marksFor(useChangeDates(project, span, MARKED), head);
  return useMemo(() => typeof changes === "string" ? changes : markedDays(changes, head.timeZone), [changes, head.timeZone]);
}
