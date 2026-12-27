import { useTranslation } from "react-i18next";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { COLUMN } from "@/features/reader/reading-column";
import { cn } from "@/lib/utils";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { useShownAutomation } from "./data";
import { openAutomationInFace } from "./open";
import { underPage, type AutomationView } from "./place";
import { RunPages } from "./RunPage";

/** One run of an automation, or the runs that share a row, as a tab beside a task: the same page as over the automation's results. */
export function AutomationRunStage({ taskId, automationId, view }: { taskId: string; automationId: string; view: AutomationView }) {
  const { t } = useTranslation("automations");
  const { automation, read } = useShownAutomation(automationId);
  const show = (next: AutomationView) => next.pane === "log" ? openInboxAutomationRun(taskId, automationId, next) : openAutomationInFace(automationId, next);
  return <div ref={measureScrollGutter} data-automation-run-stage={`${automationId}:${view.run ?? view.runs}`} data-sheet-scroll
    className="pane-read min-h-0 flex-1 overflow-auto bg-surface pb-8 text-ink scroll-gutter">
    {automation ? <RunPages automation={automation} view={view} show={show} onBack={view.runs !== undefined && view.run !== undefined ? () => show(underPage(view)) : undefined} />
      : <div className={cn("pt-4", COLUMN.body)}>{read.error ? <ReadFailure what={t("window.failed", { id: automationId })} error={read.error} retry={() => read.refetch()} size="region" />
        : <RegionSkeleton shape="text" />}</div>}
  </div>;
}
