import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { resumeReservationSchema, resumeStatusSchema, resumeTargetSchema, type ResumeReason, type ResumeSkipEvent, type resumeScheduleInput } from '@alpacawork/contract';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { RunStore, type RunTransaction } from '@alpacawork/runs';
import { speaksForUser, type TaskActor } from '@alpacawork/raw';
import { taskActorSchema } from '@alpacawork/raw/task-log-schema';
import type { z } from 'zod';
import { RequestService } from './requests.js';
import { TaskRepository } from './task-store.js';
import { checkStop, currentResumeStop, resumeEligibility, resumeProblem, resumeReasonOf, resumeScope, stopHead } from './resume-stop.js';
import { withControlWrite } from './task-transition.js';

type Row = Record<string, SQLOutputValue>;
const targetOf = (row: Row) => resumeTargetSchema.parse({
  failureLogId: row.failure_log_id, runId: `R${row.source_run_no}`, placementRevision: row.placement_revision,
});
type SkipCause = { skippedBy: ResumeSkipEvent | null; skippedAt: string | null };
const reservationOf = (row: Row, skip: SkipCause = { skippedBy: null, skippedAt: null }) => resumeReservationSchema.parse({
  id: row.id, target: targetOf(row), at: row.due_at, kind: row.time_kind, state: row.state, reason: row.reason,
  requestId: row.accepted_request, runId: row.accepted_run == null ? null : `R${row.accepted_run}`, ...skip,
});

const SCOPE_EVENTS: Record<string, ResumeSkipEvent> = {
  hold: 'held', unhold: 'unheld', stop: 'stopped', moved: 'moved', archived: 'archived', restored: 'restored', deleted: 'deleted',
};
/**
 * What made a reservation stand down, read from the records it was checked against: the Request that continued its
 * stop, the Request that came after the stopped one, or the first scope change after the scope the reservation saved.
 * A reservation refused when it fell due stood down then. Other reasons say no event.
 */
function skipCause(db: DatabaseSync, row: Row, reason: ResumeReason): SkipCause {
  const none = { skippedBy: null, skippedAt: null };
  if (reason === 'already_accepted') {
    const other = db.prepare(`SELECT q.submitted_at FROM resume_acceptances c JOIN requests q ON q.id=c.request_id
      WHERE c.failure_log_id=? AND c.request_id IS NOT ?`).get(row.failure_log_id!, row.accepted_request ?? null);
    return other ? { skippedBy: 'continued', skippedAt: String(other.submitted_at) } : none;
  }
  if (reason === 'stop_changed') {
    const next = db.prepare(`SELECT submitted_at FROM requests WHERE task_id=? AND rowid>(SELECT q.rowid FROM runs r
      JOIN requests q ON q.id=r.request_id WHERE r.id=?) ORDER BY rowid LIMIT 1`).get(row.task_id!, row.source_run_no!);
    return next ? { skippedBy: 'request', skippedAt: String(next.submitted_at) } : none;
  }
  if (reason === 'scope_changed') {
    const after = db.prepare(`SELECT kind,json_extract(entry,'$.stage.action') AS action,json_extract(entry,'$.at') AS at
      FROM task_log WHERE task_id=(SELECT id FROM tasks WHERE external_id=?)
      AND ordinal>COALESCE((SELECT ordinal FROM task_log WHERE id=?),-1)
      AND (kind IN ('moved','archived','restored','deleted') OR json_extract(entry,'$.stage.action') IN ('hold','unhold','stop'))
      ORDER BY ordinal LIMIT 1`);
    const first = (JSON.parse(String(row.scope)) as [string, string | null][])
      .map(([task, seen]) => after.get(task, seen)).filter(entry => !!entry)
      .sort((a, b) => Date.parse(String(a.at)) - Date.parse(String(b.at)))[0];
    return first ? { skippedBy: SCOPE_EVENTS[String(first.action ?? first.kind)] ?? null, skippedAt: String(first.at) } : none;
  }
  return reason === 'request_refused' || reason === 'start_unconfirmed' ? { skippedBy: null, skippedAt: String(row.due_at) } : none;
}

