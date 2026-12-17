import { atomicJson } from './atomic-json.js';
/** One bounded update record. Callers serialize writes with the existing release lock. */
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { hasCode, platform } from '@alpacawork/core';
import { hostTarget } from '@alpacawork/core/host-target';
import { loadJournal, terminal, recovering, type SwitchJournal } from './journal.js';
import { candidateSchema, packageFactsSchema, idSchema, reject, stable, type NpmCandidate } from './npm-records.js';
import { namesSchema, pathSchema } from '../installation/skill-write-contract.js';
import { releasePath } from './edition.js';
import { releaseOperationRunning } from './layout.js';
import { updateCompletionSchema, updateRunConflictSchema } from '@alpacawork/contract';
import { suppressedFailureSchema, updateFailureCategorySchema, versionKey } from './update-policy.js';
export const UPDATE_RECORD_VERSION = 4 as const;
const controllerSchema = z.object({ pid: z.number().int().positive(), started: z.string().min(1) }).strict();
export type PreparedCandidate = Pick<NpmCandidate, 'candidateId' | 'exactVersion' | 'facts' | 'edition' | 'expectedActive'> & { kind: 'prepared'; origin: string };
const preparedCandidateSchema = z.object({ kind: z.literal('prepared'), origin: z.string().min(1), candidateId: idSchema,
  exactVersion: z.string().min(1), facts: packageFactsSchema, edition: z.enum(['production', 'diagnostic']),
  expectedActive: pathSchema.nullable() }).strict().transform(value => value as PreparedCandidate);
export const isNpmCandidate = (candidate: NpmCandidate | PreparedCandidate): candidate is NpmCandidate => !('kind' in candidate);
const operationSchema = z.object({ opId: idSchema, workspace: z.string(), candidate: z.union([candidateSchema, preparedCandidateSchema]),
  reviewDigest: z.string().regex(/^[a-f0-9]{64}$/), skills: z.object({ root: pathSchema, place: namesSchema }).strict(),
  origin: z.enum(['auto', 'manual']), stagedAt: z.iso.datetime().nullable(), requiresNoRuns: z.boolean(),
  installationMethod: z.enum(['setup', 'deploy']).optional(),
  phase: z.enum(['fetching','staged','failed']), controller: controllerSchema.nullable(),
  failure: z.object({ kind: z.string(), category: updateFailureCategorySchema, cause: z.string().optional(), runConflict: updateRunConflictSchema.optional() }).strict().nullable(),
}).strict();
export type UpdateOperation = z.infer<typeof operationSchema>;
const resultSchema = z.object({ opId: idSchema, candidateId: idSchema, reviewDigest: z.string(), version: z.string(),
  result: z.enum(['committed','cancelled','withdrawn','recovered']) }).strict();
const updateRecordSchema = z.object({ version: z.literal(UPDATE_RECORD_VERSION), offer: candidateSchema.nullable(),
  operation: operationSchema.nullable(), lastResult: resultSchema.nullable(),
  suppressedFailure: suppressedFailureSchema.nullable(), unreachableSince: z.iso.datetime().nullable(),
  lastCompletion: updateCompletionSchema.nullable() }).strict();

const legacyRunConflictSchema = updateRunConflictSchema.extend({ reason: z.enum(['format', 'database']) });
const legacyOperationSchema = operationSchema.pick({
  opId: true, workspace: true, candidate: true, reviewDigest: true, skills: true, phase: true, controller: true,
})
  .extend({ failure: operationSchema.shape.failure.unwrap().extend({ runConflict: legacyRunConflictSchema.optional() }).nullable() });
const legacyRecordSchema = updateRecordSchema.pick({ offer: true, lastResult: true })
  .extend({ version: z.literal(3), operation: legacyOperationSchema.nullable() });
const recordVersionSchema = z.looseObject({ version: z.number() });
const updateRecordSteps = [
  { from: 3, to: 4, apply(raw: unknown) {
    const record = legacyRecordSchema.parse(raw), { operation } = record;
    return { ...record, operation: operation && {
      ...operation, origin: 'manual', stagedAt: null, requiresNoRuns: false,
      // Only deploy accepted prepared artifacts in version 3.
      ...(isNpmCandidate(operation.candidate) ? {} : { installationMethod: 'deploy' }),
    }, suppressedFailure: null, unreachableSince: null, lastCompletion: null };
  } },
] as const;

