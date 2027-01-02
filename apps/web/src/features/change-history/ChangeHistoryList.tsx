import { useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody, DisclosureRow, MoreLine } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { LIST_BOX } from "@/components/ui/list-row";
import { ReadFailure, useDimmed } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { NewsList } from "@/components/ui/news-list";
import { readInk } from "@/components/ui/new-mark";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { DayHead } from "@/features/reader/DayHead";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import type { useChangesRead } from "./changes-read";
import { formatDayHeading, KIND_ICON } from "./format";
import { chunkLines, isDayBoundaryTruncated, isUnread, type ChangeHistoryDayGroup, type HistoryLine, type LineChunk } from "./grouping";
import { LineRow } from "./LineRow";
import { LIST_WIDTH } from "./widths";

/** The line a part of a day is, where it is not a fold. */
const lineOf = (chunk: LineChunk | undefined) => chunk?.kind === "line" ? chunk.line : undefined;

const ROWS = "m-0 flex list-none flex-col gap-0.5 p-0";

/** A motion key holds no space (several names are split by one), which a line's name may (a path). */
const motionKey = encodeURIComponent;

/**
 * The changes of one read by day, newest first. They are drawn inside the surface that scrolls them (`data-sheet-scroll`
 * or `data-list-scroll`).
 */
export function ChangeHistoryList({ read: { listQuery, dayGroups, narrowed, fold }, opened, onOpen, empty }: {
  read: ReturnType<typeof useChangesRead>;
  /** The change read beside the list, whose line is marked. */
  opened: number | undefined;
  onOpen: (seq: number) => void;
  empty: Pick<ComponentProps<typeof Message>, "title" | "description" | "secondary">;
}) {
  const { t, i18n } = useTranslation("changes");
  const today = useNow();
  /** The folds the reader pressed; the rest stand open where the list is narrowed. */
  const [pressed, setPressed] = useState<Record<string, boolean>>({});
  const inTask = listQuery.asked.taskTree;
  const { waiting, hasNextPage, isFetchingNextPage, fetchNextPage } = listQuery, dim = useDimmed(waiting), last = dayGroups.at(-1);

  /** One row by itself, not in a list of one, so that a row coming in above does not draw it anew. */
  const row = (day: ChangeHistoryDayGroup, line: HistoryLine, { partial, own = false, above }: { partial: boolean; own?: boolean; above?: HistoryLine }) => {
    const key = `${day.dayKey}-${line.id}`;
    return <li key={line.id} data-motion-key={motionKey(key)} data-motion-row="" className={LIST_BOX}>
      <LineRow line={line} above={above} data-change-key={key} own={own} partial={partial} inTask={inTask} data-active={opened !== undefined && line.seqs.has(opened) || undefined} onClick={() => onOpen(line.entry.seq)} />
    </li>;
  };
  const rows = (day: ChangeHistoryDayGroup, lines: readonly HistoryLine[], as: { partial: boolean; own?: boolean }) => lines.map((line, index) => row(day, line, { ...as, above: lines[index - 1] }));
  const foldRow = (key: string, { icon, label, lines, children, row = true }: { icon?: IconName; label: string; lines: readonly HistoryLine[]; children: ReactNode; row?: boolean }) => {
    const open = pressed[key] ?? narrowed, unread = open ? 0 : lines.filter(isUnread).length;
    return <li key={key} data-change-fold={key} data-motion-key={motionKey(key)} data-motion-row={row ? "" : undefined} className={LIST_BOX}>
      <DisclosureRow open={open} onClick={() => setPressed((prev) => ({ ...prev, [key]: !open }))}
        className="hang row-lit min-h-9 text-xs text-muted active:[--row-ground:var(--press)] narrow:min-h-11">
        {/* Its words stand on the line of the titles around it. */}
        <span aria-hidden="true" className="lead text-soft">{icon && <Icon name={icon} className="size-3.5" />}</span>
        <span data-unread={unread > 0 || undefined} className={cn("min-w-0 truncate", unread > 0 && readInk(true))}>{label}</span>
        {unread > 0 && <span data-change-fold-unread className="flex-none font-medium text-new tabular-nums">{t("day.unread", { count: unread })}</span>}
      </DisclosureRow>
      <DisclosureBody open={open} release><ul className={cn(ROWS, "border-t border-line")}>{children}</ul></DisclosureBody>
    </li>;
  };

  // Another read is another list: it takes the last one's place without moving.
  const days = () => <NewsList key={JSON.stringify(listQuery.asked)} deps={[dayGroups]} data-change-days className={cn("mx-auto flex flex-col gap-3 [--day-head:2rem]", LIST_WIDTH.column, dim)}>
    {dayGroups.map((day) => {
      const { dayKey, lines, ownLines } = day, all = [...lines, ...ownLines], unread = all.filter(isUnread).length, more = isDayBoundaryTruncated(dayGroups, dayKey, !!hasNextPage);
      return <section key={dayKey} data-day={dayKey} data-change-day={dayKey} aria-label={formatDayHeading(dayKey, day.sampleAt, i18n.language, t)}>
        <DayHead at={day.sampleAt} today={today} motionKey={motionKey(`day:${dayKey}`)}>
          {unread > 0 && <span data-change-day-unread className="ms-auto font-medium text-new">{t(more ? "day.unreadMore" : "day.unread", { count: unread })}</span>}
          <span data-change-day-count className={cn("font-normal text-soft", unread > 0 ? "ms-1" : "ms-auto")}>{t(more ? "day.countMore" : "day.count", { count: all.length })}</span>
        </DayHead>
        <ul className={cn(ROWS, "isolate mt-1")}>
          {chunkLines(lines, fold).map((chunk, index, chunks) => chunk.kind === "line" ? row(day, chunk.line, { partial: more, above: lineOf(chunks[index - 1]) })
            : foldRow(`${dayKey}-${chunk.id}`, { icon: chunk.kind === "git" ? KIND_ICON.git : undefined,
              label: t(`${chunk.kind}.summary`, { count: chunk.lines.length }), lines: chunk.lines, children: rows(day, chunk.lines, { partial: more }) }))}
          {/* Under the day's lines, where older ones of the day are read in: no row a new line is told by. */}
          {ownLines.length > 0 && foldRow(`${dayKey}-own`, { label: t("group.own", { count: ownLines.length }), lines: ownLines, children: rows(day, ownLines, { partial: more, own: true }), row: false })}
        </ul>
      </section>;
    })}
    {/* An older day or a later find never stops silently. */}
    {/* Older changes come in under the last line: named after it, the button is placed anew under them. */}
    {hasNextPage && <MoreLine data-motion-key={motionKey(`more:${last?.lines.at(-1)?.id ?? ""}`)} data-change-load-more open={false} disabled={waiting || isFetchingNextPage}
      label={t(isFetchingNextPage ? "list.loadingMore" : "list.loadMore")} onClick={() => void fetchNextPage()} />}
  </NewsList>;

  return (
    <div className="@container/changes pt-2">
      {listQuery.isError ? <ReadFailure size="region" what={t("list.failed")} error={listQuery.error} retry={() => void listQuery.refetch()} />
        : listQuery.isPending ? <RegionSkeleton shape="changes" />
        : dayGroups.length === 0 ? <Message tone="empty" icon="changeHistory" {...empty} />
        : days()}
    </div>
  );
}
