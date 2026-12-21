import { countUse } from '@/features/telemetry/count';
import { memo, useMemo, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Message } from "@/components/ui/message";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { TaskIcon } from "@/components/ui/state-label";
import { TONE, useTaskLook } from "@/components/ui/tone";
import { useFinishWords } from "@/features/people/labels";
import { cn } from "@/lib/utils";
import { usePeopleFor, useReadIds, useIsTaskRead, useProjects, useTaskIndex, useWorkspaceInfo } from "@/data/queries";
import type { Task } from "@/data/types";
import { pathTo } from "@/domain/tasks";
import { useMarkShownRead } from "@/features/shell/actions";
import { BriefLine } from "@/features/reader/BriefLine";
import { currentReader, useCurrentReader, useViewStore } from "@/state/view-store";
import { openGathered, useGathered } from "./gathered";
import { resources } from "@/data/resources";
import { usePageSentinel } from "@/data/page-sentinel";
import { ApiError } from "@/data/client";
import { TaskId } from "@/components/ui/task-id";
import { useListNavigationSource } from "@/features/tree/list-navigation";
import { ReadFailure } from "@/components/ui/loadable";
import { TextMark } from "@/components/ui/text-mark";
import { ProjectTile } from "@/components/ui/project-tile";

const CONDITION_CHIP = "inline-flex min-w-0 max-w-60 items-center gap-1.5 rounded-full border border-line px-2.5 text-ink narrow:max-w-32 narrow:px-2";

/** All task based entrances render the same list and selection. */
export function SearchResults() {
  const { t } = useTranslation("chrome");
  const { tasks, lines, words, project, loading, error, total, hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, nextPageError, fetchNextPage, refetch, loadNext } = useGathered();
  const navigation = useMemo(() => ({ ids: [...new Set(tasks?.map(task => task.id) ?? [])], open: openGathered, total,
    loadNext: hasNextPage && !isFetching && !isFetchingNextPage ? loadNext : undefined }), [tasks, total, hasNextPage, isFetching, isFetchingNextPage, loadNext]);
  useListNavigationSource(navigation);
  const sentinel = useRef<HTMLDivElement>(null);
  usePageSentinel(sentinel, { hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, fetchNextPage });
  const needle = words.trim().toLocaleLowerCase();
  const selected = useCurrentReader(reader => reader.task);
  const readIds = useReadIds();
  const index = useTaskIndex();
  const scope = useProjects().find(({ id }) => id === project);
  const markShownRead = useMarkShownRead();
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const row = (event.target as HTMLElement).closest<HTMLElement>("[data-result]");
    if (!row || !event.currentTarget.contains(row)) return;
    // Each result owns one li: move to its neighbor without collecting the whole list.
    const item = row.parentElement;
    const neighbor = event.key === "ArrowDown" ? item?.nextElementSibling : item?.previousElementSibling;
    const next = neighbor?.querySelector<HTMLElement>("[data-result]");
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    next.focus();
    if (currentReader().address) openGathered(next.dataset.result!);
  };
  // The conditions, the count and what acts on them head the results and scroll away with them: only the bar (with the
  // search's own field) stays over the list, so a row reached by the keyboard is brought into view below the bar alone.
  return <div data-result-list>
    <div data-results-head className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line py-2 text-sm text-muted narrow:gap-x-1">
      {words && <QueryChip query={words} />}
      <span role={error || loading ? "status" : undefined} className="shrink-0 tabular-nums">{error ? null : loading ? t("search.loading") : t("search.count", { count: total })}</span>
      {scope && <span data-search-project className={cn(CONDITION_CHIP, "py-1")} title={scope.title}>
        <ProjectTile name={scope.title} color={scope.color} size={16} />
        <span dir="auto" className="min-w-0 truncate">{scope.alias?.trim() || scope.title}</span>
      </span>}
      <span className="ms-auto flex items-center gap-1">
        {tasks?.some((task) => !readIds.has(task.id)) && <Button variant="quiet" onClick={() => { countUse('markAllRead'); markShownRead(tasks); }}>{t("gathered.markAllRead")}</Button>}
        <Button variant="quiet" onClick={() => useViewStore.getState().clearSearch()}>{t("search.clear")}</Button>
      </span>
    </div>
    {tasks && <ul className="m-0 list-none p-0" onKeyDown={onKeyDown}>
      {tasks.map((task) => {
        const ancestors = pathTo(task.id, index);
        ancestors.pop();
        return <ResultRow key={task.id} task={task} current={task.id === selected} hit={lines[task.id]} needle={needle}
          place={ancestors.map((ancestor) => ancestor.title).join(" › ")} />;
      })}
    </ul>}
    {error && <ReadFailure size="region" what={t("search.failedFirst")} error={nextPageError} retry={() => void refetch()} />}
    {tasks?.length === 0 && !error && <Message tone="empty" icon="search" title={t("search.empty")} description={t("search.emptyHint")} />}
    {hasNextPage && <div ref={sentinel} className="px-2 py-3">
      <Button variant="quiet" disabled={isFetching} onClick={() => void (!isFetching && fetchNextPage())}>{t("search.more")}</Button>
    </div>}
    {isFetchNextPageError && <ReadFailure className="px-2 py-2" what={t("search.failedWhat")} error={nextPageError}
      retry={() => void (nextPageError instanceof ApiError && nextPageError.retry === "reread" ? refetch() : fetchNextPage())} />}
  </div>;
}

