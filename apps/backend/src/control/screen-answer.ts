import type { DatabaseSync } from 'node:sqlite';
import type { TaskActor } from '@alpacawork/raw';

/** Where a message turns to a Task's question: the Task as the screen writes it, then a choice's `<n>-<word>`. */
const ANSWERED_TASK = /(?<=^|\s)(?=T\d+(?:（[^\n]*?）)?\s+[1-9]\d{0,2}-\S)/m;

/**
 * The person's own words to a question when a coordinator acts on their answer from the screen: those of the screen
 * message it says it acts for (`--source-request`), when that message answers this question. A message that answers
 * several Tasks' questions names each Task before its choices; two questions of one Task cannot be told apart.
 */
export function screenAnswer(db: DatabaseSync, actor: TaskActor, task: string, question: string): string | null {
  if (actor.kind !== 'main' || !actor.message) return null;
  // The first Run holds the message's admission metadata.
  const row = db.prepare(`SELECT q.body AS body, json_extract(r.record, '$.message.answers') AS answers FROM requests q
    JOIN runs r ON r.request_id = q.id AND r.attempt = 0 WHERE q.id = ? AND q.conversation_id IS NOT NULL`).get(actor.message);
  if (!row || typeof row.answers !== 'string') return null;
  const answers = JSON.parse(row.answers) as { task: string; question: string }[], body = String(row.body);
  const own = answers.filter(answer => answer.task === task);
  if (own.length !== 1 || own[0]!.question !== question) return null;
  if (answers.length === 1) return body;
  return body.split(ANSWERED_TASK).filter(part => /^T\d+/.exec(part)?.[0] === task).join('\n') || null;
}
