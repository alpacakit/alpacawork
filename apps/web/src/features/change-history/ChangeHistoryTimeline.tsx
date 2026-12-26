import { GLOBAL_POLICY } from "@alpacawork/contract";
import { useComposedRefs } from "radix-ui/internal";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DetailBar, PaneBar } from "@/components/ui/detail-bar";
import { GearButton } from "@/components/ui/gear-button";
import { Icon } from "@/components/ui/icon";
import { toolbarField } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useTypingPause } from "@/components/ui/typing-pause";
import { useProjects, useWriteDisabled } from "@/data/queries";
import { useCachedAutomationList } from "@/features/automations/home-data";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { isAgentView } from "@/lib/agent-view";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { ChangeHistoryList } from "./ChangeHistoryList";
import { ChangeViewSelect } from "./ChangeViewSelect";
import { useChangeGroups, useChangeHistoryList, useProjectNames, useReadChanges } from "./data";
import { formatDayHeading, historyEntryTitle } from "./format";
import { groupEntriesByDay } from "./grouping";
import { openChangeHistory } from "./open";
import {
  CHANGE_HISTORY_DAY_PRESETS,
  changeHistoryPlace,
  isOneDay,
  type ChangeHistoryPlace,
} from "./place";

/** The two filters share one width; on a phone they split their line. */
const FILTER_SELECT = "w-40 min-w-0 text-sm narrow:w-auto narrow:flex-1 narrow:basis-0";
/** In a tab beside another content they split its line. */
const BESIDE_SELECT = "min-w-0 flex-1 text-sm";

/**
 * The changes by day, newest first, with what narrows them, or in their place the one that was opened. The Change History
 * face draws it whole; a tab beside another content (`beside`) has less width and leads to the face, and beside a task
 * it can show that task's alone.
 */
