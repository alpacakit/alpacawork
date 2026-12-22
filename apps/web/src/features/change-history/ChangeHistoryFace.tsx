import type { ChangeHistoryKind, HistoryEntry, HistoryRestoreInput } from "@alpacawork/contract";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { toolbarField } from "@/components/ui/input";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { NativeSelect } from "@/components/ui/native-select";
import { ProjectTile } from "@/components/ui/project-tile";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { useTypingPause } from "@/components/ui/typing-pause";
import { useProjects } from "@/data/queries";
import { useCachedAutomationList } from "@/features/automations/home-data";
import { PhoneDockedTabSheet } from "@/features/inbox/PhoneItemPanels";
import { useOpenTaskCore } from "@/features/inbox/side-shared";
import { PresentedItemTab, usePresentedTab, useTabPresentation } from "@/features/inbox/TaskTabs";
import type { InboxTab } from "@/features/inbox/tab-kinds";
import { activatePhoneTab, closePhoneTab, usePhoneTabs, usePhoneTabReading } from "@/features/inbox/phone-tabs";
import { ViewerReadingScope } from "@/features/reader/viewer/reading";
import { cn } from "@/lib/utils";
import { useNarrow, useViewStore } from "@/state/view-store";
import { ChangeHistoryDetailPane } from "./ChangeHistoryDetailPane";
import { ChangeHistoryRowDetail } from "./ChangeHistoryRowDetail";
import { useChangeHistoryList } from "./data";
import { actionLabel, formatDayHeading, formatEntryClock, historyEntryTitle, kindIcon, kindLabel } from "./format";
import {
  chunkTodayEntries,
  groupEntriesByDay,
  isDayBoundaryTruncated,
  paginateDayEntries,
  PAST_DAY_PAGE_SIZE,
  relatedTaskEntries,
  type ChangeHistoryDayGroup,
} from "./grouping";
import {
  showChangeHistoryTimeline,
  updateChangeHistory,
} from "./open";
import {
  CHANGE_HISTORY_DAY_PRESETS,
  CHANGE_HISTORY_KINDS,
  type ChangeHistoryPlace,
} from "./place";
import { RestoreDrawer } from "./RestoreDrawer";
import { historyLinkFromView, historyLinkView } from "./tabs";

