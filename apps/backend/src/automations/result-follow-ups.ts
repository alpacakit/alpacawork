import type { DatabaseSync } from 'node:sqlite';
import { touch } from '@alpacawork/db';
import type { TaskLog } from '@alpacawork/raw';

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

/** A Task created from a follow-up joins the result's list, which is news of the automation. */
export function touchFollowedResult(db: DatabaseSync, creation: Pick<TaskLog, 'actor'>): void {
  if (creation.actor.kind !== 'main' || !creation.actor.message) return;
  const row = db.prepare(`SELECT json_extract(record,'$.message.automation') AS automation FROM runs
    WHERE request_id=? AND attempt=0 AND json_extract(record,'$.message.automationRun') IS NOT NULL`).get(creation.actor.message);
  if (row) touch(db, { kind: 'automation', id: String(row.automation) });
}
