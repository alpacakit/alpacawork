import { z } from 'zod';

const version = z.string().min(1).max(256);
const candidateId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const runs = z.number().int().nonnegative();
export const updateRunConflictSchema = z.object({ reason: z.enum(['format', 'database', 'stops']), runs: runs.min(1) }).strict();
export type UpdateRunConflict = z.infer<typeof updateRunConflictSchema>;

const candidate = { candidateId, version, runs, requiresNoRuns: z.boolean() };
export const updatePhaseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('current') }).strict(),
  z.object({ kind: z.literal('available'), ...candidate }).strict(),
  z.object({ kind: z.literal('preparing'), version }).strict(),
  z.object({ kind: z.literal('ready'), ...candidate, overdue: z.boolean() }).strict(),
  z.object({ kind: z.literal('applying'), version }).strict(),
  z.object({ kind: z.literal('recovering'), version }).strict(),
  z.object({ kind: z.literal('failed'), candidateId, version,
    category: z.enum(['network', 'disk', 'other']), runConflict: updateRunConflictSchema.optional() }).strict(),
  z.object({ kind: z.literal('attention'), opId: z.uuid().nullable(), version: version.nullable() }).strict(),
  z.object({ kind: z.literal('withdrawn'), version }).strict(),
]);
export type UpdatePhase = z.infer<typeof updatePhaseSchema>;
export const updateCompletionSchema = z.object({
  opId: z.uuid(), version, requiresNoRuns: z.boolean(), webBuild: z.string().min(1).nullable(),
}).strict();
export const updateStatusSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unmanaged') }).strict(),
  z.object({ kind: z.literal('managed'), automatic: z.boolean(), phase: updatePhaseSchema,
    checkOverdue: z.boolean(),
    /** When this server last got an answer about the latest version; null until it has since it started. */
    checkedAt: z.iso.datetime().nullable(), completion: updateCompletionSchema.nullable() }).strict(),
]);
export type UpdateStatus = z.infer<typeof updateStatusSchema>;

/** One confirmation binds the fixed candidate and overwrite conditions; resume reuses the exact three values. */
const reviewDigest = z.string().regex(/^[a-f0-9]{64}$/);
/** The skills this update overwrites on this machine, by name: the ones its installation record lists, bound by the digest. */
const skills = z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)).max(64);
export const updateReviewSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ready'), candidateId, version, reviewDigest, skills, automatic: z.boolean(), confirmationRequired: z.boolean(),
    resume: z.object({ opId: z.uuid(), candidateId, reviewDigest }).strict().nullable() }).strict(),
  z.object({ kind: z.literal('unavailable') }).strict(),
]);
/** A confirmed or cancelled operation as the update entries answer it. */
export const updateOperationSchema = z.looseObject({ opId: z.string().min(1), terminal: z.string().nullable() });
