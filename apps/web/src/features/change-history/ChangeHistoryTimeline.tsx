import { useComposedRefs } from "radix-ui/internal";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BlockedButton } from "@/components/ui/blocked-button";
import { Button, HEAD_MARK_GAP } from "@/components/ui/button";
import { DetailBar, PaneBar } from "@/components/ui/detail-bar";
import { GearButton } from "@/components/ui/gear-button";
import { HeadAction } from "@/components/ui/head-action";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { useProjects } from "@/data/queries";
import { useSendDisabled } from "@/data/send-wait";
import { useCachedAutomationList } from "@/features/automations/home-data";
import { useStickyHeads } from "@/features/reader/sticky-heads";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { isAgentView } from "@/lib/agent-view";
import { textClip, writeClip } from "@/lib/clipboard";
import { navigate } from "@/lib/history";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { screenLink } from "@/state/screen-settings";
import { useNarrow, useViewStore } from "@/state/view-store";
import { ChangeGroupSettings } from "./ChangeGroupSettings";
import { ChangeDayFilter, ChangeViewFilter } from "./ChangeFilters";
import { ChangeHistoryList } from "./ChangeHistoryList";
import { ChangeSteps } from "./ChangeSteps";
import { NARROWING, useChangeGroups, useChangeHistoryList, useProjectNames, useReadAllChanges, WHOSE } from "./data";
import { groupName, historyEntryTitle } from "./format";
import { groupEntriesByDay, listedForTask } from "./grouping";
import { openChanges } from "@/features/inbox/state";
import { changeHistoryPlace, changeHistoryValues, historyScopeLabel, isOneDay, type ChangeHistoryPlace } from "./place";
import { useDetailEscape } from "./use-detail-escape";
import { DETAIL_WIDTH, LIST_WIDTH } from "./widths";

/** Beside one task the last list stays too while another scope's is read. */
const BESIDE_TASK = [...NARROWING, ...WHOSE];

/**
 * The changes by day, newest first, with what narrows them, or in their place the one that was opened. The Change History
 * face draws it whole; a tab beside another content (`beside`) has less width, and beside a task it can
 * show that task's alone.
 */
