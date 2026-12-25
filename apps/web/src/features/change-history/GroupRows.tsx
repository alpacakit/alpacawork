import type { HistoryEntry } from "@alpacawork/contract";
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { NewDot } from "@/components/ui/new-mark";
import { useNow } from "@/state/clock";
import { useViewStore } from "@/state/view-store";
import { useChangeGroups, useChangeHistoryList, useProjectNames } from "./data";
import { formatEntryClock, historyEntryTitle, kindIcon, kindLabel } from "./format";
import { groupEntriesByDay, isChanging, type HistoryLine } from "./grouping";
import { isUnseen } from "./group-news";
import { ChangingMark } from "./TimelineRow";

/** How many of the day's lines a card shows. */
const ROWS = 3;

type GroupToday = {
  lines: readonly (HistoryLine & { changing: boolean; fresh: boolean })[] | undefined;
  /** What the card's heading says: how many, how many are changing, and how many are new. */
  words: ReactNode;
  error: unknown;
};

/** What one group shows of today, for its card. */
export function useGroupToday(group: number): GroupToday {
  const { t } = useTranslation("changes");
  const project = useViewStore((state) => state.project);
  const seenAt = useChangeGroups()?.find(({ id }) => id === group)?.seenAt ?? 0;
  const { data, entries, error, hasNextPage } = useChangeHistoryList({ project, group, day: "today" });
  const now = useNow();
  const lines = useMemo(() => data && (groupEntriesByDay(entries, now, true).find(({ isToday }) => isToday)?.lines ?? [])
    .map((line) => ({ ...line, changing: isChanging(line, now), fresh: isUnseen(line, seenAt, now) })), [data, entries, now, seenAt]);
  const changing = lines?.filter((line) => line.changing).length ?? 0, fresh = lines?.filter((line) => line.fresh).length ?? 0;
  const words = lines && <span className="flex flex-wrap items-center gap-x-2">
    <span>{t("card.today", { n: `${lines.length}${hasNextPage ? "+" : ""}` })}</span>
    {changing > 0 && <ChangingMark>{t("card.changing", { n: changing })}</ChangingMark>}
    {fresh > 0 && <span className="font-semibold text-accent">{t("card.fresh", { n: fresh })}</span>}
  </span>;
  return { lines, words, error: data ? null : error };
}

/** The latest of a group's changes today, each opening the group's tab on it. */
export function GroupRows({ today, onOpen }: { today: GroupToday; onOpen: (seq: number) => void }) {
  const { t } = useTranslation("changes");
  const projectNames = useProjectNames();
  const name = (entry: HistoryEntry) =>
    `${entry.target.kind === "skill" ? `${kindLabel(t, "skill")} ` : ""}${historyEntryTitle(entry, t, projectNames)}`;
  if (!today.lines) return null;
  if (today.lines.length === 0) return <p data-widget-meta className="m-0 py-1">{t("card.empty")}</p>;
  return <ul className="m-0 flex list-none flex-col p-0">
    {today.lines.slice(0, ROWS).map(({ id, entry, at, changing, fresh }) => <li key={id}>
      <button type="button" data-inbox-scan-row data-group-row={entry.seq} onClick={() => onOpen(entry.seq)}
        className="flex min-w-0 cursor-pointer items-center gap-2 text-left">
        <span className="lead"><Icon name={kindIcon(entry.target.kind)} className="text-muted" /></span>
        {fresh && <><NewDot aria-hidden="true" /><span className="sr-only">{t("live.fresh")}</span></>}
        <span data-widget-row-title dir="auto" className="min-w-0 flex-1 truncate">{name(entry)}</span>
        {changing ? <span data-widget-meta className="flex-none"><ChangingMark /></span> : <span data-widget-meta className="flex-none tabular-nums">{formatEntryClock(at)}</span>}
      </button>
    </li>)}
  </ul>;
}
