import {
  CHANGE_HISTORY_SCOPE_KEYS,
  changeExclusionsSchema,
  changeGroupsSchema,
  historyDetailSchema,
  historyFilesSchema,
  historyListSchema,
  historyReadSchema,
  historyRestorePlanSchema,
  historyRestoreResultSchema,
  historySummarySchema,
  historyUnreadSchema,
  type ChangeExclusions,
  type ChangeGroup,
  type ChangeGroupInput,
  type ChangeHistoryScope,
  type HistoryEntry,
  type HistoryList,
  type HistoryReadInput,
  type HistoryRestoreApply,
  type HistoryRestoreInput,
  type HistorySummary,
} from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import { keepPreviousData, queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, continuingMutationHeaders, mutationHeaders, retryOf } from "@/data/client";
import { workspaceWriteBasis } from "@/data/connection";
import { useHeldHistoryMarks, useProjects, useWorkspaceInfo, useWriteDisabled } from "@/data/queries";
import { api, changeDetailKey, changeExclusionsKey, changeFilesKey, changeGroupsKey, changeHistoryKey } from "@/data/resources";
import { useKeptUp } from "@/data/turns";
import { isAgentView } from "@/lib/agent-view";
import { offerBack } from "@/lib/notify";
import { followsFiles } from "./grouping";
import { dayFilterBounds } from "./place";

/** The most the server gives at once: one task can record dozens of references in a day. */
export const CHANGE_HISTORY_PAGE_LIMIT = 100;

export type { ChangeHistoryScope };

export type ChangeHistoryQueryFilters = ChangeHistoryScope & {
  project?: string | null;
  /** What one group shows. */
  group?: number;
  q?: string;
  day?: string;
};

type ListPage = { before?: string; nowMs?: number };

/** A page with the version it was read for and the filters it answers. */
type ListAnswer = HistoryList & { of?: string; asked: ChangeHistoryQueryFilters };

type FilterKey = keyof ChangeHistoryQueryFilters;
const FILTER_KEYS: readonly FilterKey[] = ["project", "group", "q", "day", ...CHANGE_HISTORY_SCOPE_KEYS];
/** What narrows a list of the same changes. */
export const NARROWING: readonly FilterKey[] = ["kind", "group", "q", "day"];
/** Whose changes are listed. */
export const WHOSE: readonly FilterKey[] = ["taskProject", "taskTree"];

/** What is held stays while the next answer is read, where the two reads differ in nothing but `keys`. */
const staysOver = (keys: readonly FilterKey[], held: ChangeHistoryQueryFilters, next: ChangeHistoryQueryFilters) =>
  FILTER_KEYS.every((key) => keys.includes(key) || (held[key] ?? null) === (next[key] ?? null));

function scopeParams(scope: ChangeHistoryScope & { project?: string | null; group?: number }): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of CHANGE_HISTORY_SCOPE_KEYS) if (scope[key]) params.set(key, String(scope[key]));
  if (scope.project) params.set("project", scope.project);
  if (scope.group) params.set("group", String(scope.group));
  return params;
}

/** Project titles by ID, for naming the project an entry belongs to. */
export function useProjectNames(): ReadonlyMap<string, string> {
  const projects = useProjects();
  return useMemo(() => new Map(projects.map((project) => [project.id, project.title])), [projects]);
}

export function changeHistoryListPath(
  filters: ChangeHistoryQueryFilters,
  { before, nowMs }: ListPage = {},
): string {
  const params = scopeParams(filters);
  if (filters.q) params.set("q", filters.q);
  const { from, to } = dayFilterBounds(filters.day, nowMs);
  if (from !== undefined) params.set("from", String(from));
  if (to !== undefined) params.set("to", String(to));
  if (before !== undefined) params.set("before", before);
  params.set("limit", String(CHANGE_HISTORY_PAGE_LIMIT));
  return `change-history?${params.toString()}`;
}

