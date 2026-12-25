import {
  CHANGE_HISTORY_SCOPE_KEYS,
  changeGroupsSchema,
  historyDetailSchema,
  historyFilesSchema,
  historyListSchema,
  historyRestorePlanSchema,
  historyRestoreResultSchema,
  historySummarySchema,
  type ChangeGroup,
  type ChangeGroupInput,
  type ChangeHistoryScope,
  type HistoryDetail,
  type HistoryEntry,
  type HistoryList,
  type HistoryRestoreApply,
  type HistoryRestoreInput,
  type HistorySummary,
} from "@alpacawork/contract";
import { keepPreviousData, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { ApiError, continuingMutationHeaders, mutationHeaders, retryOf } from "@/data/client";
import { workspaceWriteBasis } from "@/data/connection";
import { useHeldHistoryMarks, useProjects, useWorkspaceInfo } from "@/data/queries";
import { api, changeGroupsKey, changeHistoryKey } from "@/data/resources";
import { useKeptUp } from "@/data/turns";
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

function scopeParams(scope: ChangeHistoryScope): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of CHANGE_HISTORY_SCOPE_KEYS) if (scope[key]) params.set(key, String(scope[key]));
  return params;
}

/** Project titles by ID, for naming the project an entry belongs to. */
export function useProjectNames(): ReadonlyMap<string, string> {
  const projects = useProjects();
  return useMemo(() => new Map(projects.map((project) => [project.id, project.title])), [projects]);
}

export function changeHistoryListPath(
  filters: ChangeHistoryQueryFilters,
  before?: string,
  nowMs?: number,
): string {
  const params = scopeParams(filters);
  if (filters.project) params.set("project", filters.project);
  if (filters.group) params.set("group", String(filters.group));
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
 * far are read again, so the list keeps up with a count read for the same version.
 */
export function useChangeHistoryList(filters: ChangeHistoryQueryFilters, version?: string) {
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
    enabled: Boolean(root),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage: HistoryList) => lastPage.nextBefore ?? undefined,
    staleTime: 0,
    // Being read again draws nothing by itself; a list that keeps up with a version waits for that read to end.
    notifyOnChangeProps: ["data", "error", "isError", "isPending", "hasNextPage", "isFetchingNextPage", "isFetchNextPageError",
      ...(version === undefined ? [] : ["isFetching" as const])],
    queryFn: async ({ pageParam, signal }): Promise<HistoryList & { of?: string }> =>
      ({ ...await api.request(changeHistoryListPath(filters, pageParam), historyListSchema, signal), of: version }),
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

  return { ...query, entries };
}

/** The read behind a scope's summary: its path, and the key it is cached under. */
export function changeHistorySummaryRead(root: string, scope: ChangeHistoryScope) {
  const params = scopeParams(scope);
  // The lines are counted by the calendar the list is drawn with.
  params.set("timeZone", Intl.DateTimeFormat().resolvedOptions().timeZone);
  const path = `change-history/summary?${params}`;
  return { path, queryKey: [...changeHistoryKey, root, "summary", path] as const };
}

/**
 * How many lines a scope's list has and the latest of its changes, for a way into it. `version` moves when the scope may
 * hold something new; what was read for it stays shown while it is read again.
 */
export function useChangeHistorySummary(scope: ChangeHistoryScope, version: string | undefined, enabled = true) {
  const root = useWorkspaceInfo((info) => info.root);
  const { path, queryKey } = changeHistorySummaryRead(root, scope);
  const active = Boolean(root) && enabled && version !== undefined;
  const query = useQuery({
    queryKey,
    enabled: active,
    // Read again on opening too, as the list is: not every change an agent records moves the version.
    staleTime: 0,
    queryFn: async ({ signal }): Promise<HistorySummary & { of: string }> =>
      ({ ...await api.request(path, historySummarySchema, signal), of: version! }),
  });
  useKeptUp(query, query.data?.of, version, active);
  return query;
}

/** Moves once with every record of a task or of one below it: what its changes are read again for. */
export function useTaskChangeVersion(task: string) {
  const root = useWorkspaceInfo((info) => info.root);
  return useHeldHistoryMarks(root, task).history;
}

/** The summary of the changes a task and the tasks below it made. */
export function useTaskChangeSummary(task: string, enabled = true) {
  return useChangeHistorySummary({ taskTree: task }, useTaskChangeVersion(task), enabled);
}

/**
 * Reads the diff, affected projects, live version, and Git reference for one expanded timeline row. A row that moves
 * on to another of its task's references keeps what it shows until that one is read.
 */
const detailQuery = (root: string | undefined, seq: number | null) => ({
  queryKey: ["change-history-detail", root, seq] as const,
  staleTime: 0,
  gcTime: 0,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.request(`change-history/${seq}`, historyDetailSchema, signal),
});

export function useChangeHistoryDetail(seq: number | null, enabled: boolean) {
  const root = useWorkspaceInfo((info) => info.root);
  return useQuery({ ...detailQuery(root, seq), enabled: Boolean(root) && enabled && seq !== null, placeholderData: keepPreviousData });
}

/** Several entries' details, in the order asked, once all are read. */
export function useChangeHistoryDetails(seqs: readonly number[]): readonly HistoryDetail[] | null {
  const root = useWorkspaceInfo((info) => info.root);
  return useQueries({
    queries: seqs.map((seq) => ({ ...detailQuery(root, seq), enabled: Boolean(root) })),
    combine: (reads) => reads.every((read) => read.data) ? reads.map((read) => read.data!) : null,
  });
}

/** The files of an opened row; in a group, those the group shows. What is shown stands while newer text is read. */
export function useChangeFiles(seq: number, group: number | undefined) {
  const root = useWorkspaceInfo((info) => info.root);
  return useQuery({
    queryKey: [...changeHistoryKey, root, "files", seq, group ?? null] as const,
    enabled: Boolean(root),
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }) =>
      api.request(`change-history/${seq}/files${group === undefined ? "" : `?group=${group}`}`, historyFilesSchema, signal),
  });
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
  | { remove: number }
  | { seen: number; at: number };

/** One change to the groups; the answer holds the groups as it left them. `quiet`: a failure is nothing the reader asked for. */
export function useChangeGroupEdit(quiet = false) {
  const client = useQueryClient();
  return useMutation({
    // One after another, as a list of paths is sent whole.
    scope: { id: "change-groups" },
    meta: quiet ? { errorToast: false } : undefined,
    mutationFn: async (change: GroupChange) => {
      const basis = workspaceWriteBasis(), opId = crypto.randomUUID();
      const [path, body] = "create" in change ? ["change-groups", change.create] as const
        : "input" in change ? [`change-groups/${change.id}`, change.input] as const
        : "remove" in change ? [`change-groups/${change.remove}/delete`, {}] as const
        : [`change-groups/${change.seen}/seen`, { at: change.at }] as const;
      const answer = await api.request(path, changeGroupsSchema, undefined, body, opId, basis);
      client.setQueryData(groupsKey(basis.root), answer);
      return answer.groups;
    },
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
    onSuccess: () => {
      for (const prefix of [
        ...changeHistoryKey,
        "change-history-detail",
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
