import { z } from 'zod';
import { TOKEN_COUNTER_KEYS, tokenCountersSchema, type RunUsage, type TokenCounters } from './run-contract.js';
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

type Reconciliation = {
  observed: number | null;
  run: number | null;
  unallocated: number | null;
  reason: 'run_total_missing' | 'includes_earlier' | 'observed_exceeds_total' | null;
};

/** A signed residual keeps discrepancies visible. Earlier Runs' tokens cannot establish this Run's total. */
export function reconcileRunUsage(evidence: RunUsageEvidence, usage: Pick<RunUsage, 'run' | 'includesEarlier'> | null):
  Record<keyof TokenCounters, Reconciliation> {
  return Object.fromEntries(TOKEN_COUNTER_KEYS.map(key => {
    let observed = 0;
    for (const row of evidence.observations) {
      if (row.scope === 'run' && row.final) observed += row.counters[key] ?? 0;
    }
    const run = usage?.includesEarlier ? null : usage?.run?.[key] ?? null;
    const observedCount = Number.isSafeInteger(observed) ? observed : null;
    const unallocated = run === null || observedCount === null ? null : run - observedCount;
    const reason = usage?.includesEarlier ? 'includes_earlier' : run === null ? 'run_total_missing'
      : observedCount === null || observedCount > run ? 'observed_exceeds_total' : null;
    return [key, { observed: observedCount, run, unallocated, reason }];
  })) as Record<keyof TokenCounters, Reconciliation>;
}
