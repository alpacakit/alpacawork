import { useHomeAttention } from "@/features/automations/AttentionRows";
import { latestFirst } from "./waiting";
import { HOME_SECTIONS, homeRowAt } from "@alpacawork/contract";
import { isFinished } from "@alpacawork/contract/branch";
import { useTitleKeys } from "@/features/forms/title-keys";
import { turnKind } from "@/features/guide/guide-definition";
import { countPageOpened } from "@/features/telemetry/count";
import { useToday } from "@/state/clock";
import { shownInReader, useViewStore } from "@/state/view-store";
import { isEarlier, sectionDays, useSections, type ListLayout } from "./section-fold";
import { isDatedRead, subscribeReads } from '@/data/read-model';
import type { ReadAssessment } from '@/data/read-model';
import { rowTask } from '@/data/map';
import { useCallback, useSyncExternalStore, useEffect, useMemo, useRef, type CSSProperties, type RefObject } from "react";
import { useQueryClient, useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import type { TaskProjectedPageDTO, TaskPageRowDTO } from "@alpacawork/contract/control";
import { useClosedCounts, useHomeList, useIsTaskRead, readerTask, useReadState, useTaskIndex, useWorkspaceInfo } from "@/data/queries";
import { resources } from "@/data/resources";
import { usePageSentinel } from "@/data/page-sentinel";
import type { Task, WorkspaceInfo } from "@/data/types";
import { pageRow } from "@/data/read-model";
import { childProgress, childrenOf, pathTo, type TaskIndex } from "@/domain/tasks";
import { SECTION_MARK } from "./SectionHead";
import { PageReadFailure, type PageRead, type ReadView } from "./PageReadFailure";
import { RegionSkeleton } from "@/components/ui/skeleton";
import type { TFunction } from "i18next";
import type { HomeSection } from "@alpacawork/contract";

export type HomeRow = WorkspaceInfo["home"][number];
export type Listed = { task: Task; row: HomeRow | null; dated?: boolean };

const waitingAt = ({ task, row }: Listed) => homeRowAt(row?.section ?? "review", task.ball, task.movedAt);

type TaskSection = Exclude<HomeSection, "error">;
const displaySection = (section: HomeSection): TaskSection => section === "error" ? "review" : section;
export const LIST_SECTIONS = HOME_SECTIONS.filter((id): id is TaskSection => displaySection(id) === id);

export function useWaitingCount() {
  const { counts } = useHomeList();
  return counts.error + counts.review + useHomeAttention();
}

/** Only a change of fold target concerns the list. Rows subscribe to their own selection. */
function useSelectedSection(rows: readonly HomeRow[], index: TaskIndex, root: string, today: number) {
  const client = useQueryClient();
  return useSyncExternalStore(useCallback((notify: () => void) => {
    const view = useViewStore.subscribe(notify);
    const reads = subscribeReads(client, notify);
    return () => { view(); reads(); };
  }, [client]), () => {
    const id = shownInReader(useViewStore.getState());
    if (!id) return;
    const row = rows.find(row => row.taskId === id);
    const task = readerTask(client, root, id) ?? index.byId.get(id);
    if (!row) return task && isFinished(task.state) ? "done" : undefined;
    const section = displaySection(row.section);
    return section === "review" && task && isEarlier(waitingAt({ task, row }), today) ? "review/earlier" : section;
  });
}

export function useListedTasks(layout: ListLayout) {
  const home = useHomeList();
  useEffect(() => { if (home.rows.length) countPageOpened(); }, [home.rows.length]);
  const index = useTaskIndex();
  const closedCounts = useClosedCounts();
  const root = useWorkspaceInfo(info => info.root);
  const project = useViewStore(state => state.project);
  const today = new Date(useToday()).setHours(23, 59, 59, 999);
  const target = useSelectedSection(home.rows, index, root, today);
  const { openSections, toggleSection } = useSections(layout, target);
  const doneOpen = (layout.layout === "phone" || layout.mode === "other") && openSections.done;
  const finishedOptions = resources.finished(root, null, project);
  const finished = useInfiniteQuery({ ...finishedOptions, enabled: doneOpen });
  const finishedRead = useReadState(finishedOptions.queryKey);
  const finishedRows = usePageTasks(finished.data, finishedRead.assessment), finishedDated = isDatedRead(finishedRead.assessment);
  const finishedPageIds = useMemo(() => {
    const ids = new Set<string>();
    if (finished.data) for (const page of finished.data.pages) for (const row of page.rows) ids.add(row.id);
    return ids;
  }, [finished.data]);
  const bySection = useMemo(() => {
    // Each Task the home list lists has its own row, in its section, in the order the server lists them.
    const listed: Record<HomeSection, Listed[]> = { doing: [], error: [], review: [], awaited: [], held: [], todo: [], done: [] };
    for (const row of home.rows) {
      const task = index.byId.get(row.taskId);
      if (task) listed[row.section].push({ task, row });
    }
    // The home list's rows are of work not finished: Done lists what its loaded pages list, in their order.
    // A list kept as of an earlier time draws its own rows; a row the workspace holds is drawn as it holds it, and one it
    // does not hold yet (a page is current a render before the index holds its rows) as its page does, so none blinks.
    for (const id of finishedPageIds) {
      const held = finishedDated ? undefined : index.byId.get(id), own = finishedRows?.get(id);
      if (held) listed.done.push({ task: held, row: null });
      else if (own) listed.done.push({ task: own, row: null, dated: true });
    }
    // Keep the original row for its reason icon, even in the combined waiting section.
    const { error, ...sections } = listed;
    return { ...sections, review: latestFirst([error, sections.review], waitingAt) };
  }, [home.rows, index.byId, finishedPageIds, finishedRows, finishedDated]);
  const reviewDays = useMemo(() => sectionDays(bySection.review, waitingAt, today), [bySection.review, today]);
  return { bySection, reviewDays, finished, finishedRead, home, index, closedCounts, openSections, toggleSection };
}

export function PageTail({ page, read, root, style }: { page: PageRead; read: ReadView; root: RefObject<HTMLDivElement | null>; style?: CSSProperties }) {
  const sentinel = useRef<HTMLDivElement>(null);
  usePageSentinel(sentinel, page, root);
  return <div ref={sentinel} data-page-tail style={style} className="sticky left-0 min-h-2 text-xs text-muted">
    {(page.isPending && page.isFetching || page.isFetchingNextPage) && <RegionSkeleton shape="rows" />}
    <PageReadFailure page={page} read={read} />
  </div>;
}

/**
 * A page list's rows as its own Query holds them, while that list may be shown: what draws a list that is no longer the
 * latest (read-model: an active obsolete read, display without project), or a row the index does not hold yet. They keep
 * their acquired rows and never join the workspace's rows, counts, chronology or what is read (serverReadFacts projects
 * current lists alone).
 */
const datedTasks = new WeakMap<TaskPageRowDTO, Task>();
function usePageTasks(data: InfiniteData<TaskProjectedPageDTO> | undefined, assessment: ReadAssessment): ReadonlyMap<string, Task> | null {
  const { display } = assessment;
  return useMemo(() => {
    if (!data || !display) return null;
    const rows = new Map<string, Task>();
    for (const page of data.pages) for (const row of page.rows) {
      let task = datedTasks.get(row);
      if (!task) { task = rowTask(pageRow(row)); datedTasks.set(row, task); }
      rows.set(row.id, task);
    }
    return rows;
  }, [data, display]);
}

/** A section's colour, on the small square before its name (system.md: the name itself is in ink), so every name starts on one line. */
export const TASK_SECTION_MARK = { review: SECTION_MARK.review, awaited: SECTION_MARK.muted, held: SECTION_MARK.muted,
  doing: SECTION_MARK.working, todo: SECTION_MARK.todo, done: SECTION_MARK.done } satisfies Record<TaskSection, string>;

export function sectionName(t: TFunction<"tree">, section: TaskSection) {
  return { doing: t("home.running"), review: t("home.turn"), awaited: t("home.awaited"), held: t("home.held"), todo: t("home.todo"), done: t("home.finished") }[section];
}

/** The full section's rows that no other row in it already summarizes, whether their rows are visible or folded. */
export function sectionTops(rows: readonly Listed[], index: TaskIndex) {
  const ids = new Set(rows.map(({ task }) => task.id));
  return rows.filter(({ task }) => !pathTo(task.id, index).some(({ id }) => id !== task.id && ids.has(id))).map(listedTask);
}

/** A node's task as its row in the home list is drawn: with the section the row is listed in. */
const listedTask = ({ task, row }: Listed): Task => row ? { ...task, homeRow: row } : task;

function progressOf({ task, row }: Listed, index: TaskIndex) {
  // A home row's summary is the server's: its children finished of all. A row without a home summary uses the index's child
  // counts.
  const summary = row?.summary ?? null;
  const hasChildren = childrenOf(task.id, index).length > 0
    || ((index.childCounts?.[task.id]?.live ?? 0) + (index.childCounts?.[task.id]?.finished ?? 0) > 0);
  return summary ? summary.total > 0 ? summary : null : hasChildren ? childProgress(task.id, index) : null;
}

/** Opens a task from the task list, leaving any non-task face so the task screen takes center stage. */
export function openListedTask(id: string) {
  useViewStore.getState().openTask(id, { reader: true, leaveFace: true });
}

/** A selection change updates only the two affected rows. */
export function useListedRow(listed: Listed, index: TaskIndex) {
  const task = listedTask(listed);
  const selected = useViewStore(state => shownInReader(state) === task.id);
  const readHere = useIsTaskRead(task.id);
  const titleKeys = useTitleKeys(task);
  return {
    task, selected, progress: progressOf(listed, index), unread: !listed.dated && !readHere,
    rowProps: {
      "data-row": task.id,
      "data-held": task.state === "held" || undefined,
      "data-dated": listed.dated || undefined,
      "data-row-section": listed.row?.section,
      "data-row-turn": listed.row?.section === "review" ? turnKind(task) : undefined,
    },
    titleProps: {
      "data-read": task.id,
      "aria-current": selected || undefined,
      onKeyDown: titleKeys,
      onClick: () => openListedTask(task.id),
    },
  };
}
