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

export const resumeStatusInput = z.strictObject({ task: taskIdSchema });
export const resumeScheduleInput = z.strictObject({
  task: taskIdSchema,
  resumeFrom: resumeTargetSchema,
  time: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('release') }),
    z.strictObject({ kind: z.literal('custom'), at: z.iso.datetime({ offset: true }) }),
  ]),
});
export const resumeCancelInput = z.strictObject({ task: taskIdSchema, reservationId: z.uuid() });
export const resumeReasonSchema = z.enum([
  'stop_changed', 'already_accepted', 'already_scheduled', 'not_pending', 'not_time_limited',
  'unsafe_end', 'identity_unverified', 'inputs_unresolved', 'release_unknown', 'invalid_time',
  'scope_changed', 'request_refused', 'start_unconfirmed',
]);
export type ResumeReason = z.infer<typeof resumeReasonSchema>;
export const resumeReservationSchema = z.strictObject({
  id: z.uuid(),
  target: resumeTargetSchema,
  at: z.iso.datetime(),
  kind: z.enum(['release', 'custom']),
  state: z.enum(['pending', 'accepted', 'cancelled', 'skipped']),
  reason: resumeReasonSchema.nullable(),
  requestId: z.uuid().nullable(),
  runId: runIdSchema.nullable(),
});
export const resumeStatusSchema = z.strictObject({
  target: resumeTargetSchema.nullable(),
  eligibility: z.discriminatedUnion('eligible', [
    z.strictObject({ eligible: z.literal(true), releaseAt: z.iso.datetime().nullable() }),
    z.strictObject({ eligible: z.literal(false), reason: resumeReasonSchema }),
  ]),
  reservation: resumeReservationSchema.nullable(),
});
