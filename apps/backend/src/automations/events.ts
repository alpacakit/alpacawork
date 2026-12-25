import type { DatabaseSync } from 'node:sqlite';
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { questionText, type FieldItem, type RunRecord } from '@alpacawork/contract';
import type { automationMessages, AutomationEventQuestion, automationTaskChanges, automationMessageRoles, ProgramAutomationEvent } from '@alpacawork/contract/automation-program';
import { closesQuestion, type TaskLog } from '@alpacawork/raw/task-log-schema';
import { closureOf, questionsOf, type Question, type TaskBaseState } from '@alpacawork/raw';
import { TASK_RECORD_COLUMNS, TASK_RECORD_JOINS, taskEvent } from '../control/task-history.js';
import { publicOrigin } from './bundle-run-scope.js';
import { questionItems } from './question-items.js';

type MessageTypes = typeof automationMessages;
type Words = { [By in keyof MessageTypes]: { by: By; type: MessageTypes[By][number]; role: (typeof automationMessageRoles)[By][number] } }[keyof MessageTypes];
type StateChange = { event: 'state_changed'; from: TaskBaseState; to: TaskBaseState };
type Asked = { question?: AutomationEventQuestion };
type Message = { event: 'message_received' } & Words & Asked;
type TaskChange = { event: 'task_changed'; type: (typeof automationTaskChanges)[number] } & Asked;
type RunEvent = Extract<ProgramAutomationEvent, { kind: 'run.state_changed' }>;
type RunChange = { event: 'run_state_changed'; to: RunEvent['to']; run: RunEvent['run'] };
export type TaskEvent = {
  kind: 'task_event';
  key: string;
  sequence: number;
  project: string;
  at: string;
  title: string;
  description: string;
  userRequested: boolean;
  automated: boolean;
  origin: NonNullable<Extract<ProgramAutomationEvent, { task: unknown }>['task']['origin']> | null;
  fields: Record<string, string>;
} & (StateChange | Message | TaskChange | RunChange);

export const eventCursor = (db: DatabaseSync): number =>
  Number(db.prepare('SELECT event_sequence FROM automation_cursor WHERE singleton=1').get()!.event_sequence);

export function advanceEvents(db: DatabaseSync, through: number): void {
  db.prepare('UPDATE automation_cursor SET event_sequence=? WHERE singleton=1 AND event_sequence<?').run(through, through);
}

// Hold is an overlay. A record that also changes the base state still carries that change.
const baseState = (row: string) => `CASE WHEN json_extract(${row}.entry,'$.toState') IS NOT NULL
  THEN coalesce(json_extract(${row}.entry,'$.stage.baseState'),nullif(json_extract(${row}.entry,'$.toState'),'held')) END`;
const holdState = (row: string) => `CASE WHEN json_extract(${row}.entry,'$.toState') IS NOT NULL
  THEN coalesce(json_extract(${row}.entry,'$.stage.hold'),json_extract(${row}.entry,'$.toState')='held') END`;
const taskOrigin = "(SELECT json_extract(entry,'$.origin') FROM task_log WHERE task_id=t.id AND ordinal=0)";
// Keep TASK_RECORD_COLUMNS intact so taskEvent() validates stored TaskLog invariants;
// decodeEvent() owns omitting words from the decoded event, while SQL skips extra body columns when unneeded.
const eventColumns = (includeWords: boolean) => `${TASK_RECORD_COLUMNS},l.event_sequence,t.external_id,t.title AS task_title,
  p.external_id AS project,${baseState('l')} AS state,${includeWords ? 'x.text' : 'NULL'} AS answer_body,${includeWords ? 'q.body' : 'NULL'} AS request_body,
  (SELECT ${baseState('prev')} FROM task_log prev WHERE prev.task_id=l.task_id AND prev.ordinal<l.ordinal
    AND ${baseState('prev')} IS NOT NULL ORDER BY prev.ordinal DESC LIMIT 1) AS previous_state,
  ${taskOrigin} AS task_origin,
  (SELECT json_extract(entry,'$.userRequested') FROM task_log WHERE task_id=l.task_id AND ordinal<=l.ordinal
    AND kind IN ('created','user_request_changed') ORDER BY ordinal DESC LIMIT 1) AS task_requested,
  author.task_id=t.external_id AND author.responsible=0 AS member_message,t.base_state AS task_base_state,
  t.kind AS task_kind,l.task_id,CAST(l.ordinal AS TEXT) AS ordinal,${holdState('l')} AS hold,
  (SELECT ${holdState('prev')} FROM task_log prev WHERE prev.task_id=l.task_id AND prev.ordinal<l.ordinal
    AND ${holdState('prev')} IS NOT NULL ORDER BY prev.ordinal DESC LIMIT 1) AS previous_hold`;
