import { useMemo } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { useTranslation } from "react-i18next";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { AppScopeSwitch } from "@/features/inbox/AppScopeSwitch";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { AllRunsLine, AutomationGroups } from "./AutomationsFace";
import { useAutomationList, useTaskRunCount, useTaskTreeRuns } from "./data";
import { useAutomationListLayout } from "./list";
import { RunDays } from "./RunDays";

/** The automations as a tab beside a task: the runs that touched it and the tasks below it, or every automation. */
export function TaskAutomationsTab({ task, all }: { task: string; all: boolean }) {
  const count = useTaskRunCount(task);
  return <div data-app-content="automations" className="@container flex min-h-0 flex-1 flex-col">
    <div ref={measureScrollGutter} className="flex-none overflow-hidden border-b border-line py-3 scroll-gutter-ground narrow:py-2">
      <AppScopeSwitch task={task} kind="app-automations" all={all} count={count} />
    </div>
    <Scroller key={all ? "all" : task}>{all ? <Automations task={task} /> : <Runs task={task} />}</Scroller>
  </div>;
}

function Scroller({ children }: { children: React.ReactNode }) {
  const attach = useViewerScroll(useViewerReading());
  const area = useComposedRefs<HTMLDivElement>(attach, measureScrollGutter);
  return <div ref={area} data-sheet-scroll className="min-h-0 flex-1 overflow-auto pt-2 pb-8 scroll-gutter">{children}</div>;
}

function Automations({ task }: { task: string }) {
  const { automations, failed, retry, groups } = useAutomationListLayout();
  const { t } = useTranslation("automations");
  if (failed && !automations) return <ReadFailure what={t("list.failed")} error={failed} retry={retry} />;
  if (!automations) return <PendingRegion pending shape="automations" />;
  if (!automations.length) return <Message tone="empty" title={t("empty.title")} />;
  return <AutomationGroups compact groups={groups} onOpen={id => openInboxAutomationRun(task, id)} />;
}

function Runs({ task }: { task: string }) {
  const { t } = useTranslation("automations");
  const list = useAutomationList();
  const runs = useTaskTreeRuns(task);
  const named = useMemo(() => new Map(list.data?.automations.map(automation => [automation.id, automation])), [list.data]);
  const failed = runs.data ? list.data ? null : list : runs;
  if (failed?.error) return <ReadFailure what={t("runs.failed")} error={failed.error} retry={() => void failed.refetch()} />;
  if (!runs.data || !list.data) return <PendingRegion pending shape="reports" />;
  if (!runs.data.length) return <Message tone="empty" title={t("runs.emptyTask")} />;
  return <RunDays directory runs={runs.data} row={run => {
    const automation = named.get(run.automationId);
    return automation && <AllRunsLine run={run} automation={automation} onOpen={() => openInboxAutomationRun(task, run.automationId, run.number)} />;
  }} />;
}