export function ChangeHistoryTimeline({ place, update, onOpenView, beside }: {
  place: ChangeHistoryPlace;
  update: (patch: Partial<ChangeHistoryPlace>) => void;
  onOpenView: (view: string) => void;
  beside?: {
    /**
     * The task it follows. `only`: shows only what the task and the tasks below it changed. `version` moves when the
     * task may have changed something new.
     */
    task?: { id: string; only: boolean; version: string | undefined };
    /** The control that chooses `only`. */
    choice?: ReactNode;
  };
}) {
  const { t, i18n } = useTranslation("changes");
  const task = beside?.task;
  const taskTree = task?.only ? task.id : undefined;
  const inView = useViewStore((state) => state.project);
  // One item's changes are its own, whichever project is in view.
  const projectId = taskTree || place.target ? null : inView;
  const projects = useProjects();
  const projectNames = useProjectNames();
  const cachedAutomations = useCachedAutomationList().data?.automations;

  // Search input synced with URL (`chQ`) via typing pause so server queries are debounced.
  const [searchDraft, setSearchDraft] = useState(place.q ?? "");
  const applySearch = useCallback((value: string) => {
    const trimmed = value.trim() || undefined;
    update({ q: trimmed });
  }, [update]);
  const typing = useTypingPause(applySearch);
  useEffect(() => {
    if (!typing.composing()) {
      typing.cancel();
      setSearchDraft(place.q ?? "");
    }
  }, [place.q]);

  const groups = useChangeGroups();
  const group = groups?.find(({ id }) => id === place.group);
  // A group deleted since the place was left shows all changes again.
  const gone = !task && place.group !== undefined && groups !== undefined && !group;
  useEffect(() => { if (gone) update({ group: undefined }); }, [gone, update]);

  const narrow = useNarrow();
  const listQuery = useChangeHistoryList({
    project: projectId,
    taskTree,
    group: place.group,
    kind: place.kind,
    target: place.target,
    q: place.q,
    day: place.day,
  }, taskTree && task?.version);

  const entries = listQuery.entries;
  const inGroup = place.group !== undefined;
  // Only a group's lines stand by whether they are still changing.
  const now = useNow(), at = inGroup ? now : 0;
  const dayGroups = useMemo(() => groupEntriesByDay(entries, at || Date.now(), inGroup), [entries, at, inGroup]);
  const openChange = useCallback((seq: number) => update({ seq }), [update]);
  const { mutate: read, isPending: reading } = useReadChanges();
  const writeDisabled = useWriteDisabled() || isAgentView();
  const through = listQuery.data?.pages[0]?.through;
  /** What changed since the list was read stays unread. A search or a day shows a part of what this would read. */
  const readAll = !place.q && !place.day && through && entries.some((entry) => entry.unread) && <Button type="button" variant="quiet" size="note" data-change-read-all
    disabled={writeDisabled || reading} onClick={() => read({
      list: { project: projectId ?? undefined, taskTree, group: place.group, kind: place.kind, target: place.target },
      through,
    })}>{t("list.readAll")}</Button>;
  const wholeScreen = beside && <GearButton data-change-open-screen label={t("openScreen")} onClick={() => openChangeHistory(changeHistoryPlace(task ? { group: place.group, kind: place.kind } : { ...place, seq: undefined }))} />;
  const isFiltered = Boolean(place.q || place.kind || place.target || place.day);
  const hasNonTargetFilters = Boolean(place.q || place.day || (!place.target && place.kind));
  const attachScroll = useViewerScroll(useViewerReading());
  const timelineRef = useComposedRefs<HTMLDivElement>(attachScroll, measureScrollGutter);

  // Resolve a readable name for the scoped target banner (preferring loaded history entries, then project/automation catalogs).
  const scopedTargetLabel = useMemo(() => {
    if (!place.target) return null;
    if (place.kind === "policy" && place.target === GLOBAL_POLICY) return t("panels:settings.policy.global");
    const matchedEntry = entries.find(
      (entry) => entry.target.id === place.target && (!place.kind || entry.target.kind === place.kind),
    );
    const fromEntries = matchedEntry ? historyEntryTitle(matchedEntry, t, projectNames) : undefined;
    const fromProject =
      place.kind === "policy" || place.kind === "automation-approval"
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
  }, [place.target, place.kind, entries, projects, cachedAutomations, t]);

  const clearAllFilters = () => {
    typing.cancel();
    setSearchDraft("");
    update({ q: undefined, kind: undefined, target: undefined, day: undefined });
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

  const ways = <span className="ms-auto flex flex-none items-center">{readAll}{wholeScreen}</span>;
  const daySelect = <NativeSelect
    data-change-day-filter
    aria-label={t("filters.dayLabel")}
    value={place.day ?? ""}
    onChange={(event) =>
      update({ day: event.target.value || undefined })
    }
    className={cn(toolbarField, beside ? BESIDE_SELECT : FILTER_SELECT)}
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
  </NativeSelect>;

  return (
    <>
      {/* Filters. The bar and the list share one centred column and scrollbar gutter, so their edges line up. A field's
          frame stands where a row's ground does: --hang outside the words' line. */}
      <PaneBar className={beside ? undefined : "py-3 narrow:py-2"}>
        <div className="mx-auto flex max-w-[calc(var(--container-4xl)+2*var(--hang))] flex-col gap-2">
          {place.seq ? <DetailBar back={t("list.back")} onBack={() => update({ seq: undefined })}>{wholeScreen}</DetailBar> : <>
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
                onClick={() => update({ target: undefined, kind: undefined })}
              >
                {t("filters.showAllItems")}
              </Button>
            </div>
          )}

          {/* One line on a computer, and the search and "Clear" share a box: "Clear" comes and goes by narrowing the
              search alone, so the selects and the list stay where they are. In a tab beside another content what is
              shown comes first, on a line of its own. */}
          {beside && <div className="flex items-center gap-2">
            {beside.choice}
            {groups && <ChangeViewSelect place={place} update={update} groups={groups} groupsOnly={!!task && inGroup && group !== undefined} className={task ? "w-40 min-w-0 text-sm" : BESIDE_SELECT} />}
            {!task && daySelect}
            {task && ways}
          </div>}
          {!(task && inGroup) && <div className="flex items-center gap-2 narrow:flex-wrap">
            <div className={cn("flex flex-1 gap-2", beside ? "min-w-0" : "min-w-52 narrow:basis-full")}>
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
                      update({ q: undefined });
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
              {/* The selects take a phone's whole second line. */}
              {!beside && narrow && readAll}
            </div>

            {!beside && <>{groups && <ChangeViewSelect place={place} update={update} groups={groups} settings className={FILTER_SELECT} />}

            {daySelect}{!narrow && readAll}</>}
            {beside && !task && ways}
          </div>}
          </>}
        </div>
      </PaneBar>

      {/* Scrollable timeline list */}
      <div
        ref={timelineRef}
        data-change-timeline-scroll
        {...(beside ? { "data-sheet-scroll": "" } : { "data-list-scroll": "" })}
        className={cn("min-h-0 flex-1 overflow-y-auto py-2 pb-8 scroll-gutter", !beside && "narrow:scroll-pb-(--list-foot) narrow:pb-(--list-foot)")}
      >
        <ChangeHistoryList
          listQuery={listQuery}
          dayGroups={dayGroups}
          group={place.group}
          openSeq={place.seq ?? null}
          onOpen={openChange}
          onOpenView={onOpenView}
          narrowed={isFiltered || !!taskTree}
          inTask={taskTree}
          oneDay={isOneDay(place.day)}
          empty={isFiltered
            ? { title: t("empty.filteredTitle"), description: t("empty.filteredBody"), action: { label: t("filters.clear"), run: clearAllFilters } }
            : group ? { title: t(taskTree ? "empty.task" : "group.empty"), description: !taskTree && group.paths.length > 0 ? t("group.emptyPaths") : undefined }
            : taskTree ? { title: t("empty.task") } : { title: t("empty.title"), description: t("empty.body") }}
        />
      </div>
    </>
  );
}
