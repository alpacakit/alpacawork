import { commandRoute } from '@alpacawork/contract/command-path';
import { readDemandReady, readExecution, readPageFailed, requestOlder } from './read-demand';
import { isPositionedHistory, type HistoryData } from './history-window';
import { getReadProof, listedRun, readQuery, readIndex, serverReadFacts, isWrittenRead, readerPresentation, taskReadState, type TaskRead, meetsRequiredVersion, subscribeReads, readOnce } from './read-model';
import { admitsReadDemand, fetchAcceptedResource, ensureReadAnchor, readerTaskRow, readState, recoverReads } from './resources';
import type { ReadAssessment } from './read-model';
import { sendDirectIntent } from "./direct-write";
import { bindIntentTransport, intentKey } from "./write-intent";
import { createContext, useCallback, useContext, useMemo, useRef, useSyncExternalStore, useState } from "react";
import { skipToken, useMutation, useQueries, useQuery, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { attachmentBytes, DEFAULT_LIMITS, modelRulesResultSchema, serverSettingsSchema, type ModelRuleEdit, type ServerSettings } from "@alpacawork/contract";
import { taskRowFields, type ProjectedIndexDTO, type LiveRunDTO, type LiveTurnStartDTO, type TaskProjectedFilesDTO } from "@alpacawork/contract/control";
import { childProgress, childrenOf, descendants, indexTasks, pathTo, withinProjectFilter, type TaskIndex } from "@/domain/tasks";
import { startOrderOf, waitersOf, type StartOrder } from "@/domain/start-order";
import { agentProfilesFor, api, readAgentLimits, resources } from "./resources";
export { api } from "./resources";
import { rowTask } from "./map";
import { sameItems, useFrameSelector, useWorkspaceSelector, type WorkspaceData } from "./workspace-store";
import { indexPeople, sameCrewApartFromWork, samePeopleApartFromWork, sameRunsApartFromWork } from "@/domain/people";
import { sameValue } from "@/domain/history-rows";
import type { PeopleIndex } from "@/domain/people";
import type { Task, TaskDetail, WorkspaceInfo } from "./types";
import type { TaskProjectedViewDTO } from "@alpacawork/contract/control";
import { canSendWrites, useConnection, basisForRead, workspaceWriteBasis, type WriteBasis } from "./connection";
import { gathering, useViewStore } from "@/state/view-store";
import { ApiError, retryUnlessMissing } from './client';
import { historyVersion } from './turns';
import { receiveServerFacts } from "../state/read-store";

/** An explicit recovery read after a refused write; the feed remains the normal update path. */
export async function rereadWorkspaceIndex(client: QueryClient): Promise<ProjectedIndexDTO> {
  const fetched = await fetchAcceptedResource(client, { ...resources.index(), staleTime: 0 });
  const server = serverReadFacts(client);
  if (server) receiveServerFacts(server);
  return fetched;
}
export const useTasks = () => useWorkspaceSelector((data) => data.tasks);
const sameLiveTurnStart = (a: LiveTurnStartDTO | null, b: LiveTurnStartDTO | null) =>
  a === b || (a !== null && b !== null && a.key === b.key && a.from === b.from);
/** limits.attachment_mib in bytes: the largest file the screen sends or opens. The server checks again. */
export const useAttachmentBytes = () => useFrameSelector((data) => data?.info.attachmentBytes ?? attachmentBytes(DEFAULT_LIMITS));
/**
 * What a reader takes from the workspace's facts. Select only what it reads: the facts change with every update
 * (their revision and Runs move each time an agent writes), and a reader of the whole is drawn again each time.
 */
export function useWorkspaceInfo<T>(selector: (info: WorkspaceInfo) => T): T {
  return useWorkspaceSelector((data) => selector(data.info));
}
/** Catalogue updates can change offers without changing the task index. */
export function useAgentProfiles(): WorkspaceInfo["profiles"] {
  const root = useWorkspaceInfo(info => info.root);
  const profiles = useWorkspaceInfo(info => info.profiles);
  const { data } = useQuery<WorkspaceInfo["profiles"] | null>({ queryKey: agentProfilesFor(root), queryFn: skipToken });
  return data ?? profiles;
}
export const useReadIds = () => useWorkspaceSelector((data) => data.readIds);
export const LiveReaderPeopleContext = createContext<PeopleIndex | null>(null);
export const ReaderStatusPeopleContext = createContext<PeopleIndex | null>(null);
export const useShelved = () => useWorkspaceSelector((data) => data.shelved);
/**
 * Whether the workspace takes writes, as its last index says: none before the first, nor while it is read-only. A
 * connection lost since does not change it (the device's own drafts are written meanwhile; see useWriteDisabled).
 */
export const useWorkspaceWritable = () => useFrameSelector((data) => data?.info.writable ?? false);
/** Whether what goes to serve waits: the workspace does not take writes, or serve is out of reach. */
export function useWriteDisabled(target?: string | QueryKey | WriteBasis | (() => WriteBasis)) {
  const client = useQueryClient();
  // One snapshot of both sources. A derived basis must be recomputed after a Query recovers; a caller's explicit
  // hash (for example the version an editor opened on) remains fixed.
  const subscribe = useCallback((changed: () => void) => {
    const connection = useConnection.subscribe(changed), queries = subscribeReads(client, changed);
    return () => { connection(); queries(); };
  }, [client]);
  return useSyncExternalStore(subscribe, () => {
    const value = typeof target === 'function' ? target() : target;
    return !canSendWrites(value && typeof value === 'object' && 'kind' in value ? value as WriteBasis : basisForRead(value as string | QueryKey | undefined));
  });
}
const indexes = new WeakMap<Task[], Map<TaskIndex["childCounts"], TaskIndex>>();
export function taskIndex(tasks: Task[], counts?: TaskIndex["childCounts"]): TaskIndex {
  let byCounts = indexes.get(tasks);
  if (!byCounts) { byCounts = new Map(); indexes.set(tasks, byCounts); }
  let index = byCounts.get(counts);
  if (!index) { index = indexTasks(tasks, counts); byCounts.set(counts, index); }
  return index;
}
const shown = new WeakMap<Task[], Map<string, Task[]>>();
/**
 * The tasks in view: every project's, or those of the project Task the list is narrowed to (`useViewStore`'s
 * `project`) and of the projects nested in it, as each row names its project (`withinProject`). Kept with the tasks:
 * a project never changes its place, and a new one comes with its own row.
 */
function tasksInView(tasks: Task[], project: string | null, projects: WorkspaceInfo["projects"]): Task[] {
  if (project === null) return tasks;
  let byProject = shown.get(tasks);
  if (!byProject) { byProject = new Map(); shown.set(tasks, byProject); }
  let found = byProject.get(project);
  if (!found) {
    const index = { byId: taskIndex(tasks).byId, projects };
    const includes = withinProjectFilter(project, index);
    found = tasks.filter((task) => includes(task.id));
    byProject.set(project, found);
  }
  return found;
}
type TaskName = { title: string; parentId: string | null };
type TaskNameEntry = readonly [id: string, title: string, parentId: string | null];
const NO_TASK_NAME_ENTRIES: readonly TaskNameEntry[] = [];
const sameTaskNameEntries = (a: readonly TaskNameEntry[], b: readonly TaskNameEntry[]) =>
  a.length === b.length && a.every((entry, i) => entry[0] === b[i]![0] && entry[1] === b[i]![1] && entry[2] === b[i]![2]);
/**
 * The title and parent of each of `ids` the list holds (`inView`: among the tasks in view only), as one map that stays
 * the same object while what it says of those Tasks does: a change to any other row draws nothing for its reader.
 */
export function useTaskNames(ids: readonly string[], inView: boolean): ReadonlyMap<string, TaskName> {
  const project = useViewStore((state) => (inView ? state.project : null));
  const key = ids.join(" ");
  const wanted = useMemo(() => (key ? key.split(" ") : []), [key]);
  const entries = useWorkspaceSelector((data) => {
    if (!wanted.length) return NO_TASK_NAME_ENTRIES;
    const byId = taskIndex(inView ? tasksInView(data.tasks, project, data.info.projects) : data.tasks).byId;
    const next: TaskNameEntry[] = [];
    for (const id of wanted) {
      const row = byId.get(id);
      if (row) next.push([id, row.title, row.parent]);
    }
    return next.length ? next : NO_TASK_NAME_ENTRIES;
  }, sameTaskNameEntries);
  return useMemo(() => {
    const map = new Map<string, TaskName>();
    for (const [id, title, parentId] of entries) map.set(id, { title, parentId });
    return map;
  }, [entries]);
}
/** The tasks in view, as the list, the detail's walk and its Remaining count them. */
export function useTaskIndex(): TaskIndex {
  const project = useViewStore((state) => state.project);
  return useWorkspaceSelector((data) => taskIndex(tasksInView(data.tasks, project, data.info.projects), data.info.counts.children));
}
const readerRows = new WeakMap<object, Task>();
/** Translate the read Owner's row without adding it to the workspace's current index. */
export function readerTask(client: QueryClient, root: string, id: string): Task | undefined {
  const row = readerTaskRow(client, root, id);
  if (!row) return;
  let task = readerRows.get(row);
  if (!task) { task = rowTask(row); readerRows.set(row, task); }
  return task;
}
/**
 * Whether the reader has task `id` to show, by the rule it draws it by (useReaderTask): the current index's row, or else
 * its own read. The phone workbench and next-question navigation use the same admission rule for tasks no longer in the index.
 */
export const readerHasTask = (client: QueryClient, data: { info: { root: string }; tasks: readonly Task[] }, id: string) =>
  data.tasks.some((task) => task.id === id) || readerTask(client, data.info.root, id) !== undefined;
/** One Task row by ID: unchanged rows keep their reference (map.ts), so updates to other tasks draw nothing. */
export function useTask(id: string | null | undefined): Task | undefined {
  return useWorkspaceSelector((data) => (id ? taskIndex(data.tasks).byId.get(id) : undefined));
}
/** Whether `id` is present in the workspace index (`inView`: narrowed to the project currently in view). */
export function useTaskExists(id: string | null | undefined, inView = false): boolean {
  const project = useViewStore((state) => (inView ? state.project : null));
  return useWorkspaceSelector((data) => {
    if (!id) return false;
    const tasks = inView ? tasksInView(data.tasks, project, data.info.projects) : data.tasks;
    return taskIndex(tasks).byId.has(id);
  });
}
/** Explicit Reader admission, independent of list membership; all other indexes remain current-only. */
export function useReaderTask(id: string | null) {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  const current = useTask(id);
  const snapshot = useSyncExternalStore(useCallback((changed: () => void) => subscribeReads(client, changed), [client]),
    () => id ? readerTask(client, root, id) : undefined);
  // The opened Query owns the displayed document; a list projection can still be awaiting publication.
  return snapshot ?? current;
}
/** The qualified row both a closed label and its open card draw; no acquisition or Query observer. */
export function useReferenceRow(id: string) {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  const current = useTask(id);
  const { row, view, failure } = useCacheSnapshot(() => ({
    row: readerTask(client, root, id) ?? current,
    // Many parts name the same task: they share one evaluation of its view.
    view: readOnce(client, `reference-view:${root}:${id}`, () => taskReadState(client, root, id).view),
    failure: readQuery(client, ['task', root, id])?.state.error ?? null,
  }), (a, b) => a.row === b.row && a.view === b.view && a.failure === b.failure, [root, id, current]);
  // Page rows keep only a state mark and one report. The qualified document retains the owner's latest report too;
  // a write receipt carries no History, so the row keeps its own until the read it asked for lands.
  const task = useMemo(() => row && view && !isWrittenRead(view) && view.task.version === row.version
    ? { ...row, stateLog: taskRowFields(view.task).stateLog } : row, [row, view]);
  // The API retains deletion records. A prose reference treats that tombstone as an unavailable destination.
  const error = useMemo(() => view?.task.lifecycle === 'deleted'
    ? new ApiError('Task does not exist', 'not_found', 'fix') : failure, [view?.task.lifecycle, failure]);
  return { task: error ? undefined : task, error, pending: !task && !error };
}
/** An open reference acquires the same qualified view, without adding closed rows to the live list. */
export function useReferenceTask(id: string, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const query = useQuery({ ...resources.taskView(root, id), enabled });
  const read = useReferenceRow(id);
  const { error } = read;
  const retry = retryUnlessMissing(error, () => void query.refetch());
  return { ...read, retry };
}
/** Every project's tasks: reserved for readers that genuinely traverse the workspace-wide index. */
export function useEveryTaskIndex(): TaskIndex {
  return useWorkspaceSelector((data) => taskIndex(data.tasks, data.info.counts.children));
}
const EMPTY_TASK_INDEX: TaskIndex = indexTasks([]);
type ChildCount = ProjectedIndexDTO["counts"]["children"][string];
type ScopedTaskRows = { rows: readonly Task[]; counts: readonly (ChildCount | undefined)[] };
const EMPTY_SCOPED_ROWS: ScopedTaskRows = { rows: [], counts: [] };
const sameScopedTaskRows = (a: ScopedTaskRows, b: ScopedTaskRows) =>
  sameItems(a.rows, b.rows) && sameItems(a.counts, b.counts);

/** Subscribes to a narrow set of Task rows and their child counts (by reference), then builds their index in useMemo. */
function useScopedTaskIndex(select: (data: WorkspaceData) => ScopedTaskRows): TaskIndex {
  const slice = useWorkspaceSelector(select, sameScopedTaskRows);
  return useMemo(() => {
    if (!slice.rows.length) return EMPTY_TASK_INDEX;
    const childCounts: ProjectedIndexDTO["counts"]["children"] = {};
    for (let i = 0; i < slice.counts.length; i++) {
      const count = slice.counts[i];
      if (count) childCounts[slice.rows[i]!.id] = count;
    }
    return indexTasks([...slice.rows], childCounts);
  }, [slice]);
}

function readerTaskScope(task: Task | undefined, data: WorkspaceData): ScopedTaskRows {
  if (!task) return EMPTY_SCOPED_ROWS;
  const base = taskIndex(data.tasks, data.info.counts.children);
  const live = base.byId.get(task.id);
  const root = live
    ? pathTo(task.id, base)[0]
    : task.parent && base.byId.has(task.parent) ? pathTo(task.parent, base)[0] : undefined;
  const family: Task[] = [];
  const seen = new Set<string>();
  const add = (list: Task[], row: Task) => {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    list.push(row);
  };
  if (root) {
    add(family, root);
    for (const member of descendants(root.id, base)) add(family, member);
  }
  if (!live) {
    add(family, task);
    for (const member of descendants(task.id, base)) add(family, member);
  }
  const rows = [...family];
  const order = live ? live.startOrder : task.startOrder;
  for (const each of order?.after ?? []) {
    const prereq = base.byId.get(each.task);
    if (prereq) add(rows, prereq);
  }
  for (const waiter of waitersOf(task.id, base)) add(rows, waiter);
  return { rows, counts: family.map((member) => data.info.counts.children[member.id]) };
}

/**
 * Every task as the reader relates `task` to the others (its family tree, its start order, its waiters): with `task`
 * included while the live index lets it go a moment. Stays the same object while `task`'s own family, prerequisites,
 * waiters and their child counts stay unchanged.
 */
export function useReaderIndex(task: Task | undefined): TaskIndex {
  return useScopedTaskIndex((data) => readerTaskScope(task, data));
}

/** A tree row needs a new index only when its own subtree or its members' child counts change. */
export function useTaskIndexFor(id: string): TaskIndex {
  return useScopedTaskIndex((data) => {
    const { members } = subtree(id, data.tasks, data.info.counts.children);
    return members.length
      ? { rows: members, counts: members.map((member) => data.info.counts.children[member.id]) }
      : EMPTY_SCOPED_ROWS;
  });
}

const NO_TASKS: readonly Task[] = [];
type StartOrderSlice = { order: Task["startOrder"]; prereqs: readonly (Task | undefined)[] };
const NO_START_ORDER_SLICE: StartOrderSlice = { order: null, prereqs: [] };
const sameStartOrderSlice = (a: StartOrderSlice, b: StartOrderSlice) =>
  a.order === b.order && sameItems(a.prereqs, b.prereqs);
/** A task's start-order prerequisites: redraws only when the task's own start order or any prerequisite row changes. */
export function useStartOrder(task: Pick<Task, "id" | "startOrder">): StartOrder | null {
  const slice = useWorkspaceSelector((data) => {
    const index = taskIndex(data.tasks);
    const own = index.byId.get(task.id);
    const order = own ? own.startOrder : task.startOrder;
    if (!order || !order.after.length) return NO_START_ORDER_SLICE;
    return { order, prereqs: order.after.map((each) => index.byId.get(each.task)) };
  }, sameStartOrderSlice);
  return useMemo(() => {
    if (!slice.order || !slice.order.after.length) return null;
    const rows = slice.prereqs.filter((row): row is Task => row !== undefined);
    return startOrderOf({ id: task.id, startOrder: slice.order }, indexTasks(rows));
  }, [task.id, slice]);
}
/** Tasks waiting for `id` to finish: redraws only when those waiter rows change. */
export function useWaiters(id: string): readonly Task[] {
  return useWorkspaceSelector((data) => {
    const waiters = waitersOf(id, taskIndex(data.tasks));
    return waiters.length ? waiters : NO_TASKS;
  }, sameItems);
}
const sameProgress = (a: { done: number; total: number } | null, b: { done: number; total: number } | null) =>
  a === b || (a !== null && b !== null && a.done === b.done && a.total === b.total);
/** Child progress for a list row that carries no server home summary: redraws only when `id`'s own child progress changes. */
export function useTaskChildProgress(id: string, enabled: boolean): { done: number; total: number } | null {
  const project = useViewStore((state) => (enabled ? state.project : null));
  return useWorkspaceSelector((data) => {
    if (!enabled) return null;
    const index = taskIndex(tasksInView(data.tasks, project, data.info.projects), data.info.counts.children);
    const count = index.childCounts?.[id];
    const hasChildren = childrenOf(id, index).length > 0 || ((count?.live ?? 0) + (count?.finished ?? 0) > 0);
    return hasChildren ? childProgress(id, index) : null;
  }, sameProgress);
}
const serverTasks = new WeakMap<ProjectedIndexDTO, Task[]>();
/** A row the index still holds as it was stays the same Task, and a list of the same Tasks the same list. */
const rowTasks = new WeakMap<ProjectedIndexDTO["tasks"][number], Task>();
let lastServerTasks: Task[] | undefined;
export function serverTasksFor(client: QueryClient): Task[] | undefined {
  const facts = serverReadFacts(client);
  if (!facts) return;
  let tasks = serverTasks.get(facts);
  if (!tasks) {
    const next = facts.tasks.map(row => { let task = rowTasks.get(row); if (!task) rowTasks.set(row, task = rowTask(row)); return task; });
    tasks = lastServerTasks && sameItems(lastServerTasks, next) ? lastServerTasks : next;
    serverTasks.set(facts, lastServerTasks = tasks);
  }
  return tasks;
}
export function useServerTasks() {
  const client = useQueryClient();
  return useSyncExternalStore(useCallback((changed: () => void) => subscribeReads(client, changed), [client]), () => serverTasksFor(client));
}
/** One row from the server's own projection: redraws only when that row changes (rowTasks WeakMap keeps unchanged rows). */
export function useServerTask(id: string | null | undefined): Task | undefined {
  const client = useQueryClient();
  return useSyncExternalStore(
    useCallback((changed: () => void) => subscribeReads(client, changed), [client]),
    () => (id ? serverTasksFor(client)?.find((each) => each.id === id) : undefined),
  );
}
/**
 * The active project Tasks as the index lists them, each with its parent, its depth and its tree's numbers (the
 * person's turns, the Tasks running; a parent's include its nested projects'). None until the first index arrives
 * (the header is drawn before it).
 */
export const useProjects = () => useFrameSelector((data) => data?.info.projects ?? NO_PROJECTS);
/** The project what is shown is of: the one chosen, or the only one there is; null shows several. */
export function useProjectInView(): string | null {
  const projects = useProjects(), chosen = useViewStore((state) => state.project);
  return chosen ?? (projects.length === 1 ? projects[0]!.id : null);
}
const NO_PROJECTS: WorkspaceInfo["projects"] = [];
const NO_MENU_COUNTS: WorkspaceInfo["counts"]["all"] = { turn: 0, running: 0 };
/**
 * Every project's menu numbers (All), as the index counts them: the screen adds no project's up. None until the first
 * index arrives.
 */
export const useAllProjectCounts = () => useFrameSelector((data) => data?.info.counts.all ?? NO_MENU_COUNTS);
const NO_CLOSED = { finished: 0, shelved: 0 };
/**
 * The top level's closed Tasks in view, as the index counts them for its scope: every project's (`root`), or the one
 * project Task's subtree, nested projects included. The screen adds none up.
 */
export function useClosedCounts() {
  const project = useViewStore((state) => state.project);
  return useWorkspaceInfo((info) => info.counts.closed[project ?? "root"] ?? NO_CLOSED);
}
/** What the list's place shows: nothing known yet, search results, a project still looked up, no project yet, how work starts, or the list. */
export type ListPlace = "loading" | "search" | "lookup" | "no-projects" | "welcome" | "list";
/**
 * The one rule for what the list's place shows, read by the page (Workbench) and the list (HomeTaskList). Until the first
 * index arrives nothing is known: no index is not "no project" and not empty. How work starts shows while the project
 * in view (or every project) holds no Task at all, as the index counts them, and nothing else takes the place. The
 * getting-started guide shown again takes no place of the list's: the work in it stays in view.
 */
export function listPlace(searching: boolean, project: string | null, info: WorkspaceInfo | null): ListPlace {
  if (searching) return "search";
  if (!info) return "loading";
  if (project && !info.projects.some((item) => item.id === project)) return "lookup";
  if (!info.projects.length) return "no-projects";
  return info.counts.tasks[project ?? "root"] === 0 ? "welcome" : "list";
}
export function useListPlace(): ListPlace {
  const searching = useViewStore(gathering);
  const project = useViewStore((state) => state.project);
  return useFrameSelector((data) => listPlace(searching, project, data?.info ?? null));
}
export type HomeList = { rows: WorkspaceInfo["home"]; counts: WorkspaceInfo["counts"]["home"][string] };
const NO_HOME_COUNTS: HomeList["counts"] = { doing: 0, error: 0, review: 0, awaited: 0, held: 0, todo: 0 };
const homeLists = new WeakMap<WorkspaceInfo, Map<string | null, HomeList>>();
/**
 * The home list as the server projects it (index-feed's homeRows), in view: its rows, in the order the index has them,
 * of every project or of the project Task in view and the projects nested in it (`withinProject`), and each section's
 * count for that scope. The screen derives no row, section or count, except for a task being handed over
 * (domain/handed-over). Kept with the info: a listed row comes with its Task's row, and a Task never leaves its project.
 */
const lastHomeLists = new Map<string | null, HomeList>();
export function useHomeList(): HomeList {
  const project = useViewStore((state) => state.project);
  return useWorkspaceSelector((data) => {
    let byProject = homeLists.get(data.info);
    if (!byProject) { byProject = new Map(); homeLists.set(data.info, byProject); }
    let list = byProject.get(project);
    if (!list) {
      const includes = project === null ? undefined
        : withinProjectFilter(project, { byId: taskIndex(data.tasks).byId, projects: data.info.projects });
      list = { rows: includes ? data.info.home.filter((row) => includes(row.taskId)) : data.info.home,
        counts: data.info.counts.home[project ?? "root"] ?? NO_HOME_COUNTS };
      // New facts come with every update (a Run's work moves them): a list that says the same stays the object it was.
      const before = lastHomeLists.get(project);
      if (before && sameValue(before, list)) list = before;
      lastHomeLists.set(project, list);
      byProject.set(project, list);
    }
    return list;
  });
}

function subtree(id: string, tasks: Task[], counts?: TaskIndex["childCounts"]) {
  const index = taskIndex(tasks, counts);
  const own = index.byId.get(id);
  return { index, members: own ? [own, ...descendants(id, index)] : [] };
}

/** Placement changes elsewhere do not redraw a card or its descendant marks. */
export function usePeopleFor(id: string, includeDescendants = false): PeopleIndex {
  const readerPeople = useContext(LiveReaderPeopleContext);
  return useScopedPeople(id, includeDescendants, readerPeople, Object.is, Object.is);
}

/** Estimates and elapsed time depend on changes to Tasks, placements and Run lifetimes, not activity ticks. */
export function usePeopleStatusFor(id: string) {
  const readerPeople = useContext(ReaderStatusPeopleContext);
  return useScopedPeople(id, true, readerPeople, sameCrewApartFromWork, sameRunsApartFromWork);
}

function useScopedPeople(id: string, includeDescendants: boolean,
  readerPeople: PeopleIndex | null,
  sameCrew: typeof sameCrewApartFromWork, sameRuns: typeof sameRunsApartFromWork) {
  const select = useMemo(() => {
    let prior: { ids: string[]; people: PeopleIndex } | undefined;
    let tasks: Task[] | undefined;
    let ids: string[] = [];
    return (data: { tasks: Task[]; people: PeopleIndex }) => {
      if (tasks !== data.tasks) {
        tasks = data.tasks;
        ids = includeDescendants ? subtree(id, tasks).members.map(task => task.id)
          : taskIndex(tasks).byId.has(id) ? [id] : [];
      }
      const people = readerPeople ?? data.people;
      if (prior && (prior.ids === ids || sameItems(prior.ids, ids))) {
        const before = prior.people;
        if (before === people || ids.every(taskId => before.tasks.get(taskId) === people.tasks.get(taskId)
          && sameCrew(before.crews.get(taskId), people.crews.get(taskId))
          && sameRuns(before.runsByTask.get(taskId), people.runsByTask.get(taskId))
          && (!includeDescendants || before.children.get(taskId) === people.children.get(taskId)))) return before;
      }
      prior = { ids, people };
      return people;
    };
  }, [id, includeDescendants, readerPeople, sameCrew, sameRuns]);
  return useWorkspaceSelector(select);
}

/** The view whose placements and runs the reader adds to the server's; a written document adds none of its own. */
function readerPeopleView(client: QueryClient, root: string, id: string | null) {
  const presentation = id ? readerPresentation(client, root, id) : undefined;
  return presentation?.kind === 'view' ? presentation.view : presentation?.kind === 'written' ? presentation.earlier : undefined;
}
const noRows: never[] = [];
function combinePeopleRows<View extends { id: string }, Listed extends { id: string }>(
  toListed: (row: View) => Listed,
  keepView?: (row: View, serverIds: ReadonlySet<string>) => boolean,
) {
  const byServer = new WeakMap<Listed[], WeakMap<View[], Listed[]>>();
  return (view: View[] = noRows, server: Listed[] = noRows) => {
    let byView = byServer.get(server);
    if (!byView) { byView = new WeakMap(); byServer.set(server, byView); }
    let rows = byView.get(view);
    if (!rows) {
      // A view supplies the initial order. The server supplies the value of every row it also holds.
      const serverIds = keepView ? new Set(server.map(row => row.id)) : null;
      const byId = new Map<string, Listed>();
      for (const row of view) if (!serverIds || keepView!(row, serverIds)) byId.set(row.id, toListed(row));
      for (const row of server) byId.set(row.id, row);
      rows = [...byId.values()];
      byView.set(view, rows);
    }
    return rows;
  };
}
const readerPlacements = combinePeopleRows((placement: ProjectedIndexDTO['placements'][number]) => placement);
const readerRuns = combinePeopleRows(listedRun);
// For a Task listed in the live index, the index carries every running Run as of server.sourcePv:
// an older view must not resurrect a running Run that the live index already evicted (e.g. finished while a follow-up is queued).
const readerRunsDropStaleRunning = combinePeopleRows(listedRun, (row, serverIds) => row.state !== 'running' || serverIds.has(row.id));

/** Every reader of the same facts shares one index: each update otherwise builds it once per hook on the screen. */
const peopleOf = new WeakMap<ProjectedIndexDTO, Map<TaskProjectedViewDTO | undefined, PeopleIndex>>();
/** The same synchronous people projection for render and report admission. */
export function readerPeopleFor(client: QueryClient, root: string, id: string | null, previous?: PeopleIndex): PeopleIndex {
  return projectReaderPeople(serverReadFacts(client), readerPeopleView(client, root, id), previous);
}
function projectReaderPeople(server: ProjectedIndexDTO | undefined, view: TaskProjectedViewDTO | undefined, previous?: PeopleIndex) {
  const held = server && peopleOf.get(server), known = held?.get(view);
  if (known) return known;
  const dropStaleRunning = !!server && !!view && view.sourcePv <= server.sourcePv
    && server.tasks.some(row => row.id === view.row.id);
  const people = indexPeople({ tasks: server?.tasks ?? noRows,
    placements: readerPlacements(view?.placements, server?.placements),
    runs: (dropStaleRunning ? readerRunsDropStaleRunning : readerRuns)(view?.runs, server?.runs) }, previous);
  if (server) { if (held) held.set(view, people); else peopleOf.set(server, new Map([[view, people]])); }
  return people;
}
/**
 * The people as the reader of `id` reads them, held while only their agents' work moves (samePeopleApartFromWork): a
 * Run's activity changes many times a second while it works, and what draws it reads the live index itself
 * (useLiveReaderPeople, usePeopleFor).
 */
export function useReaderPeople(id: string | null): PeopleIndex {
  return useReaderPeopleOf(id, true);
}
/** The people as the reader of `id` reads them, with every move of their agents' work: for what draws that work. */
export function useLiveReaderPeople(id: string | null): PeopleIndex {
  return useReaderPeopleOf(id, false);
}
function useReaderPeopleOf(id: string | null, steady: boolean): PeopleIndex {
  const client = useQueryClient(), root = useWorkspaceInfo(info => info.root);
  const held = useRef<{ server: ProjectedIndexDTO | undefined; view: TaskProjectedViewDTO | undefined; people: PeopleIndex } | null>(null);
  const snapshot = () => {
    const server = serverReadFacts(client), view = readerPeopleView(client, root, id);
    if (held.current && held.current.server === server && held.current.view === view) return held.current.people;
    const next = projectReaderPeople(server, view, held.current?.people);
    const people = steady && held.current && samePeopleApartFromWork(held.current.people, next) ? held.current.people : next;
    held.current = { server, view, people }; return people;
  };
  return useSyncExternalStore(useCallback((changed: () => void) => subscribeReads(client, changed), [client]), snapshot);
}

/**
 * The server-derived active turn key and start time for one Task: with the reader's people it says whether the Task's
 * work goes on. Read from the server's facts as those people are, so no render has one of the two ahead of the other.
 */
export function useLiveTurnStart(id: string): LiveTurnStartDTO | null {
  const client = useQueryClient(), held = useRef<LiveTurnStartDTO | null>(null);
  return useSyncExternalStore(useCallback((changed: () => void) => subscribeReads(client, changed), [client]), () => {
    const next = serverReadFacts(client)?.liveTurnStarts[id] ?? null;
    if (!sameLiveTurnStart(held.current, next)) held.current = next;
    return held.current;
  });
}

/** A row redraws its unread marker only when that row's read state changes. */
export const useIsTaskRead = (id: string) => useWorkspaceSelector(data => data.readIds.has(id));

/** Shape adapter only: the normal History Query owns data, status, errors and execution. */
export function useTaskHistory(root: string, id: string) {
  const client = useQueryClient(), result = useQuery({ ...resources.history(root, id), enabled: !!id });
  const query = readQuery(client, resources.history(root, id).queryKey);
  const fetchNextPage = useCallback(async () => {
    if (query) await requestOlder(query);
    return client.getQueryState(resources.history(root, id).queryKey);
  }, [client, query, root, id]);
  return { ...result, hasNextPage: !!result.data?.pages.at(-1)?.nextBefore,
    isFetchingNextPage: result.isFetching && !!query && readExecution(query)?.plan.kind === 'older',
    isFetchNextPageError: result.isError && !!query && readPageFailed(query),
    fetchNextPage };
}

/** An opened task: its row, and what `GET /api/task/view` adds once it has arrived. */
export function useTaskDetail(task: Task | undefined, reports = false) {
  const root = useWorkspaceInfo((info) => info.root);
  const client = useQueryClient();
  const offline = useConnection((state) => state.offline);
  const id = task?.id ?? "";
  // Subscribe only to query errors here; the unified snapshot below owns qualified view/files state without split commits.
  const query = useQuery({ ...resources.taskView(root, id), enabled: !!task, notifyOnChangeProps: ['error', 'isError'] });
  const filesQuery = useQuery({ ...resources.taskFiles(root, id), enabled: !!task, notifyOnChangeProps: ['error', 'isError'] });
  // The parent that qualifies this group also owns both acquisitions. If the History proof expires,
  // ReportFeed can unmount; its child observer must not be the only thing keeping recovery active.
  const history = useQuery({ ...resources.history(root, id), enabled: !!task && reports, notifyOnChangeProps: ['error'] });
  // The existing group assessment owns display; raw Query data cannot bypass its identity/refusal gates.
  const snapshot = useCacheSnapshot(() => {
    const reads = taskReadState(client, root, id, reports);
    const view = reads.view;
    // Do not publish files before the view arrives; detail needs both, so early files arrival must not split Reader commits.
    const files = task && view ? heldTaskFiles(client, root, id) : undefined;
    const held = !!(task && view && view.task.id === task.id && files);
    const fetching = (offline || held && !reads.assessment.display)
      && [["task", root, id], ["task-history", root, id]].slice(0, reports ? 2 : 1)
        .some(key => readQuery(client, key)?.state.fetchStatus === "fetching");
    return { assessment: reads.assessment, view, files, viewSettled: reads.viewSettled, fetching };
  }, (a, b) => a.assessment.state === b.assessment.state && a.assessment.display === b.assessment.display
    && a.assessment.project === b.assessment.project && a.fetching === b.fetching
    && a.view === b.view && a.files === b.files && a.viewSettled === b.viewSettled, [root, id, reports, offline, !!task]);
  const { assessment, view, files, viewSettled, fetching } = snapshot;
  const detail = useMemo(() => task && view && view.task.id === task.id ? taskDetail(task, view, files) : undefined, [task, view, files]);
  const presentation = readerPresentation(client, root, id);
  const retry = () => recoverReads(client, [resources.taskView(root, id).queryKey, resources.taskFiles(root, id).queryKey,
    ...(reports ? [resources.history(root, id).queryKey] : [])]);
  // Loadable consumes the qualified group, not the Task GET's unrelated success status.
  const error = query.error ?? filesQuery.error ?? (reports ? history.error : null);
  // Whether the view is held and shown (detail) and whether its last read failed (failure) are separate: a held view
  // stays on screen while a failed read of it, or of its folder's files, is said and both can be read again (retry).
  const failure = query.isError ? query.error : filesQuery.isError ? filesQuery.error : null;
  return { detail, failure, query: { isPending: !detail && !error, isError: !detail && !!error,
    isFetching: fetching, error, refetch: async (options?: Parameters<typeof query.refetch>[0]) => {
      await ensureReadAnchor(client); return query.refetch(options);
    } }, assessment, fetching, viewSettled, presentation, retry };
}

/** Reader chrome observes the available window, its checklist revision and any refusal independently of fetch activity. */
export function useTaskHistoryDisplay(root: string, id: string) {
  const client = useQueryClient();
  return useCacheSnapshot(() => {
    if (!id) return { display: false, positioned: false, checklist: undefined, error: null as unknown };
    const state = readState<HistoryData>(client, resources.history(root, id).queryKey);
    return {
      display: state.data !== undefined,
      positioned: state.data !== undefined && isPositionedHistory(state.data),
      checklist: state.data?.pages[0]?.checklist,
      error: state.error,
    };
  }, (a, b) => a.display === b.display && a.positioned === b.positioned && a.checklist === b.checklist && a.error === b.error, [root, id]);
}

/**
 * Whether what an opened Task shows is being read again: its view is held, and History too when the reports are shown
 * (before that, a placeholder or a retry says the wait), and one of those reads is under way (not an older History page).
 */
export function useTaskRefreshing(root: string, id: string, reports: boolean): boolean {
  const client = useQueryClient();
  return useCacheSnapshot(() => {
    if (!id) return false;
    const { view, history } = taskReadState(client, root, id, reports);
    if (!view || reports && history === undefined) return false;
    return [["task", root, id], ["task-history", root, id]].slice(0, reports ? 2 : 1)
      .some(key => {
        const query = readQuery(client, key);
        return query?.state.fetchStatus === "fetching" && readExecution(query)?.plan.kind !== 'older';
      });
  }, Object.is, [root, id, reports]);
}

/** A Task's own view without its folder's files, for what reads only its title, settings and values (a project's settings). */
export function useTaskView(task: Task | undefined) {
  const root = useWorkspaceInfo((info) => info.root);
  const client = useQueryClient();
  const query = useQuery({ ...resources.taskView(root, task?.id ?? ""), enabled: !!task });
  const { view } = useTaskReadState(root, task?.id ?? '', false);
  const detail = useMemo(() => task && view && view.task.id === task.id ? taskViewDetail(task, view) : undefined, [task, view]);
  return { detail, query: { isError: !detail && query.isError, error: query.error, isFetching: query.isFetching,
    refetch: async () => { await ensureReadAnchor(client); return query.refetch(); } } };
}

const sameAssessment = (a: ReadAssessment, b: ReadAssessment) => a.state === b.state && a.display === b.display
  && a.project === b.project && a.persist === b.persist && a.acquiredAt === b.acquiredAt && a.needsRead === b.needsRead;
/** The cache's answer, kept while it says the same, so a reader is redrawn only when the assessment changes. */
function useCacheSnapshot<T>(read: () => T, same: (a: T, b: T) => boolean, deps: unknown[]): T {
  const client = useQueryClient();
  const held = useRef<{ deps: unknown[]; value: T } | null>(null);
  const snapshot = () => {
    const next = read();
    if (held.current && sameItems(held.current.deps, deps) && same(held.current.value, next)) return held.current.value;
    held.current = { deps, value: next };
    return next;
  };
  return useSyncExternalStore(useCallback((changed: () => void) => subscribeReads(client, changed), [client]), snapshot);
}
type ReadView = { assessment: ReadAssessment; error: unknown; fetching: boolean; retry: () => void };
/**
 * A read's assessment (read-model's, through resources.readState) as the screen draws it: whether its held data may be
 * shown, of when it is, and whether a read of it is under way. It decides nothing itself.
 */
export function useReadState(key: QueryKey): ReadView {
  const client = useQueryClient();
  const hash = JSON.stringify(key);
  return useCacheSnapshot(() => {
    const state = readState(client, key);
    const fetching = readQuery(client, key)?.state.fetchStatus === "fetching";
    return { assessment: state.assessment, error: state.error, fetching, retry: () => void readState(client, key).retry?.().catch(() => {}) };
  }, (a, b) => sameAssessment(a.assessment, b.assessment) && a.error === b.error && a.fetching === b.fetching, [hash]);
}
/**
 * Whether the History the Task's record now asks for is still on its way: what is held is behind, and a read that
 * replaces it is under way, or asked for and about to start (reads of a History that keeps changing are spaced).
 * A read that failed, was given up or cannot start is not on its way.
 */
export function useHistoryOnItsWay(root: string, id: string): boolean {
  const client = useQueryClient(), key = resources.history(root, id).queryKey;
  return useCacheSnapshot(() => {
    const query = readQuery(client, key);
    const index = readIndex(client), proof = query && getReadProof(query);
    if (!query || !index || !proof || meetsRequiredVersion(index, key, proof.sourcePv) !== false) return false;
    if (query.state.fetchStatus === "fetching") return readExecution(query)?.plan.kind === "full";
    return query.state.fetchStatus === "idle" && readDemandReady(query) && admitsReadDemand(client, key, query);
  }, Object.is, [root, id]);
}

/** Only a read's current error: callers that act on failures or release holds do not redraw on fetch or proof churn. */
export function useReadError(key: QueryKey): unknown {
  const client = useQueryClient();
  const hash = JSON.stringify(key);
  return useCacheSnapshot(() => readQuery(client, key)?.state.error ?? null, Object.is, [hash]);
}
/**
 * What the History held for a Task says of its figures on its newest page: the versions they are read
 * again for (`held`: such a page is held, and is current or its own reader is keeping it so, in which case it stands
 * until the newer one arrives). Only what is held: it starts no read of History. `history`: the version History must
 * come from to be current, which moves with every record of the Task, held or not.
 */
export function useHeldHistoryMarks(root: string, id: string) {
  const client = useQueryClient();
  return useCacheSnapshot(() => {
    const key = resources.history(root, id).queryKey, index = readIndex(client), query = readQuery(client, key);
    const heldData = query?.state.data as { pages?: { figures?: { self: string; subtree: string } }[] } | undefined;
    const followed = !!query?.isActive() && query.state.status !== "error";
    const data = followed || readState(client, key).assessment.state === "current" ? heldData : undefined;
    const first = data?.pages?.[0];
    const lastFigures = heldData?.pages?.[0]?.figures;
    const hasChildren = lastFigures ? lastFigures.self !== lastFigures.subtree : undefined;
    const history = index ? historyVersion(index, id) : undefined;
    return { held: !!first, history, self: first?.figures?.self, subtree: first?.figures?.subtree, hasChildren };
  }, (a, b) => a.held === b.held && a.history === b.history && a.self === b.self && a.subtree === b.subtree && a.hasChildren === b.hasChildren, [root, id]);
}
/** One Task's reads as one group (resources.taskReadState): its view, and its History when the reports are shown. */
export function useTaskReadState(root: string, id: string, reports: boolean) {
  const client = useQueryClient();
  return useCacheSnapshot(() => {
    const reads = taskReadState(client, root, id, reports);
    const reading = [["task", root, id], ["task-history", root, id]].slice(0, reports ? 2 : 1).map(key => readQuery(client, key))
      .filter((query): query is NonNullable<typeof query> => query?.state.fetchStatus === "fetching");
    return { assessment: reads.assessment, view: reads.view, viewSettled: reads.viewSettled,
      fetching: reading.length > 0,
      // What it shows being read again: its view or its newest History, not an older page read below it.
      refreshing: reading.some(query => readExecution(query)?.plan.kind !== 'older') };
  }, (a, b) => sameAssessment(a.assessment, b.assessment) && a.fetching === b.fetching && a.refreshing === b.refreshing && a.view === b.view
    && a.viewSettled === b.viewSettled, [root, id, reports]);
}
/** The active Reader owns the view acquisition; sending only reads its qualified question. */
export function useReaderUserQuestion(root: string, id: string | undefined, questionId: string | null | undefined) {
  const client = useQueryClient();
  return useCacheSnapshot(() => {
    if (!id || !questionId) return;
    const { assessment, view } = taskReadState(client, root, id);
    if (!assessment.project || !view) return;
    const document = isWrittenRead(view) ? view.earlier : view;
    return document?.questions.find(each => each.id === questionId && each.destination.kind === 'user');
  }, Object.is, [root, id, questionId]);
}
/**
 * A Task's folder's files as held and shown (read-model's assessment of `task-files`): held ones stay while they are
 * read again; undefined until first read, which is not "no files".
 */
export function heldTaskFiles(client: QueryClient, root: string, id: string): TaskDetail["files"] | undefined {
  const key = resources.taskFiles(root, id).queryKey;
  const data = readQuery(client, key)?.state.data as TaskProjectedFilesDTO | undefined;
  return data && readState(client, key).assessment.display ? data.files : undefined;
}
/** A Task's or a project's folder's files alone (heldTaskFiles), where nothing else of it is shown. */
export function useFolderFiles(id: string) {
  const root = useWorkspaceInfo(info => info.root);
  const client = useQueryClient();
  const { error, refetch } = useQuery({ ...resources.taskFiles(root, id), notifyOnChangeProps: ["error"] });
  const files = useCacheSnapshot(() => heldTaskFiles(client, root, id), Object.is, [root, id]);
  return { files, error, refetch };
}
/** The files of several folders, in the order asked (useFolderFiles); none until every one of them is here. */
export function useFoldersFiles(ids: readonly string[]) {
  const root = useWorkspaceInfo(info => info.root);
  const client = useQueryClient();
  const reads = useQueries({ queries: ids.map(id => resources.taskFiles(root, id)) });
  const held = useCacheSnapshot(() => ids.map(id => heldTaskFiles(client, root, id)), sameItems, [root, ...ids]);
  const files = useMemo(() => held.every(each => each !== undefined) ? held : undefined, [held]);
  return { files, error: reads.find(read => read.error)?.error ?? null, refetch: () => Promise.all(reads.filter(read => read.error).map(read => read.refetch())) };
}
/** What a Task's files read says of one of its files: there, not there, not known yet, or not readable now. */
export type ListedFile = { state: "found"; file: TaskDetail["files"][number] } | { state: "missing" } | { state: "pending" }
  | { state: "failed"; error: unknown; retry: () => void };
/**
 * One file as its Task's files read says it is (read-model's assessment of `task-files`). "missing" only where that is
 * known: a current list without it, or the list refused as not there. A held list that is not current says nothing of
 * a file it lacks: it is "pending" while a newer one is read, "failed" where that read failed.
 */
function listedFile(client: QueryClient, root: string, owner: string, path: string): ListedFile {
  const key = resources.taskFiles(root, owner).queryKey, query = readQuery(client, key);
  const state = readState<TaskProjectedFilesDTO>(client, key);
  const file = state.data?.files.find(each => each.name === path);
  if (file) return { state: "found", file };
  const failure = query?.state.error as { code?: string; detail?: { status?: number } } | null | undefined;
  if (failure && (["not_found", "task_not_found"].includes(failure.code ?? "") || failure.detail?.status === 404)) return { state: "missing" };
  if (state.assessment.state === "current") return { state: "missing" };
  if (query?.state.fetchStatus === "fetching" || !failure) return { state: "pending" };
  return { state: "failed", error: failure, retry: () => void state.retry?.().catch(() => {}) };
}
const sameListing = (a: ListedFile | undefined, b: ListedFile | undefined) => a?.state === b?.state
  && (a?.state !== "found" || a.file === (b as typeof a).file) && (a?.state !== "failed" || a.error === (b as typeof a).error);
/** Files of Tasks' folders as their files reads say (listedFile), each read while it is wanted (`enabled`). */
export function useListedFiles(root: string, wanted: { owner: string; path: string; enabled: boolean }[]): (ListedFile | undefined)[] {
  const client = useQueryClient();
  useQueries({ queries: wanted.map(each => ({ ...resources.taskFiles(root, each.owner), enabled: each.enabled })) });
  return useCacheSnapshot(() => wanted.map(each => each.enabled ? listedFile(client, root, each.owner, each.path) : undefined),
    (a, b) => a.length === b.length && a.every((each, i) => sameListing(each, b[i])), [root, JSON.stringify(wanted)]);
}
/** A Task's detail once both its view and its folder's files are held: a path or file named in it is judged on both. */
export function taskDetail(task: Task, read: TaskRead, files: TaskDetail["files"] | undefined): TaskDetail | undefined {
  const own = files && taskViewDetail(task, read);
  return own && { ...own, files };
}
/** What a Task's view says of it: its detail but its folder's files. */
export function taskViewDetail(task: Task, read: TaskRead): Omit<TaskDetail, "files"> | undefined {
  const view = isWrittenRead(read) ? read.earlier : read;
  if (!view) return;
  return { ...task, deliverableCount: view.deliverableCount, responsibleRevision: view.placements.find(placement => placement.active && placement.responsible)?.revision ?? null, title: read.task.title, hash: read.task.hash, version: read.task.version, values: view.values, settings: read.task.settings,
    logs: view.task.log, requestHeads: view.requestHeads, reply: view.reply ?? undefined,
    questions: view.questions, userQuestions: view.userQuestions, userReviews: view.userReviews, requestedByUser: view.requestedByUser,
    conversations: view.conversations };
}

type WriteOptions = { errorToast?: false };

/**
 * Settings reads this PC's config.yaml afresh on first use, with the cached copy
 * available while it reads. A save answers the file it wrote. A project's
 * name and values are its Task's: read with `useTaskDetail`, saved with a Task update.
 */
export function useServerSettings(fresh = false, enabled = true) {
  const root = useFrameSelector((data) => data?.info.root ?? "");
  // A fresh read may first be enabled after mount, when refetchOnMount alone would reuse the cached copy.
  return useQuery({ ...resources.serverSettings(root), enabled: enabled && !!root, refetchOnMount: fresh,
    ...(fresh && { staleTime: 0 }) });
}
export function useAgentStatus() {
  const root = useFrameSelector((data) => data?.info.root ?? "");
  return useQuery({ ...resources.agentStatus(root), enabled: !!root, refetchOnMount: "always" });
}
export function useAgentExecutable(adapter: string, command: string | null) {
  const root = useFrameSelector((data) => data?.info.root ?? "");
  return useQuery({ ...resources.agentExecutable(root, adapter, command ?? ""), enabled: !!root && command !== null });
}
export function useSaveServerSettings(meta?: WriteOptions) {
  const client = useQueryClient();
  const root = useWorkspaceInfo((info) => info.root);
  return useMutation({ meta, mutationFn: async ({ yaml, agents, expected, opId, basis }: { yaml: string; agents: string; expected: string; opId?: string; basis?: WriteBasis }): Promise<ServerSettings> => {
    const wire = { expectedConfigHash: expected, config: yaml, agents };
    const access = bindIntentTransport(basis ?? workspaceWriteBasis(), { yaml, agents, expected }, wire, opId);
    const settings = await api.request(commandRoute("config/set"), serverSettingsSchema, undefined, wire, opId, access);
    const { queryKey } = resources.serverSettings(root);
    // A read started before this write can still carry the previous settings.
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, settings);
    // The saved agents may run another executable, and an agent turned on or off joins or leaves the bar's plan limits:
    // both are read again.
    void client.invalidateQueries({ queryKey: resources.agentStatus(root).queryKey });
    void client.invalidateQueries({ queryKey: resources.agentLimits(root).queryKey });
    return settings;
  } });
}

