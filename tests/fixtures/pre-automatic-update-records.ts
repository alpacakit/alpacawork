/** The strict wire contracts in d791268d7, before automatic updates. Keep these independent of the current record schemas. */
import { z } from 'zod';
import { parseControlSchema, parseMigrationHistory } from '@alpacawork/db';
import { candidateSchema, idSchema, packageFactsSchema } from '../../apps/backend/test-dist/release/npm-records.js';
import { namesSchema, pathSchema } from '../../apps/backend/test-dist/installation/skill-write-contract.js';

export const previousRecordVersions = { update: 3, installation: 4, receipt: 2, journal: 4 };
const preparedCandidate = z.object({
  kind: z.literal('prepared'), origin: z.string().min(1), candidateId: idSchema, exactVersion: z.string().min(1),
  facts: packageFactsSchema, edition: z.enum(['production', 'diagnostic']), expectedActive: pathSchema.nullable(),
}).strict();
const runConflict = z.object({ reason: z.enum(['format', 'database']), runs: z.number().int().min(1) }).strict();
const operation = z.object({
  opId: idSchema, workspace: z.string(), candidate: z.union([candidateSchema, preparedCandidate]),
  reviewDigest: z.string().regex(/^[a-f0-9]{64}$/), skills: z.object({ root: pathSchema, place: namesSchema }).strict(),
  phase: z.enum(['fetching', 'staged', 'failed']),
  controller: z.object({ pid: z.number().int().positive(), started: z.string().min(1) }).strict().nullable(),
  failure: z.object({ kind: z.string(), category: z.enum(['network', 'disk', 'other']),
    cause: z.string().optional(), runConflict: runConflict.optional() }).strict().nullable(),
}).strict();
export const previousUpdateRecordSchema = z.object({
  version: z.literal(3), offer: candidateSchema.nullable(), operation: operation.nullable(),
  lastResult: z.object({ opId: idSchema, candidateId: idSchema, reviewDigest: z.string(), version: z.string(),
    result: z.enum(['committed', 'cancelled', 'withdrawn', 'recovered']) }).strict().nullable(),
}).strict();
export type PreviousUpdateRecord = z.infer<typeof previousUpdateRecordSchema>;

const grant = z.object({
  caller: z.object({ kind: z.literal('run'), runId: z.string(), placementId: z.string(), taskId: z.string(),
    role: z.enum(['owner', 'worker']), responsible: z.boolean() }),
  tokenDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
export const previousJournalSchema = z.object({
  version: z.literal(4), opId: z.string().min(1), workspace: z.string(),
  old: z.string().nullable(), target: z.string(), previous: z.string().nullable(),
  phase: z.enum(['waiting_runs', 'prepared', 'old_stopped', 'restoring_old', 'aborted', 'maintenance_complete',
    'target_selected', 'target_ready', 'committed', 'recovery_intent', 'recovery_stopped', 'recovery_saved',
    'recovery_replacing', 'recovery_floor', 'recovery_check', 'recovery_ready', 'recovered']),
  skillsWriteStarted: z.boolean(),
  control: z.unknown().transform(parseControlSchema).optional(),
  host: z.unknown().transform(parseMigrationHistory).nullable().optional(),
  abortReason: z.string().optional(), restoreStoppedGeneration: z.string().optional(), backup: z.string().optional(),
  drained: z.object({ workspace: z.string(), generation: z.string(), nonce: z.string(), state: z.literal('drained') }).strict().optional(),
  ready: z.object({ release: z.string(), url: z.string(), generation: z.string() }).strict().optional(),
  schema: z.number().nullable(),
  recovery: z.object({ id: z.string().uuid(), backup: z.string(), source: z.string(), reader: z.string(), target: z.string(),
    replaced: z.array(z.string()), failure: z.string(), diagnostics: z.unknown().optional(),
    beforeGeneration: z.string().nullable().optional(), authorization: grant.optional() }).strict().optional(),
}).strict();
