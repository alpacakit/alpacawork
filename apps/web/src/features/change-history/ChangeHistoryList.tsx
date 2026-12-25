import type { HistoryEntry, HistoryRestoreInput } from "@alpacawork/contract";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, HEAD_MARK_GAP } from "@/components/ui/button";
import { DisclosureBody, DisclosureChevron, registerFoldAnchor } from "@/components/ui/disclosure";
import { settleFolds } from "@/components/ui/fold-motion";
import { HandedLine, useHandOver } from "@/components/ui/hand-over";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { DayWords } from "@/features/reader/DayHead";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { ChangeHistoryRowDetail, FollowedRowDetail } from "./ChangeHistoryRowDetail";
import { useProjectNames, type useChangeHistoryList } from "./data";
import { formatDayHeading, historyEntryTitle } from "./format";
import {
  chunkTodayLines,
  followsFiles,
  holdOpenLine,
  isChanging,
  isDayBoundaryTruncated,
  paginateDayLines,
  PAST_DAY_PAGE_SIZE,
  relatedTaskEntries,
  type ChangeHistoryDayGroup,
  type HistoryLine,
} from "./grouping";
import { RestoreDrawer } from "./RestoreDrawer";
import { LineTimelineRow, TimelineRow } from "./TimelineRow";

const DAY_HEAD = "m-0 border-b border-line text-xs font-normal tabular-nums";
/** Every day's heading line, on the line the rows' words start on. */
const DAY_HEAD_LINE = "flex min-h-8 items-center gap-2 narrow:min-h-11";

/** What is left above a row the list goes to. */
const ARRIVAL_ROOM = 8;

/** How far below the top of `area` a row stands, when its line is wholly seen: not folded away nor behind what covers the foot. */
function topInSight(area: HTMLElement | null, row: HTMLElement | null): number | null {
  const line = row?.firstElementChild;
  if (!area || !line || line.closest("[inert]")) return null;
  const seen = area.getBoundingClientRect(), at = line.getBoundingClientRect();
  const foot = parseFloat(getComputedStyle(area).scrollPaddingBottom) || 0;
  return at.top >= seen.top && at.bottom <= seen.bottom - foot ? at.top - seen.top : null;
}

/**
 * The changes of one read by day, newest first, each opening in place. It is drawn inside the surface that scrolls it
 * (`data-sheet-scroll` or `data-list-scroll`).
 */