const reservationRows = `SELECT s.*,r.id AS accepted_run,r.state AS run_state,i.state AS input_state FROM resume_reservations s
  LEFT JOIN runs r ON r.request_id=s.accepted_request AND r.attempt=0
  LEFT JOIN run_attempts a ON a.run_no=r.id LEFT JOIN run_inputs i ON i.attempt_id=a.attempt_id AND i.initial=1`;
const selectReservation = (db: DatabaseSync, id: string) => db.prepare(reservationRows + ' WHERE s.id=?').get(id);
const pendingFor = (db: DatabaseSync, task: string) =>
  db.prepare("SELECT * FROM resume_reservations WHERE task_id=? AND state='pending'").get(task);
const skipReservation = (db: DatabaseSync, id: string, reason: ResumeReason) =>
  db.prepare("UPDATE resume_reservations SET state='skipped',reason=? WHERE id=? AND state='pending'").run(reason, id);

/** A pending reservation still stands while its stop is current and its Task kept the scope it was saved with. */
function pendingReason(root: string, db: DatabaseSync, tx: Pick<RunTransaction, 'conversationHead'>,
  stop: ReturnType<typeof currentResumeStop>, row: Row): ResumeReason | null {
  return checkStop(db, stopHead(tx, stop), stop, targetOf(row)) ??
    (row.scope === resumeScope(root, db, String(row.task_id)) ? null : 'scope_changed');
}

export function resumeStatus(root: string, db: DatabaseSync, taskId: string) {
  const store = new RunStore(root, { busyTimeoutMs: 0 }, true, db);
  try {
    return store.readDecisions(tx => {
      const task = new TaskRepository(root, db).get(taskId);
      const stop = currentResumeStop(task, tx);
      const eligibility = stop ? checkStop(db, stopHead(tx, stop), stop, stop.target) ?? resumeEligibility(root, db, stop) : 'stop_changed';
      const row = db.prepare(reservationRows + " WHERE s.task_id=? ORDER BY (s.state='pending') DESC,s.rowid DESC LIMIT 1").get(taskId);
      const reason = row?.state === 'pending' ? pendingReason(root, db, tx, stop, row)
        : row?.state === 'accepted' && row.input_state !== 'taken' && row.run_state === 'cancelled' ? 'scope_changed' : null;
      const shown = row && (reason ? { ...row, state: 'skipped', reason } : row);
      const reservation = shown ? reservationOf(shown, shown.state === 'skipped' ? skipCause(db, shown, shown.reason as ResumeReason) : undefined) : null;
      return resumeStatusSchema.parse({ target: stop?.target ?? null, reservation,
        eligibility: typeof eligibility === 'string' ? { eligible: false, reason: eligibility }
          : { eligible: true, releaseAt: eligibility.releaseAt } });
    });
  } finally { store.close(); }
}

function requireScheduler(actor: TaskActor): void {
  if (!speaksForUser(actor)) throw new Problem(PROBLEM_CODE.forbidden, 'A person must choose when to resume');
}

