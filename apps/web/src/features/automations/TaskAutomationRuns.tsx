import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { TaskId } from "@/components/ui/task-id";
import { formatLogTime } from "@/domain/time";
import { preloadOnIntent } from "@/lib/lazy-surface";
import { cn } from "@/lib/utils";
import { useCachedAutomationList, useTaskAutomationRuns } from "./home-data";
import { automationWindowSurface } from "./lazy";
import { openAutomation } from "./open";
import { outcomeWord } from "./words";

/**
 * Compact strip at the top of a task's History when live automations ran in response to events on this task, where no
 * task details stand beside the reader (there the details list the same runs: RightPanel's automations part).
 * Skipped runs are excluded to avoid noise; clicking any row jumps straight to that run in the automation window.
 */
export function TaskAutomationRuns({ taskId }: { taskId: string }) {
  const { t, i18n } = useTranslation("automations");
  const runs = useTaskAutomationRuns(taskId).data;
  const list = useCachedAutomationList().data?.automations;
  const [expanded, setExpanded] = useState(false);
  const meaningful = (runs ?? []).filter(run => run.state !== "skipped");
  if (!meaningful.length) return null;
  const names = new Map((list ?? []).map(item => [item.id, item.name]));
  const visible = expanded ? meaningful : meaningful.slice(0, 2);
  const hidden = meaningful.length - visible.length;
  return <section data-task-automation-runs aria-label={t("taskRuns.label")} className="mb-2 border-b border-rule pb-2">
    <ul className="m-0 list-none p-0">
      {visible.map(run => {
        const name = names.get(run.automationId);
        const failed = run.state === "failed";
        return <li key={`${run.automationId}:${run.number}`}>
          <button type="button" data-task-automation-run={`${run.automationId}:${run.number}`}
            {...preloadOnIntent(automationWindowSurface)}
            onClick={() => openAutomation(run.automationId, "log", run.number)}
            className="flex w-full items-baseline gap-2 rounded-sm py-1 text-start text-xs hover:bg-row-hover">
            <span className="flex-none rounded-sm px-1 text-xs text-muted ring-1 ring-line">{t("origin.chip")}</span>
            <span className="min-w-0 flex-1 truncate text-ink">
              <TaskId id={run.automationId} className="text-muted tabular-nums" />{name ? ` ${name}` : ""}
            </span>
            <span className={cn("flex-none tabular-nums", failed ? "font-semibold text-error" : "text-muted")}>
              {outcomeWord(t, run)} {formatLogTime(run.at, i18n.language)}
            </span>
            <Icon name="right" className="size-3 flex-none text-muted" />
          </button>
        </li>;
      })}
    </ul>
    {hidden > 0 && <button type="button" onClick={() => setExpanded(true)}
      className="mt-0.5 text-xs text-muted hover:text-ink">
      {t("taskRuns.more", { count: hidden })}
    </button>}
  </section>;
}