export function ChangeHistoryList({ listQuery, dayGroups: read, group: groupId, isNew, expandedSeq, onExpand, onOpenView, shownAutomation, narrowed, scoped, showTask, oneDay = false, empty }: {
  listQuery: ReturnType<typeof useChangeHistoryList>;
  /** The read's entries by day. */
  dayGroups: ChangeHistoryDayGroup[];
  /** The group they are seen through. */
  group?: number;
  /** Whether a line changed since the reader last looked at the group. */
  isNew?: (line: HistoryLine) => boolean;
  expandedSeq: number | null;
  onExpand: (seq: number | undefined) => void;
  onOpenView: (view: string) => void;
  /** The automation whose window holds the list: nothing in it offers to open that one. */
  shownAutomation?: string;
  /** Few enough to stand open: what a filter or a scope leaves. */
  narrowed: boolean;
  /** Listed within a task's or an automation's changes, not the whole history. */
  scoped: boolean;
  /** The changes come from several tasks, so each row names its own. */
  showTask?: boolean;
  /** The read is narrowed to one day, which is then read to its end. */
  oneDay?: boolean;
  empty: Pick<ComponentProps<typeof Message>, "title" | "description" | "action">;
}) {
  const { t, i18n } = useTranslation("changes");
  const projectNames = useProjectNames();
  const today = useNow();
  const entries = listQuery.entries;
  // The order is settled as changes arrive, so closing the row moves nothing until the next: the clock alone lets go of no row.
  const heldRef = useRef({ read, entries, seq: expandedSeq, shown: read });
  if (heldRef.current.read !== read) {
    const held = heldRef.current, seq = expandedSeq ?? (held.entries === entries ? held.seq : null);
    heldRef.current = { read, entries, seq, shown: groupId === undefined || seq === null ? read : holdOpenLine(held.shown, read, seq) };
  }
  const dayGroups = heldRef.current.shown;
  const foldMinor = !narrowed && groupId === undefined;

  // The workspace keeps the timeline mounted while another tab is selected.
  const [openDays, setOpenDays] = useState<Record<string, boolean>>({});
  const [dayPages, setDayPages] = useState<Record<string, number>>({});
  const [pendingRelatedSeq, setPendingRelatedSeq] = useState<number | null>(null);
  const [openMinorChunks, setOpenMinorChunks] = useState<Record<string, boolean>>({});
  const [restoreState, setRestoreState] = useState<{
    request: HistoryRestoreInput;
    anchor: HistoryEntry;
  } | null>(null);

  const [openOwn, setOpenOwn] = useState<Record<string, boolean>>({});
  /** The open row as the list last held it, and whether it was opened from here. */
  const openedRef = useRef<{ seq: number; line?: string } | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  /** `room`: held even where the list is too short to scroll that far. */
  const anchorRef = useRef<{ find: () => HTMLElement | null; top: number; room?: boolean } | null>(null);
  /** Where a row gone to from another one is to stand, once what opens and closes for it has its height. */
  const arrivalRef = useRef<{ find: () => HTMLElement | null; top: number } | null>(null);
  /** What scrolls the list: the surface it is drawn in. */
  const scroller = useCallback(() => rootRef.current?.closest<HTMLElement>("[data-sheet-scroll],[data-list-scroll]") ?? null, []);

  /** The room given under the list is taken back as far as it is out of sight, so doing it moves nothing. */
  const trimRoom = useCallback(() => {
    const root = rootRef.current, area = scroller(), room = parseFloat(root?.style.paddingBottom || "0");
    if (root && area && room) root.style.paddingBottom = `${Math.max(0, room - Math.max(0, area.scrollHeight - area.clientHeight - area.scrollTop))}px`;
  }, []);
  useEffect(() => {
    const area = scroller();
    area?.addEventListener("scroll", trimRoom, { passive: true });
    return () => area?.removeEventListener("scroll", trimRoom);
  }, [trimRoom]);

  const drawnRef = useRef(dayGroups);
  const holdPlace = useCallback((find: () => HTMLElement | null, room = false) => {
    const container = scroller();
    const element = find();
    if (!container || !element) return;
    anchorRef.current = { find, room, top: element.getBoundingClientRect().top - container.getBoundingClientRect().top };
  }, []);
  const captureAnchor = useCallback((selector: string, room = false) => {
    holdPlace(() => rootRef.current?.querySelector<HTMLElement>(selector) ?? null, room);
  }, [holdPlace]);
  const restoreAnchor = useCallback(() => {
    const pending = anchorRef.current;
    const container = scroller();
    if (!pending || !container) return;
    anchorRef.current = null;
    const element = pending.find();
    if (!element) return;
    const delta = element.getBoundingClientRect().top - container.getBoundingClientRect().top - pending.top;
    if (Math.abs(delta) <= 1) return;
    if (pending.room) rootRef.current!.style.paddingBottom = `${container.clientHeight}px`;
    container.scrollTop += delta;
    if (pending.room) trimRoom();
  }, []);

  // What arrives above what is being read moves it nowhere: its place is noted while the list before still stands. An
  // open row is what is read wherever the list stands; without one, the list at its top shows what arrives.
  if (drawnRef.current !== dayGroups) {
    drawnRef.current = dayGroups;
    const area = scroller();
    if (groupId !== undefined && area && !anchorRef.current && !arrivalRef.current) {
      const { top, bottom } = area.getBoundingClientRect();
      const inSight = [...rootRef.current!.querySelectorAll<HTMLElement>("[data-change-row]")].filter((each) => {
        const at = each.getBoundingClientRect();
        return at.bottom > top && at.top < bottom;
      });
      const row = inSight.find((each) => each.querySelector("[data-change-row-toggle][aria-expanded=true]")) ?? (area.scrollTop > 0 ? inSight[0] : undefined);
      if (row) captureAnchor(`[data-change-row="${row.dataset.changeRow}"]`, true);
    }
  }

  // Keep the interacted row or day heading visually steady after expand/collapse or page turn.
  useLayoutEffect(() => {
    const arrival = arrivalRef.current;
    const area = scroller();
    if (arrival && area) {
      arrivalRef.current = null;
      // Folds hold rows of their own as they land, so they land first and the row gone to is placed last.
      settleFolds(area);
      anchorRef.current = arrival;
    }
    restoreAnchor();
  }, [expandedSeq, openDays, dayPages, openMinorChunks, openOwn, dayGroups, restoreAnchor]);
  // A fold closing out of sight above lands at once and the first row in sight is held; one seen closes with its motion.
  useLayoutEffect(() => {
    const area = scroller();
    if (!area) return;
    return registerFoldAnchor(area, {
      foldsWhereSeen: true,
      pinnedRow: () => null,
      keepRow: row => holdPlace(() => row.isConnected ? row : null),
      onHeightCommit: restoreAnchor,
    });
  }, [holdPlace, restoreAnchor]);

  // Determine which day holds the expanded row so it auto-opens on deep links or related jumps.
  const expandedDayKey = useMemo(() => {
    if (expandedSeq === null) return null;
    return dayGroups.find((group) => group.entries.some((entry) => entry.seq === expandedSeq))?.dayKey ?? null;
  }, [dayGroups, expandedSeq]);

  const isDayOpen = useCallback(
    (group: ChangeHistoryDayGroup) => {
      if (group.isToday || narrowed || expandedDayKey === group.dayKey) {
        return openDays[group.dayKey] ?? true;
      }
      return openDays[group.dayKey] ?? false;
    },
    [openDays, narrowed, expandedDayKey],
  );

  // Today, a past day the reader opened and the one day a filter asks for are read to their end: a line stands for all
  // its task did that day. Days that another filter opened are not, or reading one would go on to the next.
  const lastGroup = dayGroups.at(-1);
  const readsOn = lastGroup !== undefined &&
    (openDays[lastGroup.dayKey] ?? (lastGroup.isToday || expandedDayKey === lastGroup.dayKey || oneDay));
  useEffect(() => {
    if (!readsOn || !listQuery.hasNextPage || listQuery.isFetchingNextPage || listQuery.isFetchNextPageError) return;
    void listQuery.fetchNextPage();
  }, [
    readsOn,
    lastGroup?.dayKey,
    lastGroup?.entries.length,
    listQuery.hasNextPage,
    listQuery.isFetchingNextPage,
    listQuery.isFetchNextPageError,
    listQuery.fetchNextPage,
  ]);

  const isLineOpen = (line: HistoryLine) => expandedSeq !== null && line.seqs.has(expandedSeq);

  const toggleRow = (line: HistoryLine) => {
    captureAnchor(`[data-change-row="${line.entry.seq}"]`);
    openedRef.current = { seq: line.entry.seq };
    onExpand(isLineOpen(line) ? undefined : line.entry.seq);
  };

  // The row stands on a day and page to be opened, so it is brought near the top of the list unless already in sight.
  const revealRelatedEntry = (seq: number) => {
    const targetGroup = dayGroups.find((group) => group.entries.some((entry) => entry.seq === seq));
    if (!targetGroup) return false;
    const index = targetGroup.lines.findIndex((line) => line.seqs.has(seq));
    // Among the lines kept apart at the day's end, it is on every page of the day.
    const line = targetGroup.lines[index] ?? targetGroup.ownLines.find((own) => own.seqs.has(seq))!;
    const find = () => rootRef.current?.querySelector<HTMLElement>(`[data-change-row="${line.entry.seq}"]`) ?? null;
    arrivalRef.current = { find, top: topInSight(scroller(), find()) ?? ARRIVAL_ROOM };
    setOpenDays((prev) => ({ ...prev, [targetGroup.dayKey]: true }));
    if (index >= 0) setDayPages((prev) => ({ ...prev, [targetGroup.dayKey]: Math.floor(index / PAST_DAY_PAGE_SIZE) }));
    return true;
  };

  const selectRelatedEntry = (seq: number) => {
    onExpand(seq);
    openedRef.current = { seq };
    // Another reference of the open line takes its place there.
    const openLine = dayGroups.flatMap((group) => [...group.lines, ...group.ownLines]).find(isLineOpen);
    if (openLine?.seqs.has(seq)) return;
    setPendingRelatedSeq(revealRelatedEntry(seq) ? null : seq);
  };

  // A same-operation row can sit beyond the loaded pages; read older pages until its row can be opened in place.
  useEffect(() => {
    if (pendingRelatedSeq === null) return;
    if (revealRelatedEntry(pendingRelatedSeq)) {
      setPendingRelatedSeq(null);
      return;
    }
    if (listQuery.hasNextPage) {
      if (!listQuery.isFetchingNextPage) void listQuery.fetchNextPage();
    } else {
      setPendingRelatedSeq(null);
    }
  }, [pendingRelatedSeq, dayGroups, listQuery.hasNextPage, listQuery.isFetchingNextPage]);

  // In a group a row can be opened from outside the list, which then goes to it; and an open line's entry can give way
  // to another of the same line (what was not committed is), which the line then opens on.
  useEffect(() => {
    if (groupId === undefined || expandedSeq === null || !listQuery.data) { if (expandedSeq === null) openedRef.current = null; return; }
    const lines = dayGroups.flatMap((group) => [...group.lines, ...group.ownLines].map((line) => ({ id: `${group.dayKey}-${line.id}`, line })));
    const open = lines.find(({ line }) => line.seqs.has(expandedSeq));
    if (open) {
      if (openedRef.current?.seq !== expandedSeq) revealRelatedEntry(expandedSeq);
      openedRef.current = { seq: expandedSeq, line: open.id };
      return;
    }
    const next = lines.find(({ id }) => id === openedRef.current?.line);
    if (!next) return;
    openedRef.current = { seq: next.line.entry.seq, line: next.id };
    onExpand(next.line.entry.seq);
  }, [groupId, expandedSeq, dayGroups]);

  const lineRow = (line: HistoryLine) => (
    <ChangeHistoryRow
      key={line.id}
      line={line}
      group={groupId}
      changing={isChanging(line, today)}
      fresh={isNew?.(line)}
      openSeq={isLineOpen(line) ? expandedSeq : null}
      onToggle={() => toggleRow(line)}
      allEntries={entries}
      onSelectEntry={selectRelatedEntry}
      onRequestRestore={(request, anchor) => setRestoreState({ request, anchor })}
      scoped={scoped}
      showTask={showTask}
      onOpenView={onOpenView}
      shownAutomation={shownAutomation}
    />
  );

  return (
    <div ref={rootRef} className="@container/changes">
      {listQuery.isError ? (
        <ReadFailure
          what={t("list.failed")}
          error={listQuery.error}
          retry={() => void listQuery.refetch()}
        />
      ) : listQuery.isPending ? (
        <RegionSkeleton shape="rows" />
      ) : dayGroups.length === 0 ? (
        <div className="py-8">
          <Message tone="empty" {...empty} />
        </div>
      ) : (
        <div className="mx-auto flex max-w-4xl flex-col gap-4">
          {dayGroups.map((group) => {
            const dayOpen = isDayOpen(group);
            const truncated = isDayBoundaryTruncated(
              dayGroups,
              group.dayKey,
              Boolean(listQuery.hasNextPage),
            );
            const headingText = formatDayHeading(
              group.dayKey,
              group.sampleAt,
              i18n.language,
              t,
            );
            const words = (
              <DayWords at={group.sampleAt} today={today}>
                <span className="text-muted">
                  {truncated
                    ? t("day.countMore", { count: group.lines.length })
                    : t("day.count", { count: group.lines.length })}
                </span>
              </DayWords>
            );
            // A past day is paged and can be folded; today shows everything loaded.
            const slice = group.isToday
              ? null
              : paginateDayLines(group.lines, dayPages[group.dayKey] ?? 0, PAST_DAY_PAGE_SIZE);

            const ownOpen = openOwn[group.dayKey] ?? group.ownLines.some(isLineOpen);
            const own = group.ownLines.length > 0 && (
              <div data-change-own={group.dayKey} className={cn(group.lines.length > 0 && "border-t border-line")}>
                <TimelineRow data-change-disclosure icon={null} title={t("group.own", { count: group.ownLines.length })} quiet oneLine open={ownOpen}
                  onClick={() => setOpenOwn((prev) => ({ ...prev, [group.dayKey]: !ownOpen }))} />
                <DisclosureBody open={ownOpen} release>
                  <div className="divide-y divide-line border-t border-line">{group.ownLines.map(lineRow)}</div>
                </DisclosureBody>
              </div>
            );

            return (
              <section key={group.dayKey} data-change-day={group.dayKey} aria-label={headingText}>
                {!slice ? (<>
                  <h3 data-change-day-head className={DAY_HEAD}><span className={DAY_HEAD_LINE}>{words}</span></h3>
                  <div className="divide-y divide-line">
                    {chunkTodayLines(group.lines, foldMinor).map((chunk) => {
                      if (chunk.kind === "line") return lineRow(chunk.line);
                      const minorExpanded =
                        chunk.lines.some(isLineOpen) ||
                        Boolean(openMinorChunks[chunk.id]);
                      return (
                        <div key={chunk.id} data-change-minor-group={chunk.id}>
                          <TimelineRow
                            data-change-disclosure
                            data-change-minor-toggle={chunk.id}
                            icon={null}
                            title={t("minor.summary", { count: chunk.lines.length })}
                            aside={minorExpanded ? undefined : historyEntryTitle(chunk.lines[0]!.entry, t, projectNames)}
                            quiet
                            oneLine
                            open={minorExpanded}
                            onClick={() => {
                              captureAnchor(`[data-change-minor-toggle="${chunk.id}"]`);
                              setOpenMinorChunks((prev) => ({ ...prev, [chunk.id]: !minorExpanded }));
                            }}
                          />
                          <DisclosureBody open={minorExpanded} release>
                            <div className="divide-y divide-line border-t border-line">
                              {chunk.lines.map(lineRow)}
                            </div>
                          </DisclosureBody>
                        </div>
                      );
                    })}
                  </div>
                  {own}
                </>) : (
                  <PastDay
                    dayKey={group.dayKey}
                    open={dayOpen}
                    words={words}
                    preview={historyEntryTitle(
                      (group.lines.find((line) => line.entry.target.kind !== "git") ?? group.lines[0] ?? group.ownLines[0]!).entry, t, projectNames)}
                    onClick={() => {
                      captureAnchor(`[data-change-day-toggle="${group.dayKey}"]`);
                      setOpenDays((prev) => ({ ...prev, [group.dayKey]: !dayOpen }));
                    }}
                  >
                    <div className="divide-y divide-line">{slice.items.map(lineRow)}</div>

                    {group.lines.length > PAST_DAY_PAGE_SIZE && (
                      <div
                        data-change-day-pager={group.dayKey}
                        className={cn("flex items-center justify-end border-t border-line py-1 text-xs text-muted [--touch-room-x:--spacing(1)]", HEAD_MARK_GAP)}
                      >
                        <span className="tabular-nums">
                          {t(truncated ? "pager.rangeMore" : "pager.range", {
                            start: slice.startIndex + 1,
                            end: slice.endIndex,
                            total: group.lines.length,
                          })}
                        </span>
                        <Button
                          type="button"
                          variant="quiet"
                          size="icon"
                          data-change-day-newer={group.dayKey}
                          aria-label={t("pager.newer", { count: PAST_DAY_PAGE_SIZE })}
                          disabled={!slice.hasNewer}
                          onClick={() => {
                            captureAnchor(`[data-change-day-pager="${group.dayKey}"]`);
                            setDayPages((prev) => ({
                              ...prev,
                              [group.dayKey]: Math.max(0, slice.page - 1),
                            }));
                          }}
                        >
                          <Icon name="left" />
                        </Button>
                        <Button
                          type="button"
                          variant="quiet"
                          size="icon"
                          data-change-day-older={group.dayKey}
                          aria-label={t("pager.older", { count: PAST_DAY_PAGE_SIZE })}
                          disabled={!slice.hasOlder}
                          onClick={() => {
                            captureAnchor(`[data-change-day-pager="${group.dayKey}"]`);
                            setDayPages((prev) => ({
                              ...prev,
                              [group.dayKey]: slice.page + 1,
                            }));
                          }}
                        >
                          <Icon name="right" />
                        </Button>
                      </div>
                    )}
                    {own}
                  </PastDay>
                )}
              </section>
            );
          })}

          {/* Server page boundary footer so older days or search results never stop silently */}
          {listQuery.hasNextPage && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                data-change-load-more
                disabled={listQuery.isFetchingNextPage}
                onClick={() => void listQuery.fetchNextPage()}
              >
                {listQuery.isFetchingNextPage ? t("list.loadingMore") : t("list.loadMore")}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Restore range confirmation drawer */}
      <RestoreDrawer
        request={restoreState?.request ?? null}
        anchorEntry={restoreState?.anchor ?? null}
        onClose={() => setRestoreState(null)}
        onOpenView={onOpenView}
        shownAutomation={shownAutomation}
        onRestored={() => {
          void listQuery.refetch();
        }}
      />
    </div>
  );
}

function ChangeHistoryRow({
  line,
  group,
  changing,
  fresh,
  openSeq,
  onToggle,
  allEntries,
  onSelectEntry,
  onRequestRestore,
  scoped,
  showTask,
  onOpenView,
  shownAutomation,
}: {
  line: HistoryLine;
  group?: number;
  changing: boolean;
  fresh?: boolean;
  /** The entry shown under the line while it is open: its own, or another of its task's references. */
  openSeq: number | null;
  onToggle: () => void;
  allEntries: readonly HistoryEntry[];
  onSelectEntry: (seq: number) => void;
  onRequestRestore: (request: HistoryRestoreInput, anchor: HistoryEntry) => void;
  scoped: boolean;
  showTask?: boolean;
  onOpenView: (view: string) => void;
  shownAutomation?: string;
}) {
  const { entry } = line;
  const expanded = openSeq !== null;
  // Closing keeps drawing what was open.
  const [shown, setShown] = useState(entry);
  const current = expanded ? allEntries.find((item) => item.seq === openSeq) ?? entry : shown;
  if (current !== shown) setShown(current);
  return (
    <div data-change-row={entry.seq} data-change-kind={entry.target.kind}>
      <LineTimelineRow
        line={line}
        inGroup={group !== undefined}
        changing={changing}
        fresh={fresh}
        {...(entry.minor && { quiet: true })}
        showTask={showTask}
        data-change-disclosure
        data-change-row-toggle={entry.seq}
        open={expanded}
        onClick={onToggle}
      />

      <DisclosureBody open={expanded} release swap="">
        <OpenedRow
          entry={current}
          line={line}
          group={group}
          allEntries={allEntries}
          onSelectEntry={onSelectEntry}
          onRequestRestore={onRequestRestore}
          scoped={scoped}
          onOpenView={onOpenView}
          shownAutomation={shownAutomation}
        />
      </DisclosureBody>
    </div>
  );
}

/** What a row opens onto, drawn (its related changes read) only while there is something to see. */
function OpenedRow({ entry, line, group, allEntries, ...actions }: {
  entry: HistoryEntry;
  line: HistoryLine;
  group?: number;
  allEntries: readonly HistoryEntry[];
} & Pick<ComponentProps<typeof ChangeHistoryRowDetail>, "onSelectEntry" | "onRequestRestore" | "scoped" | "onOpenView" | "shownAutomation">) {
  const related = useMemo(() => relatedTaskEntries(allEntries, line), [allEntries, line]);
  const git = line.entry.target.kind === "git", members = git ? line.refs : line.entries;
  // A line opens onto its whole day, and onto one change where that one was asked for.
  const [on, choose] = useState(entry.seq === line.entry.seq);
  const day = group !== undefined && !git && members.length > 1 ? { on, choose } : undefined;
  return followsFiles(entry)
    ? <FollowedRowDetail entry={entry} members={members} group={group} onSelectEntry={actions.onSelectEntry} />
    : <ChangeHistoryRowDetail entry={entry} members={members} day={day} group={group} relatedEntries={related} {...actions} />;
}

/** A past day: folded, its head shows the day's first change, which gives its room over to the list as it unfolds. */
function PastDay({ dayKey, open, words, preview, onClick, children }: {
  dayKey: string;
  open: boolean;
  words: ReactNode;
  preview?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  const hand = useHandOver(open);
  return <>
    <h3 data-change-day-head className={DAY_HEAD}><button
      type="button"
      data-change-disclosure
      data-change-day-toggle={dayKey}
      aria-expanded={open}
      onClick={onClick}
      className="focus-inset hang block cursor-pointer rounded-control text-left hover:bg-hover active:bg-press"
    >
      <span className={DAY_HEAD_LINE}>
        {words}
        <span className="ms-auto flex"><DisclosureChevron open={open} /></span>
      </span>
      {preview && (
        <HandedLine hand={hand}><span ref={hand.line} className="block truncate pb-2 text-soft">
          {preview}
        </span></HandedLine>
      )}
    </button></h3>
    <DisclosureBody open={open} takes={hand} release>{children}</DisclosureBody>
  </>;
}
