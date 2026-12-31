/** Request relationships and projections for coordinator messages. No clock, admission token or turn state lives here. */
import type { DatabaseSync } from 'node:sqlite';
import { touch } from '@alpacawork/db';
import { TaskRepository } from '../control/task-store.js';
import { Problem, PROBLEM_CODE, errorBody, PROBLEM_RULE } from '@alpacawork/core';
import { isRequestLog, speaksForUser, type TaskLog, type ControlTask } from '@alpacawork/raw';
import { runNumber } from '@alpacawork/contract/run';
import type { CoordinatorMessage, CoordinatorResult } from '@alpacawork/contract/coordinator';
import { answerFilesSchema, type AnswerFiles } from '@alpacawork/contract';
import { problemErrorSchema, recordedProblemSchema } from '@alpacawork/contract/problem';
import { replyAccess } from '@alpacawork/contract/access-boundaries';
import { promptTime } from '@alpacawork/contract/zoned-time';
import { currentRequestRun, hasReplySql, UNSETTLED_INPUTS_SQL } from '@alpacawork/runs';
import { messageChanges } from './changes.js';
import { automationMessageChanges } from '../automations/bundle-store.js';

type Screen = { source: string; conversation: string; runId?: string };

/** Only the actual screen Run's own Request; never a session's earlier Run or a newer queued message. */
export function messageForRun(db: DatabaseSync, runId: string): string | undefined {
  const row = db.prepare(`SELECT q.id FROM runs r JOIN requests q ON q.id=r.request_id
    JOIN coordinator_conversations c ON c.id=q.conversation_id
    WHERE r.id=? AND q.coordinator_turn_no IS NOT NULL`).get(runNumber(runId));
  return row ? String(row.id) : undefined;
}
/** The original message and every input proved taken into the trial or a trial it replaced. */
export function deliveredMessages(db: DatabaseSync, runId: string): string[] {
  return db.prepare(`WITH trial AS (SELECT request_id,conversation_id,attempt FROM runs WHERE id=?)
    SELECT q.id, q.coordinator_turn_no AS turn FROM trial JOIN requests q ON q.id=trial.request_id
    WHERE q.coordinator_turn_no IS NOT NULL
    UNION
    SELECT q.id, q.coordinator_turn_no AS turn FROM trial
    JOIN runs carrier ON carrier.request_id=trial.request_id AND carrier.attempt<=trial.attempt
    JOIN run_attempts a ON a.run_no=carrier.id JOIN run_inputs i USING(attempt_id)
    JOIN runs r ON r.id=i.instruction_run_no JOIN requests q ON q.id=r.request_id
    WHERE q.conversation_id=trial.conversation_id AND q.coordinator_turn_no IS NOT NULL
      AND r.state='joined' AND r.into_id='R' || carrier.id AND i.initial=0 AND i.state='taken'
    ORDER BY turn`).all(runNumber(runId)).map(row => String(row.id));
}
/** A reference whose manager may still publish its receipt. Unrelated queued messages are never candidates. */
export function pendingInput(db: DatabaseSync, runId: string,
  target: { sourceRequest?: string; replyTo?: string }): boolean {
  const sourceRequest = target.sourceRequest !== undefined && !deliveredMessages(db, runId).includes(target.sourceRequest)
    ? target.sourceRequest : undefined;
  const replyTo = target.replyTo !== undefined && !referencesReply(db, runId, target.replyTo)
    ? target.replyTo : undefined;
  if (sourceRequest === undefined && replyTo === undefined) return false;
  return !!db.prepare(`SELECT 1 FROM run_inputs i JOIN run_attempts a USING(attempt_id)
    JOIN runs r ON r.id=i.instruction_run_no JOIN requests q ON q.id=r.request_id
    WHERE a.run_no=? AND i.initial=0 AND i.state IN (${UNSETTLED_INPUTS_SQL})
      AND q.conversation_id=(SELECT conversation_id FROM runs WHERE id=?)
      AND (q.id=? OR q.reply_to=?) LIMIT 1`)
    .get(runNumber(runId), runNumber(runId), sourceRequest ?? null, replyTo ?? null);
}
/** An explicit source is a record reference within this Run; omission names the Run's own Request. */
export function sourceMessage(db: DatabaseSync, runId: string, requested?: string): string | undefined {
  if (requested === undefined) return messageForRun(db, runId);
  if (!deliveredMessages(db, runId).includes(requested))
    throw new Problem(PROBLEM_CODE.invalidInput, 'Source Request was not delivered to this coordinator Run', undefined,
      { reason: { kind: 'coordinator_request_not_delivered' } });
  return requested;
}

