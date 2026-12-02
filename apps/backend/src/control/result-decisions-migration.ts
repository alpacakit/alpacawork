import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isReviewMark, reviewInvalidatedBy } from '@alpacawork/contract';
import { takenReasonSchema, type ResultDecision, type TakenReason, type TaskActor, type TaskLog } from '@alpacawork/raw';
import { insertDecision } from './result-decisions.js';

export const RESULT_DECISIONS_MIGRATION = 'result-decisions-v1';

export function migrateResultDecisions(db: DatabaseSync) {
  const runRequest = db.prepare("SELECT request_id FROM runs WHERE 'R'||id=?");
  const actorTask = db.prepare('SELECT task_id FROM placements WHERE id=?');
  const byRequest = db.prepare(`SELECT COALESCE(result.boundary_run_id,json_extract(report.entry,'$.runId'),'R'||r.id) AS run,
    result.cause_log_id AS report FROM runs r LEFT JOIN returns result ON result.request_id=r.request_id AND julianday(result.created_at)<=julianday(?)
    LEFT JOIN task_log report ON report.id=result.cause_log_id WHERE r.request_id=? AND julianday(json_extract(r.record,'$.ended_at'))<=julianday(?)
    ORDER BY r.attempt DESC LIMIT 1`);
  const reportForRun = db.prepare(`SELECT l.id FROM task_log l JOIN tasks t ON t.id=l.task_id
    WHERE t.external_id=? AND l.kind='reported' AND json_extract(l.entry,'$.runId')=?
      AND json_extract(l.entry,'$.toState') IN ('done','waiting')
      AND julianday(l.at)<=julianday(?) ORDER BY l.ordinal DESC LIMIT 1`);
  const logById = db.prepare('SELECT entry FROM task_log WHERE id=?');
  const text = (value: unknown) => value == null ? null : String(value);

  function move(task: string, source: string, at: string, actor: TaskActor, origin: ResultDecision['origin'], taken: TakenReason,
    run: string | null, question: string | null, submission?: TaskLog, followup: ResultDecision['followup'] = null) {
    let subjectRun: string | null, subjectRequest: string | null, subjectLog: string | null = submission?.id ?? null;
    if (origin === 'review' || origin === 'answer') {
      subjectRun = taken.of;
      subjectRequest = subjectRun ? text(runRequest.get(subjectRun)?.request_id) : null;
    } else {
      subjectRequest = taken.of;
      const target = subjectRequest ? byRequest.get(at, subjectRequest, at) : undefined;
      subjectRun = text(target?.run);
      const reported = target?.report ? logById.get(String(target.report)) : undefined;
      if (reported?.entry && JSON.parse(String(reported.entry)).kind === 'reported') subjectLog = String(target!.report);
    }
    if (!subjectLog && subjectRun && origin !== 'answer') subjectLog = text(reportForRun.get(task, subjectRun, at)?.id);
    const placement = actor.kind === 'placement' ? actor.placementId : null;
    insertDecision(db, { id: randomUUID(), task, source, at, origin, actor: placement ? 'agent' : actor.kind === 'human' ? 'user' : 'coordinator',
      actorPlacement: placement, actorRun: placement ? run : null, actorContext: actor.kind === 'main' ? actor : null, actorTask: placement ? text(actorTask.get(placement)?.task_id) : null,
      subjectRun, subjectRequest, subjectLog, question, taken, followup });
  }

  function legacyTaking(value: unknown) {
    const old = value as { code?: string };
    const followup = old.code === 'addition' ? 'same_goal' : old.code === 'new_request' ? 'new_goal' : null;
    return { taken: takenReasonSchema.parse(followup ? { ...old, code: 'continue' } : value), followup } as const;
  }

  for (const row of db.prepare(`SELECT q.id,q.task_id,q.answers_question,q.submitted_at,q.author,q.reason,r.caller_run
    FROM requests q LEFT JOIN runs r ON r.request_id=q.id AND r.attempt=0
    WHERE json_type(q.reason,'$.taken')='object'`).iterate()) {
    const question = text(row.answers_question);
    const { taken, followup } = legacyTaking(JSON.parse(String(row.reason)).taken);
    move(String(row.task_id), String(row.id), String(row.submitted_at), JSON.parse(String(row.author)), question ? 'answer' : 'request',
      taken, text(row.caller_run), question, undefined, followup);
  }

  let lastTask: string | undefined, submission: TaskLog | undefined;
  for (const row of db.prepare(`SELECT t.external_id,l.entry,l.request_id FROM task_log l JOIN tasks t ON t.id=l.task_id
    WHERE l.request_id IS NOT NULL OR l.entry IS NOT NULL ORDER BY l.task_id,l.ordinal`).iterate()) {
    const task = String(row.external_id);
    if (task !== lastTask) { lastTask = task; submission = undefined; }
    if (row.entry == null) {
      // A request header has no state change; any start that invalidates a submission is itself logged.
      continue;
    }
    const entry = JSON.parse(String(row.entry)) as TaskLog & { reason?: { taken?: unknown } };
    if (entry.reason?.taken) {
      const origin = entry.kind === 'answered' ? 'answer' : entry.placementEffect === 'released' ? 'release' : 'stop';
      const { taken, followup } = legacyTaking(entry.reason.taken);
      move(task, entry.id, entry.at, entry.actor, origin, taken,
        origin === 'stop' ? entry.runId ?? null : null, entry.questionId ?? null, undefined, followup);
    }
    if (entry.kind === 'review_approved') {
      if (entry.runId !== undefined || submission && (entry.fromState === 'waiting' || entry.fromState === 'held'))
        move(task, entry.id, entry.at, entry.actor, 'review',
          { code: 'adopted', cause: null, aspects: [], of: entry.runId ?? submission?.runId ?? null }, null, null, submission);
      submission = undefined;
    } else if (isReviewMark(entry)) submission = entry;
    else if (reviewInvalidatedBy(entry)) submission = undefined;
  }
}
