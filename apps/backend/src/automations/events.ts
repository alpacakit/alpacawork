import type { DatabaseSync } from 'node:sqlite';
import { launchModelAndEffort } from '@alpacawork/contract/agent-adapters';
import { questionText, type FieldItem, type RunRecord } from '@alpacawork/contract';
import { AUTOMATION_MAX_BYTES, automationEvents, type AutomationEventQuestion, type ProgramAutomationEvent, type ProgramEventActor,
  type TaskEventKind } from '@alpacawork/contract/automation-program';
import { closesQuestion, type TaskActor, type TaskLog } from '@alpacawork/raw/task-log-schema';
import { closureOf, questionsOf, type Question, type TaskBaseState } from '@alpacawork/raw';
import { TASK_RECORD_COLUMNS, TASK_RECORD_JOINS, taskEvent } from '../control/task-history.js';
import { publicOrigin } from './bundle-run-scope.js';
import { questionItems } from './question-items.js';
import { wordsPrefix } from './words-prefix.js';

export type TaskProgramEvent = Exclude<Extract<ProgramAutomationEvent, { task: unknown }>, { value: unknown } | { kind: 'reply' }>;
/** One event read from the history, with its description before the cut that `event.description` has. */
/** `arriving` marks the end of a Run whose reply is still on its way: its words are not yet the ones that will arrive. */
export type TaskEvent = { sequence: number; project: string; description: string; event: TaskProgramEvent; arriving?: true };

/** The records `l` that questionsOf reads: those that ask or close a question. */
export const QUESTION_RECORD_SQL = "(l.kind IN ('asked','answered','question_withdrawn','question_expired') OR json_extract(l.entry,'$.toState')='stopped')";

/** Reads the event through its declared shape, so a program never receives a field its types leave out. */
function taskEventOf(source: Record<string, unknown>, kind: TaskEventKind, description: string, fields: object): TaskEvent {
  const { text, truncated } = wordsPrefix(description, AUTOMATION_MAX_BYTES);
  return { sequence: Number(source.event_sequence), project: String(source.project), description,
    event: automationEvents[kind].event.parse({ kind, manual: false, ...fields, description: text, descriptionTruncated: truncated }) };
}

/**
 * Who a recorded actor is to a program. An AI's role is the one its placement had at that point of the history, so a
 * member made the owner later keeps its earlier words. Placements are read once per reader.
 */
export function eventActors(db: DatabaseSync) {
  const placements = new Map<string, { taskId: string; roles: { sequence: number; role: 'owner' | 'member' }[] }>();
  const placementAt = (id: string, sequence: number) => {
    let placement = placements.get(id);
    if (!placement) {
      const rows = db.prepare(`SELECT s.task_id,l.event_sequence,json_extract(l.entry,'$.placementEffect') AS effect
        FROM placements s JOIN tasks t ON t.external_id=s.task_id LEFT JOIN task_log l ON l.task_id=t.id
          AND json_extract(l.entry,'$.placementId')=s.id AND json_extract(l.entry,'$.placementEffect') IN ('member','responsible')
        WHERE s.id=? ORDER BY l.event_sequence`).all(id);
      if (!rows.length) throw new Error(`Placement ${id} of a recorded event does not exist`);
      placement = { taskId: String(rows[0]!.task_id), roles: rows.filter(row => row.effect !== null)
        .map(row => ({ sequence: Number(row.event_sequence), role: row.effect === 'member' ? 'member' : 'owner' })) };
      placements.set(id, placement);
    }
    return { taskId: placement.taskId, role: placement.roles.filter(each => each.sequence <= sequence).at(-1)?.role ?? 'owner' };
  };
  return {
    placementAt,
    actorAt: (actor: TaskActor, sequence: number): ProgramEventActor => {
      switch (actor.kind) {
        case 'human': return { kind: 'user' };
        case 'main': return { kind: 'coordinator' };
        case 'automation': return { kind: 'automation', automationId: actor.automationId };
        case 'placement': return { kind: 'ai', ...placementAt(actor.placementId, sequence) };
      }
    },
  };
}
type EventActors = ReturnType<typeof eventActors>;

