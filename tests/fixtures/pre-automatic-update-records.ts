/**
 * Snapshot of the wire contracts in d791268d7, before automatic updates.
 * At each new release, refresh this snapshot from the immediately preceding release's contracts.
 */
import { isAbsolute, normalize } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

/** On-disk versions at the start of the handoff from the installed release. */
export const previousRecordVersions = { update: 3, installation: 4, receipt: 2, journal: 4 };
/** Records first written by the release receiving that handoff. */
export const introducedRecordVersions = { settings: 1 };

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const idSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const pathSchema = z.string().refine(path => isAbsolute(path) && normalize(path) === path && !path.includes('\0'));
const managedSkillNames = ['alpacawork', 'alpacawork-betterquality', 'alpacawork-majority',
  'alpacawork-modelpickoptimizer', 'alpacawork-try-and-keep'] as const;
const namesSchema = z.array(z.enum(managedSkillNames)).max(managedSkillNames.length)
  .refine(names => isDeepStrictEqual(names, [...new Set(names)].sort()));
const editionSchema = z.enum(['production', 'diagnostic']);
const packageTargetSchema = z.enum(['linux-x64-glibc', 'darwin-arm64', 'win32-x64']);
const migrationIdentitySchema = z.object({ name: z.string().regex(/^\d{14}_[a-zA-Z0-9_-]+$/), hash: digestSchema }).strict();
const migrationHistorySchema = z.array(migrationIdentitySchema)
  .refine(history => history.every((row, index) => index === 0 || row.name > history[index - 1]!.name));
const controlSchema = z.object({ version: z.literal(17), history: migrationHistorySchema.nonempty() });
const schemaFacts = z.object({ control: z.unknown(), host: z.array(z.unknown()).min(1) }).superRefine((facts, context) => {
  if (!controlSchema.safeParse(facts.control).success || !migrationHistorySchema.safeParse(facts.host).success)
    context.addIssue({ code: 'custom', message: 'Unknown schema history' });
});
const recordFormat = z.object({ read: z.array(z.number().int().positive()).nonempty(), write: z.number().int().positive(),
  migrate: z.array(z.object({ from: z.number().int().positive(), to: z.number().int().positive() }).strict()),
}).strict().refine(format => format.read.includes(format.write));
const capabilities = z.object({ handoff: z.number().int().positive(), records: z.record(z.string(), recordFormat) }).strict();
const packageFactsSchema = z.object({ source: z.string().regex(/^[a-f0-9]{40}$/), edition: editionSchema,
  format: z.string().min(1), schema: schemaFacts, update: capabilities, skills: z.object({ sha256: digestSchema }).passthrough(),
  targets: z.array(packageTargetSchema).min(1),
}).passthrough();
const candidateSchema = z.object({
  version: z.literal(1), candidateId: idSchema, registryOrigin: z.url(), packageName: z.string().min(1),
  exactVersion: z.string().min(1), tarball: z.url(), integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/),
  metadataDigest: digestSchema, edition: editionSchema, facts: packageFactsSchema,
  engines: z.object({ node: z.string().min(1) }).strict(),
  environment: z.object({ managedNodeVersion: z.string().regex(/^v?\d+\.\d+\.\d+/),
    target: packageTargetSchema, edition: editionSchema }).strict(),
  expectedActive: z.string().refine(isAbsolute).nullable(), changes: z.literal('unknown'),
}).strict();
const preparedCandidate = z.object({
  kind: z.literal('prepared'), origin: z.string().min(1), candidateId: idSchema, exactVersion: z.string().min(1),
  facts: packageFactsSchema, edition: editionSchema, expectedActive: pathSchema.nullable(),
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
  control: controlSchema.optional(),
  host: migrationHistorySchema.nullable().optional(),
  abortReason: z.string().optional(), restoreStoppedGeneration: z.string().optional(), backup: z.string().optional(),
  drained: z.object({ workspace: z.string(), generation: z.string(), nonce: z.string(), state: z.literal('drained') }).strict().optional(),
  ready: z.object({ release: z.string(), url: z.string(), generation: z.string() }).strict().optional(),
  schema: z.number().nullable(),
  recovery: z.object({ id: z.string().uuid(), backup: z.string(), source: z.string(), reader: z.string(), target: z.string(),
    replaced: z.array(z.string()), failure: z.string(), diagnostics: z.unknown().optional(),
    beforeGeneration: z.string().nullable().optional(), authorization: grant.optional() }).strict().optional(),
}).strict();
