import { releasePath } from './edition.js';
/** The sole Owner of update acceptance, authorization, acquisition and offer consumption. */
import { realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { digestBytes, platform, Problem, PROBLEM_CODE, faultReason } from '@alpacawork/core';
import { installationPath } from '@alpacawork/core/installation-path';
import { InstalledSkillsStore, bundledSkillSelection } from '@alpacawork/core/installed-skills';
import { resolveUpdateRuntime } from './update-runtime.js';
import { assertJournalUpdateHandoff } from './update-capabilities.js';
import { launchUpdateController } from './update-controller.js';
import { loadJournal, recovering, type SwitchJournal, JournalReadFault, JournalUnsupportedVersion } from './journal.js';
import { holdReleases, readFormat, validateRelease } from './layout.js';
import { InstallationStore, type Installation } from '../installation/store.js';
import { isMigrationVerifying } from '../migration/state.js';
import { thisRelease } from './location.js';
import { newerNpmVersion } from './npm-registry.js';
import { CandidateRejection, reject, stable, type HumanConfirmedNpmCandidate, type NpmCandidate } from './npm-records.js';
import { readUpdateRecord, readManagedSwitch, checkedManagedSwitch, type UpdateRecord, saveUpdateRecord, compactUpdateRecord, completedUpdate,
  isNpmCandidate, admitUpdate, setAsideUpdate, replaceableUpdate, UpdateAdmissionRefusal, recordCandidate,
  type PreparedCandidate, type UpdateOperation } from './update-record.js';
function refused(reason: string, detail?: object, cause?: unknown, message = `Update refused: ${reason}`): never {
  throw new Problem(reason === 'not_found' ? PROBLEM_CODE.notFound : PROBLEM_CODE.conflict,
    message, { reason, ...detail },
    { cause, reason: { kind: 'update_refused', reason, ...(cause === undefined ? {} : { cause: faultReason(cause) }) } });
}
function refuseAdmission(releases: string, refusal: UpdateAdmissionRefusal): never {
  const pending = refusal.pendingUpdate(releases);
  if (!pending) refused(refusal.reason);
  const recovery = refusal.journal !== null && recovering(refusal.journal);
  const stage = recovery || pending.stage === 'restoring_old' ? 'recovering'
    : pending.stage === 'prepared' || pending.stage === 'waiting_runs' ? 'before switching' : 'during the switch';
  const next = pending.running ? 'Wait for it to finish.'
    : recovery ? 'Resume the same recovery (alpacawork-backend release recover with its backup).'
    : 'Run the same alpacawork deploy for that version again or continue the update on the screen.';
  refused(refusal.reason, { pending }, undefined, `Update to ${pending.version} is pending (${stage}). ${next}`);
}
export function currentRelease(releases: string): string | null {
  const selected = platform.files.releasePointer.read(join(releases, 'current'));
  return selected === null ? null : resolve(releases, selected);
}
export function managedScope(workspace: string) {
  const release = thisRelease();
  if (!release) refused('not_managed');
  try {
    const canonicalWorkspace = realpathSync(workspace), releases = realpathSync(dirname(release));
    const current = currentRelease(releases);
    if (current !== release || realpathSync(current) !== release) refused('not_managed');
    validateRelease(releases, release);
    const format = readFormat(release);
    if (!format) refused('not_managed');
    const journal = readManagedSwitch(releases, canonicalWorkspace, current);
    return { ...journal, releases, format };
  } catch (error) {
    if (error instanceof Problem) throw error;
    if (error instanceof JournalUnsupportedVersion) refused('unsupported', undefined, error);
    if (error instanceof JournalReadFault) throw new Problem(PROBLEM_CODE.unavailable, 'Update scope is unavailable', undefined, { cause:error, reason:faultReason(error) });
    refused('not_managed', undefined, error);
  }
}
/** All release/update decisions use this lock. No operation inode, lease or second lock. */
export function updateDecision<T>(releases: string, work: () => T): T {
  let unlock: () => void;
  try { unlock = holdReleases(releases); } catch (error) { reject('operation_busy', error); }
  try { return work(); } finally { unlock(); }
}
/** Bounded lock acquisition for work already owned by an accepted update. */
export async function awaitUpdateDecision<T>(releases: string, work: () => T, canWait: () => boolean = () => true, waitMs = 30_000): Promise<T> {
  for (const deadline = performance.now() + waitMs;;) {
    try { return updateDecision(releases, work); }
    catch (error) {
      if (!(error instanceof CandidateRejection) || error.kind !== 'operation_busy' || performance.now() >= deadline || !canWait()) throw error;
      await delay(25);
    }
  }
}
/** Translate expected update conflicts once at the human HTTP command boundary. */
async function humanDecision<T>(work: () => T | Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) { if (error instanceof CandidateRejection) refused(error.kind, undefined, error); throw error; }
}
function placement(root: string, receipt: NonNullable<ReturnType<InstalledSkillsStore['read']>>['receipt'] | undefined) {
  if (receipt?.state !== 'complete') refused('not_installed');
  return { root, place: bundledSkillSelection(receipt.skills.map(s => s.name)) };
}
function reviewDigest(candidate: NpmCandidate, skills: ReturnType<typeof placement>) {
  return digestBytes(stable({ candidateId:candidate.candidateId, registry:candidate.registryOrigin, packageName:candidate.packageName,
    version:candidate.exactVersion, integrity:candidate.integrity, source:candidate.facts.source, edition:candidate.edition,
    expectedCurrent:candidate.expectedActive, skills }));
}
const inputFor = (op: UpdateOperation) => ({ opId:op.opId, candidateId:op.candidate.candidateId, reviewDigest:op.reviewDigest });
function response(op: UpdateOperation, result: string | null = null) {
  return { ...inputFor(op), terminal: result === 'cancelled' ? 'cancelled' as const : null };
}
/** Discovery publication replaces the offer atomically and never changes an accepted operation. Caller holds L.
 * Observing the same candidate again keeps the offer, so a review the person has open stays confirmable. */
