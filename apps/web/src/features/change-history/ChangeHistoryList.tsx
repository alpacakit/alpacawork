import type { HistoryEntry, HistoryRestoreInput } from "@alpacawork/contract";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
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
import { useReadToEnd, type useChangeHistoryList } from "./data";
import { formatDayHeading, KIND_ICON } from "./format";
import { chunkLines, foldsRuns, isDayBoundaryTruncated, isUnread, listedLines, type ChangeHistoryDayGroup, type HistoryLine, type LineChunk } from "./grouping";
import { LineRow } from "./LineRow";
import { OpenedChange } from "./OpenedChange";
import { RestoreDrawer } from "./RestoreDrawer";
import { LIST_WIDTH } from "./widths";

/** The line a part of a day is, where it is not a fold. */
const lineOf = (chunk: LineChunk | undefined) => chunk?.kind === "line" ? chunk.line : undefined;

const ROWS = "m-0 flex list-none flex-col gap-0.5 p-0";

/** A motion key holds no space (several names are split by one), which a line's name may (a path). */
const motionKey = encodeURIComponent;

/**
 * The changes of one read by day, newest first; one that is opened takes the list's place, and closing it gives the list
 * back where it was left. Both are drawn inside the surface that scrolls them (`data-sheet-scroll` or `data-list-scroll`).
 */
export function ChangeHistoryList({ listQuery, dayGroups, group: groupId, openSeq, onOpen, onOpenView, shownTarget, shownAutomation, narrowed, inTask, taskChoice, steps, oneDay = false, empty }: {
  listQuery: ReturnType<typeof useChangeHistoryList>;
  /** The read's entries by day. */
  dayGroups: ChangeHistoryDayGroup[];
  /** The group they are seen through. */
  group?: number;
  openSeq: number | null;
  onOpen: (seq: number) => void;
  onOpenView: (view: string) => void;
  /** The one item whose changes are listed: nothing in it leads to that list again. */
  shownTarget?: string;
  /** The automation whose window holds the list: nothing in it offers to open that one. */
  shownAutomation?: string;
  /** What a filter or a scope leaves: every line of it is shown, the small changes and the user's own too. */
  narrowed: boolean;
  /** The task whose changes, and those of the tasks below it, are listed. */
  inTask?: string;
  /** The control that narrows the list to it. */
  taskChoice?: ReactNode;
  /** The steps to the changes above and below the opened one, on its first line where no bar over the list holds them. */
  steps?: ReactNode;
  /** The read is narrowed to one day, which is then read to its end. */
  oneDay?: boolean;
  empty: Pick<ComponentProps<typeof Message>, "title" | "description" | "action">;
}) {
  const { t, i18n } = useTranslation("changes");
  const today = useNow();
  const [restore, setRestore] = useState<{ request: HistoryRestoreInput; anchor: HistoryEntry } | null>(null);
  /** The folds the reader pressed; the rest stand open where the list is narrowed. */
  const [pressed, setPressed] = useState<Record<string, boolean>>({});
  const rootRef = useRef<HTMLDivElement>(null);

  const fold = foldsRuns(narrowed, groupId);
  const lines = useMemo(() => listedLines(dayGroups, fold), [dayGroups, fold]);

  /** Where the list was left for the change now open. */
  const leftRef = useRef<{ key: string; top: number } | null>(null);
  const shownRef = useRef(openSeq);
  const scroller = () => rootRef.current?.closest<HTMLElement>("[data-sheet-scroll],[data-list-scroll]") ?? null;
  useLayoutEffect(() => {
    const was = shownRef.current, area = scroller(), root = rootRef.current;
    shownRef.current = openSeq;
    if (was === openSeq || !root) return;
    if (openSeq !== null) {
      if (area) area.scrollTop = 0;
      return;
    }
    const left = leftRef.current;
    leftRef.current = null;
    // Another change may have been gone on to since: then the list comes back on that one's row.
    const key = lines.find(({ line }) => line.seqs.has(was!))?.key ?? left?.key;
    const row = key === undefined ? null : root.querySelector<HTMLElement>(`[data-change-key="${CSS.escape(key)}"]`);
    if (left && area && (left.key === key || !row)) area.scrollTop = left.top;
    else row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
  }, [openSeq]);

  // Today and the one day a filter asks for are read to their end, as a line stands for all its task did that day. An
  // opened change at the end of what is read has the next one still to come.
  const last = dayGroups.at(-1);
  const readsOn = last !== undefined && (last.isToday || oneDay || openSeq !== null && !!lines.at(-1)?.line.seqs.has(openSeq));
  const { waiting, hasNextPage, isFetchingNextPage, fetchNextPage } = listQuery, dim = useDimmed(waiting);
  useReadToEnd(listQuery, readsOn);

  const requestRestore = useCallback((request: HistoryRestoreInput, anchor: HistoryEntry) => setRestore({ request, anchor }), []);

  /** One row by itself, not in a list of one, so that a row coming in above does not draw it anew. */
  const row = (day: ChangeHistoryDayGroup, line: HistoryLine, { partial, own = false, above }: { partial: boolean; own?: boolean; above?: HistoryLine }) => {
    const key = `${day.dayKey}-${line.id}`;
    return <li key={line.id} data-motion-key={motionKey(key)} data-motion-row="" className={LIST_BOX}>
      <LineRow line={line} above={above} data-change-key={key} own={own} partial={partial} inTask={inTask} inAutomation={shownAutomation} onClick={() => {
        leftRef.current = { key, top: scroller()?.scrollTop ?? 0 };
        onOpen(line.entry.seq);
      }} />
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
    <div ref={rootRef} className="@container/changes pt-2">
      {openSeq !== null && !listQuery.isPending ? <OpenedChange seq={openSeq} lines={lines} entries={listQuery.entries} group={groupId}
          onOpen={onOpen} onRequestRestore={requestRestore} inTask={inTask} taskChoice={taskChoice} steps={steps} onOpenView={onOpenView} shownTarget={shownTarget} shownAutomation={shownAutomation} />
        : listQuery.isError ? <ReadFailure what={t("list.failed")} error={listQuery.error} retry={() => void listQuery.refetch()} />
        : listQuery.isPending ? <RegionSkeleton shape="rows" />
        : dayGroups.length === 0 ? <div className="py-8"><Message tone="empty" icon="changeHistory" {...empty} /></div>
        : days()}
      <RestoreDrawer
        request={restore?.request ?? null}
        anchorEntry={restore?.anchor ?? null}
        onClose={() => setRestore(null)}
        onOpenView={onOpenView}
        shownAutomation={shownAutomation}
      />
    </div>
  );
}
