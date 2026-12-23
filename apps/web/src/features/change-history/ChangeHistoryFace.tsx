import type { ChangeHistoryKind, HistoryEntry, HistoryRestoreInput } from "@alpacawork/contract";
import { useComposedRefs } from "radix-ui/internal";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, HEAD_MARK_GAP } from "@/components/ui/button";
import { DisclosureBody, DisclosureChevron, registerFoldAnchor } from "@/components/ui/disclosure";
import { settleFolds } from "@/components/ui/fold-motion";
import { Icon } from "@/components/ui/icon";
import { toolbarField } from "@/components/ui/input";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { NativeSelect } from "@/components/ui/native-select";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useTypingPause } from "@/components/ui/typing-pause";
import { useProjects } from "@/data/queries";
import { useCachedAutomationList } from "@/features/automations/home-data";
import { PhoneDockedTabSheet } from "@/features/inbox/PhoneItemPanels";
import { useOpenTaskCore } from "@/features/inbox/side-shared";
import { PresentedItemTab, usePresentedTab, useTabPresentation } from "@/features/inbox/TaskTabs";
import type { InboxTab } from "@/features/inbox/tab-kinds";
import { activatePhoneTab, closePhoneTab, usePhoneTabs, usePhoneTabReading } from "@/features/inbox/phone-tabs";
import { DayWords } from "@/features/reader/DayHead";
import { useHandOver } from "@/features/reader/hand-over";
import { ViewerReadingScope } from "@/features/reader/viewer/reading";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { ChangeHistoryDetailPane } from "./ChangeHistoryDetailPane";
import { ChangeHistoryRowDetail } from "./ChangeHistoryRowDetail";
import { useChangeHistoryList, useProjectNames } from "./data";
import { formatDayHeading, historyEntryTitle, kindLabel } from "./format";
import {
  chunkTodayLines,
  groupEntriesByDay,
  isDayBoundaryTruncated,
  paginateDayLines,
  PAST_DAY_PAGE_SIZE,
  relatedTaskEntries,
  type ChangeHistoryDayGroup,
  type HistoryLine,
} from "./grouping";
import {
  showChangeHistoryTimeline,
  updateChangeHistory,
} from "./open";
import {
  CHANGE_HISTORY_DAY_PRESETS,
  CHANGE_HISTORY_KINDS,
  isOneDay,
  type ChangeHistoryPlace,
} from "./place";
import { RestoreDrawer } from "./RestoreDrawer";
import { historyLinkFromView, historyLinkView } from "./tabs";
import { LineTimelineRow, TimelineRow } from "./TimelineRow";

/** The two filters share one width; on a phone they split their line. */
const FILTER_SELECT = "w-40 min-w-0 text-sm narrow:w-auto narrow:flex-1 narrow:basis-0";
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