export function offerUpdateLocked(releases: string, candidate: NpmCandidate | null, journal = loadJournal({ releases })): void {
  const state = readUpdateRecord(releases); compactUpdateRecord(releases, state, journal);
  const op = state.operation;
  if (op && !replaceableUpdate(releases, op, journal)) return;
  if (op && candidate && !newerNpmVersion(candidate.exactVersion, op.candidate.exactVersion)) candidate = null;
  const same = state.offer && candidate && stable({ ...state.offer, candidateId: null }) === stable({ ...candidate, candidateId: null });
  state.offer = same ? state.offer : candidate; saveUpdateRecord(releases, state);
}
export async function reviewUpdate(workspace: string, candidateId?: string) {
  try {
    const runtime = resolveUpdateRuntime(workspace);
    const scope = managedScope(workspace), state = scope.state, op = state.operation;
    if (op && !completedUpdate(scope.releases, op, scope.journal)) {
      if (op.workspace !== scope.workspace) return {kind:'unavailable' as const};
      if (!candidateId || candidateId === op.candidate.candidateId)
        return {kind:'ready' as const,candidateId:op.candidate.candidateId,version:op.candidate.exactVersion,
          reviewDigest:op.reviewDigest,skills:op.skills.place,resume:inputFor(op)};
      if (!replaceableUpdate(scope.releases, op, scope.journal)) return {kind:'unavailable' as const};
    }
    const c = state.offer;
    if (!candidateId || !c || c.candidateId !== candidateId || c.expectedActive !== scope.current) return {kind:'unavailable' as const};
    const root = runtime.writer.root, skills = placement(root, new InstalledSkillsStore(root).read()?.receipt);
    return {kind:'ready' as const,candidateId,version:c.exactVersion,reviewDigest:reviewDigest(c,skills),skills:skills.place,resume:null};
  } catch (error) { console.error('Update review unavailable', error); return {kind:'unavailable' as const}; }
}
function admitUpdateLocked(...input: Parameters<typeof admitUpdate>) {
  const request = input[3];
  const workspace = 'workspace' in request ? request.workspace : input[2]?.workspace ?? input[1].operation?.workspace;
  if (workspace && isMigrationVerifying(workspace)) {
    refused('migration_verifying', { workspace }, undefined,
      'Updates are unavailable while the workspace is in migration verification mode. Run `alpacawork migrate open` to start using it or `alpacawork migrate back` to restore 0.1.x.');
  }
  try { return admitUpdate(...input); }
  catch (error) {
    if (error instanceof UpdateAdmissionRefusal) refuseAdmission(input[0], error);
    throw error;
  }
}
function saveAcceptedUpdate(releases: string, state: UpdateRecord, operation: UpdateOperation,
    admission: Exclude<ReturnType<typeof admitUpdate>, { kind: 'resume' }>): void {
  if (admission.kind === 'replace') setAsideUpdate(state, admission.old);
  else state.lastResult = admission.lastResult;
  state.operation = operation;
  state.offer = null;
  saveUpdateRecord(releases, state);
}
export async function confirmUpdate(workspace: string, input: {opId:string;candidateId:string;reviewDigest:string}) {
  // Locate only the lock before entering it; current and authorization are observed under that lock.
  const release = thisRelease();
  if (!release) refused('not_managed');
  const releases = realpathSync(dirname(release));
  return humanDecision(() => awaitUpdateDecision(releases, () => {
    const runtime = resolveUpdateRuntime(workspace), root = runtime.writer.root;
    const current = managedScope(workspace), {state, journal} = current;
    if (current.releases !== releases) refused('stale');
    if (state.lastResult?.opId === input.opId && state.operation?.opId !== input.opId) {
      const result = state.lastResult;
      if (result.candidateId !== input.candidateId || result.reviewDigest !== input.reviewDigest) refused('input_conflict');
      saveUpdateRecord(releases, state);
      return { ...input, terminal:result.result === 'cancelled' ? 'cancelled' as const : null };
    }
    const admission = admitUpdateLocked(releases, state, journal, input);
    if (admission.kind === 'resume') {
      const {op} = admission;
      if (stable(inputFor(op)) !== stable(input)) refused('input_conflict');
      if (op.workspace !== current.workspace || root !== op.skills.root) refused('stale');
      const receipt = new InstalledSkillsStore(root).read()?.receipt;
      if (receipt?.state === 'complete' && stable(bundledSkillSelection(receipt.skills.map(s=>s.name))) !== stable(bundledSkillSelection(op.skills.place))) refused('stale');
      saveUpdateRecord(releases, state);
      return response(op);
    }
    const receipt = new InstalledSkillsStore(root).read()?.receipt;
    const candidate = state.offer, skills = placement(root, receipt);
    if (!candidate || candidate.candidateId !== input.candidateId || candidate.expectedActive !== current.current ||
        reviewDigest(candidate, skills) !== input.reviewDigest) refused('stale');
    const operation: UpdateOperation = { opId:input.opId, workspace:current.workspace, candidate, reviewDigest:input.reviewDigest,
      skills,
      phase:'fetching',controller:null,failure:null };
    saveAcceptedUpdate(releases, state, operation, admission);
    return response(operation);
  }, () => {
    // This unlocked observation only permits waiting; authorization and publication stay under L.
    const { operation, lastResult } = readUpdateRecord(releases);
    const accepted = operation?.opId === input.opId ? inputFor(operation) : lastResult;
    return !!accepted && accepted.opId === input.opId && accepted.candidateId === input.candidateId && accepted.reviewDigest === input.reviewDigest;
  }, 5_000));
}
export async function confirmAndStartUpdate(workspace: string, input: Parameters<typeof confirmUpdate>[1]) {
  const result = await confirmUpdate(workspace, input);
  if (!result.terminal) await launchUpdateController(workspace, input.opId);
  return result;
}
export async function cancelUpdate(workspace: string, opId: string) {
  resolveUpdateRuntime(workspace);
  const scope = managedScope(workspace);
  return humanDecision(() => updateDecision(scope.releases, () => {
    // Re-read after lock acquisition; the initial scope was only for this command's lock location.
    const current = managedScope(workspace), state = current.state, op = state.operation;
    if (!op || op.opId !== opId) {
      if (state.lastResult?.opId === opId && state.lastResult.result === 'cancelled') {
        saveUpdateRecord(scope.releases,state);
        return {opId,candidateId:state.lastResult.candidateId,reviewDigest:state.lastResult.reviewDigest,terminal:'cancelled' as const};
      }
      refused('not_found');
    }
    if (!replaceableUpdate(scope.releases, op, current.journal)) {
      // Cancellation does not change the switch journal, including a recovery waiting for Runs.
      refuseAdmission(scope.releases, new UpdateAdmissionRefusal('operation_busy', current.journal, op));
    }
    setAsideUpdate(state, op);
    // A new offer identity is essential even when cancellation did not change current.
    state.offer = isNpmCandidate(op.candidate) ? {...op.candidate,candidateId:randomUUID()} : null;
    saveUpdateRecord(scope.releases,state); return response(op,'cancelled');
  }));
}
/** Acquisition rechecks authorization and current at each publication boundary. Caller holds L. */
export function assertAcquisitionLocked(releases: string, confirmation: HumanConfirmedNpmCandidate): NpmCandidate {
  const op = readUpdateRecord(releases).operation;
  if (!op || op.opId !== confirmation.opId) reject('operation_terminal');
  const c = op.candidate;
  if (!isNpmCandidate(c)) reject('confirmation_mismatch');
  if (c.candidateId !== confirmation.candidateId || c.metadataDigest !== confirmation.metadataDigest || c.expectedActive !== confirmation.expectedActive)
    reject('confirmation_mismatch');
  if (currentRelease(releases) !== c.expectedActive) reject('expected_active_changed');
  if (completedUpdate(releases, op)) reject('operation_terminal');
  return c;
}

