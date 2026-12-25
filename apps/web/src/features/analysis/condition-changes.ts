import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ConditionChangesView, Head } from "./contract";
import type { ConditionChangeMarks } from "./rows";

export function conditionChangesFor(read: { data?: ConditionChangesView; isError: boolean }, head: Head, current: boolean): ConditionChangesView["conditionChanges"] | "reading" | "failed" {
  const view = read.data;
  if (view && view.head.project === head.project && view.head.period.from === head.period.from && view.head.period.to === head.period.to)
    return view.conditionChanges;
  return read.isError && current ? "failed" : "reading";
}
const dayFormatters = new Map<string, Intl.DateTimeFormat>();
function dayFormatter(timeZone: string) {
  let formatter = dayFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormatters.set(timeZone, formatter);
  }
  return formatter;
}
/** The changes, by their local days and in words, as the charts' marks. */
export function useConditionChangeMarks(read: { data?: ConditionChangesView; isError: boolean }, head: Head, current: boolean): ConditionChangeMarks {
  const { t } = useTranslation("analysis");
  const changes = conditionChangesFor(read, head, current);
  return useMemo(() => {
    if (!Array.isArray(changes)) return changes;
    const day = dayFormatter(head.timeZone);
    return changes.map(change => ({ day: day.format(new Date(change.at)), words: change.changes.map(each => conditionChangeWords(each, t)) }));
  }, [changes, head.timeZone, t]);
}
/**
 * One change in words: a skill or an instruction file by its name (its versions are digests, which say nothing), the
 * others from what to what.
 */
function conditionChangeWords(change: ConditionChangesView["conditionChanges"][number]["changes"][number], t: (key: string, options?: Record<string, unknown>) => string) {
  const what = t(`change.${change.what}`);
  if (change.what === "skill" || change.what === "instruction-file")
    return t(change.from === null ? "change.added" : change.to === null ? "change.removed" : "change.updated", { what, name: change.name ?? "" });
  return t("change.fromTo", { what, from: change.from ?? "—", to: change.to ?? "—" });
}
