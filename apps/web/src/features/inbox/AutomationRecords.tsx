import { useTranslation } from "react-i18next";
import { ReadFailure } from "@/components/ui/loadable";
import { useAutomationRuns, useShownAutomation } from "@/features/automations/data";
import { useAutomationListLayout, useListedRuns } from "@/features/automations/list";
import { automationsHome } from "@/features/automations/place";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TaskId } from "@/components/ui/task-id";
import { formatClock } from "@/domain/time";
import { openAutomation } from "@/features/automations/open";
import { RunRow, RunTasks } from "@/features/automations/RunParts";
import { outcomeWord, runLine } from "@/features/automations/words";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { Column } from "./column";

export function AutomationRecordsSide() {
  const { t } = useTranslation("ui");
  const selectedId = useViewStore((state) => state.automation?.id ?? null);

  return (
    <Column label={t("inbox.automationRecordsTitle")}>
      <header className="flex min-h-11 flex-none items-center gap-2 border-b border-rule px-3 py-1.5">
        <Icon name="history" className="size-4 flex-none text-muted" />
        <h2 className="m-0 flex-1 truncate text-sm font-semibold text-ink">
          {t("inbox.automationRecordsTitle")}
        </h2>
        {selectedId && <TaskId id={selectedId} className="text-xs text-soft tabular-nums" />}
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {selectedId ? <SingleAutomationRecords id={selectedId} /> : <AllAutomationRecords />}
      </div>
    </Column>
  );
}

function SingleAutomationRecords({ id }: { id: string }) {
  const { t } = useTranslation("ui");
  const { t: ta } = useTranslation("automations");
  const { automation, read } = useShownAutomation(id);
  const runs = useAutomationRuns(id);
  const failure = read.error && !automation ? read : runs.error && !runs.data ? runs : null;
  if (failure) return <ReadFailure what={ta("runs.failed")} error={failure.error ?? undefined} retry={() => failure.refetch()} />;
  if (!automation || !runs.data) return <div className="p-3"><RegionSkeleton shape="rows" /></div>;
  const list = runs.data;
  if (list.length === 0) {
    return (
      <div className="p-4 text-xs text-soft">
        <p className="m-0">{t("inbox.automationRecordsEmpty")}</p>
      </div>
    );
  }

  return (
    <ul className="m-0 list-none p-0">
      {list.map((run) => <RunRow key={run.number} automation={automation} run={run} />)}
    </ul>
  );
}

function AllAutomationRecords() {
  const { t } = useTranslation("ui");
  const { t: ta } = useTranslation("automations");
  const place = useViewStore(state => state.automations) ?? automationsHome;
  const layout = useAutomationListLayout(place);
  const { runs, named, filtered } = useListedRuns(place, layout);
  if (layout.failed && !layout.automations) return <ReadFailure what={ta("list.failed")} error={layout.failed} retry={layout.retry} />;
  if (runs.error && !runs.data) return <ReadFailure what={ta("runs.failed")} error={runs.error} retry={() => runs.refetch()} />;
  if (!filtered) return <div className="p-3"><RegionSkeleton shape="rows" /></div>;
  if (filtered.length === 0) {
    return (
      <div className="flex flex-col gap-2 p-4 text-xs text-soft">
        <p className="m-0 font-medium text-ink">{t("inbox.automationRecordsEmptyTitle")}</p>
        <p className="m-0">{t("inbox.automationRecordsEmpty")}</p>
      </div>
    );
  }

  return (
    <ul className="m-0 list-none divide-y divide-rule p-0">
      {filtered.map((run) => {
        const auto = named.get(run.automationId);
        const line = runLine(ta, run);
        const failed = run.state === "failed";
        return (
          <li key={`${run.automationId}:${run.number}`} className="px-3 py-2.5 text-xs hover:bg-row-hover">
            <div className="flex items-baseline gap-2">
              <span className="flex-none tabular-nums text-soft">{formatClock(run.at)}</span>
              <button
                type="button"
                onClick={() => openAutomation(run.automationId, "log", run.number)}
                className="min-w-0 flex-1 cursor-pointer truncate text-left font-medium text-ink hover:underline"
              >
                {auto?.name ?? run.automationId}
              </button>
              <span className={cn("flex-none", failed ? "font-semibold text-error" : "text-muted")}>
                {outcomeWord(ta, run)}
              </span>
            </div>
            {line && <p className="mt-1 mb-0 truncate text-muted">{line}</p>}
            {run.tasks.length > 0 && (
              <div className="mt-1">
                <RunTasks run={run} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
