import type { ChangeResult } from "@alpacawork/contract/change-results";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Head } from "./contract";
import { useChanges } from "./data";
import type { Span } from "./place";
import type { SettingMarks } from "./rows";
import { useChangeTitle } from "./change-words";

type Shown = Pick<Head, "project" | "period">;
/** The changes read for the days a chart shows: an answer for other days or another project is still on its way. */
export function marksFor(read: { data: { head: Shown; changes: ChangeResult[] } | undefined; isError: boolean }, head: Shown): ChangeResult[] | "reading" | "failed" {
  const of = read.data?.head;
  if (of && of.project === head.project && of.period.from === head.period.from && of.period.to === head.period.to) return read.data!.changes;
  return read.isError ? "failed" : "reading";
}
/** On which days how the AI is picked (the model rules) or told to work (the policies) changed, as the charts' marks. */
export function useSettingMarks(project: string | null, span: Span, head: Head): SettingMarks {
  const title = useChangeTitle();
  const { t } = useTranslation("analysis");
  const rules = marksFor(useChanges(project, span, "model-rule"), head), policies = marksFor(useChanges(project, span, "policy"), head);
  return useMemo(() => {
    if (rules === "failed" || policies === "failed") return "failed";
    if (rules === "reading" || policies === "reading") return "reading";
    // The day as the server's zone has it (en-CA writes YYYY-MM-DD).
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: head.timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    return [...rules, ...policies].map(change => ({ day: day.format(new Date(change.lastAt)),
      words: `${t(`changes.kind.${change.kind}`)}${t("sep")}${title(change)}` }));
  }, [rules, policies, head.timeZone, t, title]);
}
