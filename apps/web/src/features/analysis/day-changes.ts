import type { ChangeDatesView } from "@alpacawork/contract/change-results";
import { useMemo } from "react";
import type { Head } from "./contract";
import { useChangeDates } from "./data";
import type { Span } from "./place";
import { CHANGED_KINDS, type ChangeCount, type DayChanges } from "./rows";

type Read = Pick<ChangeDatesView, "changes">;
type Shown = Pick<Head, "project" | "period">;
/** The changes read for the days a chart shows: an answer for other days or another project is still on its way. */
export function changesFor(read: { data: Read & { head: Shown } | undefined; isError: boolean }, head: Shown): Read | "reading" | "failed" {
  const of = read.data?.head;
  if (of && of.project === head.project && of.period.from === head.period.from && of.period.to === head.period.to) return read.data!;
  return read.isError ? "failed" : "reading";
}
/**
 * How many settings of each kind changed on each day, as the server's zone has them: one changed again that day counts
 * once, as the history the day opens has one line for it. Only changes the history holds: one from before it would open
 * empty. The history also follows the files of skills and instructions (AGENTS.md); a day on which only those changed is
 * left out.
 */
export function changesByDay(changes: (Pick<Read["changes"][number], "kind" | "editsInHistory"> & { target: { id: string } })[], timeZone: string): ReadonlyMap<string, readonly ChangeCount[]> {
  // en-CA writes YYYY-MM-DD.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const days = new Map<string, Map<ChangeCount["kind"], Set<string>>>();
  for (const kind of CHANGED_KINDS) for (const change of changes) if (change.kind === kind) for (const edit of change.editsInHistory) {
    const at = day.format(new Date(edit)), kinds = days.get(at) ?? new Map<ChangeCount["kind"], Set<string>>();
    days.set(at, kinds.set(kind, (kinds.get(kind) ?? new Set()).add(change.target.id)));
  }
  return new Map([...days].map(([at, kinds]) => [at, [...kinds].map(([kind, targets]) => ({ kind, count: targets.size }))]));
}
/** What changed in the harness's settings on the days the charts show. */
export function useDayChanges(project: string | null, span: Span, head: Head): DayChanges {
  const read = changesFor(useChangeDates(project, span, CHANGED_KINDS), head);
  return useMemo(() => typeof read === "string" ? read : changesByDay(read.changes, head.timeZone), [read, head.timeZone]);
}
