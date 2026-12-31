import { coordinatorInputSession } from '../coordinator/continuation.js';
import { activeCoordinatorRuns } from '../coordinator/requests.js';
import { readAgentsSettings } from '../agents-settings.js';
import { runtimeAdapter } from '../agents/registry.js';
import { contextLimitsFor, conversationBoundaryPolicy } from '../agents/context-limits.js';
import { conversationBoundary } from '@alpacawork/contract/agent-context';
import { taskInputSession } from './session-continuation.js';
import { existsSync } from 'node:fs';
import { controlSchemaState, inspectDatabaseHistory, inTransaction, touch } from '@alpacawork/db';
import { startDecision } from '../control/task-start-facts.js';
import { TaskRepository, TaskTree } from '../control/task-store.js';
import { readTaskContexts } from '../control/task-context.js';
import { automationCoordinatorInstructions, launchInstructions } from '../control/launch-instructions.js';
import { readPolicies } from '../control/policies.js';
import type { PolicySource } from '../control/project-settings.js';
import { savedReplyLanguage } from '../receiver/person-state.js';
/** Serve owns invocation reservations and command delivery. The DB outbox is authoritative until published. */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { AWAITING_RECEIPT_SQL, automationRunMinutes, type RunStore, type RunTransaction } from '@alpacawork/runs';
import { digestBytes, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { aiStackSchema, type AiRow, type Limits } from '@alpacawork/contract';
import { DELIVERY_STATE } from '@alpacawork/contract/control';
import { inputUnsettled, launchSchema, PROTOCOL_LIMITS, commandSchema, protocolFingerprint, type LaunchSnapshot, type RunCommand } from '@alpacawork/contract/run-protocol';
import { isAutomationRun, isCoordinatorRun, isTaskRun, RUN_ENDED_STATES, runNumber,
  type CoordinatorRunRecord, type ReadRunRecord, type RunRecord, type RuntimeRunRecord } from '@alpacawork/contract/run';
import { connectionPath, readConnection } from '@alpacawork/contract/connection';
import { issueRunCredential } from '../control/credentials.js';
import { invocationForRun, type AgentInvocation } from './launch-agent.js';
import { identityOf, publishCommand, publishLaunch } from './execution-files.js';
import { releaseForEntry, packageVersionForEntry } from '@alpacawork/core';
import { executionObligations, executionReference } from './execution-obligations.js';
import { claimCompaction } from './compactions.js';
import { aiHolds, heldAi, laterRows, startableAis, type AiHold } from './ai-holds.js';
import { defaultCoordinatorAiStack } from '../control/model-rules.js';
import type { AgentsSettings } from '../agents-settings.js';
import { strictResume, strictResumeValid } from '../control/resume-stop.js';
import { passRequestWords } from '../automations/request-pass.js';
import { scopedSettingsOfTasks } from '../control/scoped-settings.js';

/**
 * The folder a coordinator's agent works in: empty and its own (0700, made by the scheduler before it reserves the
 * attempt), never the workspace or a Task's code. It is under the root, so the agent finds the root's skills.
 */
export const coordinatorCwd = (root: string): string => join(root, '.alpacawork', 'coordinator', 'cwd');

export function attemptOf(store: Pick<RunStore, 'connection'>, id: string): LaunchSnapshot | null {
  const row = store.connection.prepare('SELECT a.launch_json,r.prompt FROM run_attempts a JOIN runs r ON r.id=a.run_no WHERE a.run_no=?').get(runNumber(id));
  return row ? launchSchema.parse({ ...JSON.parse(String(row.launch_json)), prompt: String(row.prompt) }) : null;
}
/** What the policy chain of a Task or project is read from: it and those above it, with the policies that apply. */
function readPolicySource(store: RunStore, taskId: string): PolicySource {
  const db = store.connection, tasks = new TaskRepository(store.root, db), ancestry = tasks.ancestry(taskId);
  const tree = new TaskTree(tasks.getMany(ancestry.map(each => each.id)));
  return { tree, contexts: readTaskContexts(db, tree), policies: readPolicies(db, tree.projects(taskId).map(project => project.id)) };
}
/** A Task's Run is told its role, the reply language and the policies as they stand when its attempt is reserved. */
function taskRunInstructions(store: RunStore, run: RunRecord, limit?: number): string {
  const task = run.task;
  return launchInstructions(readPolicySource(store, task), task, run.role === 'owner', savedReplyLanguage(store.root), limit);
}
function automationCoordinatorRunInstructions(store: RunStore, projectId: string, limit?: number): string {
  return automationCoordinatorInstructions(readPolicySource(store, projectId), projectId, savedReplyLanguage(store.root), limit);
}
/**
 * The launch with its system instructions, in the first form that fits the launch's limits: with the full policy, with
 * the command that reads it, or none (the request alone, as a launch without system instructions).
 */
function withInstructions(build: (limit?: number) => string, launch: Omit<LaunchSnapshot, 'instructions'>): LaunchSnapshot {
  const forms = [...[undefined, 0].map(limit => ({ ...launch, instructions: build(limit) })), launch];
  return forms.find(form => Buffer.byteLength(JSON.stringify(form)) <= PROTOCOL_LIMITS.launch) ?? launch;
}
/**
 * Fixes what one attempt launches. A Task's Run calls alpacawork with its own credential, below its callers, in its
 * own directory, for its project's `limits.run_minutes`. A screen coordinator has no callers, works in its own empty folder, and uses the
 * scheduler's bound invocation and the credential passed to its launch environment.
 * An automation Run gets its own Run credential (never speaking as the screen coordinator), works in its per-Run empty
 * directory, has no Task instructions or compaction, and runs until its overall ceiling (`automation.deadlineAt`
 * via `automationRunMinutes`), never relying on `limits.run_minutes`.
 */
export function reserveAttempt(store: RunStore, tx: RunTransaction, run: RuntimeRunRecord, entry: string,
  limits: Pick<Limits, 'coordinator_run_minutes' | 'coordinator_command_seconds'>, invocation: AgentInvocation = invocationForRun(run)): LaunchSnapshot {
  if (attemptOf(store, run.id)) throw new Error(`Run already has an invocation: ${run.id}`);
  const db = store.connection;
  const row = db.prepare('SELECT prompt FROM runs WHERE id=?').get(runNumber(run.id))!;
  const workspaceId = String(db.prepare('SELECT id FROM workspace_identity WHERE singleton=1').get()!.id);
  const ancestors: string[] = [], seen = new Set<string>([run.id]);
  let caller = run.caller?.run;
  while (caller) {
    if (seen.has(caller)) throw new Error('Run caller cycle'); seen.add(caller); ancestors.push(caller);
    caller = tx.get(caller)?.caller?.run;
  }
  let server: string | null = null;
  try { server = readConnection(connectionPath(store.root)).url.origin; } catch { /* Offline maintenance does not launch. */ }
  const taskRun = isTaskRun(run), coordinator = isCoordinatorRun(run);
  const resumeIdentity = taskRun ? strictResume(db, run.requestId) : null;
  const runMinutes = coordinator ? limits.coordinator_run_minutes
    : isAutomationRun(run) ? automationRunMinutes(run, Date.now())
    : scopedSettingsOfTasks(db, [run.task], ['limits.run_minutes']).get(run.task)!['limits.run_minutes'];
  const attemptId = randomUUID();
  const compaction = taskRun && !resumeIdentity ? claimCompaction(db, run.id, attemptId, invocation, new Date().toISOString()) : null;
  // Only Task Runs auto-compact: coordinator turns reset at end of turn, and automation Runs are single-turn.
  let autoCompaction: LaunchSnapshot['autoCompaction'];
  if (taskRun) {
    const settings = readAgentsSettings(store.root);
    const { windowTokens } = contextLimitsFor(store.root, run, { settings });
    const boundary = conversationBoundary(conversationBoundaryPolicy(settings), windowTokens);
    if (boundary && !resumeIdentity) autoCompaction = { tokens: boundary.tokens, windowTokens };
  }
  const bare = { protocol: 1 as const, workspaceId, runId: run.id,
    attemptId, compaction, ...(autoCompaction && { autoCompaction }), ...(resumeIdentity && { resumeIdentity }),
    cwd: coordinator ? coordinatorCwd(store.root) : run.cwd, invocation, prompt: String(row.prompt),
    initialInputId: randomUUID(), format: protocolFingerprint(), runMinutes, commandSeconds: coordinator ? limits.coordinator_command_seconds : null,
    credential: coordinator ? null : issueRunCredential(store.root, run.id), entry, version: packageVersionForEntry(entry), server, ancestors, release: releaseForEntry(entry) };
  const instructionBuilder = taskRun
    ? (limit?: number) => taskRunInstructions(store, run, limit)
    : isAutomationRun(run) && run.automation.kind === 'coordinator' && run.automation.projectId !== null
      ? (limit?: number) => automationCoordinatorRunInstructions(store, run.automation.projectId!, limit)
      : null;
  const launch = launchSchema.parse(instructionBuilder ? withInstructions(instructionBuilder, bare) : bare);
  const { prompt: _prompt, ...storedLaunch } = launch;
  db.prepare('INSERT INTO run_attempts(run_no,attempt_id,launch_json) VALUES (?,?,?)')
    .run(runNumber(run.id), launch.attemptId, JSON.stringify(storedLaunch));
  touch(db, { kind: 'attempt', id: launch.attemptId });
  db.prepare(`INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial) VALUES (?,?,?,?,'reserved',1)`)
    .run(launch.initialInputId, launch.attemptId, runNumber(run.id), digestBytes(launch.prompt));
  touch(db, { kind: 'input', id: launch.initialInputId });
  return launch;
}
export function enqueueCommand(store: RunStore, launch: LaunchSnapshot, input: {
  type: RunCommand['type']; inputId?: string; instructionRunId?: string; text?: string; operationId?: string;
}): RunCommand {
  const db = store.connection;
  if (!db.isTransaction) throw new Error('Commands must be reserved in the control transaction');
  const seq = Number(db.prepare('SELECT coalesce(max(seq),0)+1 AS next FROM run_commands WHERE attempt_id=?').get(launch.attemptId)!.next);
  const command = commandSchema.parse({ ...identityOf(launch), seq, commandId: randomUUID(), type: input.type,
    inputId: input.inputId ?? null, instructionRunId: input.instructionRunId ?? null, text: input.text ?? null,
    contentDigest: input.text === undefined ? null : digestBytes(input.text), operationId: input.operationId ?? null });
  db.prepare(`INSERT INTO run_commands(attempt_id,seq,command_id,type,input_id,instruction_run_no,operation_id,text,content_digest) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(launch.attemptId, seq, command.commandId, command.type, command.inputId,
      command.instructionRunId ? runNumber(command.instructionRunId) : null, command.operationId, command.text, command.contentDigest);
  return command;
}
/** The attempt fixes execution identity; the outbox row owns each command fact once. */
export function commandOf(row: Record<string, SQLOutputValue>): RunCommand {
  const identity = identityOf(JSON.parse(String(row.launch_json)));
  if (identity.attemptId !== row.attempt_id || identity.runId !== `R${row.run_no}`)
    throw new Error(`Command ${row.command_id} launch identity mismatch`);
  return commandSchema.parse({ ...identity, seq: row.seq, commandId: row.command_id, type: row.type,
    inputId: row.input_id, instructionRunId: row.instruction_run_no === null ? null : `R${row.instruction_run_no}`,
    operationId: row.operation_id, text: row.text, contentDigest: row.content_digest });
}
/**
 * Queued work with a reservation stays queued while delivery remains uncertain. A resolved one holds no Run: its instruction
 * ended when it was resolved (`resolveUncertainInputs`). Only one that carries returns waits past the Run it was fed to (the importer's `endUnconfirmed`).
 */
export function queuedInputReservations(store: RunStore, runIds?: readonly string[]): Set<number> {
  if (runIds?.length === 0) return new Set();
  return new Set(store.connection.prepare(`SELECT i.instruction_run_no FROM runs q JOIN run_inputs i ON i.instruction_run_no=q.id JOIN run_attempts a USING(attempt_id)
    WHERE q.state='queued' ${runIds ? 'AND q.id IN (SELECT value FROM json_each(?))' : ''}
      AND (i.state NOT IN ('not_sent','resolved') OR a.completed_digest IS NULL)`)
    .all(...runIds ? [JSON.stringify(runIds.map(runNumber))] : []).map(r => Number(r.instruction_run_no)));
}
/**
 * Runs that hold their lane: the invocation's record is at fault, or a receipt is missing while it has not completed or
 * while the request handed over still waits. One whose request has ended holds nothing: its requester was told.
 */
export function blockedInvocations(store: RunStore, runIds: readonly string[]): Set<number> {
  if (!runIds.length) return new Set();
  return new Set(store.connection.prepare(`SELECT DISTINCT a.run_no FROM run_attempts a LEFT JOIN run_inputs i USING(attempt_id)
    WHERE a.run_no IN (SELECT value FROM json_each(?)) AND ((a.diagnostic IS NOT NULL AND json_extract(a.diagnostic,'$.kind')<>'launch_aborted')
      OR i.state IN (${AWAITING_RECEIPT_SQL}) AND (a.completed_digest IS NULL
        OR EXISTS (SELECT 1 FROM runs fed WHERE fed.id=i.instruction_run_no AND fed.state='queued')))`).all(JSON.stringify(runIds.map(runNumber))).map(r => Number(r.run_no)));
}
/**
 * The placement has ended or a person's replacement Request takes over its uncertain inputs
 * (ReturnLifecycle.resendUnconfirmed). Mark them `resolved`, keeping the receipt evidence. A queued Run
 * for one of these instructions ends with its Request so it cannot be sent again. Called in the caller's
 * control transaction on `db`.
 */
export function resolveUncertainInputs(db: DatabaseSync, tx: RunTransaction, placementId: string): void {
  const inputs = db.prepare(`SELECT i.input_id,i.instruction_run_no FROM run_inputs i JOIN run_attempts a USING(attempt_id)
    JOIN runs r ON r.id=a.run_no WHERE r.placement_id=? AND i.state='uncertain'`).all(placementId);
  for (const input of inputs) {
    const instruction = tx.get(`R${input.instruction_run_no}`);
    if (instruction?.state === 'queued') tx.abortRequest(instruction, instruction.requestId);
    db.prepare("UPDATE run_inputs SET state='resolved' WHERE input_id=?").run(String(input.input_id));
    touch(db, { kind: 'input', id: String(input.input_id) });
  }
}
/**
 * A working Run takes queued work only when its provider can receive it in the live turn. It needs a session,
 * no stop request, and open input (no attempt diagnostic or unsettled receipt).
 * planInputs feeds by it, and wake reads a busy seat by the same predicate.
 */
export function takesInput<Run extends Pick<ReadRunRecord, 'state' | 'stop_requested' | 'session' | 'launch'>>(run: Run,
  closed: boolean): run is Run & { session: NonNullable<Run['session']> } {
  return run.state === 'running' && !run.stop_requested && run.session !== null && !closed &&
    runtimeAdapter(run.launch.adapter)?.acceptsLiveInput === true;
}
/**
 * Whether a queued Task Run's Request lets it go now, by launch (the scheduler) or into a working agent (planInputs):
 * the Request must stand and be confirmed, and the Task's start policy must allow it. How each path holds or skips is
 * its own; a rule about whether the work may start belongs here.
 */
export function queuedStart(store: Pick<RunStore, 'connection' | 'root'>, tx: RunTransaction, run: RunRecord) {
  const request = tx.getRequest(run.requestId);
  if (!request || request.deliveryState === DELIVERY_STATE.recorded_unconfirmed || request.deliveryState === DELIVERY_STATE.aborted)
    return { kind: 'reject' as const, code: 'request decision is not confirmed', invalidateRequest: false };
  if (!strictResumeValid(store.root, store.connection, tx, run))
    return { kind: 'reject' as const, code: 'resume scope changed', invalidateRequest: true };
  const start = startDecision(store.connection, run.requestId, run.task);
  if (start.kind === 'reject') return { kind: 'reject' as const, code: start.code, invalidateRequest: start.invalidateRequest === true };
  return start.kind === 'wait' ? { kind: 'wait' as const } : { kind: 'go' as const, request };
}
type RequestBackedRun = RunRecord | CoordinatorRunRecord;
/** A joined input shares the working Run's remaining candidates and final result. */
function compatibleFallbacks(db: DatabaseSync, working: RequestBackedRun, pending: RequestBackedRun): boolean {
  const read = db.prepare('SELECT ai_stack FROM requests WHERE id=?');
  const remaining = (run: RequestBackedRun) => {
    const value = read.get(run.requestId)?.ai_stack;
    return typeof value === 'string' ? aiStackSchema.parse(JSON.parse(value)).slice((run.attempt ?? 0) + 1) : [];
  };
  return isDeepStrictEqual(remaining(working), remaining(pending));
}

/**
 * Work does not join a Run whose AI a limit now holds while another AI it may use is free: it waits and starts there
 * instead, as a new Run would. A Task's work may move to a later AI of its stack; a coordinator message to any AI of the
 * coordinator's.
 */
function heldForJoin(db: DatabaseSync, holds: readonly AiHold[], working: RequestBackedRun, next: RequestBackedRun,
  config: AgentsSettings | null): boolean {
  if (!config || !heldAi(holds, { agent: working.agent, values: working.launch.values })) return false;
  let rows: readonly AiRow[] = [], after = -1;
  if (isCoordinatorRun(next)) rows = defaultCoordinatorAiStack(db, config);
  else {
    const value = db.prepare('SELECT ai_stack FROM requests WHERE id=?').get(next.requestId)?.ai_stack;
    if (typeof value === 'string') { rows = aiStackSchema.parse(JSON.parse(value)); after = next.attempt ?? 0; }
  }
  // Only an AI it could start on now counts, as at its launch.
  return !startableAis(config, next, laterRows(rows, after, holds, true)).next().done;
}

/**
 * FeedPlanner alone decides whether queued work can join a live invocation. A Task's queued work joins its
 * placement's working Run by itself; a message to the screen's coordinator joins only when the person sends it now
 * (`joinRequested`), and a later one may go before an earlier one that waits. Automation Runs never take joined input.
 */
export function planInputs(store: RunStore): void {
  const stops = new StopDeliveryOwner(store);
  store.write(tx => {
    const runs = tx.forSettle();
    let holds: AiHold[] | undefined, settings: ReturnType<typeof readAgentsSettings> | undefined;
    for (const run of runs) {
      // The settle graph includes ended resume ancestors; only unfinished Runs own input delivery.
      if (RUN_ENDED_STATES.some(state => state === run.state)) continue;
      const launch = attemptOf(store, run.id);
      if (!launch) continue;
      if (run.stop_requested) stops.reserve(run.id);
      const inputs = store.connection.prepare('SELECT * FROM run_inputs WHERE attempt_id=?').all(launch.attemptId);
      for (const input of inputs) {
        const instruction = tx.runtimeGet(`R${input.instruction_run_no}`);
        if (!instruction?.stop_requested && instruction?.state !== 'cancelled') continue;
        if (!inputUnsettled(input.state)) continue;
        stops.cancelInput(launch, String(input.input_id), instruction.id);
      }
      if (isAutomationRun(run)) continue;
      if (launch.resumeIdentity) continue;
      const closed = !!store.connection.prepare('SELECT diagnostic FROM run_attempts WHERE attempt_id=?').get(launch.attemptId)?.diagnostic ||
        inputs.some(i => inputUnsettled(i.state));
      if (!takesInput(run, closed)) continue;
      const lane: readonly RequestBackedRun[] = isCoordinatorRun(run)
        ? activeCoordinatorRuns(store.connection, run.conversationId) : tx.conversationRuns(run.placementId);
      for (const next of lane) {
        if (next.state !== 'queued' || isCoordinatorRun(next) && !next.joinRequested) continue;
        if (isTaskRun(next) && strictResume(store.connection, next.requestId)) break;
        if (isTaskRun(next) && queuedStart(store, tx, next).kind !== 'go') break;
        const reserved = store.connection.prepare('SELECT state FROM run_inputs WHERE instruction_run_no=?').get(runNumber(next.id));
        if (reserved) { if (reserved.state === 'taken') continue; break; }
        // One the working invocation cannot take: a Task's work waits in order; a coordinator message answers on its
        // own and holds back no later one.
        let session: RuntimeRunRecord['session'];
        settings ??= readAgentsSettings(store.root);
        const config = settings.ok ? settings.config : null;
        if (isCoordinatorRun(run) && isCoordinatorRun(next)) {
          if (!settings.ok) continue;
          session = coordinatorInputSession(store.connection, settings.config, run, next);
        } else session = taskInputSession(runs, next, run);
        if (next.stop_requested || !session || !compatibleFallbacks(store.connection, run, next) ||
          heldForJoin(store.connection, holds ??= aiHolds(store.connection, Date.now()), run, next, config)) { if (isCoordinatorRun(next)) continue; break; }
        // Words sent later never overtake ones still on their way through the automations.
        if (!passRequestWords(store.connection, store.root, next)) break;
        const promptRow = store.connection.prepare('SELECT prompt FROM runs WHERE id=?').get(runNumber(next.id));
        const prompt = promptRow ? String(promptRow.prompt) : null;
        if (!prompt) break;
        if (!next.session) tx.update({ ...next, session });
        const inputId = randomUUID();
        store.connection.prepare(`INSERT INTO run_inputs(input_id,attempt_id,instruction_run_no,content_digest,state,initial)
          VALUES (?,?,?,?,'reserved',0)`).run(inputId, launch.attemptId, runNumber(next.id), digestBytes(prompt));
        touch(store.connection, { kind: 'input', id: inputId });
        enqueueCommand(store, launch, { type: 'input', inputId, instructionRunId: next.id, text: prompt });
        break;
      }
    }
  });
}
/** The commands a stop reserves; unpublished commands use the outbox partial index. */
const STOP_COMMANDS = "type IN ('stop','cancel-input')";
/** Publishes the commands `where` selects, stops first. */
function publish(store: RunStore, where: string, ...values: SQLInputValue[]): void {
  const rows = store.connection.prepare(`SELECT c.*,a.run_no,a.launch_json FROM run_commands c JOIN run_attempts a USING(attempt_id)
    WHERE published=0 ${where} ORDER BY CASE type WHEN 'stop' THEN 0 WHEN 'cancel-input' THEN 1 ELSE 2 END,seq`).all(...values);
  for (const row of rows) {
    const command = commandOf(row);
    publishCommand(store.root, command);
    store.write(() => store.connection.prepare('UPDATE run_commands SET published=1 WHERE command_id=? AND published=0').run(String(row.command_id)));
  }
}
export function publishCommands(store: RunStore, stopsOnly = false): void {
  publish(store, stopsOnly ? `AND ${STOP_COMMANDS}` : '');
}
export function publishAttempt(store: RunStore, launch: LaunchSnapshot): void { publishLaunch(store.root, launch); }
/** StopDeliveryOwner owns the meaning of stop success for HTTP, replay, query, quiesce and restart. */
export class StopDeliveryOwner {
  constructor(readonly store: RunStore) {}
  /**
   * A receipt proves its save; one whose operation reserved stop and cancel-input commands (run stop, and a stopped
   * task report, which stops the Task's Runs in its own transaction) additionally promises their publication. Only
   * the operation's own commands (`opId`) decide it: a stop another operation left pending is that one's to answer.
   */
  completeOperation(opId: string): void {
    this.gated(() => publish(this.store, `AND ${STOP_COMMANDS} AND operation_id=?`, opId));
  }
  hasPendingOperation(opId: string, db = this.store.connection): boolean {
    return db.prepare(`SELECT 1 FROM run_commands WHERE published=0 AND ${STOP_COMMANDS} AND operation_id=?`).get(opId) !== undefined;
  }
  reserve(id: string, operationId?: string): void {
    const launch = attemptOf(this.store, id);
    if (!launch) return; // queued work has no external execution to stop.
    const prior = this.store.connection.prepare("SELECT 1 FROM run_commands WHERE attempt_id=? AND type='stop'").get(launch.attemptId);
    if (!prior) enqueueCommand(this.store, launch, { type: 'stop', operationId });
  }
  /** One cancel-input per input, whichever stop or cancellation noticed it first; the first one's operation answers for it. */
  cancelInput(launch: LaunchSnapshot, inputId: string, instructionRunId: string, operationId?: string): void {
    const prior = this.store.connection.prepare("SELECT 1 FROM run_commands WHERE attempt_id=? AND type='cancel-input' AND input_id=?").get(launch.attemptId, inputId);
    if (!prior) enqueueCommand(this.store, launch, { type: 'cancel-input', inputId, instructionRunId, operationId });
  }
  gate(): void {
    this.gated(() => publishCommands(this.store, true));
  }
  private gated(publication: () => void): void {
    try { publication(); }
    catch (cause) { throw new Problem(PROBLEM_CODE.unavailable, 'Stop committed but delivery is pending; retry the original write with the same input, operation ID and restore ID', { state: 'committed_pending_delivery' },
      { reason: { kind: 'stop_committed_but_publication_pending_query_or_retry_same_operation_id' }, cause }); }
  }
}
/** Select and decode this workspace's durable execution-contract users at one SQLite read point. */
export function executionReferences(store: Pick<RunStore, 'connection' | 'root'>) {
  return inTransaction({ root: store.root, db: store.connection, borrowed: true, savepoint: 'execution',
    exec: (db, sql) => db.exec(sql),
    notSynchronous: () => new Problem(PROBLEM_CODE.invalidInput, 'Execution reference reads must be synchronous', undefined,
      { reason: { kind: 'control_transaction_callback_must_synchronous' } }),
  }, 'BEGIN', () => {
    // Only live contract users are retained; historical prompts can exceed a gigabyte in aggregate.
    const contractUsers: { runId: string; attemptId: string; format: string }[] = [];
    const runtimeUsers: { runId: string; attemptId: string; release: string }[] = [];
    for (const a of executionObligations(store)) {
      const launch = executionReference(store, a);
      contractUsers.push({ runId: launch.runId, attemptId: launch.attemptId, format: launch.format });
      if (launch.release) runtimeUsers.push({ runId: launch.runId, attemptId: launch.attemptId, release: launch.release });
    }
    return { contractUsers, runtimeUsers };
  });
}
const unfinishedRunFilter = `state IS NULL OR state NOT IN (${RUN_ENDED_STATES.map(() => '?').join(',')})`;
export const countUnpublishedStops = (db: DatabaseSync) =>
  Number(db.prepare("SELECT count(*) AS n FROM run_commands WHERE type IN ('stop','cancel-input') AND published=0").get()!.n);

export const updateRunSequence = (db: DatabaseSync) =>
  Number(db.prepare('SELECT next_number FROM run_sequence WHERE singleton=1').get()!.next_number);

export function inspectUpdateRuns(store: Pick<RunStore, 'connection' | 'root'>) {
  const db = store.connection;
  return inTransaction({ root: store.root, db, borrowed: true, savepoint: 'update_runs',
    exec: (connection, sql) => connection.exec(sql),
    notSynchronous: () => new Problem(PROBLEM_CODE.invalidInput, 'Update Run inspection must be synchronous'),
  }, 'BEGIN', () => {
    const sequence = updateRunSequence(db);
    const unfinished = Number(db.prepare(`SELECT count(*) AS n FROM runs INDEXED BY runs_state WHERE ${unfinishedRunFilter}`).get(...RUN_ENDED_STATES)!.n);
    const stops = countUnpublishedStops(db);
    return { sequence, stops, runs: Math.max(unfinished, executionObligations(store).length) };
  });
}

export function inspectWorkspaceSchema(db: DatabaseSync, root: string) {
  const host = join(root, '.alpacawork', 'host.sqlite');
  return { schema: Number(db.prepare('PRAGMA user_version').get()!.user_version), control: controlSchemaState(db),
    host: existsSync(host) ? inspectDatabaseHistory(host, 'host', { busyTimeoutMs: 1000 }) : null };
}

/** Same execution references for FORMAT preflight and release collection. */
export function inspectExecution(store: Pick<RunStore, 'connection' | 'root'>) {
  const db = store.connection;
  const { contractUsers, runtimeUsers } = executionReferences(store);
  // The state index covers this query without reading prompts or historical Run records.
  const unfinishedRuns = db.prepare(`SELECT id FROM runs INDEXED BY runs_state WHERE ${unfinishedRunFilter} ORDER BY id`)
    .all(...RUN_ENDED_STATES).map(row => 'R' + row.id);
  return { workspace: store.root, ...inspectWorkspaceSchema(db, store.root),
    unfinishedRuns, contractUsers, runtimeUsers, unpublishedStops: countUnpublishedStops(db) };
}
