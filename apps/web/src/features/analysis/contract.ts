import {
  analysisChangesViewSchema, analysisDrilldownViewSchema, analysisTasksBreakdownViewSchema, analysisTasksCheckViewSchema,
  analysisTasksCoreViewSchema, analysisTasksProcessViewSchema, analysisTasksReworkViewSchema, analysisTasksViewSchema,
  analysisTasksWaitingViewSchema, analysisTurnsActivityViewSchema, analysisUnitListSchema, analysisUsageBreakdownViewSchema,
  analysisUsageDimensionsViewSchema, analysisUsageOperationsViewSchema, analysisUsageViewSchema,
  type AnalysisBucket, type AnalysisChangesView, type AnalysisDrilldownView, type AnalysisHead, type AnalysisLane,
  type AnalysisListRow, type AnalysisTaskCounts, type AnalysisTasksBreakdownView, type AnalysisTasksCheckView,
  type AnalysisTasksCoreView, type AnalysisTasksProcessView, type AnalysisTasksReworkView, type AnalysisTasksView,
  type AnalysisTasksWaitingView, type AnalysisTurnsActivityView, type AnalysisUnitList, type AnalysisUsageBreakdownView,
  type AnalysisUsageCounts, type AnalysisUsageDimensionsView, type AnalysisUsageOperationsView, type AnalysisUsageView,
} from "@alpacawork/contract/analysis";
import type { SeriesBy } from "./series";
export { CHECK_ORDERS, DIMENSION_BYS, DRILL_SOURCES, DRILL_TABS, FAILURE_CAUSES, LIST_SETS, PERIODS, TASK_GROUPS, USAGE_GROUPS,
  type CheckOrder, type DimensionBy, type DrillSource, type DrillTab, type DrilldownSelection, type FailureCause, type Group,
  type ListSet, type ListValue, type Period } from "./place";

/*
 * What the analysis commands answer (`analysis tasks`, `analysis usage`, `analysis turns`, `analysis list`,
 * `analysis changes`), as the screen reads them. The screen writes these numbers as they come and never counts them again.
 */
export const tasksViewSchema = analysisTasksViewSchema;
export const changesViewSchema = analysisChangesViewSchema;
export const usageViewSchema = analysisUsageViewSchema;
export const tasksBreakdownSchema = analysisTasksBreakdownViewSchema;
export const usageBreakdownSchema = analysisUsageBreakdownViewSchema;
export const unitListSchema = analysisUnitListSchema;
export const coreTasksSchema = analysisTasksCoreViewSchema;
export const reworkTasksSchema = analysisTasksReworkViewSchema;
export const processTasksSchema = analysisTasksProcessViewSchema;
export const waitingTasksSchema = analysisTasksWaitingViewSchema;
export const checkTasksSchema = analysisTasksCheckViewSchema;
export const turnsActivitySchema = analysisTurnsActivityViewSchema;
export const usageOperationsSchema = analysisUsageOperationsViewSchema;
export const usageDimensionsSchema = analysisUsageDimensionsViewSchema;
export const drilldownSchema = analysisDrilldownViewSchema;
export type TasksView = AnalysisTasksView;
export type ChangesView = AnalysisChangesView;
export type Lane = AnalysisLane;
export type UsageView = AnalysisUsageView;
export type UsageBreakdownView = AnalysisUsageBreakdownView;
export type TasksBreakdownView = AnalysisTasksBreakdownView;
export type CoreTasksView = AnalysisTasksCoreView;
export type ReworkTasksView = AnalysisTasksReworkView;
export type ProcessTasksView = AnalysisTasksProcessView;
export type WaitingTasksView = AnalysisTasksWaitingView;
export type CheckTasksView = AnalysisTasksCheckView;
export type TurnsActivityView = AnalysisTurnsActivityView;
export type UsageOperationsView = AnalysisUsageOperationsView;
export type UsageDimensionsView = AnalysisUsageDimensionsView;
export type DrilldownView = AnalysisDrilldownView;
/** The launches by model or by effort, as a breakdown alone gives them: what the launches row draws. */
export type UsageSeriesView = { head: AnalysisHead; by: SeriesBy; filters: UsageBreakdownView["breakdown"]["filters"]; total: number;
  groups: { key: string; label: string; value: string | null; total: number }[];
  points: { from: string; to: string; total: number; counts: [number, number][] }[] };
export type UnitList = AnalysisUnitList;
export type ListRow = AnalysisListRow;
export type TaskCounts = AnalysisTaskCounts;
export type UsageCounts = AnalysisUsageCounts;
export type Head = AnalysisHead;
export type Bucket = AnalysisBucket;
