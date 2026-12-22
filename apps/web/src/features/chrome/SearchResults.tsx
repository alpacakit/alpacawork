import { countUse } from '@/features/telemetry/count';
import { useMemo, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Message } from "@/components/ui/message";
import { Button } from "@/components/ui/button";
import { useHomeList, useReadIds, useProjects } from "@/data/queries";
import { homeTaskSection } from "@/domain/tasks";
import { type ListWidthTier } from "@/features/inbox/HomeTaskList";
import { TaskRow, type RowSearch } from "@/features/inbox/TaskRow";
import { useMarkShownRead } from "@/features/shell/actions";
import { currentReader } from "@/state/view-store";
import { openGathered, useGathered } from "./gathered";
import { usePageSentinel } from "@/data/page-sentinel";
import { ApiError } from "@/data/client";
import { useListNavigationSource } from "@/features/tree/list-navigation";
import { ReadFailure } from "@/components/ui/loadable";
import { ProjectTile } from "@/components/ui/project-tile";

/** All task based entrances render the same list and selection. */
export function SearchResults({ widthTier }: { widthTier: ListWidthTier }) {
  const { t } = useTranslation("chrome");
  const { tasks, lines, words, project, loading, error, total, hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, nextPageError, fetchNextPage, refetch, loadNext } = useGathered();
  const navigation = useMemo(() => ({ ids: [...new Set(tasks?.map(task => task.id) ?? [])], open: openGathered, total,
    loadNext: hasNextPage && !isFetching && !isFetchingNextPage ? loadNext : undefined }), [tasks, total, hasNextPage, isFetching, isFetchingNextPage, loadNext]);
  useListNavigationSource(navigation);
  const sentinel = useRef<HTMLDivElement>(null);
  usePageSentinel(sentinel, { hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, fetchNextPage });
  const needle = words.trim().toLocaleLowerCase();
  // One object for each line (and one for none), so a row is drawn again only when what it shows changes.
  const searchFor = useMemo(() => {
    const made = new Map<string | undefined, RowSearch>();
    return (hit: string | undefined) => {
      const search = made.get(hit) ?? { needle, hit };
      made.set(hit, search);
      return search;
    };
  }, [needle]);
  const readIds = useReadIds();
  const home = useHomeList();
  const listed = useMemo(() => new Map(home.rows.map(row => [row.taskId, row])), [home.rows]);
  const scope = useProjects().find(({ id }) => id === project);
  const markShownRead = useMarkShownRead();
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const row = (event.target as HTMLElement).closest<HTMLElement>("[data-result]");
    if (!row || !event.currentTarget.contains(row)) return;
    // Each result owns one li: move to its neighbor without collecting the whole list.
    const item = row.closest("li");
    const neighbor = event.key === "ArrowDown" ? item?.nextElementSibling : item?.previousElementSibling;
    const next = neighbor?.querySelector<HTMLElement>("[data-result]");
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    next.focus();
    neighbor?.scrollIntoView?.({ block: "nearest" });
    if (currentReader().address) openGathered(next.dataset.result!);
  };
  // No match is said once, by the empty message below, so the head counts only while searching or when something matched.
  const counted = error ? null : loading ? t("search.loading") : total > 0 ? t("search.count", { count: total }) : null;
  const unread = !!tasks?.some((task) => !readIds.has(task.id));
  const headed = !(error && !tasks) && (counted !== null || !!scope || unread);
  // The count and what acts on the results head them and scroll away with them: only the bar (with the search's own
  // field) stays over the list, so a row reached by the keyboard is brought into view below the bar alone.
  return <div data-result-list>
    {headed && <div data-results-head className="flex items-center gap-(--inbox-sp-2)">
      <span className="flex min-w-0 flex-1 items-center gap-(--inbox-sp-2)">
        {counted !== null && <span data-results-count role={loading ? "status" : undefined} className="shrink-0 tabular-nums">{counted}</span>}
        {scope && <span data-search-project className="flex min-w-0 items-center gap-(--inbox-sp-1)" title={scope.title}>
          <ProjectTile name={scope.title} color={scope.color} size={16} />
          <span dir="auto" className="min-w-0 truncate">{scope.alias?.trim() || scope.title}</span>
        </span>}
      </span>
      {unread && <button type="button" data-results-read onClick={() => { countUse('markAllRead'); markShownRead(tasks!); }}>{t("gathered.markAllRead")}</button>}
    </div>}
    {tasks && <ul data-inbox-rows="search" className="m-0 flex list-none flex-col p-0" onKeyDown={onKeyDown}>
      {tasks.map((task) => {
        const row = listed.get(task.id) ?? null;
        return <TaskRow key={task.id} task={task} row={row} dated={false} search={searchFor(lines[task.id])} compactSpeed={widthTier !== "wide"}
          section={homeTaskSection(row?.section ?? task.rowFacts.position ?? undefined, task.state)} />;
      })}
    </ul>}
    {error && <ReadFailure size="region" what={t("search.failedFirst")} error={nextPageError} retry={() => void refetch()} />}
    {tasks?.length === 0 && !error && <Message tone="empty" icon="search" title={t("search.empty")} description={t("search.emptyHint")} />}
    {hasNextPage && <div ref={sentinel} className="py-3">
      <Button variant="quiet" className="px-(--inbox-row-pad) [--inbox-button-pad:var(--inbox-row-pad)]" disabled={isFetching} onClick={() => void (!isFetching && fetchNextPage())}>{t("search.more")}</Button>
    </div>}
    {isFetchNextPageError && <ReadFailure className="px-(--inbox-row-pad) py-2" what={t("search.failedWhat")} error={nextPageError}
      retry={() => void (nextPageError instanceof ApiError && nextPageError.retry === "reread" ? refetch() : fetchNextPage())} />}
  </div>;
}
