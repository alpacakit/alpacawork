import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { resumeEvidenceSchema, resumeReasonSchema, type ResumeIdentity, type ResumeReason, type ResumeTarget } from '@alpacawork/contract';
import { isTaskRun, runNumber, type RunRecord } from '@alpacawork/contract/run';
import { DELIVERY_STATE } from '@alpacawork/contract/control';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { UNFINISHED_SQL, type RunTransaction } from '@alpacawork/runs';
import type { ControlTask } from '@alpacawork/raw';
import { currentTaskFailure } from './ball.js';
import { TaskRepository } from './task-store.js';
import { runtimeAdapter } from '../agents/registry.js';

type Stop = { target: ResumeTarget; source: RunRecord };
type EligibleStop = Stop & { identity: ResumeIdentity; scope: string };

export function resumeProblem(reason: ResumeReason): Problem {
  return new Problem(PROBLEM_CODE.conflict, 'Cannot resume this stopped conversation', { resumeReason: reason, preserveDraft: true },
    { reason: { kind: 'stopped_conversation_cannot_resume' } });
}

export function resumeReasonOf(problem: Problem): ResumeReason | null {
  const detail = problem.detail as { resumeReason?: unknown } | undefined;
  return resumeReasonSchema.safeParse(detail?.resumeReason).data ?? null;
}

export function currentResumeStop(task: ControlTask, tx: Pick<RunTransaction, 'responsiblePlacement' | 'runtimeGet' | 'getRequest'>): Stop | null {
  const failure = currentTaskFailure(task.meta), placement = tx.responsiblePlacement(task.id);
  const source = failure?.runId && tx.runtimeGet(failure.runId);
  if (!placement?.active || !failure || !source || !isTaskRun(source) || source.role !== 'owner' ||
    source.task !== task.id || source.placementId !== placement.id || source.state !== 'failed' ||
    tx.getRequest(source.requestId)?.placementRevision !== placement.revision) return null;
  return { target: { failureLogId: failure.id, runId: source.id, placementRevision: placement.revision }, source };
}

function latestRequest(db: DatabaseSync, task: string): string | null {
  return db.prepare('SELECT id FROM requests WHERE task_id=? ORDER BY rowid DESC LIMIT 1').get(task)?.id as string | undefined ?? null;
}

export function initialResumeInput(db: DatabaseSync, attempt: string) {
  return db.prepare('SELECT state FROM run_inputs WHERE attempt_id=? AND initial=1').get(attempt)?.state ?? null;
}

/** A log entry that changes where a Task stands for a resume: a move, archive, restore or delete, a hold, unhold or stop. */
const SCOPE_EVENT_SQL = `(kind IN ('moved','archived','restored','deleted') OR json_extract(entry,'$.stage.action') IN ('hold','unhold','stop'))`;

/** Hold/unhold remains visible to this fence even if the Task returns to the same state. */
export function resumeScope(root: string, db: DatabaseSync, task: string): string | null {
  const ancestry = new TaskRepository(root, db).ancestry(task);
  if (ancestry.some(item => item.meta.lifecycle !== 'active' || item.meta.hold ||
    item.meta.baseState === 'stopped' || item.meta.baseState === 'done')) return null;
  const latest = db.prepare(`SELECT l.id FROM task_log l WHERE l.task_id=(SELECT id FROM tasks WHERE external_id=?)
    AND ${SCOPE_EVENT_SQL} ORDER BY l.ordinal DESC LIMIT 1`);
  return JSON.stringify(ancestry.map(each => [each.id, latest.get(each.id)?.id ?? null]));
}

/** Whether the Task or one above it was held, stopped or moved after the stop was logged: a person took a hand since. */
function scopeChangedSince(root: string, db: DatabaseSync, task: string, failureLogId: string): boolean {
  const after = db.prepare(`SELECT 1 FROM task_log l WHERE l.task_id=(SELECT id FROM tasks WHERE external_id=?)
    AND ${SCOPE_EVENT_SQL} AND l.rowid>(SELECT rowid FROM task_log WHERE id=?) LIMIT 1`);
  return new TaskRepository(root, db).ancestry(task).some(each => after.get(each.id, failureLogId));
}

export function stopHead(tx: Pick<RunTransaction, 'conversationHead'>, stop: Stop | null): RunRecord | null {
  return stop && tx.conversationHead(stop.source.placementId);
}

