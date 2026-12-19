import { useEffect } from "react";
import { analysisDrillSources } from "@alpacawork/contract/analysis-place";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { resources } from "@/data/resources";
import { useWorkspaceInfo } from "@/data/queries";
import { type Bucket, type CheckOrder, type CoreTasksView, type DimensionBy,
  type DrilldownSelection, type Group, type ProcessTasksView, type ReworkTasksView,
  type TasksView, type TurnsActivityView, type UsageDimensionsView,
  type UsageOperationsView, type UsageView, type WaitingTasksView } from "./contract";
import { filterQuery, type LaunchFilter } from "./series";
import { cardDays, normalizeDrill, spanQuery, type CardSpan, type ListPlace, type Span } from "./place";
import { FRESH_AFTER_MS, LIST_PAGE, useCompleteMarks, useTodayFinished, type Answer } from "./today";
import { useAnalysisLayer, useAnalysisReadOptions } from "./live";

export { FRESH_AFTER_MS, LIST_PAGE, useCompleteMarks, useTodayFinished, type Answer };
export { AnalysisLiveProvider, useAnalysisLayer } from "./live";

/**
 * The analysis reads its numbers from the same commands an AI reads them with (`alpacawork analysis …`), by their GET
 * routes. Each answer is kept under what was asked, and asked again when the workspace has moved on (a few seconds after
 * its index changes, so a burst of writes asks once).
 */
const scope = (project: string | null, span: Span) => ({ project, ...spanQuery(span) });

/** Historical views shared by the on-demand details and the share card. */
export function useTasksView(project: string | null, span: Span, bucket: Bucket, by: Group | null, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<TasksView>(root, "tasks", { ...scope(project, span), bucket, by });
  return useQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, enabled) });
}

export function useUsageView(project: string | null, span: Span, bucket: Bucket | null, by: Group | null, enabled = true, view: "history" | null = "history") {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<UsageView>(root, "usage", { ...scope(project, span), bucket, by, view });
  return useQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, enabled) });
}

/** The card starts these reads as soon as it opens, while its drawing code is still loading. */
export function useCardReads(project: string | null, span: Span, card: CardSpan, bucket: Bucket) {
  const root = useWorkspaceInfo(info => info.root);
  const faceOptions = coreOptions(root, project, span);
  const face = answerOf(useQuery({ ...faceOptions, ...useAnalysisReadOptions(faceOptions.queryKey) }));
  // A card ending in the past can use the first recorded day already held by the overview.
  const days = cardDays(card, face?.current ? face.data.head.firstDay : null);
  const cardPeriod = face?.current && days && "from" in days
    && days.from === face.data.head.period.from && days.to === face.data.head.period.to ? span : days ?? span;
  const qualityOptions = coreOptions(root, project, cardPeriod);
  const quality = useQuery({ ...qualityOptions, ...useAnalysisReadOptions(qualityOptions.queryKey, days !== null) });
  const tasks = useTasksView(project, cardPeriod, bucket, null, days !== null);
  const usage = useUsageView(project, cardPeriod, null, "model", days !== null, null);
  return { face, quality, tasks, usage };
}

/** Task breakdown rows for an axis, cursor-paged for on-demand details and row lookups. */
export function useTasksBreakdown(project: string | null, span: Span, bucket: Bucket, by: Group, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisTasksBreakdown(root, { ...scope(project, span), bucket, by, view: "breakdown" });
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, enabled) });
}
/** Usage breakdown rows for an axis, cursor-paged; historical call trends use the history view. */
export function useUsageBreakdown(project: string | null, span: Span, bucket: Bucket | null, by: Group, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const view = bucket && (by === "skill" || by === "tool" || by === "mcp") ? "history-breakdown" : "breakdown";
  const options = resources.analysisUsageBreakdown(root, { ...scope(project, span), bucket, by, view });
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, enabled) });
}
/** Usage breakdown under model/effort filters with historical call trends. */
export function useUsageBreakdownHistory(project: string | null, span: Span, bucket: Bucket, by: Group,
  filter: LaunchFilter | null, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisUsageBreakdown(root, {
    ...scope(project, span), bucket, by, view: "history-breakdown", ...filterQuery(filter),
  });
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, enabled) });
}

/** Fetch every remaining page of a cursor-paged read and expose its data only once all pages are complete. */
export function useAllPages<T extends { pages: unknown[]; pageParams: unknown[] }>(query: {
  data: T | undefined; isPlaceholderData: boolean; isError: boolean; error: Error | null; refetch: () => unknown;
  hasNextPage: boolean; isFetchingNextPage: boolean; isFetchNextPageError: boolean; fetchNextPage: () => unknown;
}) {
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  const complete = query.data !== undefined && !hasNextPage && !isFetchNextPageError;
  return { ...query, data: complete ? query.data : undefined, isError: query.isError || isFetchNextPageError };
}

export function useUnitList(project: string | null, span: Span, list: ListPlace | null) {
  const root = useWorkspaceInfo(info => info.root);
  // A list opened from a chart's bin is for that bin's days; one opened from a number, for the span.
  const days = list?.days ? scope(project, list.days) : scope(project, span);
  const input = list ? { ...days, ...filterQuery(list.filter), set: list.set, value: list.value, by: list.group, key: list.member, limit: String(LIST_PAGE) } : {};
  const options = resources.analysisList(root, input);
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, !!list) });
}