const eventRows = (includeWords: boolean) => `FROM task_log l JOIN tasks t ON t.id=l.task_id JOIN tasks p ON p.id=t.project_task_id
  ${TASK_RECORD_JOINS}${includeWords ? ' LEFT JOIN log_texts x ON x.log_id=l.id' : ''}
  LEFT JOIN placements author ON author.id=coalesce(json_extract(q.author,'$.placementId'),json_extract(l.entry,'$.actor.placementId'))`;
const relevantRecords = `(json_extract(l.entry,'$.toState') IS NOT NULL
  OR l.kind IN ('reported','asked','answered','review_approved','question_withdrawn','question_expired','archived','restored')
  OR q.purpose IN ('review_send_back','instruction') AND json_extract(q.author,'$.kind')<>'automation')`;
const recordedAt = 'julianday(coalesce(l.at,q.submitted_at))';

function words(entry: TaskLog, source: Record<string, unknown>): Message | null {
  const actor = entry.actor;
  if (actor.kind === 'human' || actor.kind === 'main') {
    const role = actor.kind === 'human' ? 'user' : 'coordinator';
    switch (entry.kind) {
      case 'answered': return { event: 'message_received', by: 'human', type: 'answer', role };
      case 'review_sent_back': return { event: 'message_received', by: 'human', type: 'send_back', role };
      case 'review_approved': return { event: 'message_received', by: 'human', type: 'accept', role };
      case 'request_accepted':
        if (source.purpose === 'instruction') return { event: 'message_received', by: 'human', type: 'instruction', role };
        break;
    }
  }
  if (actor.kind !== 'placement') return null;
  const role = source.member_message === 1 ? 'member' : 'owner';
  const ai = { event: 'message_received', by: 'ai', role } as const;
  if (entry.kind === 'request_accepted' && source.purpose === 'instruction') return { ...ai, type: 'instruction' };
  if (entry.kind === 'asked') return { ...ai, type: 'question' };
  if (entry.kind === 'answered') return { ...ai, type: 'answer' };
  if (entry.kind === 'reported') {
    const action = entry.stage?.action;
    // A comment or administrative state change is not a report of the AI's work.
    if (action === 'report_doing' || action === 'report_done')
      return { ...ai, type: 'report' };
  }
  return null;
}

function descriptionOf(entry: TaskLog, source: Record<string, unknown>): string {
  if (entry.kind === 'answered' && typeof source.answer_body === 'string') return source.answer_body;
  if ((entry.kind === 'review_sent_back' || entry.kind === 'request_accepted') && typeof source.request_body === 'string') return source.request_body;
  if (entry.kind === 'asked' && entry.decide) return [entry.description, questionText(entry.decide as FieldItem[])].filter(Boolean).join('\n\n');
  return entry.description ?? '';
}

/** The question this record asked or closed. A stop closes one without a record of its own, so questionsOf decides. */
function questionOf(db: DatabaseSync, entry: TaskLog, source: Record<string, unknown>): Question | undefined {
  const asks = entry.kind === 'asked';
  if (!asks && !closesQuestion(entry.kind) && entry.toState !== 'stopped') return undefined;
  const log = asks ? [entry] : db.prepare(`SELECT ${TASK_RECORD_COLUMNS} FROM task_log l ${TASK_RECORD_JOINS}
    WHERE l.task_id=? AND l.ordinal<=? AND (l.kind IN ('asked','answered','question_withdrawn','question_expired')
      OR json_extract(l.entry,'$.toState')='stopped') ORDER BY l.ordinal`)
    .all(String(source.task_id), BigInt(String(source.ordinal))).map(row => taskEvent(row, null));
  return questionsOf(log).find(({ asked, closing }) => (asks ? asked : closing)?.id === entry.id);
}

