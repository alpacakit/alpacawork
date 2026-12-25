/**
 * Analysis read codecs and schemas loaded on demand so startup never bundles
 * `@alpacawork/contract/analysis` until Analysis opens, TodayMarks fetches, or
 * persistence restores previously saved `analysis-view` slots.
 *
 * The view name and its `view=` query decide the exact schema; unrelated schemas are never
 * tried in a union. Cursor-paged views (`process`, `dimensions`, `drilldown`, and the task
 * list) are stored as infinite-query page envelopes.
 */
import type { QueryKey } from "@tanstack/react-query";
import type { z } from "zod";
import {
  analysisConditionChangesViewSchema,
  analysisDrilldownViewSchema,
  analysisTasksBreakdownViewSchema,
  analysisTasksCheckViewSchema,
  analysisTasksCoreViewSchema,
  analysisTasksProcessViewSchema,
  analysisTasksReworkViewSchema,
  analysisTasksViewSchema,
  analysisTasksWaitingViewSchema,
  analysisTurnsActivityViewSchema,
  analysisTurnsViewSchema,
  analysisUnitListSchema,
  analysisUsageBreakdownViewSchema,
  analysisUsageChoicesViewSchema,
  analysisUsageDimensionsViewSchema,
  analysisUsageHistoryBreakdownViewSchema,
  analysisUsageOperationsViewSchema,
  analysisUsageViewSchema,
} from "@alpacawork/contract/analysis";
import { pageReadCodec } from "@/data/read-model";

/** The raw response schemas a single page fetch parses, and the page-wrapped schemas persistence restores. */
export const analysisSchemas = {
  tasks: {
    full: analysisTasksViewSchema,
    breakdown: analysisTasksBreakdownViewSchema,
    core: analysisTasksCoreViewSchema,
    rework: analysisTasksReworkViewSchema,
    process: analysisTasksProcessViewSchema,
    waiting: analysisTasksWaitingViewSchema,
    check: analysisTasksCheckViewSchema,
  },
  usage: {
    full: analysisUsageViewSchema,
    breakdown: analysisUsageBreakdownViewSchema,
    historyBreakdown: analysisUsageHistoryBreakdownViewSchema,
    choices: analysisUsageChoicesViewSchema,
    operations: analysisUsageOperationsViewSchema,
    dimensions: analysisUsageDimensionsViewSchema,
  },
  turns: { list: analysisTurnsViewSchema, activity: analysisTurnsActivityViewSchema },
  list: { values: analysisUnitListSchema, drilldown: analysisDrilldownViewSchema },
  conditionChanges: analysisConditionChangesViewSchema,
} as const;

const viewCodecs = {
  tasks: {
    full: analysisSchemas.tasks.full,
    breakdown: pageReadCodec(analysisSchemas.tasks.breakdown),
    core: analysisSchemas.tasks.core,
    rework: analysisSchemas.tasks.rework,
    process: pageReadCodec(analysisSchemas.tasks.process),
    waiting: analysisSchemas.tasks.waiting,
    check: pageReadCodec(analysisSchemas.tasks.check),
  },
  usage: {
    full: analysisSchemas.usage.full,
    breakdown: pageReadCodec(analysisSchemas.usage.breakdown),
    historyBreakdown: analysisSchemas.usage.historyBreakdown,
    choices: pageReadCodec(analysisSchemas.usage.choices),
    operations: analysisSchemas.usage.operations,
    dimensions: pageReadCodec(analysisSchemas.usage.dimensions),
  },
  turns: { list: analysisSchemas.turns.list, activity: analysisSchemas.turns.activity },
  list: { values: pageReadCodec(analysisSchemas.list.values), drilldown: pageReadCodec(analysisSchemas.list.drilldown) },
  conditionChanges: analysisSchemas.conditionChanges,
} as const;

/** Pure resolver registered explicitly by `data/read-model.ts` once this module loads. */
export function resolveAnalysisViewCodec(key: QueryKey): z.ZodType | undefined {
  if (key.length !== 4) return;
  const [, , name, queryText] = key;
  if (typeof name !== "string" || typeof queryText !== "string") return;
  let view: string | null;
  try { view = new URLSearchParams(queryText).get("view"); } catch { return; }
  switch (name) {
    case "tasks":
      switch (view) {
        case null: return viewCodecs.tasks.full;
        case "breakdown": return viewCodecs.tasks.breakdown;
        case "core": return viewCodecs.tasks.core;
        case "rework": return viewCodecs.tasks.rework;
        case "process": return viewCodecs.tasks.process;
        case "waiting": return viewCodecs.tasks.waiting;
        case "check": return viewCodecs.tasks.check;
        default: return undefined;
      }
    case "usage":
      switch (view) {
        case "history":
        case "period":
        case null: return viewCodecs.usage.full;
        case "breakdown": return viewCodecs.usage.breakdown;
        case "history-breakdown": return viewCodecs.usage.historyBreakdown;
        case "choices": return viewCodecs.usage.choices;
        case "operations": return viewCodecs.usage.operations;
        case "dimensions": return viewCodecs.usage.dimensions;
        default: return undefined;
      }
    case "turns":
      switch (view) {
        case null: return viewCodecs.turns.list;
        case "activity": return viewCodecs.turns.activity;
        default: return undefined;
      }
    case "list":
      switch (view) {
        case null: return viewCodecs.list.values;
        case "drilldown": return viewCodecs.list.drilldown;
        default: return undefined;
      }
    case "condition-changes":
      return view === null ? viewCodecs.conditionChanges : undefined;
    default:
      return undefined;
  }
}

export { analysisConditionChangesViewSchema, analysisUnitListSchema };
