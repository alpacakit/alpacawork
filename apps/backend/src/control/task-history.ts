import { runIdOf } from '@alpacawork/contract/run';
/** The shared immutable history at one SQLite read point. Uncommitted rows never enter the kept history. */
import type { DatabaseSync } from 'node:sqlite';
import { deepFreeze, storedJsonDecoder } from '@alpacawork/core';
import { KeptTable, keptTaskOf, controlRoot } from '@alpacawork/db';
import { startsEstimateRound } from '@alpacawork/contract';
import { requestActionReasonSchema, type RequestActionReason } from '@alpacawork/raw';
import { projectDecisions } from './result-decisions.js';
import { isRequestLog, storedTaskLogSchema, TASK_LOG_KINDS, type TaskLog } from '@alpacawork/raw/task-log-schema';

/** Durable position shared by the event cursor and the activation boundary. */
export const taskEventTail = (db: DatabaseSync): number =>
  Number(db.prepare('SELECT sequence FROM automation_event_tail').get()!.sequence);

export const TASK_RECORD_COLUMNS = `l.id,l.entry,l.request_id,l.note_title,l.note_description,q.purpose,q.author,q.submitted_at,q.about_run_id,q.answers_question,q.reason,
  json_extract(r.record,'$.role') AS role`;
export const TASK_RECORD_JOINS = `LEFT JOIN requests q ON q.id=l.request_id LEFT JOIN runs r ON r.request_id=q.id AND r.attempt=0`;
const decode = storedJsonDecoder(storedTaskLogSchema);
const decodeReason = storedJsonDecoder(requestActionReasonSchema);
type RequestEventFacts = {
  id: string; purpose: string; submittedAt: string; author: TaskLog['actor'];
  answersQuestion?: string | null; aboutRunId?: string | null; reason?: RequestActionReason;
};
export function requestEvent(request: RequestEventFacts, role: string, fromState: TaskLog['fromState'],
  note: { title?: string | null; description?: string | null }): TaskLog {
  const review = request.purpose === 'review_send_back';
  return { id: request.id, kind: review ? 'review_sent_back' : 'request_accepted', at: request.submittedAt,
    actor: request.author, title: note.title ?? null, description: note.description ?? null, fromState, toState: null,
    startsEstimateRound: startsEstimateRound(request, { role }), ...(request.reason && { reason: request.reason }),
    ...(request.answersQuestion != null && { answers: request.answersQuestion }),
    ...(review && request.aboutRunId != null && { runId: request.aboutRunId }) };
}

export function taskEvent(row: Record<string, unknown>, fromState: TaskLog['fromState']): TaskLog {
  if (row.request_id === null) return decode(row.id, String(row.entry));
  if (!row.role || !row.purpose || !row.author) throw new Error(`Request reference ${row.id} has no admitted Run`);
  return requestEvent({ id: String(row.id), purpose: String(row.purpose), submittedAt: String(row.submitted_at),
    author: JSON.parse(String(row.author)),
    answersQuestion: row.answers_question as string | null, aboutRunId: runIdOf(row.about_run_id),
    ...(row.reason == null ? {} : { reason: decodeReason(row.id, String(row.reason)) }) },
    String(row.role), fromState, { title: row.note_title as string | null, description: row.note_description as string | null });
}
const stateAfter = (event: TaskLog, previous: TaskLog['fromState']): TaskLog['fromState'] =>
  event.toState === null ? previous : event.stage ? event.stage.hold ? 'held' : event.stage.baseState : event.toState;
export function taskEvents(rows: readonly Record<string, unknown>[], state: TaskLog['fromState'] = null): TaskLog[] {
  return rows.map(row => { const event = taskEvent(row, state); state = stateAfter(event, state); return event; });
}
type History = { rows: Record<string, unknown>[]; entries: TaskLog[]; rowids: number[]; state: TaskLog['fromState'] };
/**
 * Single definition of which task_log rows belong to routing history: state transitions,
 * question/move/lifecycle events, Run boundaries, and explicit return causes.
 */