export const eventCursor = (db: DatabaseSync): number =>
  Number(db.prepare('SELECT event_sequence FROM automation_cursor WHERE singleton=1').get()!.event_sequence);

export function advanceEvents(db: DatabaseSync, through: number): void {
  db.prepare('UPDATE automation_cursor SET event_sequence=? WHERE singleton=1 AND event_sequence<?').run(through, through);
}

// Hold is an overlay. A record that also changes the base state still carries that change.
const baseState = (row: string) => `CASE WHEN json_extract(${row}.entry,'$.toState') IS NOT NULL
  THEN coalesce(json_extract(${row}.entry,'$.stage.baseState'),nullif(json_extract(${row}.entry,'$.toState'),'held')) END`;
const previousState = `(SELECT ${baseState('prev')} FROM task_log prev WHERE prev.task_id=l.task_id AND prev.ordinal<l.ordinal
    AND ${baseState('prev')} IS NOT NULL ORDER BY prev.ordinal DESC LIMIT 1)`;
/** The states changeOf compares, for a record read as `l`. */
export const recordStates = `${previousState} AS previous_state,${baseState('l')} AS state`;
const taskOrigin = "(SELECT json_extract(entry,'$.origin') FROM task_log WHERE task_id=t.id AND ordinal=0)";
const parentTask = "(SELECT external_id FROM tasks WHERE id=t.parent_id AND kind='task')";
// Keep TASK_RECORD_COLUMNS intact so taskEvent() validates stored TaskLog invariants;
// decodeEvent() owns omitting words from the decoded event, while SQL skips extra body columns when unneeded.
const eventColumns = (includeWords: boolean) => `${TASK_RECORD_COLUMNS},l.event_sequence,t.external_id,t.title AS task_title,
  p.external_id AS project,${baseState('l')} AS state,${includeWords ? 'x.text' : 'NULL'} AS answer_body,${includeWords ? 'q.body' : 'NULL'} AS request_body,
  ${previousState} AS previous_state,
  ${taskOrigin} AS task_origin,
  (SELECT json_extract(entry,'$.userRequested') FROM task_log WHERE task_id=l.task_id AND ordinal<=l.ordinal
    AND kind IN ('created','user_request_changed') ORDER BY ordinal DESC LIMIT 1) AS task_requested,
  q.placement_id AS request_placement,t.base_state AS task_base_state,
  ${parentTask} AS parent,l.task_id,CAST(l.ordinal AS TEXT) AS ordinal`;
const eventRows = (includeWords: boolean) => `FROM task_log l JOIN tasks t ON t.id=l.task_id AND t.kind='task' JOIN tasks p ON p.id=t.project_task_id
  ${TASK_RECORD_JOINS}${includeWords ? ' LEFT JOIN log_texts x ON x.log_id=l.id' : ''}`;
/** The records each event can come from. */
const eventRecords: Record<Exclude<TaskEventKind, 'run'>, string> = {
  request: "q.purpose='instruction'",
  question: QUESTION_RECORD_SQL,
  report: "l.kind IN ('reported','review_approved') OR q.purpose='review_send_back'",
  comment: "l.kind='reported'",
  task: "json_extract(l.entry,'$.toState') IS NOT NULL OR l.kind IN ('archived','restored')",
};
const recordsOf = (kinds: readonly TaskEventKind[]) =>
  `(${kinds.flatMap(kind => kind === 'run' ? [] : [eventRecords[kind]]).join(' OR ')})`;
const relevantRecords = recordsOf(['request', 'question', 'report', 'comment', 'task']);
const recordedAt = 'julianday(coalesce(l.at,q.submitted_at))';

