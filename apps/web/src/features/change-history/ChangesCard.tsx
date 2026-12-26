import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody, MoreLine } from "@/components/ui/disclosure";
import { GearButton } from "@/components/ui/gear-button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { CardGuide } from "@/features/inbox/CardGuide";
import { useOnlyThisTask } from "@/features/inbox/only-this-task";
import { openInboxChanges } from "@/features/inbox/state";
import { useViewStore } from "@/state/view-store";
import { useChangeHistoryList, useChangeHistorySummary, useReadToEnd, useTaskChangeVersion } from "./data";
import { historyLines, linesAcrossDays, listedForTask, type HistoryLine } from "./grouping";
import { LineRow } from "./LineRow";
import { openChangeHistory } from "./open";
import { changeHistoryPlace } from "./place";
import { CHANGES_TAB, useOpenedBeside } from "./tab-places";

/** How many lines a card shows at first, as many as the summary names. */
const ROWS = 3;
/** How many more it unfolds before it leads to the tab for the rest. */
const UNFOLDED = 10;

/** What an Overview card says of the change history: the latest settings changed, or where there are none the latest Git work, and the others unfolding below. */
export function ChangesCardBody({ task }: { task: string }) {
  const { t } = useTranslation("changes");
  const only = useOnlyThisTask(CHANGES_TAB), project = useViewStore(state => state.project);
  const version = useTaskChangeVersion(task);
  const { data, error, refetch } = useChangeHistorySummary(only ? { taskTree: task } : { project }, version);
  const latest = useMemo(() => historyLines(data?.latest ?? []), [data]);
  if (!data) return error ? <ReadFailure what={t("list.failed")} error={error} retry={() => void refetch()} /> : <RegionSkeleton shape="rows" rows={5} />;
  if (data.lines === 0) return <CardGuide say={only ? t("empty.task") : t("inbox.widgets.guide.changes", { ns: "ui" })} />;
  const more = (left: number) => t("card.more", { count: left }), gitLines = data.lines - data.settings;
  return <div className="@container/changes">
    {data.settings > 0 ? <CardRows task={task} lines={latest} /> : <ReadRows task={task} git from={0} count={ROWS} />}
    {data.settings > latest.length && <Unfolding data-motion-key="more" label={more(data.settings - latest.length)}><ReadRows task={task} from={latest.length} count={UNFOLDED} onward /></Unfolding>}
    {data.settings > 0 && gitLines > 0 && <Unfolding data-motion-key="git" data-card-git label={t("card.git", { count: data.git })}><ReadRows task={task} git from={0} count={UNFOLDED} onward /></Unfolding>}
    {data.settings === 0 && gitLines > ROWS && <Unfolding data-motion-key="git" data-card-git label={more(gitLines - ROWS)}><ReadRows task={task} git from={ROWS} count={UNFOLDED} onward /></Unfolding>}
  </div>;
}

function CardRows({ task, lines }: { task: string; lines: readonly HistoryLine[] }) {
  const only = useOnlyThisTask(CHANGES_TAB), opened = useOpenedBeside(task, CHANGES_TAB);
  return <ul className="m-0 list-none p-0">{lines.map((line, index) => <li key={line.id} data-motion-key={line.id}>
    <LineRow line={line} above={lines[index - 1]} dated inTask={only ? task : undefined} data-active={opened !== undefined && line.seqs.has(opened) || undefined} onClick={() => openInboxChanges(task, line.entry.seq)} />
  </li>)}</ul>;
}

/** Lines of the settings or of the Git work, read from the tab's own list. `onward`: past them it leads to the tab. */
function ReadRows({ task, git = false, from, count, onward = false }: { task: string; git?: boolean; from: number; count: number; onward?: boolean }) {
  const { t } = useTranslation("changes");
  const only = useOnlyThisTask(CHANGES_TAB), project = useViewStore(state => state.project), version = useTaskChangeVersion(task);
  const kind = git ? "git" : undefined;
  const list = useChangeHistoryList(only ? { taskTree: task, kind } : { project, kind }, only ? version : undefined);
  const { data, entries, error, hasNextPage, refetch } = list;
  const lines = useMemo(() => linesAcrossDays(listedForTask(entries.filter((entry) => (entry.target.kind === "git") === git), only ? task : undefined)), [entries, git, only, task]);
  const short = lines.length < from + count && hasNextPage;
  useReadToEnd(list, short);
  if (error && (!data || short)) return <ReadFailure what={t("list.failed")} error={error} retry={() => void refetch()} />;
  if (!data || short) return <RegionSkeleton shape="rows" rows={ROWS} />;
  return <>
    <CardRows task={task} lines={lines.slice(from, from + count)} />
    {onward && (hasNextPage || lines.length > from + count) && <button type="button" data-card-onward onClick={() => openInboxChanges(task, undefined, kind)}
      className="focus-inset hang flex min-h-7 cursor-pointer items-center justify-between gap-2 rounded-control text-left text-xs text-muted hover:bg-hover active:bg-press narrow:min-h-11">
      {t("card.all")}<Icon name="right" className="size-3 flex-none text-soft" />
    </button>}
  </>;
}

/** What a card keeps folded, read once it is unfolded. */
function Unfolding({ label, children, ...marks }: { label: string; children: ReactNode; "data-motion-key": string; "data-card-git"?: boolean }) {
  const [open, setOpen] = useState(false);
  return <><MoreLine {...marks} label={label} open={open} onClick={() => setOpen(!open)} /><DisclosureBody open={open} release>{children}</DisclosureBody></>;
}

/** The gear of a card of the change history, or of one of its groups. */
export function ChangesCardGear({ group }: { group?: number }) {
  const { t } = useTranslation("changes");
  return <GearButton data-change-open-screen label={t("openScreen")} onClick={() => openChangeHistory(changeHistoryPlace({ group }))} />;
}
