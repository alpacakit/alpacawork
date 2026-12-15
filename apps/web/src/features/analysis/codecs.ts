/**
 * Analysis read codecs and schemas loaded on demand so startup never bundles
 * `@alpacawork/contract/analysis` until Analysis opens, TodayMarks fetches, or
 * persistence restores previously saved `analysis-view` slots.
 */
import type { QueryKey } from "@tanstack/react-query";
import { z } from "zod";
import {
  analysisChangesViewSchema,
  analysisStatsViewSchema,
  analysisTasksBreakdownViewSchema,
  analysisTasksViewSchema,
  analysisUnitListSchema,
  analysisUsageBreakdownViewSchema,
  analysisUsageViewSchema,
} from "@alpacawork/contract/analysis";
import { pageReadCodec } from "@/data/read-model";

const analysisViews = {
  tasks: z.union([analysisTasksViewSchema, analysisTasksBreakdownViewSchema]),
  usage: z.union([analysisUsageViewSchema, analysisUsageBreakdownViewSchema]),
  list: pageReadCodec(analysisUnitListSchema),
  changes: analysisChangesViewSchema,
  stats: analysisStatsViewSchema,
  "stats-pages": pageReadCodec(analysisStatsViewSchema),
};

/** Pure resolver registered explicitly by `data/read-model.ts` once this module loads. */
export function resolveAnalysisViewCodec(key: QueryKey): z.ZodType | undefined {
  const id = key[2];
  return key.length === 4 && typeof id === "string" && Object.hasOwn(analysisViews, id)
    ? analysisViews[id as keyof typeof analysisViews]
    : undefined;
}

export { analysisChangesViewSchema, analysisStatsViewSchema, analysisUnitListSchema };
