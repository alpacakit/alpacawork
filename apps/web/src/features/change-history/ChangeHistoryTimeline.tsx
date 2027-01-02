import { useComposedRefs } from "radix-ui/internal";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BlockedButton } from "@/components/ui/blocked-button";
import { GearButton } from "@/components/ui/gear-button";
import { ShownOnlyBand } from "@/components/ui/shown-only-band";
import { HeadAction } from "@/components/ui/head-action";
import { PaneBar } from "@/components/ui/pane-bar";
import { SearchInput } from "@/components/ui/search-input";
import { useProjects } from "@/data/queries";
import { useSendDisabled } from "@/data/send-wait";
import { useCachedAutomationList } from "@/features/automations/home-data";
import { useStickyHeads } from "@/features/reader/sticky-heads";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { isAgentView } from "@/lib/agent-view";
import { navigate } from "@/lib/history";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import { ChangeGroupSettings } from "./ChangeGroupSettings";
import { ChangeDayFilter, ChangeViewFilter } from "./ChangeFilters";
import { ChangeHistoryList } from "./ChangeHistoryList";
import { useChangesRead, type TaskOfChanges } from "./changes-read";
import { useChangeGroups, useProjectNames, useReadAllChanges } from "./data";
import { groupName, historyEntryTitle } from "./format";
import { DeskTabsContext } from "@/features/inbox/desk-tabs";
import { openAsTab, openChanges } from "@/features/inbox/state";
import { changeHistoryPlace, historyScopeLabel, openedChangeAddress, type ChangeHistoryPlace } from "./place";
import { useOpenedChange } from "./tab-places";
import { LIST_WIDTH } from "./widths";

/**
 * The changes by day, newest first, with what narrows them; one that is pressed opens in a tab beside them. The Change History
 * face draws it whole; a tab beside another content (`beside`) has less width, and beside a task it can
 * show that task's alone.
 */
export function ChangeHistoryTimeline({ place, update, current, beside }: {
  /** Whether a key is meant for it. */
  current: boolean;
  place: ChangeHistoryPlace;
  update: (patch: Partial<ChangeHistoryPlace>) => void;
  beside?: {
    /** The task it follows. */
    task?: TaskOfChanges;
    /** The control that chooses whose changes are shown. */
    choice?: ReactNode;
    /** The change history itself, which the other tabs lead to. */
    whole?: boolean;
  };
}) {
  const { t } = useTranslation("changes");
  const task = beside?.task;
  const projects = useProjects();
  const projectNames = useProjectNames();
  const cachedAutomations = useCachedAutomationList().data?.automations;

  const groups = useChangeGroups();
  const group = groups?.find(({ id }) => id === place.group);
  // A group deleted since the place was left shows all changes again.
  const gone = !task && place.group !== undefined && groups !== undefined && !group;
  useEffect(() => { if (gone) update({ group: undefined }); }, [gone, update]);

  const narrow = useNarrow();
  const read = useChangesRead(place, task), { listQuery, dayGroups, isFiltered } = read;
  const { entries, asked } = listQuery, { taskTree } = asked;
  const inGroup = place.group !== undefined;
  const opened = useOpenedChange(useContext(DeskTabsContext));
  const openChange = (seq: number) => openAsTab(openedChangeAddress({ seq, changes: place, ...(task && { ofTask: true }) }));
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
    })}>{t("list.readAll")}</BlockedButton>;
  const wholeHistory = beside && !beside.whole && <GearButton data-change-open-screen label={t("openScreen")} onClick={() => openChanges(changeHistoryPlace({ group: place.group, kind: place.kind }))} />;
  const ofProject = !!asked.taskProject;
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

  return (
    <>
      {place.settings && groups && (!beside || current) && <ChangeGroupSettings groups={groups} first={place.group}
        focusExclusions={place.settings === "exclusions"} onClose={(made) => navigate(() => update({
          settings: undefined, ...(made !== undefined && { group: made }),
        }), { write: { closes: "chSettings" } })} />}
      {/* Filters. The bar and the list share one centred column and scrollbar gutter, so their edges line up. A field's
          frame stands where a row's ground does: --hang outside the words' line. */}
      <PaneBar>
        <div className={cn("mx-auto flex flex-col gap-2", LIST_WIDTH.band)}>
          {/* Active item scope banner when navigated from Check / Automation / Project Policy */}
          {place.target && scopedTargetLabel && (
            <ShownOnlyBand data-change-target-scope back={t("filters.showAllItems")} backProps={{ "data-change-clear-target": "" }}
              onBack={() => update({ target: undefined, kind: undefined })}>
              {t("filters.scopedTarget", { target: scopedTargetLabel })}
            </ShownOnlyBand>
          )}

          {beside ? <>
            <div className="flex items-start gap-2">
              {/* As high as the mark at its end, so a lower choice stands on the mark's centre line. */}
              <div className="flex min-h-(--control) min-w-0 flex-wrap items-center gap-2">
                {beside.choice}{viewFilter}{!task && dayFilter}
              </div>
              {wholeHistory && <span className="ms-auto flex flex-none items-center empty:hidden"><HeadAction>{wholeHistory}</HeadAction></span>}
            </div>
            {finding}
          </> : <div className="flex flex-wrap items-center gap-2">{narrow ? <>{finding}{narrowing}</> : <>{narrowing}{finding}</>}</div>}
        </div>
      </PaneBar>

      <div
        ref={timelineRef}
        data-change-timeline-scroll
        {...(beside ? { "data-sheet-scroll": "" } : { "data-list-scroll": "" })}
        className={cn("min-h-0 flex-1 overflow-y-auto pb-8 scroll-gutter",
          !beside && "narrow:scroll-pb-(--list-foot) narrow:pb-(--list-foot)")}
      >
        <ChangeHistoryList
          read={read}
          opened={opened}
          onOpen={openChange}
          empty={isFiltered
            ? { title: t("empty.filteredTitle"), description: asked.q && t("empty.filteredBody"), secondary: { label: t("filters.clear"), run: clearAllFilters } }
            : group ? { title: taskTree ? t("empty.taskGroup", { name: groupName(t, group) }) : ofProject ? t("empty.projectGroup", { name: groupName(t, group) }) : t("group.empty"), description: !taskTree && !ofProject && group.paths.length > 0 ? t("group.emptyPaths") : undefined }
            : taskTree ? { title: t("empty.task") } : ofProject ? { title: t("empty.project") } : { title: t("empty.title"), description: t("empty.body") }}
        />
      </div>
    </>
  );
}
