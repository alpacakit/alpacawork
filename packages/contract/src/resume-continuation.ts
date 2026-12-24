import { z } from 'zod';
import { logIdSchema, runIdSchema, taskIdSchema } from './fields.js';

export const resumeTargetSchema = z.strictObject({
  failureLogId: logIdSchema,
  runId: runIdSchema,
  placementRevision: z.number().int().positive(),
});
export type ResumeTarget = z.infer<typeof resumeTargetSchema>;

/** A provider confirmed a time-based limit for this failed turn. */
export const timedLimitSchema = z.strictObject({
  window: z.string().min(1).max(128),
  resetsAt: z.iso.datetime({ offset: true }).nullable(),
});
export type TimedLimit = z.infer<typeof timedLimitSchema>;

export const resumeIdentitySchema = z.strictObject({
  session: z.string().min(1).max(1024),
  model: z.string().min(1).max(256),
});
export type ResumeIdentity = z.infer<typeof resumeIdentitySchema>;

export const resumeEvidenceSchema = z.strictObject({
  identity: resumeIdentitySchema.nullable(),
  limit: timedLimitSchema,
  answered: z.boolean(),
  cleanExit: z.boolean(),
});
export type ResumeEvidence = z.infer<typeof resumeEvidenceSchema>;

export const resumeReasonSchema = z.enum([
  'stop_changed', 'already_accepted', 'not_time_limited', 'unsafe_end', 'identity_unverified', 'inputs_unresolved', 'scope_changed',
]);
export type ResumeReason = z.infer<typeof resumeReasonSchema>;

export const resumeStatusInput = z.strictObject({ task: taskIdSchema });
/**
 * What the server will do by itself about the Task's current stop on a usage limit: continue it with the same AI at
 * a time, or nothing more because its automatic retries ran out. Null when neither applies.
 */
export const autoResumeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('scheduled'), at: z.iso.datetime() }),
  z.strictObject({ kind: z.literal('exhausted'), tries: z.number().int().positive() }),
]);
export const resumeStatusSchema = z.strictObject({ autoResume: autoResumeSchema.nullable() });