const ROUTING_LOG_KINDS: readonly TaskLog['kind'][] = [
  'moved', 'asked', 'answered', 'question_withdrawn', 'question_expired', 'archived', 'deleted', 'restored',
];
const ROUTING_ID_PREFIXES = ['LSTARTR', 'LENDR'] as const;
const NON_ROUTING_STORED_KINDS = TASK_LOG_KINDS.filter(
  kind => !isRequestLog(kind) && !ROUTING_LOG_KINDS.includes(kind),
);
const sqlLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`;
const NON_ROUTING_STORED_KIND_SQL = NON_ROUTING_STORED_KINDS.map(sqlLiteral).join(',');
const ROUTING_ID_GLOB_SQL = ROUTING_ID_PREFIXES.map(prefix => `l.id GLOB ${sqlLiteral(`${prefix}*`)}`).join(' OR ');
// Rejects malformed non-null/missing toState, unknown kinds, non-object stages, and broken request references
// so invalid rows still reach taskEvent/decode rather than passing silently.
const ROUTING_STORED_PREDICATE = `(l.request_id IS NULL AND (json_type(l.entry,'$.toState') IS NOT 'null' ` +
  `OR l.kind IS NULL OR l.kind NOT IN (${NON_ROUTING_STORED_KIND_SQL}) ` +
  `OR (json_type(l.entry,'$.stage') IS NOT NULL AND (json_type(l.entry,'$.stage')<>'object' OR json_type(l.entry,'$.stage.boundary') IS NOT NULL))))`;
const INVALID_REQUEST_PREDICATE = `(l.request_id IS NOT NULL AND (q.purpose IS NULL OR q.purpose='' OR q.author IS NULL OR q.author='' ` +
  `OR json_type(r.record,'$.role') IS NOT 'text' OR json_extract(r.record,'$.role')=''))`;
const ROUTING_ROW_PREDICATE = `${ROUTING_ID_GLOB_SQL} OR ${ROUTING_STORED_PREDICATE} OR ${INVALID_REQUEST_PREDICATE}`;

/**
 * Sparse Requests need the preceding state once per Task, then only changes between their first and last ordinal.
 * Read state columns without decoding unrelated events, as the old indexed predecessor lookup did.
 */
export function requestStates(db: DatabaseSync, rows: readonly Record<string, unknown>[]): Map<string, TaskLog['fromState']> {
  const ordinal = (row: Record<string, unknown>) => BigInt(String(row.ordinal));
  const requests = rows.filter(row => row.request_id !== null).sort((a, b) => ordinal(a) < ordinal(b) ? -1 : ordinal(a) > ordinal(b) ? 1 : 0);
  const result = new Map<string, TaskLog['fromState']>();
  if (!requests.length) return result;
  const changes = db.prepare(`WITH selected AS (
      SELECT task_id,min(ordinal) AS first,max(ordinal) AS last FROM task_log
      WHERE id IN (SELECT value FROM json_each(?)) GROUP BY task_id
    ) SELECT p.task_id,CAST(p.ordinal AS TEXT) AS ordinal,
      CASE WHEN json_extract(p.entry,'$.stage.version')=1 THEN
        CASE WHEN json_extract(p.entry,'$.stage.hold') THEN 'held' ELSE json_extract(p.entry,'$.stage.baseState') END
        ELSE json_extract(p.entry,'$.toState') END AS state
      FROM selected s CROSS JOIN task_log p ON p.task_id=s.task_id
      WHERE p.ordinal>=coalesce((SELECT prior.ordinal FROM task_log prior
        WHERE prior.task_id=s.task_id AND prior.ordinal<s.first AND json_extract(prior.entry,'$.toState') IS NOT NULL
        ORDER BY prior.ordinal DESC LIMIT 1),s.first)
        AND p.ordinal<s.last AND json_extract(p.entry,'$.toState') IS NOT NULL
      ORDER BY p.task_id,p.ordinal`).all(JSON.stringify(requests.map(row => row.id)));
  const byTask = new Map<string, typeof changes>();
  for (const change of changes) {
    const id = String(change.task_id), group = byTask.get(id) ?? [];
    group.push(change); byTask.set(id, group);
  }
  const positions = new Map<string, number>();
  for (const row of requests) {
    const id = String(row.task_id), states = byTask.get(id) ?? [];
    let position = positions.get(id) ?? 0;
    while (position < states.length && ordinal(states[position]!) < ordinal(row)) position++;
    positions.set(id, position);
    result.set(String(row.id), position === 0 ? null : states[position - 1]!.state as TaskLog['fromState']);
  }
  return result;
}

/**
 * Read only routing-relevant history and explicit return causes at `db`'s read point without decoding unrelated rows.
 * `causes` maps each owning Task UUID to its undisposed cause log IDs.
 */
export function routingTaskLogs(
  db: DatabaseSync,
  relevantTaskIds: readonly string[],
  causes: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, TaskLog[]> {
  const relevant = [...new Set(relevantTaskIds)];
  const relevantSet = new Set(relevant);
  const logs = new Map<string, TaskLog[]>();
  for (const id of relevant) logs.set(id, []);
  const relevantCauses: string[] = [];
  const causeOnlyIds: string[] = [];
  for (const [taskId, ids] of causes) {
    if (!ids.size) continue;
    if (relevantSet.has(taskId)) {
      for (const logId of ids) relevantCauses.push(logId);
    } else {
      logs.set(taskId, []);
      for (const logId of ids) causeOnlyIds.push(logId);
    }
  }
  if (!logs.size) return logs;
  if (relevant.length) {
    // Wrap the row filter in CASE WHEN so SQLite drives from UNIQUE(task_id, ordinal) instead of scanning request_id/id.
    const filter = relevantCauses.length
      ? `l.id IN (SELECT value FROM json_each(?)) OR ${ROUTING_ROW_PREDICATE}`
      : ROUTING_ROW_PREDICATE;
    const params = relevantCauses.length
      ? [JSON.stringify(relevant), JSON.stringify([...new Set(relevantCauses)])]
      : [JSON.stringify(relevant)];
    const states = new Map<string, TaskLog['fromState']>();
    for (const row of db.prepare(`SELECT l.task_id,${TASK_RECORD_COLUMNS} FROM task_log l ${TASK_RECORD_JOINS}
      WHERE l.task_id IN (SELECT value FROM json_each(?))
        AND CASE WHEN (${filter}) THEN 1 ELSE 0 END
      ORDER BY l.task_id,l.ordinal`).iterate(...params)) {
      const id = String(row.task_id), before = states.get(id) ?? null, event = taskEvent(row, before);
      logs.get(id)!.push(event);
      states.set(id, stateAfter(event, before));
    }
  }
  if (causeOnlyIds.length) {
    const raw: Record<string, unknown>[] = [];
    let hasRequest = false;
    for (const row of db.prepare(`SELECT l.task_id,CAST(l.ordinal AS TEXT) AS ordinal,${TASK_RECORD_COLUMNS}
      FROM task_log l ${TASK_RECORD_JOINS}
      WHERE l.id IN (SELECT value FROM json_each(?))
      ORDER BY l.task_id,l.ordinal`).iterate(JSON.stringify([...new Set(causeOnlyIds)]))) {
      if (row.request_id !== null) hasRequest = true;
      raw.push(row);
    }
    const states = hasRequest ? requestStates(db, raw) : undefined;
    for (const row of raw) {
      const id = String(row.task_id), list = logs.get(id);
      if (list) list.push(taskEvent(row, states?.get(String(row.id)) ?? null));
    }
  }
  projectDecisions(db, logs);
  for (const [id, entries] of logs) logs.set(id, entries.length ? Object.freeze(entries) as TaskLog[] : emptyLog);
  return logs;
}

const emptyLog = deepFreeze([] as TaskLog[]);
const keptHistory = (id: string) => new KeptTable<History>('task_log', id,
  () => ({ rows: [], entries: emptyLog, rowids: [], state: null }),
  (log, rows) => { for (const row of rows) log.rows.push(row); });
/**
 * The named Tasks' histories read from the table itself, at `db`'s read point, without the kept history: for a reader
 * that reads a few Tasks at a time and keeps what it read (the analysis).
 */
export function taskLogsOf(db: DatabaseSync, ids: readonly string[]): Map<string, TaskLog[]> {
  return projectDecisions(db, readTaskLogs(db, ids));
}
function readTaskLogs(db: DatabaseSync, ids: readonly string[]): Map<string, TaskLog[]> {
  const logs = new Map(ids.map(id => [id, [] as TaskLog[]])), states = new Map<string, TaskLog['fromState']>();
  for (const row of db.prepare(`SELECT l.task_id,${TASK_RECORD_COLUMNS} FROM task_log l ${TASK_RECORD_JOINS}
    WHERE l.task_id IN (SELECT value FROM json_each(?)) ORDER BY l.task_id,l.ordinal`).all(JSON.stringify(ids))) {
    const id = String(row.task_id), before = states.get(id) ?? null, event = taskEvent(row, before);
    logs.get(id)!.push(event); states.set(id, stateAfter(event, before));
  }
  return logs;
}
export function taskLogs(db: DatabaseSync, root: string | undefined, ids: readonly string[]): Map<string, TaskLog[]> {
  root ||= controlRoot(db);
  const logs = new Map(ids.map(id => [id, emptyLog])), direct: string[] = [];
  const owners = root === undefined ? [] : db.prepare(
    'SELECT id,external_id FROM tasks WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids));
  const byId = new Map(owners.map(row => [String(row.id), String(row.external_id)]));
  for (const id of logs.keys()) {
    const owner = byId.get(id);
    const table = owner === undefined ? undefined : keptTaskOf(root!, owner, 'task_log', () => keptHistory(id));
    const read = table?.at(db, through => db.prepare(`SELECT l.rowid AS history_row,${TASK_RECORD_COLUMNS}
      FROM task_log l ${TASK_RECORD_JOINS} WHERE l.task_id=? AND l.rowid>? ORDER BY l.rowid`).all(id, through));
    if (!read) { direct.push(id); continue; }
    const log = read.kept;
    try {
      if (log.rows.length) {
        const entries = taskEvents(log.rows, log.state);
        for (const event of entries) log.state = stateAfter(event, log.state);
        for (const row of log.rows) log.rowids.push(Number(row.history_row));
        log.entries = deepFreeze([...log.entries, ...entries]); log.rows = [];
      }
      let entries = log.entries;
      if (log.rowids.at(-1)! > read.through) {
        let low = 0, high = log.rowids.length;
        while (low < high) { const mid = (low + high) >>> 1; if (log.rowids[mid]! <= read.through) low = mid + 1; else high = mid; }
        entries = deepFreeze(entries.slice(0, low));
      }
      if (read.own.length) entries = deepFreeze([...entries, ...taskEvents(read.own, log.state)]);
      logs.set(id, entries);
    } catch (error) { table!.forget(); throw error; }
  }
  if (direct.length) for (const [id, entries] of readTaskLogs(db, direct)) logs.set(id, entries);
  return projectDecisions(db, logs);
}
