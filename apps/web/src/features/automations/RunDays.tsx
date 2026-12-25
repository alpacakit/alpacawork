import { Fragment, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DayHead, DayWords } from "@/features/reader/DayHead";
import { calendarDays } from "@/domain/time";
import { useListMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import type { Run } from "./shape";
import { dayCounts } from "./words";

/** `directory`: each run is a line that opens elsewhere, so the list moves as runs come. In an automation's own window a
 * run's report is read in its row, which the browser keeps in place as runs come above it. */
export function RunDays({ runs, row, directory }: { runs: readonly Run[]; row: (run: Run) => ReactNode; directory?: boolean }) {
  const { t } = useTranslation("automations");
  const today = useNow();
  const list = useRef<HTMLDivElement>(null);
  // The runs themselves, not only which they are: one read further may stand taller above what is read.
  useListMotion(list, [runs], undefined, undefined, { keepsReading: true });
  // The history stays inside its column: the day headings and the rows' marks start on the column's edge.
  return <div ref={directory ? list : undefined} data-automation-run-days className={cn("relative [--day-head:1.5rem] [--gutter:0px] [--history-inset:0px] [--history-sticky-edge:0px]", directory && "[overflow-anchor:none]")}>
    {calendarDays(runs, run => Date.parse(run.at)).map(day => {
      const counts = dayCounts(day.rows);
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
      return <section key={day.key} data-day={directory ? undefined : day.at} className={directory ? "mt-3 first:mt-0" : undefined}>
        {directory ? <h3 data-automation-run-day={day.at} data-motion-key={`day:${day.key}`}
          className="m-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2 text-xs tabular-nums">
          <DayWords at={day.at} today={today}>{summary}</DayWords>
        </h3>
          : <DayHead at={day.at} today={today}>{summary}</DayHead>}
        <ul className="isolate m-0 mt-1 list-none p-0">{day.rows.map(run => <Fragment key={`${run.automationId}:${run.number}`}>{row(run)}</Fragment>)}</ul>
      </section>;
    })}
  </div>;
}
