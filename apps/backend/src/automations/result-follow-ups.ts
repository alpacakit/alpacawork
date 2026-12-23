import type { DatabaseSync } from 'node:sqlite';
import { touch } from '@alpacawork/db';

/**
 * The Tasks created from the messages that followed up on a run's result: joins the message (`m`) whose badge names the
 * run to the creation entry (`l`) that names the message. The unary `+` on a compared column (the
 * callers' too) strips its affinity, so SQLite reads both from their partial indexes.
 */
export const resultFollowUps = (automation: string, number: string) =>
  `runs m ON json_extract(m.record,'$.message.automationRun') IS NOT NULL
    AND json_extract(m.record,'$.message.automation')=${automation} AND json_extract(m.record,'$.message.automationRun')=${number} AND m.attempt=0
  CROSS JOIN task_log l ON json_extract(l.entry,'$.actor.message') IS NOT NULL
    AND json_extract(l.entry,'$.actor.message')=+m.request_id AND l.ordinal=0 AND json_extract(l.entry,'$.actor.kind')='main'`;

/** The result a Task was created from is listed with the Task's state, so a record on the Task is news of its automation. */
export function touchFollowedResult(db: DatabaseSync, taskUuid: string): void {
  const row = db.prepare(`SELECT json_extract(m.record,'$.message.automation') AS automation
    FROM task_log l JOIN runs m ON m.request_id=json_extract(l.entry,'$.actor.message') AND m.attempt=0
    WHERE l.task_id=? AND l.ordinal=0 AND json_extract(l.entry,'$.actor.kind')='main'
      AND json_extract(m.record,'$.message.automationRun') IS NOT NULL`).get(taskUuid);
  if (row) touch(db, { kind: 'automation', id: String(row.automation) });
}
