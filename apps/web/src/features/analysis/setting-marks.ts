import type { ChangeDatesView } from "@alpacawork/contract/change-results";
import { useMemo } from "react";
import type { Head } from "./contract";
import { useChangeDates } from "./data";
import type { Span } from "./place";
import type { SettingMarks } from "./rows";

type Read = Pick<ChangeDatesView, "changes" | "historyFrom">;
export type SettingChanges = Read & { head: Shown };
type Shown = Pick<Head, "project" | "period">;
/** The changes read for the days a chart shows: an answer for other days or another project is still on its way. */
export function marksFor(read: { data: SettingChanges | undefined; isError: boolean }, head: Shown): Read | "reading" | "failed" {
  const of = read.data?.head;
  if (of && of.project === head.project && of.period.from === head.period.from && of.period.to === head.period.to) return read.data!;
  return read.isError ? "failed" : "reading";
}
const MARKED = ["model-rule", "policy"] as const;
export const useSettingChanges = (project: string | null, span: Span, enabled: boolean) => useChangeDates(project, span, MARKED, enabled);
/**
 * The days a chart marks for these changes and the day the change history begins, as the server's zone has them. Only
 * changes the history holds: a mark opens its day there, and one from before the history would open empty.
 */
export function markedDays({ changes, historyFrom }: { changes: Pick<Read["changes"][number], "editsInHistory">[]; historyFrom: string | null }, timeZone: string) {
  // en-CA writes YYYY-MM-DD.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const dayOf = (at: string) => day.format(new Date(at));
  return { days: [...new Set(changes.flatMap(change => change.editsInHistory.map(dayOf)))], from: historyFrom === null ? null : dayOf(historyFrom) };
}
/** The days on which how the AI is picked (the model rules) or told to work (the policies) changed, as the charts' marks. */
export function useSettingMarks(changes: SettingChanges | undefined, failed: boolean, head: Head): SettingMarks {
  const read = marksFor({ data: changes, isError: failed }, head);
  return useMemo(() => typeof read === "string" ? read : markedDays(read, head.timeZone), [read, head.timeZone]);
}