export function ChangeHistoryTimeline({ place, update, onOpenView, current, beside }: {
  /** Whether a key is meant for it. */
  current: boolean;
  place: ChangeHistoryPlace;
  update: (patch: Partial<ChangeHistoryPlace>) => void;
  onOpenView: (view: string) => void;
  beside?: {
    /**
     * The task it follows. `taskTree`: shows only what the task and the tasks below it changed; `taskProject`: only the
     * project's. `version` moves when the task may have changed something new.
     */
    task?: { taskTree?: string; taskProject?: string; version: string | undefined };
    /** The control that chooses whose changes are shown. */
    choice?: ReactNode;
    /** The change history itself, which the other tabs lead to. */
    whole?: boolean;
  };
}) {
  const { t } = useTranslation("changes");
  const task = beside?.task;
  const inView = useViewStore((state) => state.project);
  // One item's changes are its own, whichever project is in view.
  const projectId = task || place.target ? null : inView;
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
    taskProject: task?.taskProject,
    taskTree: task?.taskTree,
    group: place.group,
    kind: place.kind,
    target: place.target,
    q: place.q,
    day: place.day,
  }, task?.taskTree && task.version, task ? BESIDE_TASK : NARROWING);

  // The list is drawn by the filters it answers, so that a choice changes it once: when its answer is here.
  const { entries, asked } = listQuery, { taskTree } = asked;
  const inGroup = place.group !== undefined, listedByGroup = asked.group !== undefined;
  const dayGroups = useMemo(() => groupEntriesByDay(listedForTask(entries, taskTree), Date.now(), listedByGroup), [entries, taskTree, listedByGroup]);
  const openChange = useCallback((seq: number) => update({ seq }), [update]);
  const { readAll, isPending: reading } = useReadAllChanges();
  const writeDisabled = useSendDisabled() || isAgentView();
  const through = listQuery.data?.pages[0]?.through;
  // What changed since the list was read stays unread. A search or a day shows a part of what this would read.
  const nothingToRead = place.q || place.day ? t("list.readAllNarrowed")
    : listQuery.data && (!through || !listQuery.hasNextPage && !entries.some((entry) => entry.unread)) ? t("list.readAllNone") : undefined;
  const readAllButton = <BlockedButton type="button" variant="quiet" data-change-read-all className="flex-none" blocked={nothingToRead}
    disabled={writeDisabled || reading || !through}
    onClick={() => through && readAll({
      list: { project: asked.project ?? undefined, taskProject: asked.taskProject, taskTree, group: asked.group, kind: asked.kind, target: asked.target },
      through,
    })}><span className="cap-box han-room">{t("list.readAll")}</span></BlockedButton>;
  const wholeHistory = beside && !beside.whole && <HeadAction><GearButton data-change-open-screen label={t("openScreen")} onClick={() => openChanges(changeHistoryPlace({ group: place.group, kind: place.kind, seq: place.seq }))} /></HeadAction>;
  const ofProject = !!asked.taskProject;
  const isFiltered = Boolean(asked.q || asked.kind || asked.target || asked.day);
  const narrowed = isFiltered || !!taskTree || ofProject;
  const attachScroll = useViewerScroll(useViewerReading());
  const scrollRef = useRef<HTMLDivElement>(null);
  const timelineRef = useComposedRefs<HTMLDivElement>(scrollRef, attachScroll, measureScrollGutter);
  useStickyHeads(scrollRef);
  // Another answer is read from its top.
  const answer = [asked.project, asked.taskProject, taskTree, asked.group, asked.kind, asked.q, asked.day].join("\n"), shownAnswer = useRef(answer);
  useLayoutEffect(() => {
    if (shownAnswer.current === answer) return;
    shownAnswer.current = answer;
    scrollRef.current?.scrollTo({ top: 0 });
  }, [answer]);

  // Resolve a readable name for the scoped target banner (preferring loaded history entries, then project/automation catalogs).
  const scopedTargetLabel = useMemo(() => {
    if (!place.target) return null;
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
    return historyScopeLabel({ kind: place.kind, target: place.target }, t, title);
  }, [place.kind, place.target, entries, projects, projectNames, cachedAutomations, t]);

  const clearAllFilters = () => update({ q: undefined, kind: undefined, target: undefined, day: undefined });

  const viewFilter = groups && <ChangeViewFilter place={place} update={update} groups={groups} groupsOnly={!!task && inGroup && group !== undefined} settings={!beside || beside.whole} />;
  const dayFilter = <ChangeDayFilter day={place.day} days={dayGroups} onChange={(day) => update({ day })} />;
  // Where the two do not fit on one line they take one each, whole: the search asks for 13rem, and gives way only on a phone.
  const narrowing = <div className="flex max-w-full min-w-0 items-center gap-2">{viewFilter}{dayFilter}</div>;
  const finding = <div className="flex min-w-0 grow items-center gap-2 narrow:basis-full">
    <SearchInput paused name="change-history-search" data-change-search maxLength={200} value={place.q ?? ""} onSearch={(q) => update({ q: q || undefined })}
      label={t("filters.searchLabel")} placeholder={t("filters.searchPlaceholder")} className="w-52 min-w-0 flex-auto" />
    {readAllButton}
  </div>;
  const back = () => navigate(() => update({ seq: undefined }), { write: { closes: "chSeq" } });
  useDetailEscape(current && !place.settings && place.seq !== undefined, back);
  // One step back still leads to the list, however many were read on from it.
  const step = (seq: number) => navigate(() => update({ seq }), { write: "over" });
  /** The address of the opened change alone, without what stands around it here. */
  const copyLink = () => void writeClip(textClip(new URL(screenLink(Object.fromEntries(changeHistoryValues({ group: place.group, seq: place.seq }))), location.origin).href));

  return (
    <>
      {place.settings && groups && (!beside || current) && <ChangeGroupSettings groups={groups} first={place.group}
        focusExclusions={place.settings === "exclusions"} onClose={(made) => navigate(() => update({
          settings: undefined, ...(made !== undefined && { group: made, seq: undefined }),
        }), { write: { closes: "chSettings" } })} />}
      {/* Filters. The bar and the list share one centred column and scrollbar gutter, so their edges line up. A field's
          frame stands where a row's ground does: --hang outside the words' line. */}
      <PaneBar>
        <div className={cn("mx-auto flex flex-col gap-2", (place.seq ? DETAIL_WIDTH : LIST_WIDTH).band)}>
          {place.seq ? <DetailBar back={t("title")} onBack={back}>
            <div className={cn("flex flex-none items-center", HEAD_MARK_GAP)}>
              <ChangeSteps dayGroups={dayGroups} narrowed={narrowed} group={asked.group} seq={place.seq} onStep={step} />
              <Button type="button" variant="quiet" size="icon" data-change-copy-link aria-label={t("reader:files.copyLink")} title={t("reader:files.copyLink")} onClick={copyLink}>
                <Icon name="copy" className="size-4" />
              </Button>
              {wholeHistory}
            </div>
          </DetailBar> : <>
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
            <div className="flex items-start gap-2">
              {/* As high as the mark at its end, so a lower choice stands on the mark's centre line. */}
              <div className="flex min-h-(--control) min-w-0 flex-wrap items-center gap-2">
                {beside.choice}{viewFilter}{!task && dayFilter}
              </div>
              <span className="ms-auto flex flex-none items-center empty:hidden">{wholeHistory}</span>
            </div>
            {finding}
          </> : <div className="flex flex-wrap items-center gap-2">{narrow ? <>{finding}{narrowing}</> : <>{narrowing}{finding}</>}</div>}
          </>}
        </div>
      </PaneBar>

      {/* Scrollable timeline list */}
      <div
        ref={timelineRef}
        data-change-timeline-scroll
        {...(beside ? { "data-sheet-scroll": "" } : { "data-list-scroll": "" })}
        className={cn("min-h-0 flex-1 overflow-y-auto pb-8 scroll-gutter",
          place.seq && "[--detail-cover:var(--coordinator-dock)]",
          !beside && "narrow:scroll-pb-(--list-foot) narrow:pb-(--list-foot)")}
      >
        <ChangeHistoryList
          listQuery={listQuery}
          dayGroups={dayGroups}
          group={asked.group}
          openSeq={place.seq ?? null}
          onOpen={openChange}
          onOpenView={onOpenView}
          narrowed={narrowed}
          shownTarget={asked.target}
          inTask={taskTree}
          taskChoice={beside?.choice}
          oneDay={isOneDay(asked.day)}
          empty={isFiltered
            ? { title: t("empty.filteredTitle"), description: asked.q && t("empty.filteredBody"), action: { label: t("filters.clear"), run: clearAllFilters } }
            : group ? { title: taskTree ? t("empty.taskGroup", { name: groupName(t, group) }) : ofProject ? t("empty.projectGroup", { name: groupName(t, group) }) : t("group.empty"), description: !taskTree && !ofProject && group.paths.length > 0 ? t("group.emptyPaths") : undefined }
            : taskTree ? { title: t("empty.task") } : ofProject ? { title: t("empty.project") } : { title: t("empty.title"), description: t("empty.body") }}
        />
      </div>
    </>
  );
}
