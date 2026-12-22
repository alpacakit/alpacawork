import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DayHead, DayWords } from "@/features/reader/DayHead";
import { sameCalendarDay } from "@/domain/time";
import { useNow } from "@/state/clock";
import type { Run } from "./shape";
import { dayCounts } from "./words";

export function RunDays({ runs, row, directory }: { runs: readonly Run[]; row: (run: Run) => ReactNode; directory?: boolean }) {
  const { t } = useTranslation("automations");
  const today = useNow();
  const days: { at: number; runs: Run[] }[] = [];
  for (const run of runs) {
    const at = Date.parse(run.at);
    if (!days.length || !sameCalendarDay(days.at(-1)!.at, at)) days.push({ at, runs: [] });
    days.at(-1)!.runs.push(run);
  }
  // The history stays inside its column: the day headings and the rows' marks start on the column's edge.
  return <div data-automation-run-days className="[--day-head:1.5rem] [--gutter:0px] [--history-inset:0px] [--history-sticky-edge:0px]">
    {days.map(day => {
      const counts = dayCounts(day.runs);
      const parts: { key: string; text: string; error?: boolean }[] = [];
      if (counts.done > 0) parts.push({ key: "done", text: t("runs.dayDone", { count: counts.done }) });
      if (counts.failed > 0) parts.push({ key: "failed", text: t("runs.dayFailed", { count: counts.failed }), error: true });
      if (counts.running > 0) parts.push({ key: "running", text: t("runs.dayRunning", { count: counts.running }) });
      if (counts.waiting > 0) parts.push({ key: "waiting", text: t("runs.dayWaiting", { count: counts.waiting }) });
      if (counts.stopped > 0) parts.push({ key: "stopped", text: t("runs.dayStopped", { count: counts.stopped }) });
      if (counts.trial > 0) parts.push({ key: "trial", text: t("runs.dayTrial", { count: counts.trial }) });
      if (counts.skipped > 0) parts.push({ key: "skipped", text: t("runs.daySkipped", { count: counts.skipped }) });
      const summary = <span className="min-w-0 truncate text-xs font-normal tabular-nums text-muted">
        {parts.map((part, index) => <Fragment key={part.key}>
          {index > 0 && t("join")}
          <span className={part.error ? "font-semibold text-error" : undefined}>{part.text}</span>
        </Fragment>)}
      </span>;
      return <section key={day.at} data-day={directory ? undefined : day.at} className={directory ? "mt-3 first:mt-0" : undefined}>
        {directory ? <h3 data-automation-run-day={day.at}
          className="m-0 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 py-1.5 text-xs tabular-nums">
          <DayWords at={day.at} today={today}>{summary}</DayWords>
        </h3>
          : <DayHead at={day.at} today={today}>{summary}</DayHead>}
        <ul className="isolate m-0 mt-1 list-none p-0">{day.runs.map(run => <Fragment key={`${run.automationId}:${run.number}`}>{row(run)}</Fragment>)}</ul>
      </section>;
    })}
  </div>;
}