export const answerOf = <T,>(query: { data: T | undefined; isPlaceholderData: boolean }): Answer<T> | null =>
  query.data === undefined ? null : { data: query.data, current: !query.isPlaceholderData };

/**
 * Layer 1 (read on first display): the core accepted-task metrics and the conditions changes.
 * The returned `ref` belongs on the layer's viewport wrapper.
 */
const coreOptions = (root: string, project: string | null, span: Span) =>
  resources.analysisView<CoreTasksView>(root, "tasks", { ...scope(project, span), view: "core" });

export function useCoreLayer(project: string | null, span: Span, scrollRoot: HTMLElement | null) {
  const root = useWorkspaceInfo(info => info.root);
  const taskOptions = coreOptions(root, project, span);
  const changeOptions = resources.analysisChanges(root, { ...scope(project, span), limit: "100" });
  const layer = useAnalysisLayer("core", scrollRoot, [taskOptions.queryKey, changeOptions.queryKey]);
  const tasks = useQuery({ ...taskOptions, ...layer.readOptions });
  const changes = useQuery({ ...changeOptions, ...layer.readOptions });
  return { ...layer, tasks, changes };
}

/** Layer 2 (read when it comes near the viewport): send-backs, questions, recommendations. */
export function useReworkLayer(project: string | null, span: Span, scrollRoot: HTMLElement | null) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<ReworkTasksView>(root, "tasks", { ...scope(project, span), view: "rework" });
  const layer = useAnalysisLayer("rework", scrollRoot, [options.queryKey]);
  const rework = useQuery({ ...options, ...layer.readOptions });
  return { ...layer, rework };
}

/** Layer 3 (read when near): the check and deliverable process view (cursor-paged) and turn activity. */
export function useProcessLayer(project: string | null, span: Span, scrollRoot: HTMLElement | null, order: CheckOrder = "firstNg") {
  const root = useWorkspaceInfo(info => info.root);
  const processOptions = resources.analysisProcess(root, { ...scope(project, span), order });
  const activityOptions = resources.analysisView<TurnsActivityView>(root, "turns", { ...scope(project, span), view: "activity" });
  const layer = useAnalysisLayer("process", scrollRoot, [processOptions.queryKey, activityOptions.queryKey]);
  const process = useInfiniteQuery({ ...processOptions, ...layer.readOptions });
  const activity = useQuery({ ...activityOptions, ...layer.readOptions });
  return { ...layer, process, activity };
}

/** Layer 4 (read when near): Run operations, waiting, and one usage dimensions axis (cursor-paged). */
export function useOperationsLayer(project: string | null, span: Span, scrollRoot: HTMLElement | null, by: DimensionBy = "model") {
  const root = useWorkspaceInfo(info => info.root);
  const operationsOptions = resources.analysisView<UsageOperationsView>(root, "usage", { ...scope(project, span), view: "operations" });
  const waitingOptions = resources.analysisView<WaitingTasksView>(root, "tasks", { ...scope(project, span), view: "waiting" });
  const dimensionOptions = resources.analysisDimensions(root, { ...scope(project, span), by });
  const layer = useAnalysisLayer("operations", scrollRoot, [operationsOptions.queryKey, waitingOptions.queryKey, dimensionOptions.queryKey]);
  const operations = useQuery({ ...operationsOptions, ...layer.readOptions });
  const waiting = useQuery({ ...waitingOptions, ...layer.readOptions });
  const dimensions = useInfiniteQuery({ ...dimensionOptions, ...layer.readOptions });
  return { ...layer, operations, waiting, dimensions };
}

/** On-demand check detail: read only while a check is selected. */
export function useCheckDetail(project: string | null, span: Span, check: string | null) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisCheck(root, { ...scope(project, span), check });
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, !!check) });
}

/** The query parameters of a drill-down selection, normalized to its source. */
export function drilldownQuery(selection: DrilldownSelection): Record<string, string | null> {
  const { source, tab, task, check, metric, cause, model, effort, subjectMissing, facet, by, key, decisionBy, decisionCode, decisionCause, decisionAspect } = normalizeDrill(selection);
  return {
    set: analysisDrillSources[source].set,
    source, tab, task, check, metric, cause,
    facet: facet ?? null, by: by ?? null, key: key ?? null,
    decisionBy: decisionBy ?? null, decisionCode: decisionCode ?? null, decisionCause: decisionCause ?? null, decisionAspect: decisionAspect ?? null,
    ...filterQuery({ model, effort }),
    subjectMissing: subjectMissing ? "true" : null,
    limit: selection.limit === undefined ? null : String(selection.limit),
  };
}

/** On-demand common drill-down (`analysis list --view drilldown`): read only while its panel is open. */
export function useDrilldown(project: string | null, span: Span, selection: DrilldownSelection | null) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisDrilldown(root, selection ? { ...scope(project, selection.days ?? span), ...drilldownQuery(selection) } : {});
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, !!selection) });
}
