/**
 * Analysis read codecs and schemas registered on demand so startup never bundles
 * `@alpacawork/contract/analysis` until Analysis opens, TodayMarks fetches, or
 * persistence restores previously saved `analysis-view` slots.
 */
import { z } from "zod";
import {
  analysisChangesViewSchema,
  analysisTasksBreakdownViewSchema,
  analysisTasksViewSchema,
  analysisUnitListSchema,
  analysisUsageBreakdownViewSchema,
  analysisUsageViewSchema,
} from "@alpacawork/contract/analysis";
import { pageReadCodec, registerReadCodecKind } from "@/data/read-model";

const analysisViews = {
  tasks: z.union([analysisTasksViewSchema, analysisTasksBreakdownViewSchema]),
  usage: z.union([analysisUsageViewSchema, analysisUsageBreakdownViewSchema]),
  list: pageReadCodec(analysisUnitListSchema),
  changes: analysisChangesViewSchema,
};

registerReadCodecKind("analysis-view", (key) => {
  const id = key[2];
  return key.length === 4 && typeof id === "string" && Object.hasOwn(analysisViews, id)
    ? analysisViews[id as keyof typeof analysisViews]
    : undefined;
});

export { analysisChangesViewSchema, analysisUnitListSchema };
