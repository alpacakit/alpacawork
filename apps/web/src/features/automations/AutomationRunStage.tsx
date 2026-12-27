import { useTranslation } from "react-i18next";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { COLUMN } from "@/features/reader/reading-column";
import { cn } from "@/lib/utils";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { useShownAutomation } from "./data";
import { openAutomationInFace } from "./open";
import { RunPage } from "./RunPage";

/** One run of an automation as a tab beside a task: the same page as over the automation's results. */
export function AutomationRunStage({ taskId, automationId, runNumber }: { taskId: string; automationId: string; runNumber: number }) {
  const { t } = useTranslation("automations");
  const { automation, read } = useShownAutomation(automationId);
  return <div ref={measureScrollGutter} data-automation-run-stage={`${automationId}:${runNumber}`} data-sheet-scroll
    className="pane-read min-h-0 flex-1 overflow-auto bg-surface pb-8 text-ink scroll-gutter">
    {automation ? <RunPage automation={automation} number={runNumber} view={{ pane: "log", run: runNumber }} show={({ pane, run }) =>
      pane === "log" ? openInboxAutomationRun(taskId, automationId, run) : openAutomationInFace(automationId, { pane, run })} />
      : <div className={cn("pt-4", COLUMN.body)}>{read.error ? <ReadFailure what={t("window.failed", { id: automationId })} error={read.error} retry={() => read.refetch()} size="region" />
        : <RegionSkeleton shape="text" />}</div>}
  </div>;
}
