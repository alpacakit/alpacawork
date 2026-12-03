import { useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { api, resources } from "@/data/resources";
import { useWorkspaceInfo } from "@/data/queries";
import { atViewSchema, changesViewSchema, checksViewSchema, findingsViewSchema, scopeFindingsViewSchema, tasksBreakdownSchema, tasksViewSchema, unitListSchema, unitValuesSchema, usageBreakdownSchema, usageViewSchema, type Bucket, type Group, type UnitList, type UsageBreakdownView, type UsageSeriesView } from "./contract";
import { filterQuery, type LaunchFilter, type SeriesBy } from "./series";
import { cardDays, spanQuery, type CardSpan, type ListPlace, type Span } from "./place";

/**
 * The analysis reads its numbers from the same commands an AI reads them with (`alpacawork analysis …`), by their GET
 * routes. Each answer is kept under what was asked, and asked again when the workspace has moved on (a few seconds after
 * its index changes, so a burst of writes asks once).
 */
const route = (name: string, input: Record<string, string | null | undefined>) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) if (value !== null && value !== undefined && value !== "") query.set(key, value);
  return `${commandRoute(`analysis/${name}`)}?${query}`;
};
const scope = (project: string | null, span: Span) => ({ project, ...spanQuery(span) });

/**
 * Launches by model or by effort (`analysis usage --view breakdown`), for one span and one filter. `enabled`: false
 * while the usage look is not shown.
 */
export function useUsageSeries(project: string | null, span: Span, bucket: Bucket, by: SeriesBy, filter: LaunchFilter | null, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisView(root, "usage", { ...scope(project, span), bucket, by, view: "breakdown", ...filterQuery(filter) }, usageBreakdownSchema), enabled, select: seriesOf });
}
/** The same answer gives the same series, so what is drawn from it is drawn once. */
const seriesMade = new WeakMap<object, UsageSeriesView>();
function seriesOf(view: UsageBreakdownView): UsageSeriesView {
  let made = seriesMade.get(view);
  if (!made) {
    const { by, filters, groups, series } = view.breakdown;
    made = { head: view.head, by: by as SeriesBy, filters, total: (groups ?? []).reduce((sum, group) => sum + group.total, 0),
      groups: (groups ?? []).map(group => ({ ...group, value: group.value ?? null })),
      points: (series ?? []).flatMap(point => point ? [{ from: point.from, to: point.to, total: point.launches, counts: point.counts }] : []) };
    seriesMade.set(view, made);
  }
  return made;
}

/**
 * The launches' answers read with the use's own, so the look as it first stands (coloured by model, not filtered) is
 * drawn once and nothing comes in above it later: by model over the whole record (the charts' bins, the colours and
 * the choices, which no filter moves) and over the span (the numbers on the left). Anything else the launches row is
 * asked for (by effort, a filter) it reads and waits for on its own (Launches.tsx), so it never holds up the look.
 */
export function useLaunchReads(project: string | null, span: Span, bucket: Bucket, enabled: boolean) {
  return [useUsageSeries(project, { period: "all" }, bucket, "model", null, enabled), useUsageSeries(project, span, bucket, "model", null, enabled)] as const;
}

/**
 * The face's two answers, each for one choice of days, step of time and breakdown, read as the list of tasks reads (kept
 * for offline, shown again at the next start until read anew: resources.analysisView). `enabled`: false while it is not
 * wanted yet (the other look, a breakdown not yet near the screen); what it last answered stays.
 */
export function useTasksView(project: string | null, span: Span, bucket: Bucket, by: Group | null, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisView(root, "tasks", { ...scope(project, span), bucket, by }, tasksViewSchema), enabled });
}

export function useUsageView(project: string | null, span: Span, bucket: Bucket | null, by: Group | null, enabled = true, view: "history" | null = "history") {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisView(root, "usage", { ...scope(project, span), bucket, by, view }, usageViewSchema), enabled });
}