/** Only a complete path to the current schema may be advertised or applied. */
function stepsFrom(version: unknown) {
  const path = [];
  for (const step of updateRecordSteps) {
    if (step.from !== version) continue;
    path.push(step);
    version = step.to;
  }
  return version === UPDATE_RECORD_VERSION ? path : null;
}
export function updateRecordCapabilities() {
  const migrate = updateRecordSteps.filter(step => stepsFrom(step.from))
    .map(({ from }) => ({ from, to: UPDATE_RECORD_VERSION }));
  return { read: [...migrate.map(step => step.from), UPDATE_RECORD_VERSION], write: UPDATE_RECORD_VERSION, migrate };
}

export type UpdateRecord = z.infer<typeof updateRecordSchema>;
const updateRecordPath = (releases: string) => join(releases, '.updates', 'state.json');
export const updateTarget = (releases: string, op: UpdateOperation) => releasePath(releases, {source:op.candidate.facts.source, edition:op.candidate.edition});
/** A pending record names only the target this host runs; the package's full list stays with acquisition. */
export function recordCandidate<T extends NpmCandidate | PreparedCandidate>(candidate: T): T {
  // Already compacted records must keep their original target for replay.
  if (candidate.facts.targets.length === 1) return candidate;
  const target = hostTarget();
  if (!target || !candidate.facts.targets.includes(target)) return candidate;
  return { ...candidate, facts: { ...candidate.facts, targets: [target] } };
}
export function readUpdateRecord(releases: string): UpdateRecord {
  return readUpdateRecordSnapshot(releases).state;
}
/** The disk version and the migrated state must come from the same atomic read. */
export function readUpdateRecordSnapshot(releases: string): { version: number | null; state: UpdateRecord } {
  try {
    const raw: unknown = JSON.parse(readFileSync(updateRecordPath(releases), 'utf8'));
    const { version } = recordVersionSchema.parse(raw);
    const steps = stepsFrom(version);
    if (!steps) throw new Error('Unsupported update record version');
    let record = raw;
    for (const step of steps) record = { ...step.apply(record), version: step.to };
    return { version, state: updateRecordSchema.parse(record) };
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return { version: null, state: { version: UPDATE_RECORD_VERSION, offer: null,
      operation: null, lastResult: null, suppressedFailure: null, unreachableSince: null, lastCompletion: null } };
    return reject('record_invalid', error);
  }
}

// The old deploy CLI polls .updates/state.json as strict v3 throughout the stopped handoff.
// If restoreOld restarts the old server, that server also reads the record as v3.
// Remove this bridge when all hosts have upgraded past v3 and the 3 -> 4 migration is retired.
export function handoffUpdateRecordVersion(onDiskVersion: number | null, continuingStoppedHandoff: boolean,
  claimedVersion = onDiskVersion): 3 | typeof UPDATE_RECORD_VERSION {
  // Keep a newer version if another writer has already migrated the record.
  return continuingStoppedHandoff && claimedVersion === 3 && onDiskVersion === 3 ? 3 : UPDATE_RECORD_VERSION;
}