function eventQuestion(question: Question): AutomationEventQuestion {
  const { asked, closing } = question;
  return { id: asked.id, title: asked.title ?? '', askedTo: asked.askedTo, state: closureOf(question)?.kind ?? 'open',
    items: questionItems(asked.decide).map((item, index) => {
      const part = closing?.answerParts?.items.find(each => each.n === index + 1);
      return { ...item, answer: part
        ? { kind: part.kind, choice: part.kind === 'choice' ? item.choices[part.choice - 1]!.name : null } : null };
    }) };
}

/** What happened to the Task besides its base state and the words on it. */
function changes(entry: TaskLog, source: Record<string, unknown>, question: Question | undefined): TaskChange[] {
  if (source.task_kind !== 'task') return [];
  const found: TaskChange[] = [];
  if (entry.kind === 'created' || entry.kind === 'archived' || entry.kind === 'restored')
    found.push({ event: 'task_changed', type: entry.kind });
  if (source.hold !== null && Number(source.hold) !== Number(source.previous_hold ?? 0))
    found.push({ event: 'task_changed', type: source.hold ? 'held' : 'released' });
  if (question?.closing && question.closing.kind !== 'answered')
    found.push({ event: 'task_changed', type: 'question_closed', question: eventQuestion(question) });
  return found;
}

function decodeEvent(db: DatabaseSync, source: Record<string, unknown>, includeWords = true): TaskEvent[] {
  const from = source.previous_state as TaskBaseState | null;
  const to = (source.state ?? null) as TaskBaseState | null;
  const entry = taskEvent(source, from);
  const said = words(entry, source), question = questionOf(db, entry, source);
  const message = said && question ? { ...said, question: eventQuestion(question) } : said;
  const changed = changes(entry, source, question);
  const transition: StateChange | null = from !== null && to !== null && to !== from && entry.kind !== 'created'
    ? { event: 'state_changed', from, to } : null;
  if (!message && !transition && !changed.length) return [];
  const title = entry.title ?? String(source.task_title);
  const description = includeWords ? descriptionOf(entry, source) : '';
  const common = { kind: 'task_event' as const, key: entry.id, sequence: Number(source.event_sequence),
    project: String(source.project), at: new Date(entry.at).toISOString(), title, description,
    userRequested: source.task_requested === 1, automated: source.task_origin != null || entry.actor.kind === 'automation',
    origin: publicOrigin(source.task_origin),
    fields: { 'task.id': String(source.external_id), 'task.title': String(source.task_title), 'task.state': to ?? from ?? String(source.task_base_state),
      'event.title': entry.title ?? '', 'event.description': description } };
  const events: TaskEvent[] = [];
  if (transition) events.push({ ...common, ...transition });
  if (message) events.push({ ...common, ...message });
  for (const change of changed) events.push({ ...common, ...change });
  return events;
}

const runRows = `FROM run_events e JOIN runs r ON r.id=e.run_id JOIN tasks t ON t.external_id=r.task_id
  JOIN tasks p ON p.id=t.project_task_id`;
const runFacts = (includeWords: boolean) => `r.record AS run_record,
  CASE WHEN e."to"='running' THEN ${includeWords ? '(SELECT body FROM requests WHERE id=r.request_id)' : 'NULL'}
       WHEN r.result_state='present' THEN ${includeWords ? 'r.result' : 'substr(ltrim(r.result,char(9,10,13,32)),1,120)'} END AS run_words,
  (SELECT note_title FROM task_log WHERE request_id=r.request_id) AS instruction_title,
  ${taskOrigin} AS run_origin,
  (SELECT json_extract(entry,'$.userRequested') FROM task_log WHERE task_id=t.id AND event_sequence<e.event_sequence
    AND kind IN ('created','user_request_changed') ORDER BY ordinal DESC LIMIT 1) AS run_requested,
  coalesce((SELECT ${baseState('l')} FROM task_log l WHERE l.task_id=t.id AND l.event_sequence<e.event_sequence
    AND ${baseState('l')} IS NOT NULL ORDER BY l.ordinal DESC LIMIT 1),t.base_state) AS run_task_state`;
// The nullable columns from task history keep both kinds in the same ordered result set.
const runColumns = (includeWords: boolean) => `e.id,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,
  e.event_sequence,t.external_id,t.title AS task_title,p.external_id AS project,e."to" AS state,
  NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,${runFacts(includeWords)}`;
const isoOrNull = (value: string | null) => value === null ? null : new Date(value).toISOString();

