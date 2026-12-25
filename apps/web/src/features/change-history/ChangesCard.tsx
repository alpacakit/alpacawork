import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { GearButton } from "@/components/ui/gear-button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { OnlyThisTask, useOnlyThisTask, type AppWideContent } from "@/features/inbox/OnlyThisTask";
import { openInboxChanges } from "@/features/inbox/state";
import { useViewStore } from "@/state/view-store";
import { useChangeHistorySummary, useTaskChangeVersion } from "./data";
import { historyLines } from "./grouping";
import { LineRow } from "./LineRow";
import { openChangeHistory } from "./open";
import { changeHistoryPlace } from "./place";
import { CHANGES_TAB, useOpenedBeside } from "./tab-places";

/** What an Overview card says of the change history: the latest settings changed, and the ways to the others and to the Git work. */
export function ChangesCardBody({ task }: { task: string }) {
  const { t } = useTranslation("changes");
  const only = useOnlyThisTask(CHANGES_TAB), project = useViewStore(state => state.project);
  const version = useTaskChangeVersion(task);
  const { data, error, refetch } = useChangeHistorySummary(only ? { taskTree: task } : { project }, version);
  const lines = useMemo(() => historyLines(data?.latest ?? []), [data]);
  const opened = useOpenedBeside(task, CHANGES_TAB);
  if (!data) return error ? <ReadFailure what={t("list.failed")} error={error} retry={() => void refetch()} /> : <RegionSkeleton shape="rows" rows={5} />;
  if (data.lines === 0) return <p data-widget-meta className="m-0 py-1">{t("card.empty")}</p>;
  const others = data.settings - lines.length;
  return <div className="@container/changes">
    <ul className="m-0 list-none p-0">{lines.map(line => <li key={line.id} data-motion-key={line.id}>
      <LineRow line={line} dated data-active={opened !== undefined && line.seqs.has(opened) || undefined} onClick={() => openInboxChanges(task, line.entry.seq)} />
    </li>)}</ul>
    {others > 0 && <Onward data-motion-key="more" label={t("card.more", { count: others })} onClick={() => openInboxChanges(task)} />}
    {data.git > 0 && <Onward data-motion-key="git" data-card-git label={t("card.git", { count: data.git })} onClick={() => openInboxChanges(task, undefined, "git")} />}
  </div>;
}

/** A line of a card that leads to its tab. */
function Onward({ label, ...props }: { label: string; onClick: () => void; "data-motion-key": string; "data-card-git"?: boolean }) {
  return <button type="button" {...props} className="focus-inset hang flex min-h-7 cursor-pointer items-center justify-between gap-2 rounded-control text-left text-xs text-muted tabular-nums hover:bg-hover narrow:min-h-11">
    {label}<Icon name="right" className="size-3 flex-none text-soft" />
  </button>;
}

/** The marks at the end of the heading of a card of the change history, or of one of its groups. */
export function ChangesCardActions({ content, group }: { content: AppWideContent; group?: number }) {
  const { t } = useTranslation("changes");
  return <><OnlyThisTask content={content} /><GearButton data-change-open-screen label={t("openScreen")} onClick={() => openChangeHistory(changeHistoryPlace({ group }))} /></>;
}
