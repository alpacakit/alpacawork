import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DayHead } from "@/features/reader/DayHead";
import { sameCalendarDay } from "@/domain/time";
import { useNow } from "@/state/clock";
import type { Run } from "./shape";
import { dayCounts } from "./words";

export function RunDays({ runs, row }: { runs: readonly Run[]; row: (run: Run) => ReactNode }) {
  const { t } = useTranslation("automations");
  const today = useNow();
  const days: { at: number; runs: Run[] }[] = [];
  for (const run of runs) {
    const at = Date.parse(run.at);
    if (!days.length || !sameCalendarDay(days.at(-1)!.at, at)) days.push({ at, runs: [] });
    days.at(-1)!.runs.push(run);
  }
  return <div data-automation-run-days className="[--day-head:1.5rem] [--gutter:0px] [--history-sticky-edge:0px]">
    {days.map(day => {
      const counts = dayCounts(day.runs);
      return <section key={day.at} className="mb-2">
        <DayHead at={day.at} today={today}><span className="text-muted">
          {t("runs.dayCounts", { ran: counts.ran, failed: counts.failed, skipped: counts.skipped })}
        </span></DayHead>
        <ul className="isolate m-0 list-none p-0">{day.runs.map(run => <Fragment key={`${run.automationId}:${run.number}`}>{row(run)}</Fragment>)}</ul>
      </section>;
    })}
  </div>;
}
