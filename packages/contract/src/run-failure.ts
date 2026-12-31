/** Browser-safe diagnostic from a failed Run's launch or the agent's machine error events. */
import { z } from 'zod';
import type { LimitWindow } from './agent-limits.js';

export const runErrorCauseSchema = z.enum(['model_capacity', 'weekly_limit', 'session_limit', 'model_limit', 'usage_limit', 'agent_unavailable', 'signed_out']);
export const runAvailabilitySchema = z.object({
  cause: runErrorCauseSchema,
  /** When a usage limit lifts, as the agent reported it. */
  resetsAt: z.iso.datetime({ offset: true }).optional(),
  /** The command that signs a signed-out agent in. */
  signIn: z.string().min(1).optional(),
}).strict();
export type RunAvailability = z.infer<typeof runAvailabilitySchema>;
export const RUN_FAILURE_MESSAGE_LIMIT = 2000;
export const runFailureSchema = runAvailabilitySchema.partial({ cause: true }).extend({
  message: z.string().min(1).max(RUN_FAILURE_MESSAGE_LIMIT),
});
export type RunFailure = z.infer<typeof runFailureSchema>;

const failureKinds = {
  model_capacity: 'unavailable',
  weekly_limit: 'limit',
  session_limit: 'limit',
  model_limit: 'limit',
  usage_limit: 'limit',
  agent_unavailable: 'unavailable',
  signed_out: 'unavailable',
} as const satisfies Record<RunAvailability['cause'], 'limit' | 'unavailable'>;

export const runFailureKind = (cause: RunAvailability['cause']) => failureKinds[cause];

type UsageLimit = Pick<LimitWindow, 'kind' | 'resetsAt'> & { modelScoped: boolean };

/** Classify a confirmed usage rejection from the scope and window the provider identifies. */
export function usageLimitAvailability(limit?: UsageLimit): RunAvailability {
  const { kind, modelScoped, resetsAt } = limit ?? {};
  const cause = modelScoped ? 'model_limit' : kind === 'session' ? 'session_limit' : kind === 'weekly' ? 'weekly_limit' : 'usage_limit';
  return { cause, ...(resetsAt ? { resetsAt } : {}) };
}
