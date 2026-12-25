/**
 * Analysis read codecs and schemas loaded on demand so startup never bundles
 * `@alpacawork/contract/analysis` until Analysis opens, TodayMarks fetches, or
 * persistence restores previously saved `analysis-view` slots.
 *
 * The view name and its `view=` query decide the exact schema; unrelated schemas are never
 * tried in a union. Cursor-paged views (`dimensions`, `drilldown`, and the task
 * list) are stored as infinite-query page envelopes.
 */
import type { QueryKey } from "@tanstack/react-query";
import type { z } from "zod";
import { analysisCompareChoicesSchema, analysisCompareViewSchema } from "@alpacawork/contract/analysis-compare";
import { changeDatesViewSchema, changeResultDetailSchema, changeResultsViewSchema } from "@alpacawork/contract/change-results";
import {
  analysisDrilldownViewSchema,
  analysisTasksBreakdownViewSchema,
  analysisTasksCheckViewSchema,
  analysisTasksCoreViewSchema,
  analysisTasksCostViewSchema,
  analysisTasksProcessViewSchema,
  analysisTasksReworkViewSchema,
  analysisTasksViewSchema,
  analysisTasksWaitingViewSchema,
  analysisTurnsActivityViewSchema,
  analysisTurnsViewSchema,
  analysisUnitListSchema,
  analysisUsageBreakdownViewSchema,
  analysisUsageChoicesViewSchema,
  analysisUsageCostViewSchema,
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
    cost: analysisTasksCostViewSchema,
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
    cost: analysisUsageCostViewSchema,
    operations: analysisUsageOperationsViewSchema,
    dimensions: analysisUsageDimensionsViewSchema,
  },
  turns: { list: analysisTurnsViewSchema, activity: analysisTurnsActivityViewSchema },
  list: { values: analysisUnitListSchema, drilldown: analysisDrilldownViewSchema },
  compare: { rows: analysisCompareViewSchema, choices: analysisCompareChoicesSchema },
  changeResults: { list: changeResultsViewSchema, dates: changeDatesViewSchema, detail: changeResultDetailSchema },
} as const;

const viewCodecs = {
  tasks: {
    full: analysisSchemas.tasks.full,
    breakdown: pageReadCodec(analysisSchemas.tasks.breakdown),
    core: analysisSchemas.tasks.core,
    cost: analysisSchemas.tasks.cost,
    rework: analysisSchemas.tasks.rework,
    process: analysisSchemas.tasks.process,
    waiting: analysisSchemas.tasks.waiting,
    check: pageReadCodec(analysisSchemas.tasks.check),
  },
  usage: {
    full: analysisSchemas.usage.full,
    breakdown: pageReadCodec(analysisSchemas.usage.breakdown),
    historyBreakdown: analysisSchemas.usage.historyBreakdown,
    choices: pageReadCodec(analysisSchemas.usage.choices),
    cost: analysisSchemas.usage.cost,
    operations: analysisSchemas.usage.operations,
    dimensions: pageReadCodec(analysisSchemas.usage.dimensions),
  },
  turns: { list: analysisSchemas.turns.list, activity: analysisSchemas.turns.activity },
  list: { values: pageReadCodec(analysisSchemas.list.values), drilldown: pageReadCodec(analysisSchemas.list.drilldown) },
  compare: { rows: pageReadCodec(analysisSchemas.compare.rows), choices: analysisSchemas.compare.choices },
  changeResults: { list: pageReadCodec(analysisSchemas.changeResults.list), dates: pageReadCodec(analysisSchemas.changeResults.dates), detail: pageReadCodec(analysisSchemas.changeResults.detail) },
} as const;

/** Pure resolver registered explicitly by `data/read-model.ts` once this module loads. */
export function resolveAnalysisViewCodec(key: QueryKey): z.ZodType | undefined {
  if (key.length !== 4) return;
  const [, , name, queryText] = key;
  if (typeof name !== "string" || typeof queryText !== "string") return;
  const query = new URLSearchParams(queryText), view = query.get("view");
  switch (name) {
    case "tasks":
      switch (view) {
        case null: return viewCodecs.tasks.full;
        case "breakdown": return viewCodecs.tasks.breakdown;
        case "core": return viewCodecs.tasks.core;
        case "cost": return viewCodecs.tasks.cost;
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
        case "cost": return viewCodecs.usage.cost;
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
    case "compare":
      switch (view) {
        case null: return viewCodecs.compare.rows;
        case "choices": return viewCodecs.compare.choices;
        default: return undefined;
      }
    case "change-results":
      switch (view) {
        case null: return query.has("change") ? viewCodecs.changeResults.detail : viewCodecs.changeResults.list;
        case "dates": return viewCodecs.changeResults.dates;
        default: return undefined;
      }
    default:
      return undefined;
  }
}

export { analysisUnitListSchema };