/** A real refusal on an existing Task, saved only after the mutation rolled back, with its original retry snapshot. */
export function refuse(db: DatabaseSync, request: string, taskId: string, problem: Problem, now = new Date()): void {
  const task = db.prepare('SELECT id FROM tasks WHERE external_id=?').get(taskId);
  if (task) {
    db.prepare('INSERT INTO coordinator_refusals(request_id,task_uuid,problem_json,refused_at) VALUES (?,?,?,?)')
      .run(request, String(task.id), JSON.stringify(problemErrorSchema.parse(errorBody(problem).error)), now.toISOString());
    touch(db, { kind: 'refusal', id: JSON.stringify([request, task.id]) });
  }
}

/** What makes a Task's record a message's: its own actor (`l`), or the author of the Request it carries (`q`). */
const ACTED = "json_extract(l.entry,'$.actor.kind')='main' AND json_extract(l.entry,'$.actor.message') IS NOT NULL";
const ASKED = "json_extract(q.author,'$.kind')='main' AND json_extract(q.author,'$.message') IS NOT NULL";
type Write = CoordinatorResult['writes'][number];
/** Successes come solely from effect logs (automations' from their change records); refuses from complete immutable Problem snapshots. */
export function resultsOf(db: DatabaseSync, requestIds: readonly string[], settled: readonly string[] = requestIds): Map<string, CoordinatorResult> {
  const results = new Map(requestIds.map(id => [id, { writes: [], refused: [], automations: [] } as CoordinatorResult]));
  if (!requestIds.length) return results;
  const ids = JSON.stringify(requestIds);
  const completed = settled.length === requestIds.length ? ids : JSON.stringify(settled);
  if (settled.length) {
    for (const [request, changes] of automationMessageChanges(db, completed)) results.get(request)!.automations = changes;
    for (const [request, changes] of messageChanges(db, completed)) results.get(request)!.changes = changes;
  }
  // The two disjoint Task record forms both use their author's message index. A cross-table coalesce scans all history.
  // What the Task was told comes with the record: a Request's body, an answer's words (log_texts); none for the rest.
  const records = db.prepare(`SELECT id,request_id,task,words FROM (
    SELECT l.rowid AS sequence,l.id,json_extract(l.entry,'$.actor.message') AS request_id,k.external_id AS task,
      (SELECT text FROM log_texts WHERE log_id=l.id) AS words
      FROM task_log l JOIN tasks k ON k.id=l.task_id
      WHERE ${ACTED}
        AND json_extract(l.entry,'$.actor.message') IN (SELECT value FROM json_each(?))
    UNION ALL
    SELECT l.rowid AS sequence,l.id,json_extract(q.author,'$.message') AS request_id,k.external_id AS task,q.body AS words
      FROM requests q JOIN task_log l ON l.request_id=q.id JOIN tasks k ON k.id=l.task_id
      WHERE ${ASKED}
        AND json_extract(q.author,'$.message') IN (SELECT value FROM json_each(?))
    ) ORDER BY sequence`).all(ids,ids);
  const events = new TaskRepository('', db).events(records.map(row => String(row.id)));
  for (const row of records) {
    const event = events.get(String(row.id))!;
    results.get(String(row.request_id))!.writes.push({ task: String(row.task), record: event.id,
      kind: event.kind as Write['kind'], toState: event.toState, ...typeof row.words === 'string' && row.words.trim() ? { words: row.words } : {},
      ...(event.kind === 'answered' && event.questionId || event.answers) ? { question: event.questionId ?? event.answers } : {},
      ...event.kind === 'review_approved' && event.runId ? { runId: event.runId } : {} });
  }
  if (!settled.length) return results;
  for (const row of db.prepare(`SELECT r.request_id,k.external_id AS task,r.problem_json,r.code_only FROM coordinator_refusals r
    JOIN tasks k ON k.id=r.task_uuid WHERE r.request_id IN (SELECT value FROM json_each(?)) ORDER BY r.rowid`).all(completed)) {
    const code = String(row.code_only);
    const problem = row.problem_json === null
      ? { code, message: 'Historical refusal', retry: PROBLEM_RULE[code as keyof typeof PROBLEM_RULE]?.retry ?? 'check' }
      : JSON.parse(String(row.problem_json));
    results.get(String(row.request_id))!.refused.push({ ...recordedProblemSchema.parse(problem), task: String(row.task) });
  }
  return results;
}

