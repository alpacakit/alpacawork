/**
 * The Tasks whose History shows a screen message and its answer (task_dialogues): those the coordinator set for the
 * message, or, until it sets any, those the message's own work wrote a record on. Labels and IDs in the words decide
 * nothing here. A message withdrawn since is shown under none (where the links are read).
 */
import type { DatabaseSync } from 'node:sqlite';
import { touch } from '@alpacawork/db';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { TaskLog } from '@alpacawork/raw';
import { visible } from './requests.js';
import type { CoordinatorMessageSetInput } from '@alpacawork/contract/coordinator';

const touchLink = (db: DatabaseSync, task: string, message: string) => touch(db, { kind: 'dialogue', id: JSON.stringify([task, message]) });

/** A record written on a Task for a message. One that another record caused (a stop's children) says nothing of the message. */
export function linkRecord(db: DatabaseSync, taskUuid: string, record: Pick<TaskLog, 'actor' | 'originCauseId'>): void {
  if (record.actor.kind !== 'main' || !record.actor.message || record.originCauseId !== undefined) return;
  const linked = db.prepare(`INSERT INTO task_dialogues(task_uuid,request_id)
    SELECT ?,id FROM requests WHERE id=? AND coordinator_turn_no IS NOT NULL AND coordinator_tasks_set=0
    ON CONFLICT DO NOTHING`).run(taskUuid, record.actor.message);
  if (linked.changes) touchLink(db, taskUuid, record.actor.message);
}

/** Replaces the message's Tasks, before or after its answer, as often as needed. Its later records no longer add any. */
export function setMessageTasks(db: DatabaseSync, input: CoordinatorMessageSetInput): { message: string; tasks: string[] } {
  if (!db.prepare(`SELECT 1 FROM requests q WHERE q.id=? AND ${visible}`).get(input.message))
    throw new Problem(PROBLEM_CODE.notFound, 'Coordinator message does not exist', undefined, { reason: { kind: 'coordinator_message_does_not_exist' } });
  const tasks = [...new Set(input.tasks ?? [])].sort();
  const wanted = new Map(db.prepare('SELECT id,external_id FROM tasks WHERE external_id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(tasks)).map(row => [String(row.external_id), String(row.id)]));
  for (const task of tasks)
    if (!wanted.has(task)) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', { task }, { reason: { kind: 'task_does_not_exist' } });
  if (db.prepare('UPDATE requests SET coordinator_tasks_set=1 WHERE id=? AND coordinator_tasks_set=0').run(input.message).changes)
    touch(db, { kind: 'request', id: input.message });
  const next = new Set(wanted.values());
  const held = new Set(db.prepare('SELECT task_uuid FROM task_dialogues WHERE request_id=?').all(input.message).map(row => String(row.task_uuid)));
  const removed = [...held].filter(task => !next.has(task));
  const added = [...next].filter(task => !held.has(task));
  if (removed.length) {
    db.prepare('DELETE FROM task_dialogues WHERE request_id=? AND task_uuid IN (SELECT value FROM json_each(?))')
      .run(input.message, JSON.stringify(removed));
    for (const task of removed) touchLink(db, task, input.message);
  }
  if (added.length) {
    db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) SELECT value,? FROM json_each(?)')
      .run(input.message, JSON.stringify(added));
    for (const task of added) touchLink(db, task, input.message);
  }
  return { message: input.message, tasks };
}
