import { analysisChangesViewSchema, analysisStatsViewSchema, analysisTasksBreakdownViewSchema, analysisTasksViewSchema, analysisUsageBreakdownViewSchema, analysisUnitListSchema, analysisUsageViewSchema,
  type AnalysisBucket, type AnalysisHead, type AnalysisListRow, type AnalysisStatsDay, type AnalysisStatsDetail, type AnalysisStatsFirstOk, type AnalysisStatsModel, type AnalysisStatsRecord, type AnalysisStatsRow, type AnalysisStatsView, type AnalysisTaskCounts, type AnalysisTasksView,
  type AnalysisUnitList, type AnalysisChangesView, type AnalysisLane, type AnalysisUsageCounts, type AnalysisUsageView, type AnalysisUsageBreakdownView } from "@alpacawork/contract/analysis";
import type { SeriesBy } from "./series";
export { LIST_SETS, PERIODS, TASK_GROUPS, USAGE_GROUPS, type Group, type ListSet, type ListValue, type Period } from "./place";

/*
 * What the analysis commands answer (`analysis tasks`, `analysis usage`, `analysis list`, `analysis changes`), as the
 * screen reads them. The screen writes these numbers as they come and never counts them again.
 */
export const tasksViewSchema = analysisTasksViewSchema;
export const changesViewSchema = analysisChangesViewSchema;
export const usageViewSchema = analysisUsageViewSchema;
export const tasksBreakdownSchema = analysisTasksBreakdownViewSchema;
export const usageBreakdownSchema = analysisUsageBreakdownViewSchema;
export const unitListSchema = analysisUnitListSchema;
export const statsViewSchema = analysisStatsViewSchema;
export type StatsView = AnalysisStatsView;
export type StatsRow = AnalysisStatsRow;
export type StatsDetail = AnalysisStatsDetail;
export type StatsModel = AnalysisStatsModel;
export type StatsFirstOk = AnalysisStatsFirstOk;
export type StatsDay = AnalysisStatsDay;
export type StatsRecord = AnalysisStatsRecord;
export type TasksView = AnalysisTasksView;
export type ChangesView = AnalysisChangesView;
export type Lane = AnalysisLane;
export type UsageView = AnalysisUsageView;
export type UsageBreakdownView = AnalysisUsageBreakdownView;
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
