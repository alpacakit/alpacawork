import { useComposedRefs } from "radix-ui/internal";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { PaneBar } from "@/components/ui/pane-bar";
import { GearButton } from "@/components/ui/gear-button";
import { HeadAction } from "@/components/ui/head-action";
import { useDimmed } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { DETAIL_WIDTH } from "@/features/change-history/widths";
import { BesideScopeSwitch } from "@/features/inbox/BesideScopeSwitch";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { openAutomations, openInboxAutomationRun } from "@/features/inbox/state";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { useAutomationNames, useResultsBeside } from "./data";
import { isResultOf, useOpenAutomation } from "./opened";
import type { ResultFilter } from "./results";
import { ResultFilters, resultView, RunResults } from "./RunResults";

/** How the results are narrowed: the same beside every task, and found so on coming back from one opened. */
const useFilter = create<{ result: ResultFilter }>(() => ({ result: "all" }));
const show = (result: ResultFilter) => useFilter.setState({ result });

/** What the automations' runs came to, as a tab beside a task. */
export function TaskAutomationsTab({ task }: { task: string }) {
  const { t } = useTranslation("automations");
  const { result } = useFilter(), names = useAutomationNames();
  const read = useResultsBeside(task, result), { scope, waiting } = read, dim = useDimmed(waiting);
  const { value: listShown } = useVisibleTaskTab(task, ref => ref.kind === "automation-list" || undefined);
  const run = useOpenAutomation(task, "run");
  const attach = useViewerScroll(useViewerReading());
  const area = useComposedRefs<HTMLDivElement>(attach, measureScrollGutter);
  return <div data-app-content="automations" className="flex min-h-0 flex-1 flex-col">
    <PaneBar>
      <div className={`mx-auto flex items-start gap-2 ${DETAIL_WIDTH.band}`}>
        <BesideScopeSwitch task={task} content="automations" />
        {!listShown && <HeadAction><GearButton data-automations-open-screen className="ms-auto flex-none" label={t("openScreen")} onClick={openAutomations} /></HeadAction>}
      </div>
    </PaneBar>
    {/* Another scope's results are read from their own top, once they are here. */}
    <div key={scope} ref={area} data-sheet-scroll className="min-h-0 flex-1 overflow-auto pt-(--page-top) pb-8 scroll-gutter [--page-top:--spacing(2)]">
      <div className={cn("mx-auto", DETAIL_WIDTH.column, dim)}>
        <div className="mb-2 flex flex-wrap items-center gap-2"><ResultFilters value={result} onChange={show} /></div>
        <RunResults read={read} names={names} onOpen={each => openInboxAutomationRun(task, each.automationId, resultView(each))} isActive={isResultOf(run)}
          empty={result === "all" ? <Message tone="empty" icon="automation" size="region" title={t(scope === "task" ? "taskTab.noRuns" : scope === "project" ? "taskTab.noRunsProject" : "runs.empty")} />
            : <Message tone="empty" icon="automation" size="region" title={t("runs.emptyFiltered")} secondary={{ label: t("list.clearFilters"), run: () => show("all") }} />} />
      </div>
    </div>
  </div>;
}
