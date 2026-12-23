import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { touch } from '@alpacawork/db';
import { resumeStatusSchema, type TimedLimit } from '@alpacawork/contract';
import { isTaskRun, runNumber } from '@alpacawork/contract/run';
import type { RunId } from '@alpacawork/contract/fields';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { automaticLimitReached, RunStore } from '@alpacawork/runs';
import { readAgentsSettings } from '../agents-settings.js';
import { RequestService } from './requests.js';
import { TaskRepository } from './task-store.js';
import { autoResumeRefusal, checkStop, currentResumeStop, resumeEligibility, resumeReasonOf, stopHead } from './resume-stop.js';

/**
 * Minutes after a usage limit lifts that the server continues the stop with the same AI, by round: the first
 * continuation, then a retry each time a continued turn stops on a limit again. A limit's reported release may run a
 * little ahead of the provider lifting it, so each round waits longer; past the last, the stop stays for a person.
 */
export const AUTO_RESUME_DELAY_MINUTES = [1, 5, 15, 30] as const;

/** How many automatic continuations in a row led to `run`: its own Request's, then its source's, and so on. */
function autoResumeRound(db: DatabaseSync, run: RunId): number {
  const step = db.prepare(`SELECT c.source_run_no FROM runs r JOIN requests q ON q.id=r.request_id
    JOIN resume_acceptances c ON c.request_id=q.id WHERE r.id=? AND q.purpose='resume_continuation'`);
  let round = 0;
  for (let no = runNumber(run), row = step.get(no); row && round < AUTO_RESUME_DELAY_MINUTES.length; row = step.get(no)) {
    no = Number(row.source_run_no);
    round++;
  }
  return round;
}

/**
 * When the server continues a turn that stopped on `limit` at `stoppedAt`: its round's delay after the release, never
 * before the stop itself. The first continuation needs a reported release; a retry goes from the stop when none is
 * reported. Null when none follows.
 */
export function autoResumeAt(db: DatabaseSync, run: RunId, limit: TimedLimit, stoppedAt: string): string | null {
  const round = autoResumeRound(db, run), delay = AUTO_RESUME_DELAY_MINUTES[round];
  if (delay === undefined || limit.resetsAt === null && round === 0) return null;
  const from = Math.max(Date.parse(stoppedAt), limit.resetsAt === null ? 0 : Date.parse(limit.resetsAt));
  return new Date(from + delay * 60_000).toISOString();
}

const RESUME_DUE = 'SELECT attempt_id,resume_due_at FROM run_attempts WHERE resume_due_at<=? ORDER BY resume_due_at LIMIT 1';
export function hasDueResume(store: RunStore, now: number): boolean {
  return !!store.connection.prepare(RESUME_DUE).get(new Date(now).toISOString());
}

/** Refusals that say the stop is no longer eligible to continue. */
const expectedAdmissionRefusal = new Set<string>([PROBLEM_CODE.conflict, PROBLEM_CODE.notResumable, PROBLEM_CODE.responsibleMissing,
  PROBLEM_CODE.handoffPending, PROBLEM_CODE.conversationBusy, PROBLEM_CODE.automaticLimit]);

/**
 * Admits at most one due continuation per call, so the shared writer is held for one admission at a time. Expected
 * refusals spend the deadline in the admission transaction. A fault rolls back admission before clearing its deadline.
 */
export function acceptDueResume(store: RunStore, now: number): void {
  const due = store.connection.prepare(RESUME_DUE).get(new Date(now).toISOString());
  if (!due) return;
  const attempt = String(due.attempt_id), deadline = String(due.resume_due_at);
  let admissionFault = false;
  try {
    store.write(tx => {
      const db = store.connection;
      const row = db.prepare('SELECT run_no FROM run_attempts WHERE attempt_id=? AND resume_due_at=?').get(attempt, deadline);
      if (!row) return;
      db.prepare('UPDATE run_attempts SET resume_due_at=NULL WHERE attempt_id=?').run(attempt);
      touch(db, { kind: 'attempt', id: attempt });
      try {
        const source = tx.runtimeGet(`R${row.run_no}`);
        if (!source || !isTaskRun(source)) return;
        const task = new TaskRepository(store.root, db).get(source.task), stop = currentResumeStop(task, tx);
        if (stop?.source.id !== source.id) return;
        new RequestService(store.root).requestIn({
          taskId: task.id, body: 'Continue the work interrupted by the usage limit.', requestId: randomUUID(),
          expectedTaskHash: task.hash, expectedPlacementRevision: stop.target.placementRevision, expectedHeadRunId: source.id,
          targetPlacementId: source.placementId, resumeFrom: stop.target,
        }, { purpose: 'resume_continuation' }, db);
      } catch (error) {
        if (error instanceof Problem && (resumeReasonOf(error) || expectedAdmissionRefusal.has(error.code))) return;
        admissionFault = true;
        throw error;
      }
    });
  } catch (error) {
    if (!admissionFault) throw error;
    console.error(`Automatic resume admission failed for attempt ${attempt}`, error);
    store.write(() => {
      if (store.connection.prepare('UPDATE run_attempts SET resume_due_at=NULL WHERE attempt_id=? AND resume_due_at=?')
        .run(attempt, deadline).changes) touch(store.connection, { kind: 'attempt', id: attempt });
    });
  }
}

/** For the stopped Task's sentence: when its stop continues by itself, or that its automatic retries ran out. */
export function resumeStatus(root: string, db: DatabaseSync, taskId: string) {
  const store = new RunStore(root, { busyTimeoutMs: 0 }, true, db);
  try {
    return store.readDecisions(tx => {
      const tasks = new TaskRepository(root, db);
      const stop = currentResumeStop(tasks.get(taskId), tx);
      const row = stop && db.prepare('SELECT resume_due_at FROM run_attempts WHERE run_no=? AND resume_evidence IS NOT NULL')
        .get(runNumber(stop.source.id));
      if (!stop || !row) return resumeStatusSchema.parse({ autoResume: null });
      if (row.resume_due_at === null) return resumeStatusSchema.parse({
        autoResume: autoResumeRound(db, stop.source.id) === AUTO_RESUME_DELAY_MINUTES.length
          ? { kind: 'exhausted', tries: AUTO_RESUME_DELAY_MINUTES.length } : null });
      const refused = checkStop(db, stopHead(tx, stop), stop, stop.target) ??
        autoResumeRefusal(root, db, resumeEligibility(root, db, stop), stop.target);
      if (refused) return resumeStatusSchema.parse({ autoResume: null });
      const settings = readAgentsSettings(root);
      if (!settings.ok) return resumeStatusSchema.parse({ autoResume: null });
      const ancestry = tasks.ancestry(taskId).map(task => task.id);
      const atLimit = automaticLimitReached(tx.requests(undefined, ancestry), stop.source.placementId, ancestry,
        settings.config.limits.automatic_per_placement);
      return resumeStatusSchema.parse({ autoResume: atLimit ? null : { kind: 'scheduled', at: String(row.resume_due_at) } });
    });
  } finally { store.close(); }
}
