import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, HEAD_MARK_GAP } from "@/components/ui/button";
import { DetailBar } from "@/components/ui/detail-bar";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { Seg } from "@/components/ui/tabs";
import { ChangeHistoryList } from "@/features/change-history/ChangeHistoryList";
import { ChangeSteps } from "@/features/change-history/ChangeSteps";
import { useChangeHistoryList, type ChangeHistoryScope } from "@/features/change-history/data";
import { groupEntriesByDay } from "@/features/change-history/grouping";
import { useDetailEscape } from "@/features/change-history/use-detail-escape";
import { openViewBeside } from "@/features/inbox/state";
import { cn } from "@/lib/utils";
import { useAutomationChangeSummary, useAutomationChangeVersion } from "./data";

type Part = "made" | "settings";

/**
 * The changes behind one automation: those of the tasks it created, and those of its own settings. With `run`, those of
 * the tasks one run created.
 */
export function ChangesPane({ id, run, onAllRuns }: {
  id: string; run: number | null; onAllRuns: () => void;
}) {
  return run === null ? <AllRunsChanges id={id} /> : <OneRunChanges id={id} run={run} onAllRuns={onAllRuns} />;
}

function OneRunChanges({ id, run, onAllRuns }: { id: string; run: number; onAllRuns: () => void }) {
  const { t } = useTranslation("automations");
  return <div data-automation-changes>
    <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <h3 className="m-0 text-sm font-semibold text-ink">{t("changes.run", { number: run })}</h3>
      <Button variant="ref" size="note" data-automation-changes-all onClick={onAllRuns}
        className="touch-target [--touch-room-y:--spacing(4)]">{t("changes.allRuns")}</Button>
    </div>
    <Changes key={run} automation={id} scope={{ madeBy: id, madeByRun: run }} empty={t("changes.emptyRun")} />
  </div>;
}

function AllRunsChanges({ id }: { id: string }) {
  const { t } = useTranslation("automations");
  const [picked, setPicked] = useState<Part | null>(null);
  const made = useAutomationChangeSummary(id, { madeBy: id });
  const settings = useAutomationChangeSummary(id, { kind: "automation", target: id });
  const error = made.error ?? settings.error;
  if (error && !(made.data && settings.data)) {
    return <ReadFailure what={t("changes:list.failed")} error={error} retry={() => { void made.refetch(); void settings.refetch(); }} />;
  }
  if (!made.data || !settings.data) return <PendingRegion pending shape="rows" />;
  // Until one is picked, the part that holds something stands open.
  const part: Part = picked ?? (made.data.lines === 0 && settings.data.lines > 0 ? "settings" : "made");
  return <div data-automation-changes>
    <Seg label={t("pane.changes")} value={part} onChange={setPicked} className="mb-2"
      items={[["made", t("changes.made"), made.data.lines], ["settings", t("changes.settings"), settings.data.lines]]} />
    {part === "made"
      ? <Changes key="made" automation={id} scope={{ madeBy: id }} empty={t("changes.emptyMade")} />
      : <Changes key="settings" automation={id} scope={{ kind: "automation", target: id }} empty={t("changes.emptySettings")} />}
  </div>;
}

function Changes({ automation, scope, empty }: {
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
    <ChangeHistoryList listQuery={listQuery} dayGroups={dayGroups} openSeq={openSeq} onOpen={setOpenSeq}
    onOpenView={openViewBeside} shownTarget={scope.target} shownAutomation={automation}
    narrowed empty={{ title: empty }} />
  </>;
}
