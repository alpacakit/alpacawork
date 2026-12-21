/** A Run receives a scoped token from its manager; CLI input cannot choose an actor. Who calls is resolveCaller's alone. */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, writeSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { hasCode, platform, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { COORDINATOR_SOURCES, isDigest } from '@alpacawork/raw';
import { localCaller } from '@alpacawork/contract/access-boundaries';
import { COORDINATOR_RUN_TOKEN_ENV } from '@alpacawork/contract/agent-environment';
import { runIdSchema } from '@alpacawork/contract/fields';
import { isAutomationRun, isCoordinatorRun } from '@alpacawork/contract/run';
import { RunStore } from '@alpacawork/runs';
import type { Caller } from './authorize.js';
import { RunEventImporter } from '../runs/event-importer.js';
import { resolveAutomationRunCaller, resolveProgramCredential } from '../automations/program-credentials.js';

const FILE = 'run-credential.key';
function openKey(path: string, allowMissing: boolean): number | null {
  try { return platform.files.openNoFollow(path, constants.O_RDONLY); }
  catch (error) {
    if (allowMissing && hasCode(error, 'ENOENT')) return null;
    throw new Problem(PROBLEM_CODE.forbidden, 'Run credential key is unavailable', undefined, { reason: { kind: 'run_credential_key_unavailable' } });
  }
}

function key(root: string, create: boolean): Buffer {
  const folder = join(root, '.alpacawork'), path = join(folder, FILE);
  let fd = openKey(path, create);
  if (fd === null) {
    const generated = randomBytes(32), temporaryPath = join(folder, `.${FILE}.${randomUUID()}`);
    let created = -1, ownsTemporary = false;
    try {
      created = openSync(temporaryPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      ownsTemporary = true;
      let offset = 0;
      while (offset < generated.length) {
        const count = writeSync(created, generated, offset, generated.length - offset);
        if (count === 0) throw new Error('Run credential key write made no progress');
        offset += count;
      }
      platform.files.syncFile(created);
      closeSync(created);
      created = -1;
      platform.user.restrictPrivate(temporaryPath);
      try {
        platform.files.publish(temporaryPath, path);
        unlinkSync(temporaryPath);
        ownsTemporary = false;
        platform.files.syncDirectory(folder);
      } catch (cause) {
        if (!hasCode(cause, 'EEXIST')) throw cause;
        // Another creator published first; always read and validate its key.
      }
    } finally {
      try { if (created >= 0) closeSync(created); }
      finally {
        if (ownsTemporary) {
          try { unlinkSync(temporaryPath); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
        }
      }
    }
    fd = openKey(path, false)!;
  }
  try {
    const stat = fstatSync(fd);
    if (stat.size !== 32)
      throw new Problem(PROBLEM_CODE.forbidden, 'Run credential key has invalid shape', undefined,
        { reason: { kind: 'run_credential_key_has_unsafe_permissions_or_shape' } });
    return readFileSync(fd);
  } finally { closeSync(fd); }
}
export function issueRunCredential(root: string, runId: string): string {
  const id = runIdSchema.parse(runId);
  return createHmac('sha256', key(root, true)).update(id).digest('hex');
}
export function verifyRunCredential(root: string, runId: string, token: string): boolean {
  if (!runIdSchema.safeParse(runId).success || !isDigest(token)) return false;
  let expected: Buffer;
  try { expected = createHmac('sha256', key(root, false)).update(runId).digest(); }
  catch { return false; }
  return timingSafeEqual(expected, Buffer.from(token, 'hex'));
}

export const outsideProviders = COORDINATOR_SOURCES.filter(source => source !== 'mcp' && source !== 'screen');
/**
 * What a request says about its caller, for resolveCaller to decide: a Run's credential, or the agent conversation it
 * comes from (HTTP sends them as headers; the local CLI has them in its environment). `replayOpId` names a `task report`
 * sent again under its operation ID, which its Run may have ended with.
 */
export type CallerClaim = {
  run?: { runId: string; token: string };
  program?: string;
  direct?: { provider: (typeof outsideProviders)[number]; conversationId: string };
  replayOpId?: string;
  mcp?: true;
};

/** Local management accepts human or Task Run credentials. Release authorization decides the Task Run's grant. */
export function localManagementClaim(env: Readonly<Record<string, string | undefined>>): CallerClaim {
  if (COORDINATOR_RUN_TOKEN_ENV in env)
    throw new Problem(PROBLEM_CODE.forbidden, 'Screen coordinators cannot use local management commands');
  if (env.ALPACAWORK_PROGRAM_TOKEN !== undefined)
    throw new Problem(PROBLEM_CODE.forbidden, 'Automation programs cannot use local management commands');
  return localCaller.claimsRun(env)
    ? { run: { runId: env.ALPACAWORK_RUN ?? '', token: env.ALPACAWORK_RUN_TOKEN ?? '' } } : {};
}

/**
 * The credential identifies the Run. Its record determines whether it calls as the screen coordinator, as an
 * automation, or as a current Task placement. An operation replay may outlive the Task Run that reported it.
 * Only an unmanaged Claude Code or Codex conversation may call as an outside coordinator. A managed session can
 * call before its session is imported, so a session with no known owner is looked up again after an import.
 * A caller without an identity is a person. `store` reads the control database (null while there is none).
 *
 * A write identifies its caller once before it begins, where the import may run, and again inside its transaction on
 * `store` borrowing the write's connection: there the import never runs (`importedSessions`) and nothing else opens.
 * The read thread passes `importing` false: it never writes, and sends a caller an import could change to the main
 * thread first (`resolvingMayImport`).
 */
export function resolveCaller(root: string, claim: CallerClaim, store: RunStore | null, importing = true): Caller {
  if (claim.program !== undefined) return resolveProgramCredential(root, store?.connection, claim.program);
  if (claim.run) return runCaller(root, claim.run, claim.replayOpId, store);
  if (claim.mcp) return { kind: 'coordinator', source: 'mcp', conversation: 'mcp' };
  if (!claim.direct) return { kind: 'human' };
  const { provider, conversationId } = claim.direct;
  if (!store) return { kind: 'coordinator', source: provider, conversation: conversationId };
  let owner = store.sessionOwner(conversationId);
  if (owner === null && importing && importedSessions(root, store)) owner = store.sessionOwner(conversationId);
  if (owner !== null)
    throw new Problem(PROBLEM_CODE.forbidden, 'This conversation belongs to an alpacawork Run', { conversation: owner },
      { reason: { kind: 'conversation_belongs_alpacawork_run' } });
  return { kind: 'coordinator', source: provider, conversation: conversationId };
}

/** Whether resolving this claim could run the import, which writes: such a caller is resolved on the server's main thread. */
export function resolvingMayImport(claim: CallerClaim, store: RunStore | null): boolean {
  if (claim.run || !claim.direct || !store) return false;
  return store.sessionOwner(claim.direct.conversationId) === null &&
    store.connection.prepare("SELECT 1 FROM runs WHERE state='running' AND session_id IS NULL LIMIT 1").get() !== undefined;
}

function runCaller(root: string, credential: { runId: string; token: string }, replayOpId: string | undefined,
  store: RunStore | null): Caller {
  if (!verifyRunCredential(root, credential.runId, credential.token))
    throw new Problem(PROBLEM_CODE.forbidden, 'Run credential is missing or invalid', undefined, { reason: { kind: 'run_credential_missing_or_invalid' } });
  const found = store?.credentialOf(credential.runId);
  if (!store || !found) throw new Problem(PROBLEM_CODE.forbidden, 'Run is not a current placement', undefined, { reason: { kind: 'run_not_current_placement' } });
  const { run, placement } = found;
  if (isCoordinatorRun(run))
    return { kind: 'coordinator', source: 'screen', conversation: run.conversationId, runId: run.id };
  if (isAutomationRun(run)) {
    const caller = resolveAutomationRunCaller(store.connection, run);
    if (!caller)
      throw new Problem(PROBLEM_CODE.forbidden, 'Run is not a current placement', undefined, { reason: { kind: 'run_not_current_placement' } });
    return caller;
  }
  const current = run.state === 'running' && placement !== null && placement.active && placement.taskId === run.task &&
    (run.role !== 'owner' || placement.responsible);
  if (!current && !(replayOpId !== undefined && store.connection.prepare(`SELECT 1 FROM cli_operations o
      JOIN task_log l ON l.id=o.op_id WHERE o.op_id=? AND o.operation='task/report' AND json_extract(l.entry,'$.runId')=?`)
      .get(replayOpId, run.id)))
    throw new Problem(PROBLEM_CODE.forbidden, 'Run is not a current placement', undefined, { reason: { kind: 'run_not_current_placement' } });
  return { kind: 'run', runId: run.id, placementId: run.placementId, taskId: run.task, role: run.role,
    responsible: placement?.responsible === true };
}

/**
 * A Run learns its session from its own output, so its conversation can call before the session is imported: while a
 * Run runs without one, import once to distinguish managed sessions from outside conversations.
 * Never import inside a write: it could acknowledge events the write may still roll back.
 */
function importedSessions(root: string, store: RunStore): boolean {
  if (store.connection.isTransaction) return false;
  const pending = store.connection.prepare("SELECT id FROM runs WHERE state='running' AND session_id IS NULL").all();
  if (!pending.length) return false;
  // A wait for the lock would hold the server's thread, and with it the write holding the lock.
  const importer = RunStore.openExisting(root, { busyTimeoutMs: 0 });
  if (!importer) return false;
  try {
    const events = new RunEventImporter(importer), ids = pending.map(row => `R${row.id}`);
    events.pass(ids);
    events.discoverSessions(ids);
  } finally { importer.close(); }
  return true;
}
