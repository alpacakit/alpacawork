import type {
  AnalysisBucket, AnalysisConditionChangesView, AnalysisDrilldownView, AnalysisHead, AnalysisListRow,
  AnalysisTasksBreakdownView, AnalysisTasksCoreView, AnalysisTasksProcessView,
  AnalysisTasksReworkView, AnalysisTasksView, AnalysisTasksWaitingView, AnalysisTurnsActivityView,
  AnalysisUnitList, AnalysisUsageBreakdownView, AnalysisUsageChoice, AnalysisUsageChoicesView,
  AnalysisUsageCounts, AnalysisUsageDimensionsView, AnalysisUsageHistoryBreakdownView,
  AnalysisUsageOperationsView, AnalysisUsageView,
} from "@alpacawork/contract/analysis";
export type { CheckOrder, DimensionBy, DrilldownSelection, Group, ListSet, ListValue } from "./place";

/*
 * What the analysis commands answer (`analysis tasks`, `analysis usage`, `analysis turns`, `analysis list`,
 * `analysis condition-changes`), as the screen reads them. The screen writes these numbers as they come and never counts them again.
 */
export type TasksView = AnalysisTasksView;
export type ConditionChangesView = AnalysisConditionChangesView;
export type UsageView = AnalysisUsageView;
export type UsageBreakdownView = AnalysisUsageBreakdownView;
export type UsageHistoryBreakdownView = AnalysisUsageHistoryBreakdownView;
export type UsageChoicesView = AnalysisUsageChoicesView;
export type UsageChoice = AnalysisUsageChoice;
export type TasksBreakdownView = AnalysisTasksBreakdownView;
export type CoreTasksView = AnalysisTasksCoreView;
export type ReworkTasksView = AnalysisTasksReworkView;
export type ProcessTasksView = AnalysisTasksProcessView;
export type WaitingTasksView = AnalysisTasksWaitingView;
export type TurnsActivityView = AnalysisTurnsActivityView;
export type UsageOperationsView = AnalysisUsageOperationsView;
export type UsageDimensionsView = AnalysisUsageDimensionsView;
export type DrilldownView = AnalysisDrilldownView;
export type UnitList = AnalysisUnitList;
export type ListRow = AnalysisListRow;
export type UsageCounts = AnalysisUsageCounts;
export type Head = AnalysisHead;
export type Bucket = AnalysisBucket;