export function ChangeHistoryFace({ place }: { place: ChangeHistoryPlace }) {
  const { t, i18n } = useTranslation("changes");
  const projectId = useViewStore((state) => state.project);
  const projects = useProjects();
  const projectNames = useProjectNames();
  const cachedAutomations = useCachedAutomationList().data?.automations;
  const today = useNow();

  // Search input synced with URL (`chQ`) via typing pause so server queries are debounced.
  const [searchDraft, setSearchDraft] = useState(place.q ?? "");
  const applySearch = useCallback((value: string) => {
    const trimmed = value.trim() || undefined;
    updateChangeHistory({ q: trimmed });
  }, []);
  const typing = useTypingPause(applySearch);
  useEffect(() => {
    if (!typing.composing()) {
      typing.cancel();
      setSearchDraft(place.q ?? "");
    }
  }, [place.q]);

  const listQuery = useChangeHistoryList({
    project: projectId,
    kind: place.kind,
    target: place.target,
    q: place.q,
    day: place.day,
  });

  const entries = listQuery.entries;
  const dayGroups = useMemo(() => groupEntriesByDay(entries), [entries]);
  const isFiltered = Boolean(place.q || place.kind || place.target || place.day);
  const hasNonTargetFilters = Boolean(place.q || place.day || (!place.target && place.kind));
  const foldMinor = !isFiltered;

  // Resolve a readable name for the scoped target banner (preferring loaded history entries, then project/automation catalogs).
  const scopedTargetLabel = useMemo(() => {
    if (!place.target) return null;
    const matchedEntry = entries.find(
      (entry) => entry.target.id === place.target && (!place.kind || entry.target.kind === place.kind),
    );
    const fromEntries = matchedEntry ? historyEntryTitle(matchedEntry, t, projectNames) : undefined;
    const fromProject =
      place.kind === "project-policy" || place.kind === "automation-approval"
        ? projects.find((project) => project.id === place.target)?.title
        : undefined;
    const fromAutomation =
      place.kind === "automation"
        ? cachedAutomations?.find((item) => item.id === place.target)?.name
        : undefined;
    const title = (fromEntries ?? fromProject ?? fromAutomation)?.trim();
    if (title && title !== place.target) {
      return `${place.target} · ${title}`;
    }
    return place.target;
  }, [place.target, place.kind, entries, projects, cachedAutomations]);

  // The workspace keeps the timeline mounted while another tab is selected.
  const [openDays, setOpenDays] = useState<Record<string, boolean>>({});
  const [dayPages, setDayPages] = useState<Record<string, number>>({});
  const [pendingRelatedSeq, setPendingRelatedSeq] = useState<number | null>(null);
  const [openMinorChunks, setOpenMinorChunks] = useState<Record<string, boolean>>({});
  const [restoreState, setRestoreState] = useState<{
    request: HistoryRestoreInput;
    anchor: HistoryEntry;
  } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<{ find: () => HTMLElement | null; top: number } | null>(null);
  /** Where a row gone to from another one is to stand, once what opens and closes for it has its height. */
  const arrivalRef = useRef<{ find: () => HTMLElement | null; top: number } | null>(null);
  const timelineRef = useComposedRefs(scrollRef, measureScrollGutter);

  const holdPlace = useCallback((find: () => HTMLElement | null) => {
    const container = scrollRef.current;
    const element = find();
    if (!container || !element) return;
    anchorRef.current = { find, top: element.getBoundingClientRect().top - container.getBoundingClientRect().top };
  }, []);
  const captureAnchor = useCallback((selector: string) => {
    holdPlace(() => scrollRef.current?.querySelector<HTMLElement>(selector) ?? null);
  }, [holdPlace]);
  const restoreAnchor = useCallback(() => {
    const pending = anchorRef.current;
    const container = scrollRef.current;
    if (!pending || !container) return;
    anchorRef.current = null;
    const element = pending.find();
    if (!element) return;
    const delta = element.getBoundingClientRect().top - container.getBoundingClientRect().top - pending.top;
    if (Math.abs(delta) > 1) container.scrollTop += delta;
  }, []);

  // Keep the interacted row or day heading visually steady after expand/collapse or page turn.
  useLayoutEffect(() => {
    const arrival = arrivalRef.current;
    if (arrival && scrollRef.current) {
      arrivalRef.current = null;
      // Folds hold rows of their own as they land, so they land first and the row gone to is placed last.
      settleFolds(scrollRef.current);
      anchorRef.current = arrival;
    }
    restoreAnchor();
  }, [place.seq, openDays, dayPages, openMinorChunks, restoreAnchor]);
  // A fold closing out of sight above lands at once and the first row in sight is held; one seen closes with its motion.
  useLayoutEffect(() => {
    const area = scrollRef.current;
    if (!area) return;
    return registerFoldAnchor(area, {
      foldsWhereSeen: true,
      pinnedRow: () => null,
      keepRow: row => holdPlace(() => row.isConnected ? row : null),
      onHeightCommit: restoreAnchor,
    });
  }, [holdPlace, restoreAnchor]);

  const expandedSeq = place.seq ?? null;

  // Determine which day holds the expanded row so it auto-opens on deep links or related jumps.
  const expandedDayKey = useMemo(() => {
    if (expandedSeq === null) return null;
    return dayGroups.find((group) => group.entries.some((entry) => entry.seq === expandedSeq))?.dayKey ?? null;
  }, [dayGroups, expandedSeq]);

  const isDayOpen = useCallback(
    (group: ChangeHistoryDayGroup) => {
      if (group.isToday || isFiltered || expandedDayKey === group.dayKey) {
        return openDays[group.dayKey] ?? true;
      }
      return openDays[group.dayKey] ?? false;
    },
    [openDays, isFiltered, expandedDayKey],
  );

  // Today, a past day the reader opened and the one day a filter asks for are read to their end: a line stands for all
  // its task did that day. Days that another filter opened are not, or reading one would go on to the next.
  const lastGroup = dayGroups.at(-1);
  const readsOn = lastGroup !== undefined &&
    (openDays[lastGroup.dayKey] ?? (lastGroup.isToday || expandedDayKey === lastGroup.dayKey || isOneDay(place.day)));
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
    updateChangeHistory({ seq: isLineOpen(line) ? undefined : line.entry.seq });
  };

  // The row stands on a day and page to be opened, so it is brought near the top of the list unless already in sight.
  const revealRelatedEntry = (seq: number) => {
    const targetGroup = dayGroups.find((group) => group.entries.some((entry) => entry.seq === seq));
    if (!targetGroup) return false;
    const index = targetGroup.lines.findIndex((line) => line.seqs.has(seq));
    const find = () => scrollRef.current?.querySelector<HTMLElement>(`[data-change-row="${targetGroup.lines[index]!.entry.seq}"]`) ?? null;
    arrivalRef.current = { find, top: topInSight(scrollRef.current, find()) ?? ARRIVAL_ROOM };
    setOpenDays((prev) => ({ ...prev, [targetGroup.dayKey]: true }));
    setDayPages((prev) => ({ ...prev, [targetGroup.dayKey]: Math.floor(index / PAST_DAY_PAGE_SIZE) }));
    return true;
  };

  const selectRelatedEntry = (seq: number) => {
    updateChangeHistory({ seq });
    // Another reference of the open line takes its place there.
    const openLine = dayGroups.flatMap((group) => group.lines).find(isLineOpen);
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

  const lineRow = (line: HistoryLine) => (
    <ChangeHistoryRow
      key={line.id}
      line={line}
      openSeq={isLineOpen(line) ? expandedSeq : null}
      onToggle={() => toggleRow(line)}
      allEntries={entries}
      onSelectEntry={selectRelatedEntry}
      onRequestRestore={(request, anchor) => setRestoreState({ request, anchor })}
    />
  );

  const clearAllFilters = () => {
    typing.cancel();
    setSearchDraft("");
    updateChangeHistory({ q: undefined, kind: undefined, target: undefined, day: undefined });
  };

  const specificDayOptions = useMemo(() => {
    const keys = dayGroups.filter((group) => !group.isToday).map((group) => ({
      key: group.dayKey,
      label: formatDayHeading(group.dayKey, group.sampleAt, i18n.language, t),
    }));
    if (
      place.day &&
      !(CHANGE_HISTORY_DAY_PRESETS as readonly string[]).includes(place.day) &&
      !keys.some((item) => item.key === place.day)
    ) {
      keys.unshift({ key: place.day, label: place.day });
    }
    return keys;
  }, [dayGroups, place.day, i18n.language, t]);

  return (
    <section
      data-change-history-face
      aria-label={t("title")}
      className="pane-read flex min-h-0 flex-1 flex-col bg-surface text-ink"
    >
      {/* Filters. The bar and the list share one centred column and scrollbar gutter, so their edges line up. A field's
          frame stands where a row's ground does: --hang outside the words' line. */}
      <div ref={measureScrollGutter} className="flex-none overflow-hidden border-b border-line py-3 scroll-gutter-ground narrow:py-2">
        <div className="mx-auto flex max-w-[calc(var(--container-4xl)+2*var(--hang))] flex-col gap-2">
          {/* Active item scope banner when navigated from Check / Automation / Project Policy */}
          {place.target && scopedTargetLabel && (
            <div
              data-change-target-scope
              className="flex flex-wrap items-center justify-between gap-2 frame-control-2 frame-lined border-line bg-well text-xs"
            >
              <span className="min-w-0 [overflow-wrap:anywhere] text-ink">
                {t("filters.scopedTarget", { target: scopedTargetLabel })}
              </span>
              <Button
                type="button"
                variant="quiet" size="note"
                className="touch-target-y -my-1"
                data-change-clear-target
                onClick={() => updateChangeHistory({ target: undefined, kind: undefined })}
              >
                {t("filters.showAllItems")}
              </Button>
            </div>
          )}

          {/* One line on a computer, and the search and "Clear" share a box: "Clear" comes and goes by narrowing the
              search alone, so the selects and the list stay where they are. */}
          <div className="flex items-center gap-2 narrow:flex-wrap">
            <div className="flex min-w-52 flex-1 gap-2 narrow:basis-full">
              <label className={cn(toolbarField, "flex min-w-0 flex-1 items-center gap-2 px-3 text-muted")}>
                <Icon name="search" className="size-4 flex-none" />
                <input
                  type="search"
                  name="change-history-search"
                  data-change-search
                  value={searchDraft}
                  onChange={(event) => {
                    setSearchDraft(event.target.value);
                    typing.changed(event);
                  }}
                  onCompositionStart={typing.compositionStarted}
                  onCompositionEnd={(event) => {
                    typing.compositionEnded();
                    setSearchDraft(event.currentTarget.value);
                    typing.settle(event.currentTarget.value);
                  }}
                  placeholder={t("filters.searchPlaceholder")}
                  aria-label={t("filters.searchLabel")}
                  className="min-w-0 flex-1 border-0 bg-transparent text-sm text-ink narrow:text-md [&::-webkit-search-cancel-button]:appearance-none"
                />
                {searchDraft && (
                  <button
                    type="button"
                    aria-label={t("filters.clearSearch")}
                    onClick={() => {
                      typing.cancel();
                      setSearchDraft("");
                      updateChangeHistory({ q: undefined });
                    }}
                    className="touch-target [--touch-room-x:--spacing(3)] [--touch-room-y:--spacing(4)] flex size-5 flex-none cursor-pointer items-center justify-center rounded-control text-soft hover:bg-hover hover:text-ink"
                  >
                    <Icon name="close" className="size-3.5" />
                  </button>
                )}
              </label>

              {hasNonTargetFilters && (
                <Button
                  type="button"
                  variant="quiet"
                  data-change-clear-filters
                  aria-label={t("filters.clear")}
                  onClick={clearAllFilters}
                  className="flex-none"
                >
                  {t("filters.clearShort")}
                </Button>
              )}
            </div>

            <NativeSelect
              data-change-kind-filter
              aria-label={t("filters.kindLabel")}
              value={place.kind ?? ""}
              onChange={(event) =>
                updateChangeHistory({
                  kind: (event.target.value || undefined) as ChangeHistoryKind | undefined,
                })
              }
              className={cn(toolbarField, FILTER_SELECT)}
            >
              <option value="">{t("filters.kindAll")}</option>
              {CHANGE_HISTORY_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {kindLabel(t, kind)}
                </option>
              ))}
            </NativeSelect>

            <NativeSelect
              data-change-day-filter
              aria-label={t("filters.dayLabel")}
              value={place.day ?? ""}
              onChange={(event) =>
                updateChangeHistory({ day: event.target.value || undefined })
              }
              className={cn(toolbarField, FILTER_SELECT)}
            >
              <option value="">{t("filters.dayAll")}</option>
              {CHANGE_HISTORY_DAY_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {t(`filters.dayPreset.${preset}`)}
                </option>
              ))}
              {specificDayOptions.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
      </div>

      {/* Scrollable timeline list */}
      <div
        ref={timelineRef}
        data-change-timeline-scroll
        data-list-scroll
        className="min-h-0 flex-1 overflow-y-auto py-2 pb-8 scroll-gutter narrow:scroll-pb-(--list-foot) narrow:pb-(--list-foot)"
      >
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
            <Message
              tone="empty"
              title={isFiltered ? t("empty.filteredTitle") : t("empty.title")}
              description={isFiltered ? t("empty.filteredBody") : t("empty.body")}
              action={
                isFiltered
                  ? { label: t("filters.clear"), run: clearAllFilters }
                  : undefined
              }
            />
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

              return (
                <section key={group.dayKey} data-change-day={group.dayKey} aria-label={headingText}>
                  <h3 data-change-day-head className="m-0 border-b border-line text-xs font-normal tabular-nums">
                    {group.isToday ? (
                      <span className={DAY_HEAD_LINE}>{words}</span>
                    ) : (
                      <PastDayToggle
                        dayKey={group.dayKey}
                        open={dayOpen}
                        words={words}
                        preview={historyEntryTitle(
                          (group.lines.find((line) => line.entry.target.kind !== "git") ?? group.lines[0]!).entry, t, projectNames)}
                        onClick={() => {
                          captureAnchor(`[data-change-day-toggle="${group.dayKey}"]`);
                          setOpenDays((prev) => ({ ...prev, [group.dayKey]: !dayOpen }));
                        }}
                      />
                    )}
                  </h3>

                  {!slice ? (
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
                  ) : (
                    <DisclosureBody open={dayOpen} release>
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
                    </DisclosureBody>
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
      </div>

      <ChangeHistoryPhoneTabs view={place.view} />

      {/* Restore range confirmation drawer */}
      <RestoreDrawer
        request={restoreState?.request ?? null}
        anchorEntry={restoreState?.anchor ?? null}
        onClose={() => setRestoreState(null)}
        onRestored={() => {
          void listQuery.refetch();
        }}
      />
    </section>
  );
}

function ChangeHistoryRow({
  line,
  openSeq,
  onToggle,
  allEntries,
  onSelectEntry,
  onRequestRestore,
}: {
  line: HistoryLine;
  /** The entry shown under the line while it is open: its own, or another of its task's references. */
  openSeq: number | null;
  onToggle: () => void;
  allEntries: readonly HistoryEntry[];
  onSelectEntry: (seq: number) => void;
  onRequestRestore: (request: HistoryRestoreInput, anchor: HistoryEntry) => void;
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
        {...(entry.minor && { quiet: true })}
        data-change-disclosure
        data-change-row-toggle={entry.seq}
        open={expanded}
        onClick={onToggle}
      />

      <DisclosureBody open={expanded} release swap="">
        <OpenedRow
          entry={current}
          line={line}
          allEntries={allEntries}
          onSelectEntry={onSelectEntry}
          onRequestRestore={onRequestRestore}
        />
      </DisclosureBody>
    </div>
  );
}

/** What a row opens onto, drawn (its related changes read) only while there is something to see. */
function OpenedRow({ entry, line, allEntries, ...actions }: {
  entry: HistoryEntry;
  line: HistoryLine;
  allEntries: readonly HistoryEntry[];
} & Pick<ComponentProps<typeof ChangeHistoryRowDetail>, "onSelectEntry" | "onRequestRestore">) {
  const related = useMemo(() => relatedTaskEntries(allEntries, line), [allEntries, line]);
  return <ChangeHistoryRowDetail entry={entry} refs={line.refs} relatedEntries={related} {...actions} />;
}

/** A past day's head: folded, it shows the day's first change, which gives its room over to the list as it unfolds. */
function PastDayToggle({ dayKey, open, words, preview, onClick }: {
  dayKey: string;
  open: boolean;
  words: ReactNode;
  preview?: string;
  onClick: () => void;
}) {
  const line = useRef<HTMLSpanElement>(null);
  const leaving = useHandOver(open, line);
  return (
    <button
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
      {(!open || leaving) && preview && (
        <span ref={line} className="block truncate pb-2 text-soft">
          {preview}
        </span>
      )}
    </button>
  );
}

function ChangeHistoryPhoneTabs({ view }: { view?: string }) {
  const narrow = useNarrow();
  return narrow ? <PhoneHistorySheet view={view} /> : null;
}

function PhoneHistorySheet({ view }: { view?: string }) {
  const { t } = useTranslation("changes");
  const kept = usePhoneTabs(state => state.tasks.changes);
  const active = useMemo(() => historyLinkFromView(view), [view]);
  useEffect(() => {
    if (active) usePhoneTabs.getState().show("changes", active);
  }, [active]);
  const { deliverables, deliverableEntities } = useOpenTaskCore();
  const describe = useTabPresentation("changes", undefined, deliverables, deliverableEntities);
  const reading = usePhoneTabReading("changes", active?.id);
  return <PhoneDockedTabSheet
    tabs={kept?.tabs ?? (active ? [active] : [])}
    activeTab={active}
    tabListLabel={t("tabs.label")}
    dismissLabel={t("tabs.backToTimeline")}
    renderTitle={(id, tab) => <HistoryTitle id={id} tab={tab} describe={describe} />}
    onDismiss={showChangeHistoryTimeline}
    onSelect={tab => activatePhoneTab("changes", tab.id)}
    onClose={tab => closePhoneTab("changes", tab.id)}
    renderTab={(tab, { active, tabProps, onPick, onClose }) => <PresentedItemTab
      key={tab.id} refOfTab={tab} describe={describe}
      active={active} tabProps={tabProps} onPick={onPick} onClose={onClose} />}
    renderBody={tab => {
      const link = historyLinkFromView(historyLinkView(tab));
      return link && <ViewerReadingScope value={reading}>
        <ChangeHistoryDetailPane tab={link} inPanel onClose={() => closePhoneTab("changes", tab.id)} />
      </ViewerReadingScope>;
    }}
  />;
}

function HistoryTitle({ id, tab, describe }: {
  id: string; tab: InboxTab; describe: ReturnType<typeof useTabPresentation>;
}) {
  const { name } = usePresentedTab(tab, describe);
  return <h2 id={id} title={name}>{name}</h2>;
}