/** The card starts these reads as soon as it opens, while its drawing code is still loading. */
export function useCardReads(project: string | null, span: Span, card: CardSpan, bucket: Bucket) {
  const face = answerOf(useTasksView(project, span, bucket, null));
  // An all-time card ending in the past needs the record's first day. For a named period or a fixed-length card,
  // both reads can start without it. Reuse the face's answer when the query is the same.
  const days = cardDays(card, face?.current ? face.data.head.firstDay : null);
  const tasks = useTasksView(project, days ?? span, bucket, null, days !== null);
  const usage = useUsageView(project, days ?? span, null, "model", days !== null, null);
  return { face, tasks, usage };
}

/**
 * One look's breakdown alone (`--view breakdown`), for a breakdown's own place: the numbers and charts above it are
 * already held, so they are not read again with it.
 */
export function useTasksBreakdown(project: string | null, span: Span, bucket: Bucket, by: Group, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisView(root, "tasks", { ...scope(project, span), bucket, by, view: "breakdown" }, tasksBreakdownSchema), enabled });
}
/** Skills, tools and MCP come with their trends over the whole record, as the calls' chart draws them. */
export function useUsageBreakdown(project: string | null, span: Span, bucket: Bucket, by: Group | "content" | "request", enabled = true) {
  const root = useWorkspaceInfo(info => info.root), view = by === "skill" || by === "tool" || by === "mcp" ? "history-breakdown" : "breakdown";
  return useQuery({ ...resources.analysisView(root, "usage", { ...scope(project, span), bucket, by, view }, usageBreakdownSchema), enabled });
}

/**
 * Whether a part of the face has come near the screen (within half a screen of it, in the scrolling `root`), so
 * what only it needs is read then and not before. Once near, it stays so. Where nothing can tell, it is near at once.
 */
export function useNear(root: HTMLElement | null): [(node: HTMLElement | null) => void, boolean] {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !node || !root) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); },
      { root, rootMargin: "50% 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [near, node, root]);
  return [setNode, near];
}

export const LIST_PAGE = 100;
export function useUnitList(project: string | null, span: Span, list: ListPlace | null) {
  const root = useWorkspaceInfo(info => info.root);
  // A list opened from a chart's bin is for that bin's days; one opened from a number, for the span.
  const days = list?.days ? { project, from: list.days.from, to: list.days.to } : scope(project, span);
  const input = list ? { ...days, ...filterQuery(list.filter), set: list.set, value: list.value, by: list.group, key: list.member, limit: String(LIST_PAGE) } : {};
  return useInfiniteQuery({ ...resources.analysisList(root, input), enabled: !!list });
}

export function useUnitValues(unit: string | null) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisTask(root, unit ?? ""), enabled: !!unit });
}

/**
 * Today's finished tasks, for their marks beside Done on the list of tasks: every page of them (they come oldest first,
 * so the newest are on the last), read again when the workspace changes as the analysis is.
 */
