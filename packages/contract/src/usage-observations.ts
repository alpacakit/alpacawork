import { z } from 'zod';
import { TOKEN_COUNTER_KEYS, tokenCountersSchema, type TokenCounters } from './run-contract.js';
import { RUN_TOOL_ID_LIMIT } from './work-contract.js';

export const partialTokenCountersSchema = tokenCountersSchema.extend({
  input: tokenCountersSchema.shape.input.nullable(),
  cacheRead: tokenCountersSchema.shape.cacheRead.nullable(),
  cacheWrite: tokenCountersSchema.shape.cacheWrite.nullable(),
  output: tokenCountersSchema.shape.output.nullable(),
});
export type PartialTokenCounters = z.infer<typeof partialTokenCountersSchema>;

export function partialTokenCounters(values: Record<keyof TokenCounters, unknown>): PartialTokenCounters {
  return Object.fromEntries(TOKEN_COUNTER_KEYS.map(key => {
    const count = tokenCountersSchema.shape[key].safeParse(values[key]);
    return [key, count.success ? count.data : null];
  })) as PartialTokenCounters;
}

const id = z.string().min(1).max(RUN_TOOL_ID_LIMIT);
export const usageObservationId = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= RUN_TOOL_ID_LIMIT ? value : null;
const time = z.iso.datetime({ offset: true });
export const usageTimestamp = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return typeof value === 'string' && time.safeParse(value).success ? value : null;
};

export const usageObservationSchema = z.strictObject({
  unit: z.enum(['call', 'notification']),
  id,
  parentId: id.nullable(),
  time: z.strictObject({ at: time, source: z.enum(['provider', 'notification']), since: time.nullable() }).nullable(),
  counters: partialTokenCountersSchema,
  final: z.boolean(),
  scope: z.enum(['run', 'outside']),
  reason: z.enum(['missing_counters', 'incomplete_call', 'baseline_missing', 'counter_reset', 'restored',
    'child_thread', 'outside_turn', 'interrupted', 'missing_time']).nullable(),
  stepIds: z.array(id),
});
export type UsageObservation = z.infer<typeof usageObservationSchema>;

export const runUsageEvidenceSchema = z.strictObject({
  observations: z.array(usageObservationSchema),
  issues: z.array(z.enum(['no_observations', 'output_missing', 'output_unreadable', 'output_too_large', 'session_mismatch', 'transcript_unavailable', 'limit'])),
});
export type RunUsageEvidence = z.infer<typeof runUsageEvidenceSchema>;