function encodeLegacyRecord(state: UpdateRecord) {
  const { offer, operation, lastResult } = state;
  let legacyOperation = null;
  if (operation) {
    const { origin, stagedAt, requiresNoRuns, installationMethod, failure, ...rest } = operation;
    let legacyFailure = failure;
    if (failure?.runConflict?.reason === 'stops') {
      const { runConflict, ...detail } = failure;
      legacyFailure = detail;
    }
    legacyOperation = { ...rest, failure: legacyFailure };
  }
  return legacyRecordSchema.parse({ version: 3, offer, operation: legacyOperation, lastResult });
}
export function saveUpdateRecord(releases: string, state: UpdateRecord, version: 3 | typeof UPDATE_RECORD_VERSION = UPDATE_RECORD_VERSION): void {
  const saved = state.operation ? { ...state, operation: { ...state.operation, candidate: recordCandidate(state.operation.candidate) } } : state;
  updateRecordSchema.parse(saved);
  const record = version === 3 ? encodeLegacyRecord(saved) : saved;
  mkdirSync(join(releases, '.updates'), { recursive: true });
  atomicJson(updateRecordPath(releases), record);
}
export function controllerAlive(operation: Pick<UpdateOperation, 'controller'>): boolean {
  const c = operation.controller;
  return !!c && platform.run.commandProcesses(c.pid, null).some(p => p.pid === c.pid && p.started === c.started);
}
export function updateJournal(releases: string, op: UpdateOperation): SwitchJournal | null {
  return journalForOperation(releases, op, loadJournal({ releases, workspace: op.workspace }));
}
/** The journal references the accepted operation; it never contains a second authorization. */
function journalForOperation(releases: string, op: UpdateOperation, journal: SwitchJournal | null): SwitchJournal | null {
  if (!journal || journal.opId !== op.opId) return null;
  if (journal.workspace !== op.workspace || journal.target !== updateTarget(releases, op)) reject('record_invalid');
  return journal;
}
/** One coherent read per fact for managed commands and status. No liveness I/O here. */
export function readManagedSwitch(releases: string, workspace: string, current: string) {
  const journal = loadJournal({ releases, workspace }), state = readUpdateRecord(releases);
  return checkedManagedSwitch(releases, workspace, current, journal, state);
}
/** Validate an observed switch with the same identity rules as the disk reader. */
export function checkedManagedSwitch(releases: string, workspace: string, current: string | null, journal: SwitchJournal | null, state: UpdateRecord) {
  const operation = state.operation;
  const application = operation && journalForOperation(releases, operation, journal);
  if (!current || !journal || journal.workspace !== workspace || (!terminal(journal) && !application) ||
      (['committed','target_selected','target_ready'].includes(journal.phase) ? journal.target
        : journal.recovery ? ['recovered','recovery_ready'].includes(journal.phase) ? journal.recovery.target : journal.recovery.source
        : journal.old) !== current)
    throw new Error('Managed switch journal is missing, unfinished, or does not select current');
  return { generation: journal.opId, current, workspace: journal.workspace, state, journal };
}
const withdrawnFailure = (op: UpdateOperation) => ['candidate_withdrawn','metadata_changed','metadata_unknown'].includes(op.failure?.kind ?? '');
export function completedUpdate(releases: string, op: UpdateOperation, journal?: SwitchJournal | null): 'committed' | 'recovered' | 'withdrawn' | null {
  const j = journal === undefined ? updateJournal(releases, op) : journalForOperation(releases, op, journal);
  if (j?.phase === 'committed' || j?.phase === 'recovered') return j.phase;
  return withdrawnFailure(op) ? 'withdrawn' : null;
}
/** Only an unfinished update with no reserved switch, or a fully aborted one, may be set aside. */
export function replaceableUpdate(releases: string, op: UpdateOperation, journal: SwitchJournal | null): boolean {
  const application = journalForOperation(releases, op, journal);
  return (!application || application.phase === 'aborted') && !completedUpdate(releases, op, application);
}

export function isReplaceableAutomaticOperation(releases: string, op: UpdateOperation, journal: SwitchJournal | null): boolean {
  return op.origin === 'auto' && replaceableUpdate(releases, op, journal);
}

export function recordUpdateFailure(releases: string, state: UpdateRecord, op: UpdateOperation, journal: SwitchJournal | null,
  failure: NonNullable<UpdateOperation['failure']>): void {
  op.controller = null;
  if (replaceableUpdate(releases, op, journal)) op.phase = 'failed';
  op.failure = failure;
  if (op.origin === 'auto' && isNpmCandidate(op.candidate)) {
    const at = new Date().toISOString();
    if (failure.category === 'network') state.unreachableSince ??= at;
    else if (completedUpdate(releases, op, journal) !== 'withdrawn')
      state.suppressedFailure = { key: versionKey(op.candidate), category: failure.category, at };
  }
}
function finishUpdate(state: UpdateRecord, op: UpdateOperation, result: NonNullable<UpdateRecord['lastResult']>['result']): void {
  state.lastResult = { opId: op.opId, candidateId: op.candidate.candidateId, reviewDigest: op.reviewDigest,
    version: op.candidate.exactVersion, result };
  state.operation = null;
}
/** Before replacing a completed operation, retain only its public result. Never called by GET. */
export function compactUpdateRecord(releases: string, state: UpdateRecord, journal?: SwitchJournal | null, webBuild: string | null = null): void {
  const op = state.operation, result = op && completedUpdate(releases, op, journal);
  if (op && result) {
    if (result === 'committed') state.lastCompletion = completionFor(op, webBuild);
    finishUpdate(state, op, result);
  }
}
export function completionFor(op: UpdateOperation, webBuild: string | null = null) {
  return { opId: op.opId, version: op.candidate.exactVersion,
    requiresNoRuns: op.requiresNoRuns, webBuild };
}
export function setAsideUpdate(state: UpdateRecord, op: UpdateOperation): void {
  finishUpdate(state, op, 'cancelled');
}

