import { analysisDrillSources } from "@alpacawork/contract/analysis-place";
import type { AnalysisCheckOrder, AnalysisCompareBy } from "@alpacawork/contract/analysis-compare";
import type { ChangeDatesView, ChangeState, SettingKind } from "@alpacawork/contract/change-results";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { resources } from "@/data/resources";
import { useWorkspaceInfo } from "@/data/queries";
import { type Bucket, type CompareChoices, type CoreTasksView, type CostTasksView, type CostUsageView, type DimensionBy,
  type DrilldownSelection, type Group, type ProcessTasksView, type ReworkTasksView,
  type TasksView, type TurnsActivityView, type UsageHistoryBreakdownView,
  type UsageOperationsView, type UsageView, type WaitingTasksView } from "./contract";
import { filterQuery, type LaunchFilter } from "./series";
import type { PartRead } from "./parts";
import type { Arranged } from "./kept";
import { cardDays, normalizeDrill, spanQuery, type CardSpan, type CompareFilters, type ListPlace, type Span } from "./place";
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
/** Usage breakdown rows for an axis, cursor-paged for on-demand tables and row lookups. */
export function useUsageBreakdown(project: string | null, span: Span, bucket: Bucket | null, by: Group, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisUsageBreakdown(root, { ...scope(project, span), bucket, by, view: "breakdown" });
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, enabled) });
}
/** Single-page historical series and period-scoped group totals (`view=history-breakdown`, no breakdown rows). */
export function useUsageBreakdownHistory(project: string | null, span: Span, bucket: Bucket, by: Group,
  filter: LaunchFilter | null, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<UsageHistoryBreakdownView>(root, "usage", {
    ...scope(project, span), bucket, by, view: "history-breakdown", ...filterQuery(filter),
  });
  return useQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, enabled) });
}
/** Cursor-paged model or effort choices (`view=choices`, launch counts only) for filter selectors and stable colours. */
export function useUsageChoices(project: string | null, by: "model" | "effort", enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisUsageChoices(root, { ...scope(project, { period: "all" }), by, limit: "100" });
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, enabled) });
}

/** A list's tasks, put in order and searched by the server over every page. */
export function useUnitList(project: string | null, span: Span, list: ListPlace | null, { order, text }: Partial<Arranged> = {}) {
  const root = useWorkspaceInfo(info => info.root);
  // A list opened from a chart's bin is for that bin's days; one opened from a number, for the span.
  const days = list?.days ? scope(project, list.days) : scope(project, span);
  const input = list ? { ...days, ...filterQuery(list.filter), set: list.set, value: list.value, by: list.group, key: list.member, order: order ?? null, text: text || null, limit: String(LIST_PAGE) } : {};
  const options = resources.analysisList(root, input);
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, !!list) });
}

export const answerOf = <T,>(query: { data: T | undefined; isPlaceholderData: boolean }): Answer<T> | null =>
  query.data === undefined ? null : { data: query.data, current: !query.isPlaceholderData };

const coreOptions = (root: string, project: string | null, span: Span) =>
  resources.analysisView<CoreTasksView>(root, "tasks", { ...scope(project, span), view: "core" });

/** The accepted tasks' core numbers: the face's days on every tab, and what the trend opens with. */
export function useCore(project: string | null, span: Span) {
  const root = useWorkspaceInfo(info => info.root);
  const options = coreOptions(root, project, span);
  return useQuery({ ...options, ...useAnalysisReadOptions(options.queryKey) });
}

/** What the accepted tasks cost, day by day and by role. */
export function useTasksCost(project: string | null, span: Span) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<CostTasksView>(root, "tasks", { ...scope(project, span), view: "cost" });
  return useQuery({ ...options, ...useAnalysisReadOptions(options.queryKey) });
}

/** Send-backs, questions and the user's decisions on the accepted tasks. */
export function useRework(project: string | null, span: Span, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<ReworkTasksView>(root, "tasks", { ...scope(project, span), view: "rework" });
  return useQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, enabled) });
}

/** What every Run of the days cost, by model and role; read when near unless `eager`. */
export function useUsageCost(project: string | null, span: Span, scrollRoot: HTMLElement | null, eager = false) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<CostUsageView>(root, "usage", { ...scope(project, span), view: "cost" });
  const layer = useAnalysisLayer(scrollRoot, [options.queryKey], eager);
  return { ref: layer.ref, usage: useQuery({ ...options, ...layer.readOptions }) };
}

/** The tasks waiting for the user now (read when near). */
export function useWaiting(project: string | null, span: Span, scrollRoot: HTMLElement | null) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<WaitingTasksView>(root, "tasks", { ...scope(project, span), view: "waiting" });
  const layer = useAnalysisLayer(scrollRoot, [options.queryKey]);
  return { ref: layer.ref, waiting: useQuery({ ...options, ...layer.readOptions }) };
}