/** Whether a Task's record was left by a message: resultsOf reads it into that message's writes. */
export const messageWrote = (db: DatabaseSync, log: string): boolean => !!db.prepare(`SELECT 1 FROM task_log l
  LEFT JOIN requests q ON q.id=l.request_id WHERE l.id=? AND
  (${ACTED} OR ${ASKED})`).get(log);

export function saidAt(db: DatabaseSync, requestIds: readonly string[]): Map<string, string> {
  return new Map(db.prepare('SELECT id,submitted_at FROM requests WHERE id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify([...new Set(requestIds)])).map(row => [String(row.id), String(row.submitted_at)]));
}
/** When a message was sent and its writing began, and the failed message it stands for. */
type Writing = { sent: string } & Pick<CoordinatorMessage, 'beganAt' | 'retryOf'>;
function writingOf(db: DatabaseSync, id: string): Writing | undefined {
  const row = db.prepare(`SELECT q.submitted_at AS sent,json_extract(r.record,'$.message.beganAt') AS began,
    json_extract(r.record,'$.message.retryOf') AS retry_of FROM requests q JOIN runs r ON r.request_id=q.id AND r.attempt=0
    WHERE q.id=?`).get(id);
  return row && { sent: String(row.sent), ...row.began === null ? {} : { beganAt: String(row.began) },
    ...row.retry_of === null ? {} : { retryOf: String(row.retry_of) } };
}
/** The failed messages a message stands for, the one it was sent again for first. */
function standsFor(db: DatabaseSync, message: Pick<Writing, 'retryOf'>): (Writing & { id: string })[] {
  const originals: (Writing & { id: string })[] = [];
  for (let id = message.retryOf; id !== undefined; id = originals.at(-1)!.retryOf) {
    const original = writingOf(db, id);
    if (!original) break;
    originals.push({ ...original, id });
  }
  return originals;
}
/** What the agent given a message sent again is told: that it is one, and the Tasks the earlier attempts left, so it goes on from them. */
export function earlierAttempts(db: DatabaseSync, message: Pick<Writing, 'retryOf'>): string {
  const ids = standsFor(db, message).map(({ id }) => id);
  if (!ids.length) return '';
  const tasks = [...new Set([...resultsOf(db, ids).values()].flatMap(({ writes }) => writes.map(({ task }) => task)))];
  return `The user sent this message again: the run that took it before stopped without answering.${
    tasks.length ? ` It had already written to ${tasks.join(', ')}. Read what it left and go on from there; do not create the same task again.` : ''}`;
}
/**
 * When the person wrote a message, as the agent given its words is told: they saw what they write about shortly before
 * they began. One sent again after a failure keeps the times of the message it stands for.
 */
export function writingTimes(db: DatabaseSync, message: Writing, timeZone: string): string {
  const written = standsFor(db, message).at(-1) ?? message;
  const second = (at: string) => promptTime(at, timeZone);
  // The device's clock may run ahead of this one; a beginning after the end says nothing.
  return written.beganAt !== undefined && Date.parse(written.beganAt) <= Date.parse(written.sent)
    ? `The user began writing at ${second(written.beganAt)} and sent it at ${second(written.sent)}.`
    : `The user sent it at ${second(written.sent)}.`;
}
/** The times of the message an actor speaks for; none for words that did not come through the screen's conversation. */
export function actorWritingTimes(db: DatabaseSync, actor: TaskLog['actor'], timeZone: string): string | undefined {
  const message = actor.kind === 'main' && actor.message ? writingOf(db, actor.message) : undefined;
  return message && writingTimes(db, message, timeZone);
}
function userMark(log: readonly TaskLog[]): { at: string; message: string | null } | null {
  const mark = [...log].reverse().find(entry => entry.userRequested !== undefined);
  if (mark?.userRequested !== true || mark.actor.kind === 'automation') return null;
  return { at: mark.at, message: mark.actor.kind === 'main' ? mark.actor.message ?? null : null };
}
export const markMessages = (logs: readonly (readonly TaskLog[])[]) => logs.flatMap(log => userMark(log)?.message ?? []);
export function requestedByUser(log: readonly TaskLog[], said: (message: string) => string | undefined): { at: string } | null {
  const mark = userMark(log);
  return mark && { at: (mark.message === null ? undefined : said(mark.message)) ?? mark.at };
}

/** The current trial that answered for a message, including a message taken into another turn. */
export const messageCarrier = (request: string) => `SELECT coalesce((${currentRequestRun('host.request_id')}),r.id)
  FROM runs r LEFT JOIN runs host ON host.id=CAST(substr(r.into_id,2) AS INTEGER)
  WHERE r.id=(${currentRequestRun(request)})`;

export type Dialogue = { taskId: string; messageId: string; at: string; words: string; answer: string | null; answerFiles?: AnswerFiles };
/**
 * Screen words stay in Requests; external recorded quotes project from their effect log with no captured answer.
 * An answer's kept copies come with it only while its conversation holds them (until it is cleared and swept).
 */
export function dialoguesOf(db: DatabaseSync, tasks: readonly Pick<ControlTask, 'id' | 'meta'>[]): Dialogue[] {
  const ids = JSON.stringify(tasks.map(task => task.id));
  const screen = db.prepare(`SELECT k.external_id AS task_id,q.id AS message_id,q.submitted_at AS at,q.body AS words,
      a.result AS answer,json_extract(a.record,'$.ended_at') AS answered_at,a.request_id AS kept_by,CASE WHEN c.id IS NOT NULL AND c.cleared_at IS NULL AND kept.coordinator_files_expired_at IS NULL THEN json_extract(a.record,'$.answerFiles') END AS answer_files
    FROM task_dialogues d JOIN tasks k ON k.id=d.task_uuid JOIN requests q ON q.id=d.request_id AND q.delivery_state <> 'aborted'
    LEFT JOIN runs a ON a.id=(${messageCarrier('q.id')})
      AND ${hasReplySql('a')}
    LEFT JOIN coordinator_conversations c ON c.id=a.conversation_id
    LEFT JOIN requests kept ON kept.id=a.request_id
    WHERE k.external_id IN (SELECT value FROM json_each(?))`).all(ids);
  const onScreen: Dialogue[] = screen.map(row => ({ taskId: String(row.task_id), messageId: String(row.message_id),
    at: String(row.at), words: String(row.words), answer: typeof row.answer === 'string' ? row.answer : null,
    ...typeof row.answer_files === 'string' ? { answerFiles: answerFilesSchema.parse({ requestId: row.kept_by, files: JSON.parse(row.answer_files) }) } : {} }));
  // What the Task heard on the screen: each message and its answer, when they came.
  const heard = (task: string) => screen.flatMap(row => String(row.task_id) !== task ? [] :
    [Date.parse(String(row.at)), ...typeof row.answer === 'string' && typeof row.answered_at === 'string' ? [Date.parse(row.answered_at)] : []]);
  return [...onScreen, ...tasks.flatMap(task => outsideDialogues(task, heard(task.id)))]
    .sort((a, b) => a.at.localeCompare(b.at) || a.messageId.localeCompare(b.messageId));
}
/**
 * The user's words an outside conversation quoted on a Task, one Dialogue per thing said. An outside conversation has
 * no screen message to name what it relays, so it relays one thing said with several quoted writes (create, place,
 * request) that each carry the same words. Those writes are one thing said, shown at the first of them, until the
 * conversation quotes other words or the Task hears something between them: someone else speaks for the user (a
 * person, another conversation, the screen's coordinator in a record, or a screen message or its answer at a time in
 * `heard`), or a record says something (a report, a question, a note, the conversation's own unquoted comment). A
 * Run's records that say nothing, such as its start, do not end it. Where the records cannot tell, the same instant
 * included, the words show again rather than hide something said: only the same words with nothing heard between them
 * are taken as one. A Request's author is part of that Request, not a Dialogue of its own: a Request alone shows no
 * Dialogue, yet keeps the words it shares with the writes around it one thing said. An Answer's row displays its own
 * quote, so a quoted Answer neither emits a Dialogue nor leaves one from earlier writes relaying the same words.
 */
export function outsideDialogues(task: Pick<ControlTask, 'id' | 'meta'>, heard: readonly number[] = []): Dialogue[] {
  const said: Dialogue[] = [];
  /** The thing said that the latest records relay: the conversation, its words, how it is shown, and when it was last relayed. */
  let relayed = null as { conversation: string; words: string | null; shown: 'none' | 'dialogue' | 'answer'; at: number } | null;
  for (const entry of task.meta.log) {
    const actor = entry.actor, at = Date.parse(entry.at);
    const relays = actor.kind === 'main' && actor.message == null ? actor : null;
    if (relays?.quote === undefined && (entry.title || entry.description || !relays && speaksForUser(actor)) ||
      relayed && heard.some(time => time >= relayed!.at && time <= at)) relayed = null;
    if (!relays) continue;
    const conversation = `${relays.provider}:${relays.conversationId}`, words = relays.quote ?? null;
    if (relayed?.conversation !== conversation || words !== null && relayed.words !== words)
      relayed = { conversation, words, shown: 'none', at };
    relayed.at = at;
    if (words === null) continue;
    if (entry.kind === 'answered') {
      if (relayed.shown === 'dialogue') said.pop();
      relayed.shown = 'answer';
      continue;
    }
    if (relayed.shown !== 'none' || isRequestLog(entry.kind)) continue;
    relayed.shown = 'dialogue';
    said.push({ taskId: task.id, messageId: entry.id, at: entry.at, words, answer: null });
  }
  return said;
}
/** A reply is readable only when an actual delivered message in this Run references it. */
export function mayReadReply(db: DatabaseSync, speaker: Screen, id: string): boolean {
  return replyAccess.allows(speaker, runId => referencesReply(db, runId, id));
}
function referencesReply(db: DatabaseSync, runId: string, id: string): boolean {
  return !!db.prepare(`SELECT 1 FROM requests WHERE conversation_id=(SELECT conversation_id FROM runs WHERE id=?)
    AND reply_to=? AND id IN (SELECT value FROM json_each(?)) LIMIT 1`).get(runNumber(runId), id,
      JSON.stringify(deliveredMessages(db, runId)));
}
