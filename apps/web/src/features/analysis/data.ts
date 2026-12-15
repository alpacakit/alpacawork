import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { resources } from "@/data/resources";
import { useWorkspaceInfo } from "@/data/queries";
import { type WorkspaceData } from "@/data/workspace-store";
import { tasksBreakdownSchema, tasksViewSchema, usageBreakdownSchema, usageViewSchema, type Bucket, type Group, type UsageBreakdownView, type UsageSeriesView } from "./contract";
import { filterQuery, type LaunchFilter, type SeriesBy } from "./series";
import { cardDays, spanQuery, type CardSpan, type ListPlace, type Span } from "./place";
import { FRESH_AFTER_MS, LIST_PAGE, useCompleteMarks, usePublicationRefresh, useTodayFinished, type Answer } from "./today";

export { FRESH_AFTER_MS, LIST_PAGE, useCompleteMarks, useTodayFinished, type Answer };

/**
 * The analysis reads its numbers from the same commands an AI reads them with (`alpacawork analysis …`), by their GET
 * routes. Each answer is kept under what was asked, and asked again when the workspace has moved on (a few seconds after
 * its index changes, so a burst of writes asks once).
 */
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
export function useUsageBreakdown(project: string | null, span: Span, bucket: Bucket, by: Group, enabled = true) {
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

export function useUnitList(project: string | null, span: Span, list: ListPlace | null) {
  const root = useWorkspaceInfo(info => info.root);
  // A list opened from a chart's bin is for that bin's days; one opened from a number, for the span.
  const days = list?.days ? { project, from: list.days.from, to: list.days.to } : scope(project, span);
  const input = list ? { ...days, ...filterQuery(list.filter), set: list.set, value: list.value, by: list.group, key: list.member, limit: String(LIST_PAGE) } : {};
  return useInfiniteQuery({ ...resources.analysisList(root, input), enabled: !!list });
}

export const answerOf = <T,>(query: { data: T | undefined; isPlaceholderData: boolean }): Answer<T> | null =>
  query.data === undefined ? null : { data: query.data, current: !query.isPlaceholderData };

const analysisKey = ["analysis-view"] as const;
const revisionChanged = (next: WorkspaceData, before: WorkspaceData) => next.info.rev !== before.info.rev;

/** Analysis charts include live clocks and refresh on workspace publications. */
export function useAnalysisFreshness() {
  usePublicationRefresh(analysisKey, revisionChanged);
}

/**
 * When what Runs ran under changed (`analysis changes`) over the face's span, read with the face. `enabled`: false for
 * the face's stand-in while its answer is read, so this read never goes before the face's own.
 */
export function useChanges(project: string | null, span: Span, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisChanges(root, { ...scope(project, span), limit: "100" }), enabled });
}

export type StatsBy = "check" | "category" | "deliverable";
export type StatsDeliverableKind = "task" | "evidence" | "all";
export type StatsSort = "count" | "tasks" | "runMs" | "tokens" | "retries" | "changes";
export type StatsRecordKind = "verdicts" | "linked" | "versions";

export const STATS_PAGE = 50;

/** Ranking list and overall trend for the Statistics look (`analysis stats`, paginated). */
export function useStatsRanking(
  project: string | null,
  span: Span,
  bucket: Bucket,
  by: StatsBy,
  kind: StatsDeliverableKind,
  sort: StatsSort,
  enabled = true,
) {
  const root = useWorkspaceInfo(info => info.root);
  const input: Record<string, string | null> = {
    ...scope(project, span),
    bucket,
    by,
    kind: by === "deliverable" ? kind : null,
    sort: by !== "deliverable" && sort === "changes" ? "count" : sort,
    limit: String(STATS_PAGE),
  };
  return useInfiniteQuery({ ...resources.analysisStatsPages(root, input), enabled });
}

/** Detail breakdown, models, distribution and selected-row trend for one key (`analysis stats --key`). */
export function useStatsDetail(
  project: string | null,
  span: Span,
  bucket: Bucket,
  by: StatsBy,
  kind: StatsDeliverableKind,
  key: string | null,
  enabled = true,
) {
  const root = useWorkspaceInfo(info => info.root);
  const input: Record<string, string | null> = {
    ...scope(project, span),
    bucket,
    by,
    kind: by === "deliverable" ? kind : null,
    key,
  };
  return useQuery({ ...resources.analysisStats(root, input), enabled: enabled && !!key });
}

/** Source records behind one selected check, category, or deliverable (`analysis stats --key --records`), paginated. */
export function useStatsRecords(
  project: string | null,
  span: Span,
  by: StatsBy,
  kind: StatsDeliverableKind,
  key: string | null,
  records: StatsRecordKind,
  enabled = true,
) {
  const root = useWorkspaceInfo(info => info.root);
  const safeRecords: StatsRecordKind = by !== "deliverable" && records === "versions" ? "verdicts" : records;
  const input: Record<string, string | null> = {
    ...scope(project, span),
    by,
    kind: by === "deliverable" ? kind : null,
    key,
    records: safeRecords,
    limit: String(STATS_PAGE),
  };
  return useInfiniteQuery({ ...resources.analysisStatsPages(root, input), enabled: enabled && !!key });
}
