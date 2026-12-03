import { analysisChecksViewSchema, type AnalysisChecksView, analysisScopeFindingsViewSchema, analysisAtViewSchema, analysisPeriodSchema, type AnalysisPeriod, analysisChangesViewSchema, analysisFindingsViewSchema, analysisTraceViewSchema, analysisTasksBreakdownViewSchema, analysisTasksViewSchema, analysisUsageBreakdownViewSchema, analysisUnitListSchema, analysisUnitValuesSchema, analysisUsageViewSchema,
  type AnalysisBucket, type AnalysisHead, type AnalysisListRow, type AnalysisTaskCounts, type AnalysisTasksView,
  type AnalysisUnitList, type AnalysisTraceView, type AnalysisFindingsView, type AnalysisAtView, type AnalysisChangesView, type AnalysisSpan, type AnalysisMark, type AnalysisFinding, type AnalysisLane, type AnalysisUnitValues, type AnalysisUsageCounts, type AnalysisUsageView } from "@alpacawork/contract/analysis";
import type { AnalysisUsageBreakdownView } from "@alpacawork/contract/analysis";
import type { SeriesBy } from "./series";
import type { analysisBreakdownKeys } from "@alpacawork/contract/analysis";
export type AnalysisBreakdownKeys = typeof analysisBreakdownKeys[number];

/*
 * What the analysis commands answer (`analysis tasks`, `analysis usage`, `analysis list`, `analysis task`), as the
 * screen reads them. The screen writes these numbers as they come and never counts them again.
 */
export const tasksViewSchema = analysisTasksViewSchema;
export const traceViewSchema = analysisTraceViewSchema;
export const findingsViewSchema = analysisFindingsViewSchema;
export const scopeFindingsViewSchema = analysisScopeFindingsViewSchema;
export type ScopeFindingsView = import("@alpacawork/contract/analysis").AnalysisScopeFindingsView;
export const atViewSchema = analysisAtViewSchema;
export const changesViewSchema = analysisChangesViewSchema;
export const checksViewSchema = analysisChecksViewSchema;
export type ChecksView = AnalysisChecksView;
export const usageViewSchema = analysisUsageViewSchema;
export const tasksBreakdownSchema = analysisTasksBreakdownViewSchema;
export const usageBreakdownSchema = analysisUsageBreakdownViewSchema;
export const unitListSchema = analysisUnitListSchema;
export const unitValuesSchema = analysisUnitValuesSchema;
export type TasksView = AnalysisTasksView;
export type TraceView = AnalysisTraceView;
export type FindingsView = AnalysisFindingsView;
export type AtView = AnalysisAtView;
export type ChangesView = AnalysisChangesView;
export type TraceSpan = AnalysisSpan;
export type TraceMark = AnalysisMark;
export type Finding = AnalysisFinding;
export type Lane = AnalysisLane;
export type UsageView = AnalysisUsageView;
export type UsageBreakdownView = AnalysisUsageBreakdownView;
/** The launches by model or by effort, as a breakdown alone gives them: what the launches row draws. */
export type UsageSeriesView = { head: AnalysisHead; by: SeriesBy; filters: UsageBreakdownView["breakdown"]["filters"]; total: number;
  groups: { key: string; label: string; value: string | null; total: number }[];
  points: { from: string; to: string; total: number; counts: [number, number][] }[] };
export type UnitList = AnalysisUnitList;
export type ListRow = AnalysisListRow;
export type UnitValues = AnalysisUnitValues;
export type TaskCounts = AnalysisTaskCounts;
export type UsageCounts = AnalysisUsageCounts;
export type Head = AnalysisHead;
export type Bucket = AnalysisBucket;

export const PERIODS = analysisPeriodSchema.options;
export type Period = AnalysisPeriod;
export const TASK_GROUPS = ["model", "agent", "project"] as const;
export const USAGE_GROUPS = ["model", "agent", "skill", "tool", "mcp", "effort"] as const;
export type Group = typeof TASK_GROUPS[number] | typeof USAGE_GROUPS[number];
export const LIST_SETS = ["passed", "reworked", "stopped", "accepted", "finished", "used"] as const;
export type ListSet = typeof LIST_SETS[number];
export const TASK_VALUES = ["lead", "submits", "questions", "prs", "you", "ai", "other"] as const;
export const USAGE_VALUES = ["launches", "runMs", "newConversations", "tokens", "output", "input", "cache", "calls"] as const;
export type ListValue = typeof TASK_VALUES[number] | typeof USAGE_VALUES[number];