/** What a record says, in the words of `automationTaskEvents`. A continuation alpacawork starts by itself says nothing; callers leave it out. */
export function messageOf(entry: TaskLog): { kind: 'request' | 'question' | 'report' | 'comment'; action: string } | null {
  switch (entry.kind) {
    case 'request_accepted': return { kind: 'request', action: 'sent' };
    case 'asked': return { kind: 'question', action: 'asked' };
    case 'answered': return { kind: 'question', action: 'answered' };
    case 'question_withdrawn': case 'question_expired': return { kind: 'question', action: 'closed' };
    case 'review_approved': return { kind: 'report', action: 'accepted' };
    case 'review_sent_back': return { kind: 'report', action: 'sent_back' };
    case 'reported':
      if (!entry.stage && entry.toState === null) return { kind: 'comment', action: 'added' };
      // The same record kind also keeps a person's change of the state, which is no report of the AI's work.
      if (entry.actor.kind !== 'placement') return null;
      return entry.stage?.action === 'report_doing' ? { kind: 'report', action: 'progress' }
        : entry.stage?.action === 'report_done' ? { kind: 'report', action: 'done' } : null;
    default: return null;
  }
}

/** What became of the Task itself: one change a record at most. A stop or an acceptance that also lifts a hold is its state change. */
export function changeOf(entry: TaskLog, source: Record<string, unknown>) {
  const from = source.previous_state as TaskBaseState | null, to = source.state as TaskBaseState | null;
  if (entry.kind === 'created' || entry.kind === 'archived' || entry.kind === 'restored') return { action: entry.kind, change: null };
  if (from !== null && to !== null && to !== from) return { action: to, change: { from, to } };
  if (entry.toState === 'held') return { action: 'held', change: null };
  return entry.stage?.action === 'unhold' ? { action: 'unheld', change: null } : null;
}

