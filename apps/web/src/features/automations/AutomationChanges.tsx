import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { HEAD_MARK_GAP } from "@/components/ui/button";
import { DetailBar } from "@/components/ui/detail-bar";
import { ChangeHistoryList } from "@/features/change-history/ChangeHistoryList";
import { ChangeSteps } from "@/features/change-history/ChangeSteps";
import { useChangeHistoryList, type ChangeHistoryScope } from "@/features/change-history/data";
import { groupEntriesByDay } from "@/features/change-history/grouping";
import { useDetailEscape } from "@/features/change-history/use-detail-escape";
import { openViewBeside } from "@/features/inbox/state";
import { cn } from "@/lib/utils";
import { useAutomationChangeVersion } from "./data";

/** The changes of a scope that belongs to one automation: to its own settings, or by the tasks one of its runs created. */
export function AutomationChanges({ automation, scope, empty }: {
  automation: string; scope: ChangeHistoryScope; empty: string;
}) {
  const listQuery = useChangeHistoryList(scope, useAutomationChangeVersion(automation));
  const { entries } = listQuery;
  const dayGroups = useMemo(() => groupEntriesByDay(entries), [entries]);
  const { t } = useTranslation("changes");
  const [openSeq, setOpenSeq] = useState<number | null>(null);
  useDetailEscape(openSeq !== null, () => setOpenSeq(null));
  // No task stands beside this window, so what a change points at opens in the change history.
  return <>
    {openSeq !== null && <DetailBar back={t("list.back")} onBack={() => setOpenSeq(null)}>
      <div className={cn("flex flex-none items-center", HEAD_MARK_GAP)}><ChangeSteps dayGroups={dayGroups} narrowed seq={openSeq} onStep={setOpenSeq} /></div>
    </DetailBar>}
    {/* The line of the tabs or of the page's head already gives the room the list keeps over its first day. */}
    <div className="-mt-3"><ChangeHistoryList listQuery={listQuery} dayGroups={dayGroups} openSeq={openSeq} onOpen={setOpenSeq}
    onOpenView={openViewBeside} shownTarget={scope.target} shownAutomation={automation}
    narrowed empty={{ title: empty }} /></div>
  </>;
}