export function ChangeHistoryFace({ place }: { place: ChangeHistoryPlace }) {
  const { t, i18n } = useTranslation("changes");
  const projectId = useViewStore((state) => state.project);
  const projects = useProjects();
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.title])),
    [projects],
  );
  const cachedAutomations = useCachedAutomationList().data?.automations;
  const activeProject = useMemo(
    () => (projectId ? projects.find((project) => project.id === projectId) ?? null : null),
    [projects, projectId],
  );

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
  const anchorRef = useRef<{ selector: string; top: number } | null>(null);

  const captureAnchor = useCallback((selector: string) => {
    const container = scrollRef.current;
    if (!container) return;
    const element = container.querySelector<HTMLElement>(selector);
    if (!element) return;
    anchorRef.current = {
      selector,
      top: element.getBoundingClientRect().top - container.getBoundingClientRect().top,
    };
  }, []);

  // Keep the interacted row or day heading visually steady after expand/collapse or page turn.
  useLayoutEffect(() => {
    const pending = anchorRef.current;
    const container = scrollRef.current;
    if (!pending || !container) return;
    anchorRef.current = null;
    const element = container.querySelector<HTMLElement>(pending.selector);
    if (!element) return;
    const delta = element.getBoundingClientRect().top - container.getBoundingClientRect().top - pending.top;
    if (Math.abs(delta) > 1) container.scrollTop += delta;
  }, [place.seq, openDays, dayPages, openMinorChunks]);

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

  // When an opened past day sits at the last server page boundary, load the next page so it is not silently truncated.
  const boundaryDayKey = listQuery.hasNextPage && dayGroups.length > 0
    ? dayGroups[dayGroups.length - 1]!.dayKey
    : null;
  const boundaryGroup = boundaryDayKey ? dayGroups[dayGroups.length - 1]! : null;
  const boundaryOpen = boundaryGroup ? !boundaryGroup.isToday && isDayOpen(boundaryGroup) : false;
  useEffect(() => {
    if (!boundaryGroup || !boundaryOpen || !listQuery.hasNextPage || listQuery.isFetchingNextPage || listQuery.isFetchNextPageError) return;
    const page = dayPages[boundaryGroup.dayKey] ?? 0;
    const slice = paginateDayEntries(boundaryGroup.entries, page, PAST_DAY_PAGE_SIZE);
    // Fetch next server page when an opened past boundary day is on its last loaded slice.
    if (!slice.hasOlder) {
      void listQuery.fetchNextPage();
    }
  }, [
    boundaryGroup?.dayKey,
    boundaryGroup?.entries.length,
    boundaryOpen,
    dayPages,
    listQuery.hasNextPage,
    listQuery.isFetchingNextPage,
    listQuery.isFetchNextPageError,
    listQuery.fetchNextPage,
  ]);

  const toggleRow = (seq: number) => {
    captureAnchor(`[data-change-row="${seq}"]`);
    updateChangeHistory({ seq: expandedSeq === seq ? undefined : seq });
  };

  const revealRelatedEntry = (seq: number) => {
    const targetGroup = dayGroups.find((group) => group.entries.some((entry) => entry.seq === seq));
    if (!targetGroup) return false;
    if (!targetGroup.isToday) {
      setOpenDays((prev) => ({ ...prev, [targetGroup.dayKey]: true }));
      const index = targetGroup.entries.findIndex((entry) => entry.seq === seq);
      if (index >= 0) {
        setDayPages((prev) => ({ ...prev, [targetGroup.dayKey]: Math.floor(index / PAST_DAY_PAGE_SIZE) }));
      }
    }
    return true;
  };

  const selectRelatedEntry = (seq: number) => {
    updateChangeHistory({ seq });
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
      className="flex min-h-0 flex-1 flex-col bg-bg text-ink"
    >
      <div className="flex min-h-0 flex-1 flex-col">
          {/* Scope & filters */}
          <div className="flex-none border-b border-rule px-5 py-3 narrow:px-3 narrow:py-2.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div
                data-change-scope
                className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted"
              >
                {activeProject && (
                  <ProjectTile name={activeProject.title} color={activeProject.color} size={16} />
                )}
                <span className="truncate">
                  {activeProject ? activeProject.title : t("scope.allProjects")}
                </span>
              </div>
              {hasNonTargetFilters && (
                <Button
                  type="button"
                  variant="ghost"
                  data-change-clear-filters
                  onClick={clearAllFilters}
                >
                  {t("filters.clear")}
                </Button>
              )}
            </div>

            {/* Active item scope banner when navigated from Check / Automation / Project Policy */}
            {place.target && scopedTargetLabel && (
              <div
                data-change-target-scope
                className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-well px-3 py-1.5 text-xs"
              >
                <span className="min-w-0 [overflow-wrap:anywhere] text-ink">
                  {t("filters.scopedTarget", { target: scopedTargetLabel })}
                </span>
                <Button
                  type="button"
                  variant="ref"
                  data-change-clear-target
                  onClick={() => updateChangeHistory({ target: undefined, kind: undefined })}
                >
                  {t("filters.showAllItems")}
                </Button>
              </div>
            )}

            {/* Filter controls: search + kind + day (responsive at 375 / 768 / 1280) */}
            <div className="flex flex-wrap items-center gap-2">
              <label className={cn(toolbarField, "flex min-w-44 flex-1 items-center gap-2 px-2.5 text-muted narrow:h-10 narrow:min-w-full")}>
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
                  className="min-w-0 flex-1 border-0 bg-transparent text-sm text-ink outline-none"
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
                    className="flex size-5 flex-none cursor-pointer items-center justify-center rounded-xs text-soft hover:bg-hover hover:text-ink"
                  >
                    <Icon name="close" className="size-3.5" />
                  </button>
                )}
              </label>

              <div className="flex flex-none flex-wrap items-center gap-2 narrow:w-full">
                <NativeSelect
                  data-change-kind-filter
                  aria-label={t("filters.kindLabel")}
                  value={place.kind ?? ""}
                  onChange={(event) =>
                    updateChangeHistory({
                      kind: (event.target.value || undefined) as ChangeHistoryKind | undefined,
                    })
                  }
                  className={cn(toolbarField, "min-w-36 narrow:h-10 narrow:min-w-0 narrow:flex-1")}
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
                  className={cn(toolbarField, "min-w-36 narrow:h-10 narrow:min-w-0 narrow:flex-1")}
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
            ref={scrollRef}
            data-change-timeline-scroll
            data-list-scroll
            className="min-h-0 flex-1 overflow-y-auto px-5 py-3 pb-10 narrow:scroll-pb-(--list-foot) narrow:px-3 narrow:pb-(--list-foot)"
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
              <div className="py-10">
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
              <div className="mx-auto max-w-4xl space-y-4">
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

                  if (group.isToday) {
                    const chunks = chunkTodayEntries(group.entries, foldMinor);
                    return (
                      <section
                        key={group.dayKey}
                        data-change-day={group.dayKey}
                        aria-label={headingText}
                        className="space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 px-1">
                          <h3 className="m-0 text-xs font-semibold text-muted">{headingText}</h3>
                          <span className="text-xs text-soft tabular-nums">
                            {t("day.count", { count: group.entries.length })}
                          </span>
                        </div>
                        <div className="row-frame row-stack overflow-hidden border-line bg-bg divide-y divide-rule [--row-frame-border:1px] [--row-frame-radius:var(--radius-md)]">
                          {chunks.map((chunk) => {
                            if (chunk.kind === "entry") {
                              return (
                                <TimelineRow
                                  key={chunk.entry.seq}
                                  entry={chunk.entry}
                                  expanded={expandedSeq === chunk.entry.seq}
                                  onToggle={() => toggleRow(chunk.entry.seq)}
                                  allEntries={entries}
                                  onSelectEntry={selectRelatedEntry}
                                  onRequestRestore={(request, anchor) =>
                                    setRestoreState({ request, anchor })
                                  }
                                />
                              );
                            }
                            const containsExpanded = chunk.entries.some(
                              (entry) => entry.seq === expandedSeq,
                            );
                            const minorExpanded =
                              containsExpanded || Boolean(openMinorChunks[chunk.id]);
                            return (
                              <div key={chunk.id} data-change-minor-group={chunk.id} className="row-stack bg-well/55">
                                <button
                                  type="button"
                                  data-change-disclosure
                                  data-change-minor-toggle={chunk.id}
                                  aria-expanded={minorExpanded}
                                  onClick={() => {
                                    captureAnchor(`[data-change-minor-toggle="${chunk.id}"]`);
                                    setOpenMinorChunks((prev) => ({
                                      ...prev,
                                      [chunk.id]: !minorExpanded,
                                    }));
                                  }}
                                  className="frame-row flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-1.5 text-left text-xs text-muted hover:bg-row-hover active:bg-press narrow:min-h-10 narrow:px-3"
                                >
                                  <span className="flex min-w-0 items-center gap-2">
                                    <span className="inline-flex flex-none items-center rounded-sm border border-line/80 bg-bg px-1.5 py-0.5 text-xs font-medium text-muted">
                                      {t("minor.summary", { count: chunk.entries.length })}
                                    </span>
                                    <span className="min-w-0 truncate text-soft">
                                      {historyEntryTitle(chunk.entries[0]!, t, projectNames)}
                                    </span>
                                  </span>
                                  <DisclosureChevron open={minorExpanded} />
                                </button>
                                {minorExpanded && (
                                  <div className="row-stack divide-y divide-rule border-t border-rule bg-bg">
                                    {chunk.entries.map((minorEntry) => (
                                      <TimelineRow
                                        key={minorEntry.seq}
                                        entry={minorEntry}
                                        expanded={expandedSeq === minorEntry.seq}
                                        onToggle={() => toggleRow(minorEntry.seq)}
                                        allEntries={entries}
                                        onSelectEntry={selectRelatedEntry}
                                        onRequestRestore={(request, anchor) =>
                                          setRestoreState({ request, anchor })
                                        }
                                      />
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    );
                  }

                  // Past day: collapsed by default when unfiltered; 6-item pagination when > 6 items.
                  const pageIndex = dayPages[group.dayKey] ?? 0;
                  const slice = paginateDayEntries(group.entries, pageIndex, PAST_DAY_PAGE_SIZE);
                  const needsPager =
                    group.entries.length > PAST_DAY_PAGE_SIZE || truncated;

                  return (
                    <section
                      key={group.dayKey}
                      data-change-day={group.dayKey}
                      aria-label={headingText}
                      className="row-frame row-stack overflow-hidden border-line bg-bg [--row-frame-border:1px] [--row-frame-radius:var(--radius-md)]"
                    >
                      <button
                        type="button"
                        data-change-disclosure
                        data-change-day-toggle={group.dayKey}
                        aria-expanded={dayOpen}
                        onClick={() => {
                          captureAnchor(`[data-change-day-toggle="${group.dayKey}"]`);
                          setOpenDays((prev) => ({ ...prev, [group.dayKey]: !dayOpen }));
                        }}
                        className="frame-row block w-full cursor-pointer bg-well/50 px-3.5 text-left hover:bg-row-hover active:bg-press narrow:px-3"
                      >
                        <span className="flex min-h-10 items-center justify-between gap-2 narrow:min-h-11">
                          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span className="text-xs font-semibold text-ink">{headingText}</span>
                            <span className="text-xs text-muted tabular-nums">
                              {truncated
                                ? t("day.countMore", { count: group.entries.length })
                                : t("day.count", { count: group.entries.length })}
                            </span>
                          </span>
                          <DisclosureChevron open={dayOpen} />
                        </span>
                        {!dayOpen && group.entries[0] && (
                          <span className="block truncate pb-2.5 text-xs text-soft">
                            {historyEntryTitle(group.entries[0], t, projectNames)}
                          </span>
                        )}
                      </button>

                      {dayOpen && (
                        <div className="row-stack border-t border-rule">
                          <div className="row-stack divide-y divide-rule">
                            {slice.items.map((entry) => (
                              <TimelineRow
                                key={entry.seq}
                                entry={entry}
                                expanded={expandedSeq === entry.seq}
                                onToggle={() => toggleRow(entry.seq)}
                                allEntries={entries}
                                onSelectEntry={selectRelatedEntry}
                                onRequestRestore={(request, anchor) =>
                                  setRestoreState({ request, anchor })
                                }
                              />
                            ))}
                          </div>

                          {needsPager && (
                            <div
                              data-change-day-pager={group.dayKey}
                              className="flex flex-wrap items-center justify-between gap-2 border-t border-rule bg-well/40 px-3.5 py-2 text-xs text-muted narrow:px-3"
                            >
                              <span className="tabular-nums">
                                {truncated
                                  ? t("pager.rangeMore", {
                                      start: slice.startIndex + 1,
                                      end: slice.endIndex,
                                      total: group.entries.length,
                                    })
                                  : t("pager.range", {
                                      start: slice.startIndex + 1,
                                      end: slice.endIndex,
                                      total: group.entries.length,
                                    })}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <Button
                                  type="button"
                                  variant="outline"
                                  data-change-day-newer={group.dayKey}
                                  disabled={!slice.hasNewer}
                                  onClick={() => {
                                    captureAnchor(`[data-change-day-pager="${group.dayKey}"]`);
                                    setDayPages((prev) => ({
                                      ...prev,
                                      [group.dayKey]: Math.max(0, slice.page - 1),
                                    }));
                                  }}
                                >
                                  {t("pager.newer", { count: PAST_DAY_PAGE_SIZE })}
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  data-change-day-older={group.dayKey}
                                  disabled={!slice.hasOlder && !truncated}
                                  onClick={() => {
                                    captureAnchor(`[data-change-day-pager="${group.dayKey}"]`);
                                    if (slice.hasOlder) {
                                      setDayPages((prev) => ({
                                        ...prev,
                                        [group.dayKey]: slice.page + 1,
                                      }));
                                    } else if (truncated && !listQuery.isFetchingNextPage) {
                                      void listQuery.fetchNextPage();
                                    }
                                  }}
                                >
                                  {listQuery.isFetchingNextPage && truncated && !slice.hasOlder
                                    ? t("list.loadingMore")
                                    : t("pager.older", { count: PAST_DAY_PAGE_SIZE })}
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </section>
                  );
                })}

                {/* Server page boundary footer so older days or search results never stop silently */}
                {listQuery.hasNextPage && (
                  <div className="flex justify-center pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      data-change-load-more
                      disabled={listQuery.isFetchingNextPage}
                      className="narrow:min-h-10"
                      onClick={() => void listQuery.fetchNextPage()}
                    >
                      {listQuery.isFetchingNextPage ? t("list.loadingMore") : t("list.loadMore")}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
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

function TimelineRow({
  entry,
  expanded,
  onToggle,
  allEntries,
  onSelectEntry,
  onRequestRestore,
}: {
  entry: HistoryEntry;
  expanded: boolean;
  onToggle: () => void;
  allEntries: readonly HistoryEntry[];
  onSelectEntry: (seq: number) => void;
  onRequestRestore: (request: HistoryRestoreInput, anchor: HistoryEntry) => void;
}) {
  const { t, i18n } = useTranslation("changes");
  const projects = useProjects();
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.title])),
    [projects],
  );
  const related = useMemo(
    () => (expanded ? relatedTaskEntries(allEntries, entry) : []),
    [expanded, allEntries, entry],
  );

  return (
    <div data-change-row={entry.seq} data-change-kind={entry.target.kind} className="row-stack">
      <button
        type="button"
        data-change-disclosure
        data-change-row-toggle={entry.seq}
        aria-expanded={expanded}
        onClick={onToggle}
        className={cn(
          "frame-row grid w-full cursor-pointer grid-cols-[3rem_auto_minmax(0,1fr)_auto_auto] items-center gap-3 px-3.5 py-2.5 text-left transition-colors active:bg-press narrow:min-h-11 narrow:grid-cols-[3rem_auto_minmax(0,1fr)_auto] narrow:gap-x-2 narrow:gap-y-1 narrow:px-3",
          expanded ? "bg-row-picked" : "hover:bg-row-hover",
        )}
      >
        <span className="font-mono text-xs text-soft tabular-nums">
          {formatEntryClock(entry.at, i18n.language)}
        </span>
        <span className="inline-flex items-center gap-1 rounded-sm border border-line bg-well px-1.5 py-0.5 text-xs text-muted">
          <Icon name={kindIcon(entry.target.kind)} className="size-3.5 flex-none" />
          <span>{kindLabel(t, entry.target.kind)}</span>
        </span>
        <span className="min-w-0 truncate text-sm font-medium text-ink narrow:col-span-full narrow:row-start-2 narrow:whitespace-normal narrow:[overflow-wrap:anywhere]">
          {historyEntryTitle(entry, t, projectNames)}
        </span>
        <Tag className="justify-self-start whitespace-normal">{actionLabel(t, entry.action)}</Tag>
        <DisclosureChevron open={expanded} />
      </button>

      {expanded && (
        <ChangeHistoryRowDetail
          entry={entry}
          relatedEntries={related}
          onSelectEntry={onSelectEntry}
          onRequestRestore={onRequestRestore}
        />
      )}
    </div>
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
