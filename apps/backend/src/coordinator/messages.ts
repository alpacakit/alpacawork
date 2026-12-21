/** Request relationships and projections for coordinator messages. No clock, admission token or turn state lives here. */
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import type { DatabaseSync } from 'node:sqlite';
import { touch } from '@alpacawork/db';
import { TaskRepository } from '../control/task-store.js';
import { Problem, PROBLEM_CODE, errorBody, PROBLEM_RULE } from '@alpacawork/core';
import { isRequestLog, speaksForUser, type TaskLog, type ControlTask } from '@alpacawork/raw';
import { runNumber } from '@alpacawork/contract/run';
import type { CoordinatorResult } from '@alpacawork/contract/coordinator';
import { answerFilesSchema, type AnswerFiles } from '@alpacawork/contract';
import { problemErrorSchema, recordedProblemSchema } from '@alpacawork/contract/problem';
import { replyAccess } from '@alpacawork/contract/access-boundaries';
import { currentRequestRun, UNSETTLED_INPUTS_SQL } from '@alpacawork/runs';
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

type Write = CoordinatorResult['writes'][number];
/** Successes come solely from effect logs (automations' from their change records); refuses from complete immutable Problem snapshots. */
export function resultsOf(db: DatabaseSync, requestIds: readonly string[]): Map<string, CoordinatorResult> {
  const results = new Map(requestIds.map(id => [id, { writes: [], refused: [], automations: [] } as CoordinatorResult]));
  if (!requestIds.length) return results;
  for (const [request, changes] of automationMessageChanges(db, requestIds)) results.get(request)!.automations.push(...changes);
  const ids = JSON.stringify(requestIds);
  // The two disjoint Task record forms both use their author's message index. A cross-table coalesce scans all history.
  // What the Task was told comes with the record: a Request's body, an answer's words (log_texts); none for the rest.
  const records = db.prepare(`SELECT id,request_id,task,words FROM (
    SELECT l.rowid AS sequence,l.id,json_extract(l.entry,'$.actor.message') AS request_id,k.external_id AS task,
      (SELECT text FROM log_texts WHERE log_id=l.id) AS words
      FROM task_log l JOIN tasks k ON k.id=l.task_id
      WHERE json_extract(l.entry,'$.actor.kind')='main' AND json_extract(l.entry,'$.actor.message') IS NOT NULL
        AND json_extract(l.entry,'$.actor.message') IN (SELECT value FROM json_each(?))
    UNION ALL
    SELECT l.rowid AS sequence,l.id,json_extract(q.author,'$.message') AS request_id,k.external_id AS task,q.body AS words
      FROM requests q JOIN task_log l ON l.request_id=q.id JOIN tasks k ON k.id=l.task_id
      WHERE json_extract(q.author,'$.kind')='main' AND json_extract(q.author,'$.message') IS NOT NULL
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
  for (const row of db.prepare(`SELECT r.request_id,k.external_id AS task,r.problem_json,r.code_only FROM coordinator_refusals r
    JOIN tasks k ON k.id=r.task_uuid WHERE r.request_id IN (SELECT value FROM json_each(?)) ORDER BY r.rowid`).all(ids)) {
    const code = String(row.code_only);
    const problem = row.problem_json === null
      ? { code, message: 'Historical refusal', retry: PROBLEM_RULE[code as keyof typeof PROBLEM_RULE]?.retry ?? 'check' }
      : JSON.parse(String(row.problem_json));
    results.get(String(row.request_id))!.refused.push({ ...recordedProblemSchema.parse(problem), task: String(row.task) });
  }
  return results;
}

export function saidAt(db: DatabaseSync, requestIds: readonly string[]): Map<string, string> {
  return new Map(db.prepare('SELECT id,submitted_at FROM requests WHERE id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify([...new Set(requestIds)])).map(row => [String(row.id), String(row.submitted_at)]));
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
      AND a.state='succeeded' AND a.result_state='present'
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
  /** The thing said that the latest records relay: the conversation relaying it, its words, whether it is shown, whether this relay pushed a provisional Dialogue, and when it was last relayed. */
  let relayed = null as { conversation: string; words: string | null; shown: boolean; emitted: boolean; at: number } | null;
  for (const entry of task.meta.log) {
    const actor = entry.actor, at = Date.parse(entry.at);
    const relays = actor.kind === 'main' && actor.message == null ? actor : null;
    if (relays?.quote === undefined && (entry.title || entry.description || !relays && speaksForUser(actor)) ||
      relayed && heard.some(time => time >= relayed!.at && time <= at)) relayed = null;
    if (!relays) continue;
    const conversation = `${relays.provider}:${relays.conversationId}`, words = relays.quote ?? null;
    if (relayed?.conversation !== conversation || words !== null && relayed.words !== words)
      relayed = { conversation, words, shown: false, emitted: false, at };
    relayed.at = at;
    if (words === null) continue;
    if (entry.kind === 'answered') {
      if (relayed.emitted) { said.pop(); relayed.emitted = false; }
      relayed.shown = true;
      continue;
    }
    if (relayed.shown || isRequestLog(entry.kind)) continue;
    relayed.shown = true;
    relayed.emitted = true;
    said.push({ taskId: task.id, messageId: entry.id, at: entry.at, words, answer: null });
  }
  return said;
}
/**
 * The Coordinator Run that took each of these screen messages (the Run it joined into, when it did), with what it ran
 * with: the Coordinator end of a dialogue, and of a record the Coordinator wrote while working on that message.
 */
export function coordinatorRunsOf(db: DatabaseSync, requestIds: readonly string[]): Record<string, { agent: string; modelId: string | null; effort: string | null }> {
  if (!requestIds.length) return {};
  const rows = db.prepare(`SELECT r.id AS message,json_extract(a.record,'$.agent') AS agent,
      json_extract(a.record,'$.launch.adapter') AS adapter,json_extract(a.record,'$.launch.values') AS launch_values
    FROM requests r JOIN runs a ON a.id=(${messageCarrier('r.id')})
    WHERE r.id IN (SELECT value FROM json_each(?)) AND r.conversation_id IS NOT NULL`).all(JSON.stringify([...new Set(requestIds)]));
  return Object.fromEntries(rows.flatMap(row => {
    const agent = typeof row.agent === 'string' ? row.agent.trim() : '';
    if (!agent) return [];
    const values = typeof row.launch_values === 'string' ? JSON.parse(row.launch_values) : {};
    const model = launchModelAndEffort({ adapter: typeof row.adapter === 'string' ? row.adapter : agent, values });
    return [[String(row.message), { agent, ...model }]];
  }));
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