/** All acceptance predicates run before publication, including validation of projected records. */
function checkPreparedUpdate(request: {
  place: {releases:string;workspace:string}; candidate:PreparedCandidate;
  skills:{root:string;place:import('../installation/skill-write-contract.js').SkillIntent['place']};
  expectedCurrent:string|null; expectedInstallation:Installation;
}, observed: {installation:Installation|null;current:string|null;journal:SwitchJournal|null;state:UpdateRecord}) {
  const {place:{releases,workspace},candidate,skills,expectedCurrent,expectedInstallation}=request;
  if (stable(observed.installation) !== stable(expectedInstallation)) refused('stale');
  const {journal,state}=checkedManagedSwitch(releases,workspace,observed.current,observed.journal,observed.state);
  const target=releasePath(releases,{source:candidate.facts.source,edition:candidate.edition});
  const admission=admitUpdateLocked(releases,state,journal,{target,workspace,skills});
  if(admission.kind === 'resume') return admission;
  if(observed.current!==expectedCurrent) refused('stale');
  validateRelease(releases,target,candidate.edition);
  assertJournalUpdateHandoff(target,journal);
  return admission;
}
/** A local confirmation accepts already published code through the same operation Owner as screen updates. */
export function acceptPreparedUpdate(runtime: import('./update-runtime.js').UpdateRuntime, candidate: PreparedCandidate,
  skills: {root: string; place: import('../installation/skill-write-contract.js').SkillIntent['place']}, expectedCurrent: string | null, expectedInstallation: Installation): string {
  const {releases, workspace} = runtime.place;
  return updateDecision(releases, () => {
    const state=readUpdateRecord(releases);
    const admission=checkPreparedUpdate({place:runtime.place,candidate,skills,expectedCurrent,expectedInstallation}, {
      installation:new InstallationStore(installationPath(process.env)).read(),current:currentRelease(releases),
      journal:loadJournal({releases,workspace}),state,
    });
    if(admission.kind === 'resume')return admission.op.opId;
    // The saved candidate and its digest come from the same record shape, so they cannot disagree.
    const recorded = recordCandidate(candidate), opId = randomUUID(),
      operation: UpdateOperation = {opId, workspace, candidate: recorded, skills, reviewDigest:digestBytes(stable({candidate:recorded,skills})), phase:'staged', controller:null, failure:null};
    saveAcceptedUpdate(releases, state, operation, admission);
    return opId;
  });
}
