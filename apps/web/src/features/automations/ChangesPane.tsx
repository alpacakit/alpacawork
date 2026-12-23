import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { Seg } from "@/components/ui/tabs";
import { ChangeHistoryList } from "@/features/change-history/ChangeHistoryList";
import { useChangeHistoryList, type ChangeHistoryScope } from "@/features/change-history/data";
import { openChangeHistoryDetailTab } from "@/features/change-history/open";
import { openInboxView } from "@/features/inbox/state";
import { useViewStore } from "@/state/view-store";
import { useAutomationChangeSummary } from "./data";

type Part = "made" | "settings";

/**
 * The changes behind one automation: those of the tasks it created, and those of its own settings. With `run`, those of
 * the tasks one run created.
 */
export function ChangesPane({ id, run, onAllRuns, inTab }: {
  id: string; run: number | null; onAllRuns: () => void; inTab: boolean;
}) {
  const { t } = useTranslation("automations");
  const [picked, setPicked] = useState<Part | null>(null);
  const made = useAutomationChangeSummary(id, { madeBy: id, ...(run !== null && { madeByRun: run }) });
  const settings = useAutomationChangeSummary(id, { kind: "automation", target: id });
  if (run !== null) {
    return <div data-automation-changes>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="m-0 text-sm font-semibold text-ink">{t("changes.run", { number: run })}</h3>
        <Button variant="ref" size="note" data-automation-changes-all onClick={onAllRuns}
          className="touch-target [--touch-room-y:--spacing(4)]">{t("changes.allRuns")}</Button>
      </div>
      <Changes key={run} scope={{ madeBy: id, madeByRun: run }} inTab={inTab} showTask empty={t("changes.emptyRun")} />
    </div>;
  }
  const error = made.error ?? settings.error;
  if (error && !(made.data && settings.data)) {
    return <ReadFailure what={t("changes:list.failed")} error={error} retry={() => { void made.refetch(); void settings.refetch(); }} />;
  }
  if (!made.data || !settings.data) return <PendingRegion pending shape="rows" />;
  // Until one is picked, the part that holds something stands open.
  const part: Part = picked ?? (made.data.total === 0 && settings.data.total > 0 ? "settings" : "made");
  return <div data-automation-changes>
    <Seg label={t("pane.changes")} value={part} onChange={setPicked} className="mb-2"
      items={[["made", t("changes.made"), made.data.total], ["settings", t("changes.settings"), settings.data.total]]} />
    {part === "made"
      ? <Changes key="made" scope={{ madeBy: id }} inTab={inTab} showTask empty={t("changes.emptyMade")} />
      : <Changes key="settings" scope={{ kind: "automation", target: id }} inTab={inTab} empty={t("changes.emptySettings")} />}
  </div>;
}

function Changes({ scope, inTab, showTask, empty }: { scope: ChangeHistoryScope; inTab: boolean; showTask?: boolean; empty: string }) {
  const listQuery = useChangeHistoryList(scope);
  const [expanded, setExpanded] = useState<number | null>(null);
  return <ChangeHistoryList listQuery={listQuery} expandedSeq={expanded} onExpand={seq => setExpanded(seq ?? null)}
    // Beside a task, what a change points at opens beside it; elsewhere it opens in the change history.
    onOpenView={view => inTab ? openInboxView(useViewStore.getState().selected!, view) : openChangeHistoryDetailTab(view)}
    narrowed scoped showTask={showTask} empty={{ title: empty }} />;
}