/** The words of a record: the request's or answer's text, or the question with its choices. */
export function recordDescription(entry: TaskLog, source: Record<string, unknown>): string {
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
    WHERE l.task_id=? AND l.ordinal<=? AND ${QUESTION_RECORD_SQL} ORDER BY l.ordinal`)
    .all(String(source.task_id), BigInt(String(source.ordinal))).map(row => taskEvent(row, null));
  return questionsOf(log).find(({ asked, closing }) => (asks ? asked : closing)?.id === entry.id);
}

function eventQuestion(db: DatabaseSync, question: Question): AutomationEventQuestion {
  const { asked, closing } = question;
  const decision = closing?.kind !== 'answered' ? null
    : db.prepare("SELECT code FROM result_decisions WHERE source_id=? AND question_id=? AND origin='answer'").get(closing.id, asked.id)?.code;
  return { id: asked.id, title: asked.title ?? '', askedTo: asked.askedTo == null ? { kind: 'user' } : { kind: 'task', taskId: asked.askedTo },
    state: closureOf(question)?.kind ?? 'open', decision: (decision ?? null) as AutomationEventQuestion['decision'],
    items: questionItems(asked.decide).map((item, index) => {
      const part = closing?.answerParts?.items.find(each => each.n === index + 1);
      return { ...item, answer: part
        ? { kind: part.kind, choice: part.kind === 'choice' ? item.choices[part.choice - 1]!.name : null } : null };
    }) };
}

/** A question as the events about it describe it, as it stands now. */
export function readEventQuestion(db: DatabaseSync, task: string, id: string): AutomationEventQuestion | null {
  const log = db.prepare(`SELECT ${TASK_RECORD_COLUMNS} FROM task_log l ${TASK_RECORD_JOINS}
    WHERE l.task_id=(SELECT id FROM tasks WHERE external_id=?) AND ${QUESTION_RECORD_SQL} ORDER BY l.ordinal`).all(task).map(row => taskEvent(row, null));
  const question = questionsOf(log).find(({ asked }) => asked.id === id);
  return question ? eventQuestion(db, question) : null;
}

/** A Task as events describe it, as it stands now. */
export function readEventTask(db: DatabaseSync, id: string): TaskProgramEvent['task'] | null {
  const row = db.prepare(`SELECT t.external_id,t.title AS task_title,p.external_id AS project,${taskOrigin} AS task_origin,${parentTask} AS parent,t.base_state,
    (SELECT json_extract(entry,'$.userRequested') FROM task_log WHERE task_id=t.id AND kind IN ('created','user_request_changed')
      ORDER BY ordinal DESC LIMIT 1) AS task_requested FROM tasks t JOIN tasks p ON p.id=t.project_task_id WHERE t.external_id=? AND t.kind='task'`).get(id);
  return row ? { ...taskFacts(row), state: row.base_state, userRequested: row.task_requested === 1 } as TaskProgramEvent['task'] : null;
}

function decodeEvent(db: DatabaseSync, actors: EventActors, source: Record<string, unknown>, includeWords = true): TaskEvent[] {
  const from = source.previous_state as TaskBaseState | null;
  const to = (source.state ?? null) as TaskBaseState | null;
  const entry = taskEvent(source, from), sequence = Number(source.event_sequence);
  const question = questionOf(db, entry, source), change = changeOf(entry, source);
  const said = messageOf(entry) ?? (question ? { kind: 'question' as const, action: 'closed' } : null);
  if (!said && !change) return [];
  const description = includeWords ? recordDescription(entry, source) : '';
  const common = { ref: entry.id, at: new Date(entry.at).toISOString(), by: actors.actorAt(entry.actor, sequence),
    task: { ...taskFacts(source), state: to ?? from ?? source.task_base_state, userRequested: source.task_requested === 1 },
    title: entry.title ?? String(source.task_title) };
  const events: TaskEvent[] = [];
  if (change) events.push(taskEventOf(source, 'task', description, { ...common, ...change }));
  if (said && (said.kind !== 'question' || question)) events.push(taskEventOf(source, said.kind, description, { ...common, action: said.action,
    ...(said.kind === 'request' && { request: { to: actors.placementAt(String(source.request_placement), sequence).role } }),
    ...(said.kind === 'question' && { question: eventQuestion(db, question!) }) }));
  return events;
}
const taskFacts = (source: Record<string, unknown>) => ({ id: source.external_id, title: source.task_title,
  origin: publicOrigin(source.task_origin), projectId: source.project, parentId: source.parent });

const runRows = `FROM run_events e JOIN runs r ON r.id=e.run_id JOIN tasks t ON t.external_id=r.task_id
  JOIN tasks p ON p.id=t.project_task_id`;
const runFacts = (includeWords: boolean) => `r.record AS run_record,
  CASE WHEN e."to"='running' THEN ${includeWords ? '(SELECT body FROM requests WHERE id=r.request_id)' : 'NULL'}
       WHEN r.result_state='present' THEN ${includeWords ? 'r.result' : 'substr(ltrim(r.result,char(9,10,13,32)),1,120)'} END AS run_words,
  (SELECT note_title FROM task_log WHERE request_id=r.request_id) AS instruction_title,
  (SELECT json_extract(entry,'$.userRequested') FROM task_log WHERE task_id=t.id AND event_sequence<e.event_sequence
    AND kind IN ('created','user_request_changed') ORDER BY ordinal DESC LIMIT 1) AS run_requested,
  coalesce((SELECT ${baseState('l')} FROM task_log l WHERE l.task_id=t.id AND l.event_sequence<e.event_sequence
    AND ${baseState('l')} IS NOT NULL ORDER BY l.ordinal DESC LIMIT 1),t.base_state) AS run_task_state`;
// The nullable columns from task history keep both kinds in the same ordered result set.
const runColumns = (includeWords: boolean) => `e.id,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,
  e.event_sequence,t.external_id,t.title AS task_title,p.external_id AS project,e."to" AS state,
  NULL,NULL,NULL,${taskOrigin} AS task_origin,NULL,NULL,NULL,${parentTask} AS parent,NULL,NULL,${runFacts(includeWords)}`;
const isoOrNull = (value: string | null) => value === null ? null : new Date(value).toISOString();

function decodeRunEvent(row: Record<string, unknown>): TaskEvent {
  const record = JSON.parse(String(row.run_record)) as RunRecord;
  const started = row.state === 'running', role = record.role === 'owner' ? 'owner' : 'member';
  const description = typeof row.run_words === 'string' ? row.run_words : '';
  const title = started && typeof row.instruction_title === 'string' ? row.instruction_title
    : (description.trim().split(/\r?\n/, 1)[0] ?? '').slice(0, 120);
  const { modelId, effort } = launchModelAndEffort(record.launch);
  const event = taskEventOf(row, 'run', description, {
    ref: row.id, at: new Date(String(row.run_at)).toISOString(), title, action: started ? 'started' : row.state,
    by: { kind: 'ai', role, taskId: row.external_id },
    task: { ...taskFacts(row), state: row.run_task_state, userRequested: row.run_requested === 1 },
    run: { id: record.firstRunId ?? record.id, role, agent: record.agent, model: modelId, effort,
      reason: row.state === 'failed' ? record.reason : null,
      startedAt: isoOrNull(record.started_at), endedAt: started ? null : isoOrNull(record.ended_at) },
  });
  return !started && record.replyPassing ? { ...event, arriving: true } : event;
}

function readRunEvent(db: DatabaseSync, where: string, ...values: (number | string | null)[]): TaskEvent[] {
  const row = db.prepare(`SELECT e.id,e.event_sequence,e."to" AS state,e.at AS run_at,
    t.external_id,t.title AS task_title,p.external_id AS project,${taskOrigin} AS task_origin,${parentTask} AS parent,${runFacts(true)} ${runRows} WHERE ${where}`).get(...values);
  return row ? [decodeRunEvent(row)] : [];
}

/** The events of one record: at most one of each kind, such as a report and the change of state it made. Only this read gives one that is `arriving`, for the automations to wait on. */
export function readTaskEvents(db: DatabaseSync, sequence: number): TaskEvent[] {
  const row = db.prepare(`SELECT ${eventColumns(true)} ${eventRows(true)} WHERE l.event_sequence=? AND ${relevantRecords}`).get(sequence);
  return row ? decodeEvent(db, eventActors(db), row) : readRunEvent(db, 'e.event_sequence=?', sequence);
}

export function readTaskEventReference(db: DatabaseSync, project: string | null, ref: string): TaskEvent[] {
  if (/^R[0-9]+\.(running|succeeded|failed|stopped)$/.test(ref))
    return readRunEvent(db, '(? IS NULL OR p.external_id=?) AND e.id=?', project, project, ref).filter(({ arriving }) => !arriving);
  const row = db.prepare(`SELECT ${eventColumns(true)} ${eventRows(true)} WHERE (? IS NULL OR p.external_id=?) AND l.id=? AND ${relevantRecords}`)
    .get(project, project, ref);
  return row ? decodeEvent(db, eventActors(db), row) : [];
}

/** The events of each record, newest record first. `display` reads only the kinds shown, and leaves out words nothing matches on. */
export function* recentTaskEvents(db: DatabaseSync, project: string | null, since: string, until: string,
  display?: { kinds: readonly TaskEventKind[]; matchWords: boolean }): Iterable<TaskEvent[]> {
  const projectFilter = project === null ? '' : 'p.external_id=$project AND ';
  const includeWords = !display || display.matchWords, kinds = display?.kinds;
  const task = `SELECT ${eventColumns(includeWords)},NULL AS run_record,NULL AS run_words,NULL AS instruction_title,
    NULL AS run_requested,NULL AS run_task_state,NULL AS run_at,${recordedAt} AS sort_time ${eventRows(includeWords)}
    WHERE ${projectFilter}${recordedAt} BETWEEN julianday($since) AND julianday($until) AND ${kinds ? recordsOf(kinds) : relevantRecords}`;
  const run = `SELECT ${runColumns(includeWords)},e.at AS run_at,julianday(e.at) AS sort_time ${runRows}
    WHERE ${projectFilter}julianday(e.at) BETWEEN julianday($since) AND julianday($until)`;
  const queries = [...(!kinds || kinds.some(kind => kind !== 'run') ? [task] : []), ...(!kinds || kinds.includes('run') ? [run] : [])];
  const params = { $since: since, $until: until, ...(project === null ? {} : { $project: project }) };
  const rows = db.prepare(`${queries.join(' UNION ALL ')} ORDER BY sort_time DESC,event_sequence DESC`).iterate(params);
  const actors = eventActors(db);
  for (const row of rows) {
    if (typeof row.run_record !== 'string') yield decodeEvent(db, actors, row, includeWords);
    else {
      const event = decodeRunEvent(row);
      if (!event.arriving) yield [event];
    }
  }
}
