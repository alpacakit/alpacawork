/** Browser-safe diagnostic from a failed Run's launch or the agent's machine error events. */
import { z } from 'zod';
import type { LimitWindow } from './agent-limits.js';

export const runErrorCauseSchema = z.enum(['model_capacity', 'weekly_limit', 'session_limit', 'model_limit', 'usage_limit', 'agent_unavailable']);
export const runAvailabilitySchema = z.object({
  cause: runErrorCauseSchema,
  resetsAt: z.iso.datetime({ offset: true }).optional(),
}).strict();
export type RunAvailability = z.infer<typeof runAvailabilitySchema>;
export const RUN_FAILURE_MESSAGE_LIMIT = 2000;
export const runFailureSchema = z.object({
  cause: runErrorCauseSchema.optional(),
  /** When a usage limit lifts, as the agent reported it. */
  resetsAt: z.iso.datetime({ offset: true }).optional(),
  message: z.string().min(1).max(RUN_FAILURE_MESSAGE_LIMIT),
}).strict();
export type RunFailure = z.infer<typeof runFailureSchema>;

const failureKinds = {
  model_capacity: 'unavailable',
  weekly_limit: 'limit',
  session_limit: 'limit',
  model_limit: 'limit',
  usage_limit: 'limit',
  agent_unavailable: 'unavailable',
} as const satisfies Record<RunAvailability['cause'], 'limit' | 'unavailable'>;

export const runFailureKind = (cause: RunAvailability['cause']) => failureKinds[cause];

type UsageLimit = Pick<LimitWindow, 'kind' | 'resetsAt'> & { modelScoped: boolean };

export function usageLimitFromWindow({ kind, model, resetsAt }: LimitWindow): UsageLimit {
  return { kind, modelScoped: model !== null, resetsAt };
}

/** Classify a confirmed usage rejection from the scope and window the provider identifies. */
export function usageLimitAvailability(limit?: UsageLimit): RunAvailability {
  const { kind, modelScoped, resetsAt } = limit ?? {};
  const cause = modelScoped ? 'model_limit' : kind === 'session' ? 'session_limit' : kind === 'weekly' ? 'weekly_limit' : 'usage_limit';
  return { cause, ...(resetsAt ? { resetsAt } : {}) };
}

/** Prefer a typed diagnostic over a generic report, and carry forward a reset only for the same cause. */
export function mergeTurnFailure(previous: RunFailure | undefined, next: RunFailure | undefined): RunFailure | undefined {
  if (!next || !next.cause && previous?.cause) return previous;
  return next.cause && next.cause === previous?.cause && !next.resetsAt && previous.resetsAt
    ? { ...next, resetsAt: previous.resetsAt } : next;
}

/** A Run's recorded cause takes precedence. Its output can supply a missing reset for the same cause. */
export function runErrorCause(recorded: RunAvailability | undefined, read: RunAvailability | undefined): RunAvailability | undefined {
  if (!recorded) return read;
  return !recorded.resetsAt && read?.cause === recorded.cause && read.resetsAt ? { ...recorded, resetsAt: read.resetsAt } : recorded;
}

/** The recognized part of a failure, without its diagnostic message. */
export const failureAvailability = (failure: RunFailure | undefined): RunAvailability | undefined =>
  failure?.cause ? { cause: failure.cause, ...failure.resetsAt ? { resetsAt: failure.resetsAt } : {} } : undefined;