/** `head` is the conversation head of the stop's placement, read in the caller's transaction. */
export function checkStop(db: DatabaseSync, head: Pick<RunRecord, 'id'> | null, stop: Stop | null, target: ResumeTarget): ResumeReason | null {
  if (db.prepare('SELECT 1 FROM resume_acceptances WHERE failure_log_id=?').get(target.failureLogId)) return 'already_accepted';
  if (!stop || !isDeepStrictEqual(stop.target, target) || head?.id !== stop.source.id ||
    latestRequest(db, stop.source.task) !== stop.source.requestId) return 'stop_changed';
  return null;
}

export function resumeEligibility(root: string, db: DatabaseSync, stop: Stop): EligibleStop | ResumeReason {
  const attempt = db.prepare('SELECT attempt_id,resume_evidence,diagnostic,completed_digest FROM run_attempts WHERE run_no=?')
    .get(runNumber(stop.source.id));
  if (!attempt?.resume_evidence) return 'not_time_limited';
  const evidence = resumeEvidenceSchema.parse(JSON.parse(String(attempt.resume_evidence)));
  if (attempt.diagnostic || !attempt.completed_digest || !evidence.cleanExit || evidence.answered) return 'unsafe_end';
  const identity = evidence.identity;
  if (!identity || stop.source.session?.id !== identity.session || !runtimeAdapter(stop.source.launch.adapter)?.readyToResume)
    return 'identity_unverified';
  if (initialResumeInput(db, String(attempt.attempt_id)) !== 'taken' ||
    db.prepare(`SELECT 1 FROM run_inputs i JOIN run_attempts a USING(attempt_id) JOIN runs r ON r.id=a.run_no
    WHERE r.placement_id=? AND (i.state IN ('reserved','attempted','uncertain')
      OR (a.attempt_id=? AND i.state='resolved')) LIMIT 1`).get(stop.source.placementId, String(attempt.attempt_id)) ||
    db.prepare(`SELECT 1 FROM runs WHERE task_id=? AND state IN (${UNFINISHED_SQL}) LIMIT 1`).get(stop.source.task) ||
    db.prepare(`SELECT 1 FROM requests WHERE task_id=? AND delivery_state=? LIMIT 1`)
      .get(stop.source.task, DELIVERY_STATE.recorded_unconfirmed)) return 'inputs_unresolved';
  const scope = resumeScope(root, db, stop.source.task);
  if (scope === null) return 'scope_changed';
  return { ...stop, identity, scope };
}

/**
 * The server continues a stop by itself only as the person would with the same AI (an eligible stop), and only while
 * no one has held, stopped or moved the Task since it stopped.
 */
export function autoResumeRefusal(root: string, db: DatabaseSync, eligible: EligibleStop | ResumeReason | null, target: ResumeTarget): ResumeReason | null {
  if (!eligible) return 'stop_changed';
  if (typeof eligible === 'string') return eligible;
  return scopeChangedSince(root, db, eligible.source.task, target.failureLogId) ? 'scope_changed' : null;
}

export function strictResume(db: DatabaseSync, requestId: string): ResumeIdentity | null {
  const row = db.prepare(`SELECT a.resume_evidence FROM resume_acceptances c LEFT JOIN run_attempts a ON a.run_no=c.source_run_no
    WHERE c.request_id=? AND c.scope IS NOT NULL`).get(requestId);
  if (!row) return null;
  const { identity } = resumeEvidenceSchema.parse(JSON.parse(String(row.resume_evidence)));
  if (!identity) throw new Error('Accepted continuation lost its original session and model');
  return identity;
}

/** All pre-start callers use the same durable request, scope and original invocation facts. */
export function strictResumeValid(root: string, db: DatabaseSync, tx: RunTransaction, run: RunRecord): boolean {
  const guard = db.prepare(`SELECT c.scope,c.source_run_no,q.placement_revision,q.delivery_state FROM resume_acceptances c
    JOIN requests q ON q.id=c.request_id WHERE c.request_id=? AND c.scope IS NOT NULL`).get(run.requestId);
  if (!guard) return true;
  const source = tx.get(`R${guard.source_run_no}`), placement = tx.getPlacement(run.placementId);
  return !!source && placement?.active === true && placement.responsible && source.placementId === placement.id &&
    placement.revision === guard.placement_revision &&
    !run.stop_requested && guard.delivery_state !== DELIVERY_STATE.aborted &&
    guard.delivery_state !== DELIVERY_STATE.recorded_unconfirmed && latestRequest(db, run.task) === run.requestId &&
    guard.scope === resumeScope(root, db, run.task) && run.resumes === source.id && run.cwd === source.cwd &&
    run.agent === source.agent && run.launch.adapter === source.launch.adapter && run.launch.path === source.launch.path &&
    isDeepStrictEqual(run.launch.values, source.launch.values) && isDeepStrictEqual(run.launch.env, source.launch.env) &&
    isDeepStrictEqual(run.session, source.session);
}

