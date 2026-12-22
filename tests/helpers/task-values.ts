/** Seeds a Task's values straight into a synthetic workspace's control database, as a write of values stores them. */
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { ControlStore } from '@alpacawork/db';
import type { TaskValues } from '@alpacawork/contract';
import { readTaskValues, writeKnownTaskValues } from '@alpacawork/backend/test-dist/control/task-values-store.js';
import { now } from '@alpacawork/raw';

/** writeKnownTaskValues for a Task named by its ID alone. */
export function writeTaskValues(db: DatabaseSync, taskId: string, values: TaskValues, at: string = now(), changeLog: string | null = null,
  history?: Parameters<typeof writeKnownTaskValues>[5]): number | null {
  const row = db.prepare('SELECT id,kind,title FROM tasks WHERE external_id=?').get(taskId);
  assert.ok(row, `Task ${taskId} does not exist`);
  return writeKnownTaskValues(db, { id: String(row.id), externalId: taskId, kind: String(row.kind), title: String(row.title) },
    values, at, changeLog, history);
}

/** A decide value of one question per entry: its text, and its choices as `[name, detail]`. */
export const decideValues = (...questions: (string | [string, ...[string, string][]])[]): TaskValues => ({
  decide: questions.map(question => typeof question === 'string' ? { decide_kind: 'choose', decide_question: question } : {
    decide_kind: 'choose', decide_question: question[0],
    ...(question.length > 1 ? { decide_choices: question.slice(1).map(choice => {
      const [name, detail] = choice as [string, string];
      return { decide_choice: name, ...(detail ? { decide_choice_detail: detail } : {}) };
    }) } : {}),
  }),
});

/** Replaces the values of `taskId` whole. */
export function writeValues(root: string, taskId: string, values: TaskValues): void {
  const store = new ControlStore(root);
  try { store.write(db => writeTaskValues(db, taskId, values)); } finally { store.close(); }
}
/** Replaces the values of `taskId` with `values` merged over what it has. */
export function seedValues(root: string, taskId: string, values: TaskValues): void {
  const store = new ControlStore(root);
  try {
    store.write(db => writeTaskValues(db, taskId, { ...readTaskValues(db, [taskId]).get(taskId), ...values }));
  } finally { store.close(); }
}