/** The checks' counts, revised deliverables and the owners' decisions on their members' results. */
export function useProcess(project: string | null, span: Span) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<ProcessTasksView>(root, "tasks", { ...scope(project, span), view: "process" });
  return useQuery({ ...options, ...useAnalysisReadOptions(options.queryKey) });
}

/** Turns by the Runs each launched. */
export function useTurnActivity(project: string | null, span: Span) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<TurnsActivityView>(root, "turns", { ...scope(project, span), view: "activity" });
  return useQuery({ ...options, ...useAnalysisReadOptions(options.queryKey) });
}

/** The launches by day, with what failed and what was spent in vain (read when near). */
export function useOperations(project: string | null, span: Span, scrollRoot: HTMLElement | null) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<UsageOperationsView>(root, "usage", { ...scope(project, span), view: "operations" });
  const layer = useAnalysisLayer(scrollRoot, [options.queryKey]);
  return { ref: layer.ref, operations: useQuery({ ...options, ...layer.readOptions }) };
}

/** One axis of the breakdown (model, skill, tool, …), cursor-paged. */
export function useDimensions(project: string | null, span: Span, by: DimensionBy) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisDimensions(root, { ...scope(project, span), by });
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey) });
}

/** The filters a comparison counts by; each tab passes only those that mean something to it. */
export type CompareQuery = { by: AnalysisCompareBy; key?: string } & Omit<CompareFilters, "reviewers" | "change">
  & { order?: AnalysisCheckOrder; firstOnly?: string; limit?: string };

/** Accepted work grouped by one thing that can be chosen (`analysis compare`), cursor-paged. */
export function useCompare(project: string | null, span: Span, query: CompareQuery | null) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisCompare(root, query ? { ...scope(project, span), ...query } : {});
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, !!query) });
}

/** What each filter can be set to in these days (`analysis compare --view choices`), read once for every tab when first `needed`. */
export function useCompareChoices(project: string | null, span: Span, needed: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisView<CompareChoices>(root, "compare", { ...scope(project, span), view: "choices" });
  return useQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, needed) });
}

export type ChangeQuery = { kind?: SettingKind; target?: string; state?: readonly ChangeState[]; limit: string };
/** The changes of the settings in the days, a page at a time: those of one kind, of one setting or in one state. */
export function useChangeList(project: string | null, span: Span, query: ChangeQuery | null) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisChangeResults(root, query ? { ...scope(project, span), ...query } : {});
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, !!query) });
}
/** The changes of one setting (none while it is not known). */
export const useChangesOf = (project: string | null, span: Span, kind: SettingKind, target: string | undefined) =>
  useChangeList(project, span, target ? { kind, target, limit: "10" } : null);

/**
 * When the settings of these kinds changed in the days (`analysis change-results --view dates`). The pages are read on
 * to the last: a chart's marks need the whole. Until then the read has no answer.
 */
export function useChangeDates(project: string | null, span: Span, kind: readonly SettingKind[], enabled = true): PartRead<AllChanges> {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisChangeDates(root, { ...scope(project, span), kind, limit: "100" });
  const query = useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, enabled) });
  const { data, hasNextPage, isFetching, isError, isFetchNextPageError, isPlaceholderData, fetchNextPage, refetch, error } = query;
  useEffect(() => { if (hasNextPage && !isFetching && !isError && !isPlaceholderData) void fetchNextPage(); },
    [hasNextPage, isFetching, isError, isPlaceholderData, fetchNextPage, data]);
  const whole = useMemo(() => data && !hasNextPage
    ? { head: data.pages[0]!.head, historyFrom: data.pages[0]!.historyFrom, changes: data.pages.flatMap(page => page.changes) } : undefined, [data, hasNextPage]);
  return { data: whole, isPlaceholderData, isError: isError || isFetchNextPageError, error,
    refetch: () => isFetchNextPageError ? fetchNextPage() : refetch() };
}
type AllChanges = Pick<ChangeDatesView, "head" | "historyFrom" | "changes">;

/** One change: what it changed, and the work counted before and after it. */
export function useChangeResult(project: string | null, change: string | null) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisChangeResult(root, change ? { project, change } : {});
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, !!change) });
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
export function useDrilldown(project: string | null, span: Span, selection: DrilldownSelection | null, { order, text }: Partial<Arranged> = {}) {
  const root = useWorkspaceInfo(info => info.root);
  const options = resources.analysisDrilldown(root, selection ? { ...scope(project, selection.days ?? span), ...drilldownQuery(selection), order: order ?? null, text: text || null } : {});
  return useInfiniteQuery({ ...options, ...useAnalysisReadOptions(options.queryKey, !!selection) });
}