type UpdateRequest = { opId: string } | { target: string; workspace: string; skills: UpdateOperation['skills'] };
type UpdateAdmission = { kind: 'resume'; op: UpdateOperation } | { kind: 'replace'; old: UpdateOperation }
  | { kind: 'new'; lastResult: UpdateRecord['lastResult'] };
/** Decide from the locked snapshot without changing it or observing executor liveness. */
export function admitUpdate(releases: string, state: UpdateRecord, journal: SwitchJournal | null, request: UpdateRequest): UpdateAdmission {
  // Screen replays keep their identity even if completion has not yet been compacted.
  if ('opId' in request && state.operation?.opId === request.opId) return { kind: 'resume', op: state.operation };
  const compacted = { ...state };
  compactUpdateRecord(releases, compacted, journal);
  const pending = compacted.operation;
  if (pending && 'target' in request && updateTarget(releases, pending) === request.target &&
      pending.origin === 'manual' && pending.workspace === request.workspace && stable(pending.skills) === stable(request.skills)) return { kind: 'resume', op: pending };
  if (pending && !replaceableUpdate(releases, pending, journal)) throw new UpdateAdmissionRefusal('pending_operations', journal, pending);
  if (journal && !terminal(journal)) throw new UpdateAdmissionRefusal('operation_busy', journal);
  return pending ? { kind: 'replace', old: pending } : { kind: 'new', lastResult: compacted.lastResult };
}

export class UpdateAdmissionRefusal extends Error {
  constructor(readonly reason: 'pending_operations' | 'operation_busy', readonly journal: SwitchJournal | null,
    readonly op?: UpdateOperation) { super(reason); }

  pendingUpdate(releases: string) {
    const { journal, op } = this;
    if (!op || !journal || op.opId !== journal.opId || terminal(journal)) return null;
    // The caller holds the decision lock. It is not evidence of another live executor.
    const running = observeUpdate(releases, op, journal, { decisionLockHeld: true }) === executionStage(journal);
    return { opId: op.opId, version: op.candidate.exactVersion, stage: journal.phase, running };
  }
}

/** Stage comes from the journal after reservation, from acquisition before it. */
function executionStage(journal: SwitchJournal | null): 'fetching' | 'waiting_runs' | 'applying' | 'recovering' {
  if (!journal || terminal(journal)) return 'fetching';
  if (journal.phase === 'restoring_old' || recovering(journal)) return 'recovering';
  return journal.phase === 'waiting_runs' ? 'waiting_runs' : 'applying';
}
/** The only progress observation: durable stage and current executor lifetime are independent facts. */
export function observeUpdate(releases: string, op: UpdateOperation, journal: SwitchJournal | null, options?: { decisionLockHeld: true }) {
  const application = journalForOperation(releases, op, journal);
  const result = completedUpdate(releases, op, application);
  if (result) return result;
  const stage = executionStage(application);
  if (stage === 'fetching' && op.phase === 'staged' && op.origin === 'auto') return 'staged';
  const alive = controllerAlive(op) || stage !== 'fetching' && !options?.decisionLockHeld && releaseOperationRunning(releases);
  if (alive) return stage;
  if (stage !== 'fetching') return 'stopped';
  if (op.phase === 'staged') return 'stopped';
  if (op.failure?.kind === 'unsupported') return 'unsupported';
  return op.phase === 'failed' || application?.phase === 'aborted' ? 'failed' : 'stopped';
}