/** The words searched for, pressed to take them away. */
function QueryChip({ query }: { query: string }) {
  const { t } = useTranslation("chrome");
  const label = t("search.queryCondition", { query });
  return <button type="button" data-condition="q" title={t("search.removeCondition")} aria-label={t("search.removeNamedCondition", { name: label })}
    onClick={() => useViewStore.getState().setQuery("")}
    className={cn(CONDITION_CHIP, "min-h-control-xs cursor-pointer bg-lit text-sm hover:bg-hover focus-visible:-outline-offset-2 narrow:min-h-8")}>
    <span className="min-w-0 truncate">{label}</span>
    <Icon name="close" className="size-2.5 flex-none text-muted" />
  </button>;
}

/** `text` with each place the normalized search `needle` is in it marked. */
function Marked({ text, needle }: { text: string; needle: string }) {
  const lower = text.toLocaleLowerCase();
  if (!needle) return <>{text}</>;
  const parts: ReactNode[] = [];
  for (let from = 0; from < text.length;) {
    const at = lower.indexOf(needle, from);
    if (at < 0) { parts.push(text.slice(from)); break; }
    parts.push(text.slice(from, at), <mark key={at} className="rounded-xs bg-found text-ink">{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
  }
  return <>{parts}</>;
}

/**
 * One gathered task, read the way its card is: the state's words and the id, the title, the card's lead line (two lines at
 * most; the report is in the detail) and where it sits. Found by words only in its body, it also says the body's line
 * with them, marked, so why it is in the list is read without opening it. The words searched for are the chip above the list.
 */
const ResultRow = memo(function ResultRow({ task, current, hit, needle, place }: {
  task: Task; current: boolean; hit?: string; needle: string; place: string;
}) {
  const root = useWorkspaceInfo((info) => info.root);
  const people = usePeopleFor(task.id);
  const unread = !useIsTaskRead(task.id);
  const { word, tone, stated } = useTaskLook(task);
  // End words are made from its state and records, so they stand in its word's place only while it is said by its
  // state's word; a Task said as waiting, as an error over its state or as a question is said as everywhere else.
  const known = useFinishWords(task.id), finish = stated ? known : null;
  return <li className="border-b border-line"><button type="button" data-result={task.id} aria-current={current || undefined}
    className="relative flex w-full cursor-pointer items-start gap-2.5 rounded-(--inbox-r-md) px-2 py-2.5 text-start text-sm focus-visible:-outline-offset-2 not-aria-[current]:hover:bg-hover not-aria-[current]:active:bg-press aria-[current]:bg-(--inbox-tint)"
    onClick={() => openGathered(task.id)}>
    <TextMark className="self-baseline"><TaskIcon task={task} className="size-3.5" /></TextMark>
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 self-baseline">
      <span className="flex min-w-0 items-baseline gap-2 text-xs tabular-nums text-muted">
        <span className={cn("min-w-0 truncate text-sm", TONE[finish?.tone ?? tone])}>{finish?.short ?? word}</span>
        <TaskId id={task.id} className="flex-none" />
        {unread && <TextMark><i className="size-1.5 flex-none rounded-full bg-changed" /></TextMark>}
      </span>
      <strong className="block truncate text-md font-medium text-ink narrow:line-clamp-2 narrow:whitespace-normal">{task.title}</strong>
      <BriefLine task={task} people={people} className="line-clamp-2" />
      {hit && <small data-hit className="block truncate text-sm text-muted"><Marked text={hit} needle={needle} /></small>}
      {place && <small className="block truncate text-xs text-muted">{place}</small>}
    </span>
  </button></li>;
});