export function useTodayFinished(project: string | null) {
  const root = useWorkspaceInfo(info => info.root);
  useAnalysisFreshness();
  const input = { project, period: "today", set: "finished", limit: String(LIST_PAGE) };
  const query = useInfiniteQuery({ queryKey: ["analysis", root, "list", input, "marks"], initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) => api.request(route("list", { ...input, cursor: pageParam }), unitListSchema, signal),
    getNextPageParam: page => page.cursor, retry: false });
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  // The next page is asked for once each: a page that failed is not asked again until the workspace changes.
  useEffect(() => { if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage(); },
    [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  return useCompleteMarks(query.data?.pages, !hasNextPage, JSON.stringify([root, input]));
}

/**
 * The marks of a reading only once every page of it is read: until then the last whole reading stands (or none), so a
 * count of a part is never shown as the day's. It stands as an answer for what it was read for (`asked`): for another
 * project it is not current (`Answer`).
 */
export function useCompleteMarks(pages: UnitList[] | undefined, whole: boolean, asked: string): Answer<{ total: number; rows: UnitList["rows"] }> | null {
  const last = useRef<{ asked: string; data: { total: number; rows: UnitList["rows"] } } | null>(null);
  if (pages && whole) {
    const rows = pages.flatMap(page => page.rows);
    if (last.current?.asked !== asked || last.current.data.rows.length !== rows.length || last.current.data.rows.some((row, at) => row !== rows[at]))
      last.current = { asked, data: { total: pages[0]!.total, rows } };
  }
  const kept = last.current;
  return useMemo(() => kept && { data: kept.data, current: kept.asked === asked }, [kept, asked]);
}

/**
 * An answer and whether it was read for what is chosen now (the project, the span, the look, the step of time, the
 * breakdown, the face). One that is not stands dimmed and out of reach (`Shown`), so nothing on screen opens what it
 * does not show.
 */
export type Answer<T> = { data: T; current: boolean };
export const answerOf = <T,>(query: { data: T | undefined; isPlaceholderData: boolean }): Answer<T> | null =>
  query.data === undefined ? null : { data: query.data, current: !query.isPlaceholderData };

/**
 * Asks the analysis read on screen again a few seconds after the workspace's index changes: once for a burst of changes
 * (the first change starts the wait; those during it are covered by the same reading), so steady work still refreshes it.
 * The index it is mounted with is already read.
 */
export function useAnalysisFreshness() {
  const client = useQueryClient();
  const rev = useWorkspaceInfo(info => info.rev);
  const first = useRef(rev);
  const waiting = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (rev === first.current || waiting.current) return;
    waiting.current = setTimeout(() => {
      waiting.current = null;
      for (const kind of ["analysis", "analysis-view"]) void client.invalidateQueries({ queryKey: [kind] });
    }, FRESH_AFTER_MS);
  }, [client, rev]);
  useEffect(() => () => { if (waiting.current) clearTimeout(waiting.current); }, []);
}
export const FRESH_AFTER_MS = 4000;

/**
 * One task's timeline (`analysis trace`) over the whole task or one window of it, always with every task under it: the
 * lanes, spans and marks the timeline draws. `steps`: with the Runs' steps and thinking (only for a window short enough
 * to show them); without, the window's Runs, questions and states. Read whole (`cursor` set: more were left out).
 */
const OVERVIEW_KINDS = ["task-state", "question", "queued", "run", "instruction", "answer", "question-withdrawn", "report", "assigned", "compacted", "command-stopped", "change"];
export function useTrace(task: string, window: { from: string; to: string } | null, steps: boolean, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisTrace(root, { task, scope: "subtree", from: window?.from ?? null, to: window?.to ?? null,
    kinds: steps ? null : OVERVIEW_KINDS, limit: "500" }), enabled });
}
/** The places worth a look in one task's timeline (`analysis findings`), the longest first. */
export function useFindings(task: string) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisTimeline(root, "findings", { task, limit: "30" }, findingsViewSchema) });
}
/** The situation at one instant of a task (`analysis at`), or nothing while no instant is chosen. */
export function useAt(task: string, at: string | null) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisTimeline(root, "at", { task, scope: "subtree", at }, atViewSchema), enabled: !!at });
}
/**
 * When what Runs ran under changed (`analysis changes`) over the face's span, read with the face. `enabled`: false for
 * the face's stand-in while its answer is read, so this read never goes before the face's own.
 */
export function useChanges(project: string | null, span: Span, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisTimeline(root, "changes", { ...scope(project, span), limit: "100" }, changesViewSchema), enabled });
}
/** The places worth a look over the span, in every Run of the scope (`analysis findings` without a task). */
export function useScopeFindings(project: string | null, span: Span, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisTimeline(root, "findings", { ...scope(project, span), limit: "20" }, scopeFindingsViewSchema), enabled });
}

/**
 * Each check of the catalog over the face's span (`analysis checks`): how often it was used, what it cost, what it
 * stopped and let through, and what to fix about it. `enabled`: false until its table comes near or a check is marked.
 */
export function useChecks(project: string | null, span: Span, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisTimeline(root, "checks", scope(project, span), checksViewSchema), enabled });
}