function decodeRunEvent(row: Record<string, unknown>): TaskEvent {
  const record = JSON.parse(String(row.run_record)) as RunRecord;
  const to = row.state as RunEvent['to'], started = to === 'running';
  const description = typeof row.run_words === 'string' ? row.run_words : '';
  const title = started && typeof row.instruction_title === 'string' ? row.instruction_title
    : (description.trim().split(/\r?\n/, 1)[0] ?? '').slice(0, 120);
  const { modelId, effort } = launchModelAndEffort(record.launch);
  const run = { id: record.firstRunId ?? record.id, role: record.role === 'owner' ? 'owner' : 'member', agent: record.agent,
    model: modelId, effort,
    reason: to === 'failed' ? record.reason as RunEvent['run']['reason'] : null,
    startedAt: isoOrNull(record.started_at), endedAt: started ? null : isoOrNull(record.ended_at) } as const;
  return { kind: 'task_event', event: 'run_state_changed', to, run, key: String(row.id), sequence: Number(row.event_sequence),
    project: String(row.project), at: new Date(String(row.run_at)).toISOString(), title, description,
    userRequested: row.run_requested === 1, automated: row.run_origin != null, origin: publicOrigin(row.run_origin),
    fields: { 'task.id': String(row.external_id), 'task.title': String(row.task_title), 'task.state': String(row.run_task_state),
      'event.title': title, 'event.description': description } };
}

function readRunEvent(db: DatabaseSync, where: string, ...values: (number | string | null)[]): TaskEvent[] {
  const row = db.prepare(`SELECT e.id,e.event_sequence,e."to" AS state,e.at AS run_at,
    t.external_id,t.title AS task_title,p.external_id AS project,${runFacts(true)} ${runRows} WHERE ${where}`).get(...values);
  return row ? [decodeRunEvent(row)] : [];
}

/** A report can both change state and deliver words, with one position in the immutable history. */
export function readTaskEvents(db: DatabaseSync, sequence: number): TaskEvent[] {
  const row = db.prepare(`SELECT ${eventColumns(true)} ${eventRows(true)} WHERE l.event_sequence=? AND ${relevantRecords}`).get(sequence);
  return row ? decodeEvent(db, row) : readRunEvent(db, 'e.event_sequence=?', sequence);
}

export function readTaskEventReference(db: DatabaseSync, project: string | null, ref: string): TaskEvent[] {
  if (/^R[0-9]+\.(running|succeeded|failed|stopped)$/.test(ref))
    return readRunEvent(db, '(? IS NULL OR p.external_id=?) AND e.id=?', project, project, ref);
  const row = db.prepare(`SELECT ${eventColumns(true)} ${eventRows(true)} WHERE (? IS NULL OR p.external_id=?) AND l.id=? AND ${relevantRecords}`)
    .get(project, project, ref);
  return row ? decodeEvent(db, row) : [];
}

export function* recentTaskEvents(db: DatabaseSync, project: string | null, since: string, until: string,
  display?: { event: TaskEvent['event']; matchWords: boolean }): Iterable<TaskEvent> {
  const projectFilter = project === null ? '' : 'p.external_id=$project AND ';
  const includeWords = !display || display.matchWords;
  const taskRecords = display?.event === 'state_changed' ? "json_extract(l.entry,'$.toState') IS NOT NULL" : relevantRecords;
  const task = `SELECT ${eventColumns(includeWords)},NULL AS run_record,NULL AS run_words,NULL AS instruction_title,
    NULL AS run_origin,NULL AS run_requested,NULL AS run_task_state,NULL AS run_at,${recordedAt} AS sort_time ${eventRows(includeWords)}
    WHERE ${projectFilter}${recordedAt} BETWEEN julianday($since) AND julianday($until) AND ${taskRecords}`;
  const run = `SELECT ${runColumns(!display)},e.at AS run_at,julianday(e.at) AS sort_time ${runRows}
    WHERE ${projectFilter}julianday(e.at) BETWEEN julianday($since) AND julianday($until)`;
  const queries = display ? [display.event === 'run_state_changed' ? run : task] : [task, run];
  const params = { $since: since, $until: until, ...(project === null ? {} : { $project: project }) };
  const rows = db.prepare(`${queries.join(' UNION ALL ')} ORDER BY sort_time DESC,event_sequence DESC`).iterate(params);
  for (const row of rows) yield* typeof row.run_record === 'string' ? [decodeRunEvent(row)] : decodeEvent(db, row, includeWords);
}