export type RootSettingsEdit = { changes: ModelRuleEdit[]; reason?: string };
export type RootSettingsResult = ReturnType<typeof modelRulesResultSchema.parse>;

export function useSaveModelRoots() {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  return useMutation({ meta: { errorToast: false }, mutationFn: async (input: { edit: RootSettingsEdit; opId: string; basis?: WriteBasis }) => {
    const { edit, opId, basis } = input;
    const access = bindIntentTransport(basis ?? workspaceWriteBasis(), edit, edit, opId);
    const result = await api.request(commandRoute('model/rules/set'), modelRulesResultSchema, undefined, edit, opId, access);
    const { queryKey } = resources.serverSettings(root);
    await client.cancelQueries({ queryKey });
    await client.invalidateQueries({ queryKey });
    void client.invalidateQueries({ queryKey: resources.agentLimits(root).queryKey });
    return result;
  } });
}

/**
 * Read the plan limits again now. No model is called, so it costs no tokens: each agent answers in a second or two. It is
 * a read, not a write: it replaces the bar's own read (one in flight is dropped, so an older answer cannot land after it)
 * and its failure is the caller's to say.
 */
export function useRefreshAgentLimits(): { refresh: () => Promise<void>; refreshing: boolean } {
  const client = useQueryClient();
  const root = useFrameSelector((data) => data?.info.root ?? "");
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    const options = resources.agentLimits(root);
    setRefreshing(true);
    try {
      await client.cancelQueries({ queryKey: options.queryKey });
      await client.fetchQuery({ ...options, queryFn: ({ signal }) => readAgentLimits(true, signal), staleTime: 0 });
    } finally { setRefreshing(false); }
  };
  return { refresh, refreshing };
}

/** The stopped Run reaches the screen with the feed's next delta. */
export function useStopRun(meta?: WriteOptions) {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  return useMutation({ meta, mutationFn: async (run: Pick<LiveRunDTO, "id">) => {
    await sendDirectIntent(client, intentKey(root, "run/stop", run.id),
      { path: "run/stop", response: "stop", label: run.id }, () => ({ run: run.id }), workspaceWriteBasis());
  } });
}