export function scheduleResume(root: string, input: z.output<typeof resumeScheduleInput>, id: string, actor: TaskActor) {
  requireScheduler(actor);
  return withControlWrite(root, ({ runs }, db) => {
    const task = new TaskRepository(root, db).get(input.task), stop = currentResumeStop(task, runs);
    const changed = checkStop(db, stopHead(runs, stop), stop, input.resumeFrom);
    if (changed) throw resumeProblem(changed);
    const eligible = resumeEligibility(root, db, stop!);
    if (typeof eligible === 'string') throw resumeProblem(eligible);
    const previous = pendingFor(db, input.task);
    if (previous) {
      const reason = pendingReason(root, db, runs, stop, previous);
      if (!reason) throw resumeProblem('already_scheduled');
      skipReservation(db, String(previous.id), reason);
    }
    const when = input.time.kind === 'release' ? eligible.releaseAt : input.time.at;
    if (when === null) throw resumeProblem('release_unknown');
    const at = Date.parse(when), now = Date.now();
    if (!Number.isFinite(at) || at <= now && input.time.kind === 'custom') throw resumeProblem('invalid_time');
    db.prepare(`INSERT INTO resume_reservations(id,task_id,failure_log_id,source_run_no,placement_revision,scope,author,time_kind,due_at,state)
      VALUES(?,?,?,?,?,?,?,?,?,'pending')`).run(id, task.id, input.resumeFrom.failureLogId, Number(input.resumeFrom.runId.slice(1)),
        input.resumeFrom.placementRevision, eligible.scope, JSON.stringify(actor), input.time.kind, new Date(at).toISOString());
    return reservationOf(selectReservation(db, id)!);
  });
}

export function cancelResume(root: string, task: string, id: string, actor: TaskActor) {
  requireScheduler(actor);
  return withControlWrite(root, ({ runs }, db) => {
    const row = selectReservation(db, id);
    if (!row || row.task_id !== task) throw new Problem(PROBLEM_CODE.notFound, 'Resume reservation does not exist');
    if (row.state !== 'pending') throw resumeProblem('not_pending');
    const stop = currentResumeStop(new TaskRepository(root, db).get(task), runs);
    if (pendingReason(root, db, runs, stop, row)) throw resumeProblem('not_pending');
    db.prepare("UPDATE resume_reservations SET state='cancelled' WHERE id=?").run(id);
    return reservationOf(selectReservation(db, id)!);
  });
}

const RESUME_DUE = "SELECT id FROM resume_reservations WHERE state='pending' AND due_at<=? ORDER BY due_at,id LIMIT 1";
export function hasDueResume(store: RunStore, now: number): boolean {
  return !!store.connection.prepare(RESUME_DUE).get(new Date(now).toISOString());
}

/**
 * Admits one due reservation per settle pass, so the shared writer waits for at most one admission; the timer settles
 * again while another is due. The due query is only a hint. The Request admission decides, and its canonical Request
 * serves as the receipt, atomically with consuming the reservation.
 */
export function acceptDueResume(store: RunStore, now: number): void {
  const at = new Date(now).toISOString(), due = store.connection.prepare(RESUME_DUE).get(at);
  if (due) store.write(() => {
    const db = store.connection;
    const row = db.prepare("SELECT * FROM resume_reservations WHERE id=? AND state='pending' AND due_at<=?").get(due.id!, at);
    if (!row) return;
    const id = String(row.id), task = new TaskRepository(store.root, db).get(String(row.task_id)), target = targetOf(row);
    try {
      const receipt = new RequestService(store.root).requestIn({
        taskId: task.id, body: 'Continue the work interrupted by the usage limit.',
        requestId: randomUUID(), expectedTaskHash: task.hash, expectedPlacementRevision: target.placementRevision,
        expectedHeadRunId: target.runId, resumeFrom: target,
      }, { purpose: 'instruction', actor: taskActorSchema.parse(JSON.parse(String(row.author))), reservation: id }, db);
      db.prepare("UPDATE resume_reservations SET state='accepted',accepted_request=? WHERE id=?").run(receipt.requestId, id);
    } catch (error) {
      const reason = error instanceof Problem ? resumeReasonOf(error) ?? (expectedAdmissionRefusal.has(error.code) ? 'request_refused' : null) : null;
      if (!reason) throw error;
      skipReservation(db, id, reason);
    }
  });
}

const expectedAdmissionRefusal = new Set<string>([
  PROBLEM_CODE.conflict, PROBLEM_CODE.notResumable, PROBLEM_CODE.responsibleMissing,
  PROBLEM_CODE.handoffPending, PROBLEM_CODE.conversationBusy, PROBLEM_CODE.invalidInput,
]);