/**
 * Fetches descending pages of change history entries using cursor pagination (`before`),
 * deduplicating by `seq` across pages so live updates cannot duplicate rows. When `version` moves, the pages read so
 * far are read again, so the list keeps up with a count read for the same version. `over`: the filters
 * whose change leaves the last answer standing until the next is read; `asked` says which filters what is held answers.
 * `on`: whether there is anything to ask for yet.
 */
export function useChangeHistoryList(filters: ChangeHistoryQueryFilters, version?: string, over: readonly FilterKey[] = [], on = true) {
  const root = useWorkspaceInfo((info) => info.root);
  const query = useInfiniteQuery({
    queryKey: [
      ...changeHistoryKey,
      root,
      filters.project ?? null,
      filters.group ?? null,
      ...CHANGE_HISTORY_SCOPE_KEYS.map((key) => filters[key] ?? null),
      filters.q ?? "",
      filters.day ?? null,
    ] as const,
    enabled: on && Boolean(root),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage: HistoryList) => lastPage.nextBefore ?? undefined,
    staleTime: 0,
    placeholderData: (last: InfiniteData<ListAnswer, string | undefined> | undefined) => last && staysOver(over, last.pages[0]!.asked, filters) ? last : undefined,
    // Being read again draws nothing by itself; a list that keeps up with a version waits for that read to end.
    notifyOnChangeProps: ["data", "error", "isError", "isPending", "isPlaceholderData", "hasNextPage", "isFetchingNextPage", "isFetchNextPageError",
      ...(version === undefined ? [] : ["isFetching" as const])],
    queryFn: async ({ pageParam, signal }): Promise<ListAnswer> =>
      ({ ...await api.request(changeHistoryListPath(filters, { before: pageParam }), historyListSchema, signal), of: version, asked: filters }),
  });
  useKeptUp(query, query.data?.pages[0]?.of, version, version !== undefined);

  const entries = useMemo(() => {
    const seen = new Set<number>();
    const combined: HistoryEntry[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const entry of page.entries) {
        if (seen.has(entry.seq)) continue;
        seen.add(entry.seq);
        combined.push(entry);
      }
    }
    return combined;
  }, [query.data]);

  const { isPlaceholderData: waiting, data } = query;
  return { ...query, entries, waiting, asked: data?.pages[0]?.asked ?? filters,
    hasNextPage: waiting ? data?.pages.at(-1)?.nextBefore != null : query.hasNextPage };
}

