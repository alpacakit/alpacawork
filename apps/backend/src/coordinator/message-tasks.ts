/**
 * The Tasks whose History shows a screen message and its answer (task_dialogues): those the coordinator set for the
 * message, or, until it sets any, those the message's own work wrote a record on. Labels and IDs in the words decide
 * nothing here.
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
  // A message still waiting in the queue can be withdrawn, so it goes under no Task yet.
  if (!db.prepare(`SELECT 1 FROM requests q JOIN runs r ON r.request_id=q.id WHERE q.id=? AND ${visible} AND r.state<>'queued'`).get(input.message))
    throw new Problem(PROBLEM_CODE.notFound, 'Coordinator message does not exist', undefined, { reason: { kind: 'coordinator_message_does_not_exist' } });
  const wanted = new Map<string, string>();
  for (const task of [...new Set(input.tasks ?? [])].sort()) {
    const row = db.prepare('SELECT id FROM tasks WHERE external_id=?').get(task);
    if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', { task }, { reason: { kind: 'task_does_not_exist' } });
    wanted.set(String(row.id), task);
  }
  db.prepare('UPDATE requests SET coordinator_tasks_set=1 WHERE id=?').run(input.message);
  for (const row of db.prepare('SELECT task_uuid FROM task_dialogues WHERE request_id=?').all(input.message)) {
    const task = String(row.task_uuid);
    if (wanted.has(task)) continue;
    db.prepare('DELETE FROM task_dialogues WHERE task_uuid=? AND request_id=?').run(task, input.message);
    touchLink(db, task, input.message);
  }
  for (const task of wanted.keys())
    if (db.prepare('INSERT INTO task_dialogues(task_uuid,request_id) VALUES (?,?) ON CONFLICT DO NOTHING').run(task, input.message).changes)
      touchLink(db, task, input.message);
  touch(db, { kind: 'request', id: input.message });
  return { message: input.message, tasks: [...wanted.values()] };
}
