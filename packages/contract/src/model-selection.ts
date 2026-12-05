import { z } from 'zod';
import { runIdSchema } from './fields.js';

export const CONFIGURED_MODEL_EVIDENCE_DAYS = 30;
export const MODEL_SELECTION = { window: 10, minimum: 3, passRate: 0.8, passesBeforeTrial: 9 } as const;

export const requestStageSchema = z.enum(['research', 'design', 'build', 'fix', 'review', 'write']);
export type RequestStage = z.infer<typeof requestStageSchema>;

export const modelPassesSchema = z.strictObject({
  count: z.number().int().nonnegative(),
  rate: z.number().min(0).max(1).nullable(),
});

export const modelSelectionSchema = z.strictObject({
  model: z.string().nullable(),
  effort: z.string().nullable(),
  reason: z.enum(['starting_point', 'current', 'trial', 'review', 'unavailable', 'no_ladder', 'disabled', 'error']),
  evidence: modelPassesSchema,
  catalogVersion: z.number().int().positive().nullable(),
});
export type ModelSelection = z.infer<typeof modelSelectionSchema>;

/** The reason recorded when the request started this conversation. */
export const requestModelChoiceSchema = z.strictObject({
  stage: requestStageSchema,
  selection: modelSelectionSchema.pick({ model: true, effort: true, reason: true, evidence: true }).extend({
    model: z.string().min(1),
    reason: z.enum(['starting_point', 'current', 'trial', 'review', 'unavailable']),
  }),
});
export type RequestModelChoice = z.infer<typeof requestModelChoiceSchema>;

/** Runs referred to by History, without live activity or launch configuration. */
export const historyModelRunsSchema = z.record(runIdSchema, z.strictObject({
  agent: z.string(), modelId: z.string().nullable(), effort: z.string().nullable(), modelChoice: requestModelChoiceSchema,
}));
export type HistoryModelRuns = z.infer<typeof historyModelRunsSchema>;