/** Reads a list on to its end while `on`: a day's lines and counts stand for all that was done that day. */
export function useReadToEnd({ data, waiting, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage }: ReturnType<typeof useChangeHistoryList>, on: boolean) {
  const pages = data?.pages.length;
  useEffect(() => {
    if (on && !waiting && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [on, waiting, pages, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
}

/** Whether something the scope shows from before `to` is still unread. */
export function useUnreadBefore(scope: Parameters<typeof scopeParams>[0], to: number) {
  const root = useWorkspaceInfo((info) => info.root);
  const params = scopeParams(scope);
  const path = `change-history/unread?${params}&to=${to}`;
  return useQuery({
    queryKey: [...changeHistoryKey, root, "unread", path, to] as const,
    enabled: Boolean(root),
    staleTime: 0,
    // Of the same day it stays, as the day's list does, until another scope's is read.
    placeholderData: (last: { unread: boolean } | undefined, held) => held?.queryKey.at(-1) === to ? last : undefined,
    queryFn: ({ signal }) => api.request(path, historyUnreadSchema, signal),
  });
}

/** Marks changes as read, or as unread again. The server then tells every screen, which reads its lists again. */
function useReadChanges({ errorToast }: { errorToast?: false } = {}) {
  return useMutation({
    meta: errorToast === false ? { errorToast } : undefined,
    mutationFn: (input: HistoryReadInput) =>
      api.request("change-history/read", historyReadSchema, undefined, input, crypto.randomUUID(), workspaceWriteBasis()),
  });
}

/** Marks all a list shows as read, and offers to take that back. */
export function useReadAllChanges() {
  const { t } = useTranslation("ui");
  const { mutate, isPending } = useReadChanges();
  const readAll = (input: Extract<HistoryReadInput, { list: unknown }>) => mutate(input, { onSuccess: ({ read }) => {
    if (read.length > 0) offerBack("changes-read", "success", t("allRead.done"), t("allRead.undo"), () => mutate({ unread: read }));
  } });
  return { readAll, isPending };
}

/**
 * What stands open before the reader is read, and stays so as it changes under their eyes: `shown` holds the marks that
 * came with the contents drawn, so contents that could not be read anew read nothing new. An agent looking at the screen
 * reads nothing.
 */
export function useReadWhileShown(shown: readonly (number | null)[] = []) {
  // Nothing the reader asked for fails with it: what stays unread is marked the next time it is opened.
  const { mutate } = useReadChanges({ errorToast: false });
  const off = useWriteDisabled() || isAgentView();
  const visible = useSyncExternalStore(subscribeVisibility, () => !document.hidden);
  const marks = JSON.stringify(shown.filter((mark) => mark !== null));
  useEffect(() => {
    if (!off && visible && marks !== "[]") mutate({ marks: JSON.parse(marks) as number[] });
  }, [off, visible, marks, mutate]);
}

const subscribeVisibility = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};

type SummaryScope = ChangeHistoryScope & { project?: string | null };
type SummaryAnswer = HistorySummary & { of: string; asked: SummaryScope };

/** The read behind a scope's summary: its path, and the key it is cached under. */
export function changeHistorySummaryRead(root: string, scope: SummaryScope) {
  const params = scopeParams(scope);
  // The lines are counted by the calendar the list is drawn with.
  params.set("timeZone", Intl.DateTimeFormat().resolvedOptions().timeZone);
  const path = `change-history/summary?${params}`;
  return { path, queryKey: [...changeHistoryKey, root, "summary", path] as const };
}

/**
 * How many lines a scope's list has and the latest of its changes, for a way into it. `version` moves when the scope may
 * hold something new; what was read for it stays shown while it is read again, and so does another task's or project's
 * until this one's is read. `asked` says whose what is held is.
 */
export function useChangeHistorySummary(scope: SummaryScope, version: string | undefined, enabled = true) {
  const root = useWorkspaceInfo((info) => info.root);
  const { path, queryKey } = changeHistorySummaryRead(root, scope);
  const active = Boolean(root) && enabled && version !== undefined;
  const query = useQuery<SummaryAnswer>({
    queryKey,
    enabled: active,
    // Read again on opening too, as the list is: not every change an agent records moves the version.
    staleTime: 0,
    placeholderData: (last) => last && staysOver(WHOSE, last.asked, scope) ? last : undefined,
    queryFn: async ({ signal }): Promise<SummaryAnswer> =>
      ({ ...await api.request(path, historySummarySchema, signal), of: version!, asked: scope }),
  });
  useKeptUp(query, query.data?.of, version, active);
  return query;
}

/** Moves once with every record of a task or of one below it: what its changes are read again for. */
export function useTaskChangeVersion(task: string) {
  const root = useWorkspaceInfo((info) => info.root);
  return useHeldHistoryMarks(root, task).history;
}

/** Whoever reads an entry to place it, or to open on it, hands what came of it, a failure too, to the detail, which asks for the same. */
const HANDED_ON = { staleTime: 1000, retryOnMount: false, gcTime: 0 };

/**
 * Reads the diff, affected projects, live version, and Git reference of each entry an expanded timeline row shows, in
 * the order asked and as one read: they arrive, fail and are read again together. What is shown stands while the row
 * moves on to other entries. `on`: whether they are asked for.
 */
export function useChangeHistoryDetails(seqs: readonly number[], on = true) {
  const root = useWorkspaceInfo((info) => info.root);
  return useQuery({
    queryKey: [...changeDetailKey, root, seqs] as const,
    enabled: on && Boolean(root),
    ...HANDED_ON,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => Promise.all(seqs.map((seq) => api.request(`change-history/${seq}`, historyDetailSchema, signal))),
  });
}

/** The files of an opened row; in a group, those the group shows. What is shown stands while newer text is read. `on`: whether they are asked for. */
export function useChangeFiles(seq: number, group: number | undefined, on = true) {
  const root = useWorkspaceInfo((info) => info.root);
  return useQuery({
    queryKey: [...changeFilesKey, root, seq, group ?? null] as const,
    enabled: on && Boolean(root),
    ...HANDED_ON,
    queryFn: ({ signal }) =>
      api.request(`change-history/${seq}/files${group === undefined ? "" : `?group=${group}`}`, historyFilesSchema, signal),
  });
}

/**
 * Reads what an opened line draws, by the line itself, and says whether its first drawing still waits for it: until all
 * of it is read or could not be. Closed, the line keeps what it read, so it opens again at once. Once drawn, it waits
 * for nothing more: a failure asked again, or another change shown in its place, is what it holds changing.
 */
export function useOpenedWait(entry: HistoryEntry, shown: readonly HistoryEntry[], open: boolean) {
  const follows = followsFiles(entry);
  const details = useChangeHistoryDetails(shown.map(({ seq }) => seq), open), files = useChangeFiles(entry.seq, undefined, open && follows);
  const read = !details.isPending && !details.isPlaceholderData && (!follows || !files.isPending);
  const [drawn, setDrawn] = useState(false), draws = open && (drawn || read);
  if (drawn !== draws) setDrawn(draws);
  return !draws;
}

const groupsKey = (root: string) => [...changeGroupsKey, root] as const;
const NO_GROUPS: ChangeGroup[] = [];

/** The groups the change history can be seen through; undefined until they are read. */
export function useChangeGroups(): ChangeGroup[] | undefined {
  const root = useWorkspaceInfo((info) => info.root);
  const { data, isError } = useQuery({
    queryKey: groupsKey(root),
    enabled: Boolean(root),
    staleTime: Infinity,
    queryFn: ({ signal }) => api.request("change-groups", changeGroupsSchema, signal),
  });
  return data?.groups ?? (isError ? NO_GROUPS : undefined);
}

type GroupChange =
  | { create: ChangeGroupInput }
  | { id: number; input: ChangeGroupInput }
  | { remove: number };

/** One change to the groups; the answer holds the groups as it left them. */
export function useChangeGroupEdit() {
  const client = useQueryClient();
  return useMutation({
    // One after another, as a list of paths is sent whole.
    scope: { id: "change-groups" },
    mutationFn: async (change: GroupChange) => {
      const basis = workspaceWriteBasis(), opId = crypto.randomUUID();
      const [path, body] = "create" in change ? ["change-groups", change.create] as const
        : "input" in change ? [`change-groups/${change.id}`, change.input] as const
        : [`change-groups/${change.remove}/delete`, {}] as const;
      const answer = await api.request(path, changeGroupsSchema, undefined, body, opId, basis);
      client.setQueryData(groupsKey(basis.root), answer);
      return answer.groups;
    },
  });
}

/** Writes of the rules go one after another, whichever part of the screen sends them. */
export const EXCLUSION_WRITES = { id: "change-exclusions" };
export const exclusionsRead = (root: string) => queryOptions({
  queryKey: [...changeExclusionsKey, root],
  queryFn: ({ signal }) => api.request(commandRoute("change-history/exclusions/get"), changeExclusionsSchema, signal),
  staleTime: Infinity,
});

/** The rules for what every view of the change history leaves out. */
export function useChangeExclusions() {
  const root = useWorkspaceInfo((info) => info.root);
  return useQuery({ ...exclusionsRead(root), enabled: Boolean(root) });
}

/** Replaces the rules, or adds one; the answer holds them as they now read. The server tells every screen. */
export async function writeExclusions(client: QueryClient, change: { rules: string; expectedRevision: number } | { rule: string }): Promise<ChangeExclusions> {
  const basis = workspaceWriteBasis();
  const saved = await api.request(commandRoute(`change-history/exclusions/${"rule" in change ? "add" : "set"}`), changeExclusionsSchema,
    undefined, change, crypto.randomUUID(), basis);
  client.setQueryData(exclusionsRead(basis.root).queryKey, saved);
  return saved;
}

export function useChangeExclusionsEdit() {
  const client = useQueryClient();
  return useMutation({
    scope: EXCLUSION_WRITES,
    mutationFn: (change: Parameters<typeof writeExclusions>[1]) => writeExclusions(client, change),
    onError: () => client.invalidateQueries({ queryKey: changeExclusionsKey }),
  });
}

/** Computes a server-side restore plan (dry-run items, statuses, Git references, and concurrency token). */
export function useRestorePlan(input: HistoryRestoreInput | null) {
  const root = useWorkspaceInfo((info) => info.root);
  return useQuery({
    queryKey: ["change-history-restore-plan", root, input?.seq ?? null, input?.mode ?? null] as const,
    enabled: Boolean(root) && input !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    meta: { errorToast: false },
    queryFn: ({ signal }) =>
      api.runWithin("change-history/restore-plan", historyRestorePlanSchema, input!, 20_000, signal),
  });
}

/**
 * Canonical identity of one restore apply operation. Changing target workspace, plan token,
 * restore anchor/mode, or selected items yields a new identity and therefore a new opId.
 */
export function restoreAttemptKey(root: string, payload: HistoryRestoreApply): string {
  const items = [...payload.items]
    .sort((a, b) => a.seq - b.seq)
    .map((item) => [item.seq, item.expected]);
  return JSON.stringify([root, payload.token, payload.seq, payload.mode, items, payload.reason?.trim() || undefined]);
}

function shouldKeepPendingAttempt(error: unknown): boolean {
  const retry = retryOf(error);
  if (retry === "check" || retry === "later") return true;
  // Never replace an admitted operation's identity when its tab restore evidence is missing.
  return error instanceof ApiError && error.code === "restore_changed";
}

/**
 * Applies the user-selected restore items and refreshes dependent caches on success.
 * Reuses the same opId and pinned write identity when retrying the same unconfirmed restore
 * after a lost server response; any change in selection, plan token, or workspace starts fresh.
 */
export function useRestoreApply() {
  const client = useQueryClient();
  const root = useWorkspaceInfo((info) => info.root);
  const pendingRef = useRef<{ key: string; opId: string } | null>(null);
  return useMutation({
    meta: { errorToast: false },
    mutationFn: async (payload: HistoryRestoreApply) => {
      const basis = workspaceWriteBasis();
      const key = restoreAttemptKey(basis.root, payload);
      const continuing = pendingRef.current?.key === key ? pendingRef.current : null;
      const opId = continuing?.opId ?? crypto.randomUUID();
      const headers = continuing
        ? continuingMutationHeaders(basis, opId, { "Content-Type": "application/json" })
        : mutationHeaders(basis, opId, { "Content-Type": "application/json" });
      if (!continuing) pendingRef.current = { key, opId };
      try {
        const result = await api.request(
          "change-history/restore",
          historyRestoreResultSchema,
          undefined,
          payload,
          opId,
          basis,
          false,
          undefined,
          headers,
        );
        if (pendingRef.current?.opId === opId) pendingRef.current = null;
        return result;
      } catch (error) {
        if (pendingRef.current?.opId === opId && !shouldKeepPendingAttempt(error)) {
          pendingRef.current = null;
        }
        throw error;
      }
    },
    // The change history itself is read again on the server's word, as on every other screen.
    onSuccess: () => {
      for (const prefix of [
        "automations",
        "automation",
        "check-catalog",
        "check-catalog-check",
        "task",
      ]) {
        void client.invalidateQueries({ queryKey: [prefix, root] });
      }
    },
  });
}
