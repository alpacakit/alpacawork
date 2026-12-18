import { useEffect, useState } from "react";
import { analysisDrillSources } from "@alpacawork/contract/analysis-place";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { resources } from "@/data/resources";
import { useWorkspaceInfo } from "@/data/queries";
import { type Bucket, type CheckOrder, type CoreTasksView, type DimensionBy,
  type DrilldownSelection, type Group, type ProcessTasksView, type ReworkTasksView,
  type TasksBreakdownView, type TasksView, type TurnsActivityView, type UsageBreakdownView, type UsageDimensionsView,
  type UsageOperationsView, type UsageSeriesView, type UsageView, type WaitingTasksView } from "./contract";
import { filterQuery, type LaunchFilter, type SeriesBy } from "./series";
import { cardDays, normalizeDrill, spanQuery, type CardSpan, type ListPlace, type Span } from "./place";
import { FRESH_AFTER_MS, LIST_PAGE, useCompleteMarks, useTodayFinished, type Answer } from "./today";
import { useAnalysisLayer, useAnalysisLiveReads, useLegacyAnalysisFreshness } from "./live";

export { FRESH_AFTER_MS, LIST_PAGE, useCompleteMarks, useTodayFinished, type Answer };
export { AnalysisLiveProvider, useAnalysisLayer } from "./live";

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
  return useQuery({ ...resources.analysisView<UsageBreakdownView>(root, "usage", { ...scope(project, span), bucket, by, view: "breakdown", ...filterQuery(filter) }), enabled, select: seriesOf });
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
  return useQuery({ ...resources.analysisView<TasksView>(root, "tasks", { ...scope(project, span), bucket, by }), enabled });
}

export function useUsageView(project: string | null, span: Span, bucket: Bucket | null, by: Group | null, enabled = true, view: "history" | null = "history") {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({ ...resources.analysisView<UsageView>(root, "usage", { ...scope(project, span), bucket, by, view }), enabled });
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
  return useQuery({ ...resources.analysisView<TasksBreakdownView>(root, "tasks", { ...scope(project, span), bucket, by, view: "breakdown" }), enabled });
}
/** Skills, tools and MCP come with their trends over the whole record, as the calls' chart draws them. */
export function useUsageBreakdown(project: string | null, span: Span, bucket: Bucket, by: Group, enabled = true) {
  const root = useWorkspaceInfo(info => info.root), view = by === "skill" || by === "tool" || by === "mcp" ? "history-breakdown" : "breakdown";
  return useQuery({ ...resources.analysisView<UsageBreakdownView>(root, "usage", { ...scope(project, span), bucket, by, view }), enabled });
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

/** Temporary compatibility for the two-tab screen: the live controller refreshes its active reads in one place. */
export function useAnalysisFreshness() {
  useLegacyAnalysisFreshness();
}

/**
 * When what Runs ran under changed (`analysis changes`) over the face's span, read with the face.
 */
export function useChanges(project: string | null, span: Span) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery(resources.analysisChanges(root, { ...scope(project, span), limit: "100" }));
}

/**
 * Layer 1 (read on first display): the core accepted-task metrics and the conditions changes.
 * The returned `ref` belongs on the layer's viewport wrapper; `near` gates its reads.
 */
export function useCoreLayer(project: string | null, span: Span, scrollRoot: HTMLElement | null) {
  const root = useWorkspaceInfo(info => info.root);
  const taskOptions = resources.analysisView<CoreTasksView>(root, "tasks", { ...scope(project, span), view: "core" });
  const changeOptions = resources.analysisChanges(root, { ...scope(project, span), limit: "100" });
  const layer = useAnalysisLayer("core", scrollRoot, [taskOptions.queryKey, changeOptions.queryKey]);
  const tasks = useQuery({ ...taskOptions, enabled: layer.near });
  const changes = useQuery({ ...changeOptions, enabled: layer.near });
  return { ...layer, tasks, changes };
}

/** Layer 2 (read when it comes near the viewport): send-backs, questions, recommendations. */
export function useReworkLayer(project: string | null, span: Span, scrollRoot: HTMLElement | null) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<ReworkTasksView>(root, "tasks", { ...scope(project, span), view: "rework" });
  const layer = useAnalysisLayer("rework", scrollRoot, [options.queryKey]);
  const rework = useQuery({ ...options, enabled: layer.near });
  return { ...layer, rework };
}

/** Layer 3 (read when near): the check and deliverable process view (cursor-paged) and turn activity. */
export function useProcessLayer(project: string | null, span: Span, scrollRoot: HTMLElement | null, order: CheckOrder = "firstNg") {
  const root = useWorkspaceInfo(info => info.root);
  const processOptions = resources.analysisProcess(root, { ...scope(project, span), order });
  const activityOptions = resources.analysisView<TurnsActivityView>(root, "turns", { ...scope(project, span), view: "activity" });
  const layer = useAnalysisLayer("process", scrollRoot, [processOptions.queryKey, activityOptions.queryKey]);
  const process = useInfiniteQuery({ ...processOptions, enabled: layer.near });
  const activity = useQuery({ ...activityOptions, enabled: layer.near });
  return { ...layer, process, activity };
}

/** Layer 4 (read when near): Run operations, waiting, and one usage dimensions axis (cursor-paged). */
export function useOperationsLayer(project: string | null, span: Span, scrollRoot: HTMLElement | null, by: DimensionBy = "model") {
  const root = useWorkspaceInfo(info => info.root);
  const operationsOptions = resources.analysisView<UsageOperationsView>(root, "usage", { ...scope(project, span), view: "operations" });
  const waitingOptions = resources.analysisView<WaitingTasksView>(root, "tasks", { ...scope(project, span), view: "waiting" });
  const dimensionOptions = resources.analysisDimensions(root, { ...scope(project, span), by });
  const layer = useAnalysisLayer("operations", scrollRoot, [operationsOptions.queryKey, waitingOptions.queryKey, dimensionOptions.queryKey]);
  const operations = useQuery({ ...operationsOptions, enabled: layer.near });
  const waiting = useQuery({ ...waitingOptions, enabled: layer.near });
  const dimensions = useInfiniteQuery({ ...dimensionOptions, enabled: layer.near });
  return { ...layer, operations, waiting, dimensions };
}

/** On-demand check detail: read only while a check is selected. */
export function useCheckDetail(project: string | null, span: Span, check: string | null) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisCheck(root, { ...scope(project, span), check });
  useAnalysisLiveReads("check", !!check, check ? [options.queryKey] : []);
  return useInfiniteQuery({ ...options, enabled: !!check });
}

/** The query parameters of a drill-down selection, normalized to its source. */
export function drilldownQuery(selection: DrilldownSelection): Record<string, string | null> {
  const { source, tab, task, check, metric, cause, model, effort, subjectMissing } = normalizeDrill(selection);
  return {
    set: analysisDrillSources[source].set,
    source, tab, task, check, metric, cause,
    ...filterQuery({ model, effort }),
    subjectMissing: subjectMissing ? "true" : null,
    limit: selection.limit === undefined ? null : String(selection.limit),
  };
}

/** On-demand common drill-down (`analysis list --view drilldown`): read only while its panel is open. */
export function useDrilldown(project: string | null, span: Span, selection: DrilldownSelection | null) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisDrilldown(root, selection ? { ...scope(project, span), ...drilldownQuery(selection) } : {});
  useAnalysisLiveReads("drilldown", !!selection, selection ? [options.queryKey] : []);
  return useInfiniteQuery({ ...options, enabled: !!selection });
}
