import { GLOBAL_POLICY } from "@alpacawork/contract";
import { useComposedRefs } from "radix-ui/internal";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DetailBar, PaneBar } from "@/components/ui/detail-bar";
import { GearButton } from "@/components/ui/gear-button";
import { SearchInput } from "@/components/ui/search-input";
import { useProjects, useWriteDisabled } from "@/data/queries";
import { useCachedAutomationList } from "@/features/automations/home-data";
import { useStickyHeads } from "@/features/reader/sticky-heads";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { isAgentView } from "@/lib/agent-view";
import { navigate } from "@/lib/history";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { useNarrow, useViewStore } from "@/state/view-store";
import { ChangeDayFilter, ChangeViewFilter } from "./ChangeFilters";
import { ChangeHistoryList } from "./ChangeHistoryList";
import { useChangeGroups, useChangeHistoryList, useProjectNames, useReadAllChanges } from "./data";
import { historyEntryTitle } from "./format";
import { groupEntriesByDay } from "./grouping";
import { openChangeHistory } from "./open";
import { changeHistoryPlace, isOneDay, type ChangeHistoryPlace } from "./place";
import { DETAIL_WIDTH, LIST_WIDTH } from "./widths";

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
  const { t } = useTranslation("changes");
  const task = beside?.task;
  const taskTree = task?.only ? task.id : undefined;
  const inView = useViewStore((state) => state.project);
  // One item's changes are its own, whichever project is in view.
  const projectId = taskTree || place.target ? null : inView;
  const projects = useProjects();
  const projectNames = useProjectNames();
  const cachedAutomations = useCachedAutomationList().data?.automations;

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
  }, taskTree && task?.version, true);

  // The list is drawn by the filters it answers, so that a choice changes it once: when its answer is here.
  const { entries, asked } = listQuery;
  const inGroup = place.group !== undefined, listedByGroup = asked.group !== undefined;
  // Only a group's lines stand by whether they are still changing.
  const now = useNow(), at = listedByGroup ? now : 0;
  const dayGroups = useMemo(() => groupEntriesByDay(entries, at || Date.now(), listedByGroup), [entries, at, listedByGroup]);
  const openChange = useCallback((seq: number) => update({ seq }), [update]);
  const { readAll, isPending: reading } = useReadAllChanges();
  const writeDisabled = useWriteDisabled() || isAgentView();
  const through = listQuery.data?.pages[0]?.through;
  const narrowedList = Boolean(place.q || place.day);
  // What changed since the list was read stays unread. A search or a day shows a part of what this would read.
  const nothingToRead = narrowedList ? t("list.readAllNarrowed")
    : listQuery.data && (!through || !listQuery.hasNextPage && !entries.some((entry) => entry.unread)) ? t("list.readAllNone") : undefined;
  const readAllButton = <span className="flex flex-none" title={nothingToRead}>
    <Button type="button" variant="quiet" data-change-read-all disabled={writeDisabled || reading || !through || !!nothingToRead} onClick={() => through && readAll({
      list: { project: projectId ?? undefined, taskTree, group: asked.group, kind: asked.kind, target: asked.target },
      through,
    })}>{t("list.readAll")}</Button>
  </span>;
  const wholeScreen = beside && <GearButton data-change-open-screen label={t("openScreen")} onClick={() => openChangeHistory(changeHistoryPlace(task ? { group: place.group, kind: place.kind } : { ...place, seq: undefined }))} />;
  const isFiltered = Boolean(asked.q || asked.kind || asked.target || asked.day);
  const attachScroll = useViewerScroll(useViewerReading());
  const scrollRef = useRef<HTMLDivElement>(null);
  const timelineRef = useComposedRefs<HTMLDivElement>(scrollRef, attachScroll, measureScrollGutter);
  useStickyHeads(scrollRef);
  // Another answer is read from its top.
  const answer = [asked.group, asked.kind, asked.q, asked.day].join("\n"), shownAnswer = useRef(answer);
  useLayoutEffect(() => {
    if (shownAnswer.current === answer) return;
    shownAnswer.current = answer;
    scrollRef.current?.scrollTo({ top: 0 });
  }, [answer]);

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

  const clearAllFilters = () => update({ q: undefined, kind: undefined, target: undefined, day: undefined });

  const viewFilter = groups && <ChangeViewFilter place={place} update={update} groups={groups} groupsOnly={!!task && inGroup && group !== undefined} settings={!beside} />;
  const dayFilter = <ChangeDayFilter day={place.day} days={dayGroups} onChange={(day) => update({ day })} />;
  const search = <SearchInput paused name="change-history-search" data-change-search maxLength={200} value={place.q ?? ""} onSearch={(q) => update({ q: q || undefined })}
    label={t("filters.searchLabel")} placeholder={t("filters.searchPlaceholder")} className="min-w-0 flex-1" />;
  const clearNarrowing = narrowedList && <Button type="button" variant="quiet" data-change-clear-filters className="flex-none" onClick={() => update({ q: undefined, day: undefined })}>
    {t("filters.clearShort")}
  </Button>;
  const back = () => navigate(() => update({ seq: undefined }), { write: "close" });

  return (
    <>
      {/* Filters. The bar and the list share one centred column and scrollbar gutter, so their edges line up. A field's
          frame stands where a row's ground does: --hang outside the words' line. */}
      <PaneBar>
        <div className={cn("mx-auto flex flex-col gap-2", (place.seq ? DETAIL_WIDTH : LIST_WIDTH).band)}>
          {place.seq ? <DetailBar back={t("list.back")} onBack={back}>{wholeScreen}</DetailBar> : <>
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

          {beside ? <>
            <div className="flex flex-wrap items-center gap-2">
              {beside.choice}{viewFilter}{!task && dayFilter}
              <span className="ms-auto flex flex-none items-center">{task && inGroup && readAllButton}{wholeScreen}</span>
            </div>
            {!(task && inGroup) && <div className="flex items-center gap-2">{search}{clearNarrowing || readAllButton}</div>}
          </> : narrow ? <>
            <div className="flex items-center gap-2">{search}{clearNarrowing || readAllButton}</div>
            <div className="flex min-w-0 items-center gap-2">{viewFilter}{dayFilter}</div>
          </>
            // What is pressed stands before the search, which alone gives and takes room, so none of it moves as it is used.
            : <div className="flex items-center gap-2">{viewFilter}{dayFilter}{search}{clearNarrowing}{readAllButton}</div>}
          </>}
        </div>
      </PaneBar>

      {/* Scrollable timeline list */}
      <div
        ref={timelineRef}
        data-change-timeline-scroll
        {...(beside ? { "data-sheet-scroll": "" } : { "data-list-scroll": "" })}
        className={cn("min-h-0 flex-1 overflow-y-auto pb-8 scroll-gutter", !beside && "narrow:scroll-pb-(--list-foot) narrow:pb-(--list-foot)")}
      >
        <ChangeHistoryList
          listQuery={listQuery}
          dayGroups={dayGroups}
          group={asked.group}
          openSeq={place.seq ?? null}
          onOpen={openChange}
          onOpenView={onOpenView}
          narrowed={isFiltered || !!taskTree}
          inTask={taskTree}
          oneDay={isOneDay(asked.day)}
          empty={isFiltered
            ? { title: t("empty.filteredTitle"), description: asked.q && t("empty.filteredBody"), action: { label: t("filters.clear"), run: clearAllFilters } }
            : group ? { title: t(taskTree ? "empty.task" : "group.empty"), description: !taskTree && group.paths.length > 0 ? t("group.emptyPaths") : undefined }
            : taskTree ? { title: t("empty.task") } : { title: t("empty.title"), description: t("empty.body") }}
        />
      </div>
    </>
  );
}
