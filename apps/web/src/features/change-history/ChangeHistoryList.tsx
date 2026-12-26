import type { HistoryEntry, HistoryRestoreInput } from "@alpacawork/contract";
import { useCallback, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureBody, DisclosureRow } from "@/components/ui/disclosure";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { NewsList } from "@/components/ui/news-list";
import { readInk } from "@/components/ui/new-mark";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { DayWords } from "@/features/reader/DayHead";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { useReadToEnd, type useChangeHistoryList } from "./data";
import { formatDayHeading } from "./format";
import { chunkLines, isChanging, isDayBoundaryTruncated, isUnread, type ChangeHistoryDayGroup, type HistoryLine } from "./grouping";
import { LineRow } from "./LineRow";
import { OpenedChange } from "./OpenedChange";
import { RestoreDrawer } from "./RestoreDrawer";

/** A motion key holds no space (several names are split by one), which a line's name may (a path). */
const motionKey = encodeURIComponent;

/**
 * The changes of one read by day, newest first; one that is opened takes the list's place, and closing it gives the list
 * back where it was left. Both are drawn inside the surface that scrolls them (`data-sheet-scroll` or `data-list-scroll`);
 * the way back stands over it, with whoever draws the list.
 */
export function ChangeHistoryList({ listQuery, dayGroups, group: groupId, openSeq, onOpen, onOpenView, shownAutomation, narrowed, inTask, oneDay = false, empty }: {
  listQuery: ReturnType<typeof useChangeHistoryList>;
  /** The read's entries by day. */
  dayGroups: ChangeHistoryDayGroup[];
  /** The group they are seen through. */
  group?: number;
  openSeq: number | null;
  onOpen: (seq: number) => void;
  onOpenView: (view: string) => void;
  /** The automation whose window holds the list: nothing in it offers to open that one. */
  shownAutomation?: string;
  /** What a filter or a scope leaves: every line of it is shown, the small changes and the user's own too. */
  narrowed: boolean;
  /** The task whose changes, and those of the tasks below it, are listed. */
  inTask?: string;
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
    const row = root.querySelector<HTMLElement>(left ? `[data-change-key="${CSS.escape(left.key)}"]` : `[data-change-line="${was}"]`);
    if (left && area) area.scrollTop = left.top;
    else row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
  }, [openSeq]);

  // Today and the one day a filter asks for are read to their end, as a line stands for all its task did that day.
  const last = dayGroups.at(-1);
  const readsOn = last !== undefined && (last.isToday || oneDay);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = listQuery;
  useReadToEnd(listQuery, readsOn);

  const requestRestore = useCallback((request: HistoryRestoreInput, anchor: HistoryEntry) => setRestore({ request, anchor }), []);

  const row = (day: ChangeHistoryDayGroup, line: HistoryLine, own = false) => {
    const key = `${day.dayKey}-${line.id}`;
    return <li key={line.id} data-motion-key={motionKey(key)} data-motion-row="">
      <LineRow line={line} data-change-key={key} changing={isChanging(line, today)} own={own} inTask={inTask} inAutomation={shownAutomation} onClick={() => {
        leftRef.current = { key, top: scroller()?.scrollTop ?? 0 };
        onOpen(line.entry.seq);
      }} />
    </li>;
  };
  const rows = (day: ChangeHistoryDayGroup, lines: readonly HistoryLine[], own = false) => lines.map((line) => row(day, line, own));
  const fold = (key: string, label: string, lines: readonly HistoryLine[], children: ReactNode, row = true) => { const open = pressed[key] ?? narrowed, unread = !open && lines.some(isUnread); return <li key={key} data-change-fold={key}
    data-motion-key={motionKey(key)} data-motion-row={row ? "" : undefined}>
    <DisclosureRow open={open} onClick={() => setPressed((prev) => ({ ...prev, [key]: !open }))}
      className="hang min-h-9 text-xs text-muted hover:bg-hover active:bg-press narrow:min-h-11">
      <span data-unread={unread || undefined} className={cn("min-w-0 flex-1 truncate", unread && readInk(true))}>{label}</span>
    </DisclosureRow>
    <DisclosureBody open={open} release><ul className="m-0 list-none p-0">{children}</ul></DisclosureBody>
  </li>; };

  const days = () => <NewsList key={listQuery.read} deps={[dayGroups]} className="mx-auto flex max-w-4xl flex-col gap-5">
    {dayGroups.map((day) => {
      const { dayKey, lines, ownLines } = day, unread = lines.filter(isUnread).length, more = isDayBoundaryTruncated(dayGroups, dayKey, !!hasNextPage);
      return <section key={dayKey} data-change-day={dayKey} aria-label={formatDayHeading(dayKey, day.sampleAt, i18n.language, t)}>
        <h3 data-change-day-head data-motion-key={motionKey(`day:${dayKey}`)} className="m-0 mb-1 flex min-h-8 items-center gap-2 border-b border-line text-xs font-normal tabular-nums">
          <span><DayWords at={day.sampleAt} today={today} /></span>
          {unread > 0 && <span data-change-day-unread className="ms-auto font-medium text-accent">{t(more ? "day.unreadMore" : "day.unread", { count: unread })}</span>}
          {lines.length > 0 && <span className={unread > 0 ? "text-soft" : "ms-auto text-soft"}>
            {t(more ? "day.countMore" : "day.count", { count: lines.length })}
          </span>}
        </h3>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {chunkLines(lines, !narrowed && groupId === undefined).map((chunk) => chunk.kind === "line" ? row(day, chunk.line)
            : fold(`${dayKey}-${chunk.id}`, t("minor.summary", { count: chunk.lines.length }), chunk.lines, rows(day, chunk.lines)))}
          {/* Under the day's lines, where older ones of the day are read in: no row a new line is told by. */}
          {ownLines.length > 0 && fold(`${dayKey}-own`, t("group.own", { count: ownLines.length }), ownLines, rows(day, ownLines, true), false)}
        </ul>
      </section>;
    })}
    {/* An older day or a later find never stops silently. */}
    {/* Older changes come in under the last line: named after it, the button is placed anew under them. */}
    {hasNextPage && <div data-motion-key={motionKey(`more:${last?.lines.at(-1)?.id ?? ""}`)} className="flex justify-center">
      <Button type="button" variant="outline" data-change-load-more disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
        {isFetchingNextPage ? t("list.loadingMore") : t("list.loadMore")}
      </Button>
    </div>}
  </NewsList>;

  return (
    <div ref={rootRef} className="@container/changes">
      {openSeq !== null && !listQuery.isPending ? <OpenedChange seq={openSeq} dayGroups={dayGroups} entries={listQuery.entries} group={groupId}
          onOpen={onOpen} onRequestRestore={requestRestore} scoped={inTask !== undefined || shownAutomation !== undefined} onOpenView={onOpenView} shownAutomation={shownAutomation} />
        : listQuery.isError ? <ReadFailure what={t("list.failed")} error={listQuery.error} retry={() => void listQuery.refetch()} />
        : listQuery.isPending ? <RegionSkeleton shape="rows" />
        : dayGroups.length === 0 ? <div className="py-8"><Message tone="empty" {...empty} /></div>
        : days()}
      <RestoreDrawer
        request={restore?.request ?? null}
        anchorEntry={restore?.anchor ?? null}
        onClose={() => setRestore(null)}
        onOpenView={onOpenView}
        shownAutomation={shownAutomation}
        onRestored={() => void listQuery.refetch()}
      />
    </div>
  );
}
