import { useId, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { TaskLabel } from "@/components/ui/state-label";
import { formatCalendarDate, formatClock } from "@/domain/time";
import { sectionDays } from "@/features/tree/section-fold";
import { preloadOnIntent } from "@/lib/lazy-surface";
import { cn } from "@/lib/utils";
import { useToday } from "@/state/clock";
import { useViewStore } from "@/state/view-store";
import { ROW_COVER } from "./AutomationMark";
import { useMadeTaskLook } from "./data";
import { useAutomationsInView } from "./home-data";
import { automationWindowSurface } from "./lazy";
import { openAutomation } from "./open";
import type { ListedAutomation } from "./shape";

type Results = ListedAutomation["results"];
export type AutomationResult = { automation: ListedAutomation; latest: NonNullable<Results["latest"]>; unread: number };

/** The latest result of each automation in view, one row an automation, by the day it came. */
export function useAutomationResults() {
  const { automations, failed, retry } = useAutomationsInView();
  const today = new Date(useToday()).setHours(23, 59, 59, 999);
  const rows = useMemo(() => automations?.flatMap(automation => {
    const { latest, unread } = automation.results;
    return latest ? [{ automation, latest, unread }] : [];
  }).sort((a, b) => Date.parse(b.latest.at) - Date.parse(a.latest.at)), [automations]);
  const days = useMemo(() => rows && sectionDays(rows, row => Date.parse(row.latest.at), today), [rows, today]);
  return { days, unread: !!rows?.some(row => row.unread > 0), failed, retry };
}

/** Opens a result itself: its run, over the automation's history. */
export const openResult = ({ automation, latest }: AutomationResult) => openAutomation(automation.id, "log", latest.run);

/** When what a row stands for arrived: the clock under its day's heading, the date (`dated`) where days stand together. */
export function ArrivedTime({ id, at, dated }: { id: string; at: number; dated: boolean }) {
  const { i18n } = useTranslation(), iso = new Date(at).toISOString();
  return <time id={id} dateTime={iso} data-inbox-row-time className="flex-none text-xs tabular-nums">
    {dated ? formatCalendarDate(at, Date.now(), i18n.language) : formatClock(iso)}
  </time>;
}

/** One automation's row in the task list's frame (inbox/TaskRow): its name and time, then its latest result in a line. */
export function ResultRow({ result, dated }: { result: AutomationResult; dated: boolean }) {
  const { t } = useTranslation("automations");
  const { automation, latest, unread } = result;
  const selected = useViewStore(state => state.automation?.id === automation.id);
  const metaId = useId(), timeId = useId();
  return <li data-row={automation.id} data-automation-result={automation.id} data-motion-key={automation.id} data-picked={selected || undefined}
    className="relative isolate px-pane py-2">
    <div className="flex min-w-0 items-baseline gap-3">
      <button type="button" data-inbox-line-open aria-current={selected || undefined} aria-describedby={`${metaId} ${timeId}`}
        {...preloadOnIntent(automationWindowSurface)} onClick={() => openResult(result)}
        className={cn("min-w-0 flex-1 cursor-pointer truncate text-left", ROW_COVER)}>
        <span data-inbox-row-title data-unread={unread > 0 || undefined} dir="auto">{automation.name}</span>
      </button>
      <ArrivedTime id={timeId} at={Date.parse(latest.at)} dated={dated} />
    </div>
    <div id={metaId} data-inbox-row-meta className="mt-0.5 flex min-w-0 items-center gap-x-3 text-xs">
      <span dir="auto" className="min-w-0 flex-1 truncate">{latest.summary}</span>
      {latest.tasks.length > 0 ? <ResultTasks tasks={latest.tasks} />
        : unread > 1 && <span className="flex-none tabular-nums">{t("results.unread", { count: unread })}</span>}
    </div>
  </li>;
}

/** The task the result handed work to, with its state now, and how many more there are. */
function ResultTasks({ tasks: [first, ...rest] }: { tasks: AutomationResult["latest"]["tasks"] }) {
  const look = useMadeTaskLook(first!);
  return <span className="flex flex-none items-center gap-x-1.5 tabular-nums">
    {first!.id}
    {look && <TaskLabel task={look} />}
    {rest.length > 0 && <span>+{rest.length}</span>}
  </span>;
}
