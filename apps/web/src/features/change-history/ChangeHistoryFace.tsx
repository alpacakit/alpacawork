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
import { ViewerReadingScope } from "@/features/reader/viewer/reading";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { ChangeHistoryDetailPane } from "./ChangeHistoryDetailPane";
import { ChangeHistoryRowDetail } from "./ChangeHistoryRowDetail";
import { useChangeHistoryList, useProjectNames } from "./data";
import { formatDayHeading, historyEntryTitle, kindLabel } from "./format";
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
import { EntryTimelineRow, TimelineRow } from "./TimelineRow";

/** The two filters share one width; on a phone they split their line. */
const FILTER_SELECT = "w-40 min-w-0 text-sm narrow:h-10 narrow:w-auto narrow:flex-1 narrow:basis-0";
/** Every day's heading line, on the rows' inset. */
const DAY_HEAD_LINE = "flex min-h-8 items-center gap-1.5 px-2 narrow:min-h-11";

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

  const entryRow = (entry: HistoryEntry, quiet = false) => (
    <ChangeHistoryRow
      key={entry.seq}
      entry={entry}
      quiet={quiet}
      expanded={expandedSeq === entry.seq}
      onToggle={() => toggleRow(entry.seq)}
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
      className="flex min-h-0 flex-1 flex-col bg-bg text-ink"
    >
      <div className="flex min-h-0 flex-1 flex-col">
          {/* Filters. The bar and the list share one centred column and scrollbar gutter, so their edges line up. */}
          <div className="flex-none overflow-hidden border-b border-rule px-5 py-3 [scrollbar-gutter:stable] narrow:px-3 narrow:py-2.5">
            <div className="mx-auto flex max-w-4xl flex-col gap-2">
              {/* Active item scope banner when navigated from Check / Automation / Project Policy */}
              {place.target && scopedTargetLabel && (
                <div
                  data-change-target-scope
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-well px-3 py-1.5 text-xs"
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

              {/* One line on a computer, so "Clear" comes and goes without moving the list. */}
              <div className="flex items-center gap-2 narrow:flex-wrap">
                <label className={cn(toolbarField, "flex min-w-32 flex-1 items-center gap-2 px-2 text-muted narrow:h-10 narrow:basis-full")}>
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
                    className="min-w-0 flex-1 border-0 bg-transparent text-sm text-ink outline-none [&::-webkit-search-cancel-button]:appearance-none"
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

                {hasNonTargetFilters && (
                  <Button
                    type="button"
                    variant="ghost"
                    data-change-clear-filters
                    aria-label={t("filters.clear")}
                    onClick={clearAllFilters}
                    className="flex-none"
                  >
                    {t("filters.clearShort")}
                  </Button>
                )}
              </div>
            </div>
          </div>

          {/* Scrollable timeline list */}
          <div
            ref={scrollRef}
            data-change-timeline-scroll
            data-list-scroll
            className="min-h-0 flex-1 overflow-y-auto px-5 py-2 pb-10 [scrollbar-gutter:stable] narrow:scroll-pb-(--list-foot) narrow:px-3 narrow:pb-(--list-foot)"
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
                  const words = (
                    <DayWords at={group.sampleAt} today={today}>
                      <span className="text-muted">
                        {truncated
                          ? t("day.countMore", { count: group.entries.length })
                          : t("day.count", { count: group.entries.length })}
                      </span>
                    </DayWords>
                  );
                  // A past day shows six rows at a time and can be folded; today shows everything loaded.
                  const slice = group.isToday
                    ? null
                    : paginateDayEntries(group.entries, dayPages[group.dayKey] ?? 0, PAST_DAY_PAGE_SIZE);

                  return (
                    <section key={group.dayKey} data-change-day={group.dayKey} aria-label={headingText}>
                      <h3 data-change-day-head className="m-0 border-b border-rule text-xs font-normal tabular-nums">
                        {group.isToday ? (
                          <span className={DAY_HEAD_LINE}>{words}</span>
                        ) : (
                          <button
                            type="button"
                            data-change-disclosure
                            data-change-day-toggle={group.dayKey}
                            aria-expanded={dayOpen}
                            onClick={() => {
                              captureAnchor(`[data-change-day-toggle="${group.dayKey}"]`);
                              setOpenDays((prev) => ({ ...prev, [group.dayKey]: !dayOpen }));
                            }}
                            className="focus-inset block w-full cursor-pointer text-left hover:bg-row-hover active:bg-press"
                          >
                            <span className={DAY_HEAD_LINE}>
                              {words}
                              <span className="ms-auto flex"><DisclosureChevron open={dayOpen} /></span>
                            </span>
                            {!dayOpen && group.entries[0] && (
                              <span className="block truncate px-2 pb-2 text-soft">
                                {historyEntryTitle(group.entries[0], t, projectNames)}
                              </span>
                            )}
                          </button>
                        )}
                      </h3>

                      {!slice ? (
                        <div className="divide-y divide-rule">
                          {chunkTodayEntries(group.entries, foldMinor).map((chunk) => {
                            if (chunk.kind === "entry") return entryRow(chunk.entry);
                            const minorExpanded =
                              chunk.entries.some((entry) => entry.seq === expandedSeq) ||
                              Boolean(openMinorChunks[chunk.id]);
                            return (
                              <div key={chunk.id} data-change-minor-group={chunk.id}>
                                <TimelineRow
                                  data-change-disclosure
                                  data-change-minor-toggle={chunk.id}
                                  icon={null}
                                  title={<>
                                    {t("minor.summary", { count: chunk.entries.length })}
                                    <span className="ms-2 text-soft">
                                      {historyEntryTitle(chunk.entries[0]!, t, projectNames)}
                                    </span>
                                  </>}
                                  quiet
                                  oneLine
                                  open={minorExpanded}
                                  onClick={() => {
                                    captureAnchor(`[data-change-minor-toggle="${chunk.id}"]`);
                                    setOpenMinorChunks((prev) => ({ ...prev, [chunk.id]: !minorExpanded }));
                                  }}
                                />
                                {minorExpanded && (
                                  <div className="divide-y divide-rule border-t border-rule">
                                    {chunk.entries.map((entry) => entryRow(entry, true))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ) : dayOpen && (
                        <>
                          <div className="divide-y divide-rule">{slice.items.map((entry) => entryRow(entry))}</div>

                          {(group.entries.length > PAST_DAY_PAGE_SIZE || truncated) && (
                            <div
                              data-change-day-pager={group.dayKey}
                              className="flex items-center justify-end gap-1 border-t border-rule py-1 ps-2 text-xs text-muted"
                            >
                              <span className="tabular-nums">
                                {listQuery.isFetchingNextPage && truncated && !slice.hasOlder
                                  ? t("list.loadingMore")
                                  : t(truncated ? "pager.rangeMore" : "pager.range", {
                                      start: slice.startIndex + 1,
                                      end: slice.endIndex,
                                      total: group.entries.length,
                                    })}
                              </span>
                              <Button
                                type="button"
                                variant="quiet"
                                size="bar"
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
                                size="bar"
                                data-change-day-older={group.dayKey}
                                aria-label={t("pager.older", { count: PAST_DAY_PAGE_SIZE })}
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
                                <Icon name="right" />
                              </Button>
                            </div>
                          )}
                        </>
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

function ChangeHistoryRow({
  entry,
  quiet,
  expanded,
  onToggle,
  allEntries,
  onSelectEntry,
  onRequestRestore,
}: {
  entry: HistoryEntry;
  /** Listed inside the open fold of small changes. */
  quiet: boolean;
  expanded: boolean;
  onToggle: () => void;
  allEntries: readonly HistoryEntry[];
  onSelectEntry: (seq: number) => void;
  onRequestRestore: (request: HistoryRestoreInput, anchor: HistoryEntry) => void;
}) {
  const related = useMemo(
    () => (expanded ? relatedTaskEntries(allEntries, entry) : []),
    [expanded, allEntries, entry],
  );

  return (
    <div data-change-row={entry.seq} data-change-kind={entry.target.kind}>
      <EntryTimelineRow
        entry={entry}
        quiet={quiet}
        data-change-disclosure
        data-change-row-toggle={entry.seq}
        open={expanded}
        onClick={onToggle}
      />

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
