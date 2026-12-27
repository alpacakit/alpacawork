import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureBody, MoreLine } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { ReadFailure, useDimmed } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { NewDot } from "@/components/ui/new-mark";
import { CardGuide } from "@/features/inbox/CardGuide";
import { useBesideScope } from "@/features/inbox/use-beside-scope";
import { DayWords } from "@/features/reader/DayHead";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { useChangeGroups, useChangeHistoryList, useReadToEnd, useTaskChangeVersion, useUnreadBefore, WHOSE } from "./data";
import { groupEntriesByDay, isChanging, isUnread, type HistoryLine } from "./grouping";
import { CARD_LINE, LineRow } from "./LineRow";
import { dayFilterBounds, localDayKey } from "./place";
import { groupTabPlace, useOpenedBeside } from "./tab-places";

/** How many of the day's lines a card shows until it is unfolded. */
const ROWS = 3;

/** One group's changes of the day `back` days ago, read to that day's end. `count` and `unread` take in the changes of one's own instructions, which the card folds; `more` while others may follow; `before`: whether an earlier day has unread ones. */
export function useGroupDay(task: string, group: number, back = 0) {
  const now = useNow();
  const { taskTree, project: taskProject } = useBesideScope(task, groupTabPlace(group));
  const version = useTaskChangeVersion(task);
  const scope = { group, taskTree, taskProject };
  const date = new Date(now), at = new Date(date.getFullYear(), date.getMonth(), date.getDate() - back, 12).getTime(), day = localDayKey(at);
  const list = useChangeHistoryList({ ...scope, day }, taskTree ? version : undefined, WHOSE);
  useReadToEnd(list, true);
  const { data, entries, hasNextPage } = list;
  const { lines, ownLines } = useMemo(() => data ? groupEntriesByDay(entries, now, true)[0] ?? { lines: [], ownLines: [] } : { lines: undefined, ownLines: [] }, [data, entries, now]);
  const count = (lines?.length ?? 0) + ownLines.length, unread = [...lines ?? [], ...ownLines].filter(isUnread).length;
  const before = useUnreadBefore(scope, dayFilterBounds(day).from!);
  return { now, taskTree: list.asked.taskTree, at, day, list, lines, ownLines, count, unread, more: hasNextPage, before };
}

/** One group's changes of one day, today's until another is gone to, each opening the group's tab on it. */
export function GroupRows({ task, group, onOpen }: { task: string; group: number; onOpen: (seq: number) => void }) {
  const { t } = useTranslation("changes");
  const [back, setBack] = useState(0);
  const [whole, setWhole] = useState(false), [ownOpen, setOwnOpen] = useState(false);
  const go = (days: number) => { setBack(days); setWhole(false); setOwnOpen(false); };
  const { now, taskTree, at, day, list, lines, ownLines, count, unread, before } = useGroupDay(task, group, back);
  const opened = useOpenedBeside(task, groupTabPlace(group)), groups = useChangeGroups();
  const { data, error, waiting, hasNextPage, isFetchNextPageError, fetchNextPage, refetch } = list, dim = useDimmed(waiting);
  const earlier = !!before.data?.unread;
  const rows = (shown: readonly HistoryLine[], own = false) => <ul className="m-0 flex list-none flex-col p-0">
    {shown.map((line, index) => <li key={line.id} data-motion-key={line.id}>
      <LineRow className={CARD_LINE} line={line} above={shown[index - 1]} own={own} partial={hasNextPage} inTask={taskTree} changing={isChanging(line, now)} data-group-row={line.entry.seq}
        data-active={opened !== undefined && line.seqs.has(opened) || undefined} onClick={() => onOpen(line.entry.seq)} />
    </li>)}
  </ul>;
  return <div data-group-day={day} className={cn("@container/changes", dim)}>
    <div className="on-words flex min-h-7 items-center gap-2 text-xs tabular-nums">
      <span className="min-w-0 truncate"><DayWords at={at} today={now} /></span>
      {/* The day is what tells which changes these are: where the line is short, a count without room wraps out of sight. */}
      <span className="flex h-lh min-w-0 flex-[1_1_0%] flex-wrap gap-x-2 overflow-clip">
        {unread > 0 && <span data-group-unread className="flex-none font-medium text-accent">{t(hasNextPage ? "day.unreadMore" : "day.unread", { count: unread })}</span>}
        {count > 0 && <span className="flex-none text-soft">{t(hasNextPage ? "day.countMore" : "day.count", { count })}</span>}
      </span>
      {/* Each arrow stands under a mark of the heading: the later day's under the last, the earlier's under the one before. */}
      <span className="-me-2 flex flex-none pointer-coarse:-me-3 narrow:-me-3">
        <Button type="button" variant="quiet" size="icon" className="relative h-7 w-6 pointer-coarse:w-8 narrow:h-11 narrow:w-8" data-group-earlier
          aria-label={earlier ? t("day.earlierUnread") : t("day.earlier")} title={earlier ? t("day.earlierUnread") : t("day.earlier")} onClick={() => go(back + 1)}>
          <Icon name="left" className="size-3.5" />{earlier && <NewDot aria-hidden="true" className="absolute end-1 top-1 narrow:top-2.5" />}
        </Button>
        <Button type="button" variant="quiet" size="icon" className="h-7 w-6 pointer-coarse:w-8 narrow:h-11 narrow:w-8" data-group-later
          aria-label={t("day.later")} title={t("day.later")} disabled={back === 0} onClick={() => go(back - 1)}>
          <Icon name="right" className="size-3.5" />
        </Button>
      </span>
    </div>
    {error && !data ? <ReadFailure error={error} retry={() => void refetch()} /> : !lines ? <RegionSkeleton shape="rows" rows={ROWS + 2} /> : <>
      {rows(lines.slice(0, ROWS))}
      {lines.length > ROWS && <>
        <DisclosureBody open={whole} release>{rows(lines.slice(ROWS))}</DisclosureBody>
        <MoreLine data-motion-key="more" label={whole ? t("inbox.widgets.collapse", { ns: "ui" }) : t("inbox.widgets.more", { ns: "ui", n: lines.length - ROWS })} open={whole}
          fresh={!whole && lines.slice(ROWS).some(isUnread)} onClick={() => setWhole(!whole)} />
      </>}
      {isFetchNextPageError ? <ReadFailure error={error} retry={() => void fetchNextPage()} />
        : before.isError && !before.data && <ReadFailure error={before.error} retry={() => void before.refetch()} />}
      {/* As in the tab: what the reader asked for is counted, and listed when unfolded. */}
      {ownLines.length > 0 && <MoreLine data-motion-key="own" data-group-own label={t("group.own", { count: ownLines.length })} open={ownOpen}
        fresh={!ownOpen && ownLines.some(isUnread)} onClick={() => setOwnOpen(!ownOpen)} />}
      <DisclosureBody open={ownOpen} release>{rows(ownLines, true)}</DisclosureBody>
      {count === 0 && <CardGuide say={taskTree ? t("empty.task") : list.asked.taskProject ? t("empty.project") : back ? t("card.empty")
        : t(groups?.find(({ id }) => id === group)?.name ? "inbox.widgets.guide.group" : "inbox.widgets.guide.builtinGroup", { ns: "ui" })} />}
    </>}
  </div>;
}
