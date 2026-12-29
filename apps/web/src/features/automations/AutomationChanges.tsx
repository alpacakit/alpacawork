import { useMemo } from "react";
import { HEAD_MARK_GAP } from "@/components/ui/button";
import { ChangeHistoryList } from "@/features/change-history/ChangeHistoryList";
import { ChangeSteps } from "@/features/change-history/ChangeSteps";
import { useChangeHistoryList, type ChangeHistoryScope } from "@/features/change-history/data";
import { groupEntriesByDay } from "@/features/change-history/grouping";
import { useDetailEscape } from "@/features/change-history/use-detail-escape";
import { openViewBeside } from "@/features/inbox/state";
import { cn } from "@/lib/utils";
import { useAutomationChangeVersion } from "./data";

/** The changes of a scope that belongs to one automation: to its own settings, or by the tasks one of its runs created. */
export function AutomationChanges({ automation, scope, empty, change, onOpen, onClose }: {
  automation: string; scope: ChangeHistoryScope; empty: string; /** The one opened in the list's place. */ change?: number; onOpen: (seq: number) => void; onClose: () => void;
}) {
  const listQuery = useChangeHistoryList(scope, useAutomationChangeVersion(automation));
  const { entries } = listQuery;
  const dayGroups = useMemo(() => groupEntriesByDay(entries), [entries]);
  useDetailEscape(change !== undefined, onClose);
  // No task stands beside this window, so what a change points at opens in the change history.
  return <>
    {change !== undefined && <div className={cn("flex items-center justify-end empty:hidden", HEAD_MARK_GAP)}>
      <ChangeSteps dayGroups={dayGroups} narrowed seq={change} onStep={onOpen} />
    </div>}
    <ChangeHistoryList listQuery={listQuery} dayGroups={dayGroups} openSeq={change ?? null} onOpen={onOpen}
    onOpenView={openViewBeside} shownTarget={scope.target} shownAutomation={automation}
    narrowed empty={{ title: empty }} />
  </>;
}
