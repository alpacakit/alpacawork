import { runIdOf } from '@alpacawork/contract/run';
/** The shared immutable history at one SQLite read point. Uncommitted rows never enter the kept history. */
import type { DatabaseSync } from 'node:sqlite';
import { deepFreeze, storedJsonDecoder } from '@alpacawork/core';
import { KeptTable, keptTaskOf, controlRoot } from '@alpacawork/db';
import { startsEstimateRound, type RequestPurpose } from '@alpacawork/contract';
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
function decodeStoredTaskLog(id: unknown, text: string): TaskLog {
  const rowId = String(id);
  const event = decode(rowId, text);
  if (event.id !== rowId) throw new Error(`Stored task log ${rowId} has mismatched id ${event.id}`);
  return event;
}
type RequestEventFacts = {
  id: string; purpose: RequestPurpose; submittedAt: string; author: TaskLog['actor'];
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
  if (row.request_id === null) return decodeStoredTaskLog(row.id, String(row.entry));
  if (!row.role || !row.purpose || !row.author) throw new Error(`Request reference ${row.id} has no admitted Run`);
  return requestEvent({ id: String(row.id), purpose: row.purpose as RequestPurpose, submittedAt: String(row.submitted_at),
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
const ROUTING_LOG_KINDS = new Set<TaskLog['kind']>([
  'moved', 'asked', 'answered', 'question_withdrawn', 'question_expired', 'archived', 'deleted', 'restored',
]);
const NON_ROUTING_STORED_KINDS = new Set<string>(
  TASK_LOG_KINDS.filter(kind => !isRequestLog(kind) && !ROUTING_LOG_KINDS.has(kind)),
);
const isRoutingBoundaryId = (id: string) => id.startsWith('LSTARTR') || id.startsWith('LENDR');
const forRouting = (event: TaskLog) => event.toState !== null || ROUTING_LOG_KINDS.has(event.kind) ||
  event.stage?.boundary !== undefined || isRoutingBoundaryId(event.id);
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/**
 * Whether a parsed stored entry can affect task state (`stateAfter`) or must fail schema validation.
 * Runs on JS's JSON.parse result so duplicate keys and `toState`/`stage` match full history identically.
 */
const mayAffectState = (raw: unknown): boolean =>
  !isPlainObject(raw) || raw.toState !== null || raw.stage !== undefined;
/**
 * Whether a parsed stored entry can belong to routing history or fail validation on routing fields.
 * Non-routing ordinary entries with valid routing-relevant fields are discarded immediately without
 * holding the full history in memory.
 */
const mayAffectRouting = (raw: unknown, rowId: string): boolean =>
  !isPlainObject(raw) || mayAffectState(raw) || raw.id !== rowId || typeof raw.kind !== 'string' || !NON_ROUTING_STORED_KINDS.has(raw.kind);

/**
 * Whether a row belongs to what routing reads and therefore must be decoded/validated by `taskEvent`.
 * Routing validates only the rows it reads (state/routing/stage rows, Run boundaries, and explicit return causes);
 * corrupt unrelated ordinary or non-cause request rows remain detected by full-history reads (`taskLogs`).
 */
function shouldDecodeRoutingRow(row: Record<string, unknown>, rowId: string, isCause: boolean): boolean {
  if (isCause || isRoutingBoundaryId(rowId)) return true;
  if (row.request_id !== null) return false;
  return mayAffectRouting(JSON.parse(String(row.entry)), rowId);
}

/**
 * Sparse Requests need the preceding state before each Request's ordinal.
 * Scan backward per task along `UNIQUE(task_id, ordinal)` from each unresolved Request until the first
 * state-setting row (`toState !== null`), sharing that validated result across earlier Requests in the
 * scanned gap so no row is scanned more than once even with multiple Requests on the same task.
 */
function requestStates(db: DatabaseSync, rows: readonly Record<string, unknown>[]): Map<string, TaskLog['fromState']> {
  const ordinal = (row: Record<string, unknown>) => BigInt(String(row.ordinal));
  const requestsByTask = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    if (row.request_id === null) continue;
    const taskId = String(row.task_id), list = requestsByTask.get(taskId) ?? [];
    list.push(row);
    requestsByTask.set(taskId, list);
  }
  const result = new Map<string, TaskLog['fromState']>();
  if (!requestsByTask.size) return result;
  const statement = db.prepare(`SELECT p.id,CAST(p.ordinal AS TEXT) AS ordinal,p.entry
    FROM task_log p
    WHERE p.task_id=? AND p.ordinal<? AND p.entry IS NOT NULL
    ORDER BY p.ordinal DESC`);
  for (const [taskId, taskRequests] of requestsByTask) {
    taskRequests.sort((a, b) => ordinal(a) > ordinal(b) ? -1 : ordinal(a) < ordinal(b) ? 1 : 0);
    let index = 0;
    while (index < taskRequests.length) {
      let state: TaskLog['fromState'] = null;
      let boundary: bigint | null = null;
      for (const row of statement.iterate(taskId, ordinal(taskRequests[index]!))) {
        const text = String(row.entry);
        if (!mayAffectState(JSON.parse(text))) continue;
        const event = decodeStoredTaskLog(row.id, text);
        if (event.toState !== null) {
          state = stateAfter(event, null);
          boundary = ordinal(row);
          break;
        }
      }
      while (index < taskRequests.length && (boundary === null || ordinal(taskRequests[index]!) > boundary)) {
        result.set(String(taskRequests[index]!.id), state);
        index++;
      }
    }
  }
  return result;
}

/** Read specific task_log entries by ID in `(task_id, ordinal)` order, with predecessor states for requests. */
export function taskEventsById(db: DatabaseSync, ids: readonly string[]): Array<{ taskId: string; event: TaskLog }> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const rows = db.prepare(`SELECT l.task_id,CAST(l.ordinal AS TEXT) AS ordinal,${TASK_RECORD_COLUMNS}
    FROM task_log l ${TASK_RECORD_JOINS}
    WHERE l.id IN (SELECT value FROM json_each(?))
    ORDER BY l.task_id,l.ordinal`).all(JSON.stringify(unique));
  const states = requestStates(db, rows);
  return rows.map(row => ({ taskId: String(row.task_id), event: taskEvent(row, states.get(String(row.id)) ?? null) }));
}

/**
 * Read only routing-relevant history and explicit return causes at `db`'s read point without retaining unrelated rows.
 * `causes` maps each owning Task UUID to its undisposed cause log IDs.
 */
export function routingTaskLogs(
  db: DatabaseSync,
  relevantTaskIds: readonly string[],
  causes: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, TaskLog[]> {
  const relevant = [...new Set(relevantTaskIds)];
  const relevantSet = new Set(relevant);
  const causeOnlyIds: string[] = [];
  const logs = readTaskLogs(db, relevant, {
    decode: (row, taskId, rowId) => shouldDecodeRoutingRow(row, rowId, causes.get(taskId)?.has(rowId) ?? false),
    keep: (event, taskId, rowId) => (causes.get(taskId)?.has(rowId) ?? false) || forRouting(event),
  });
  for (const [taskId, ids] of causes) {
    if (!ids.size || relevantSet.has(taskId)) continue;
    logs.set(taskId, []);
    for (const logId of ids) causeOnlyIds.push(logId);
  }
  if (!logs.size) return logs;
  for (const { taskId, event } of taskEventsById(db, causeOnlyIds)) {
    logs.get(taskId)?.push(event);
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
type TaskLogSelection = {
  decode: (row: Record<string, unknown>, taskId: string, rowId: string) => boolean;
  keep: (event: TaskLog, taskId: string, rowId: string) => boolean;
};
function readTaskLogs(db: DatabaseSync, ids: readonly string[], select?: TaskLogSelection): Map<string, TaskLog[]> {
  const logs = new Map(ids.map(id => [id, [] as TaskLog[]]));
  if (!ids.length) return logs;
  const states = new Map<string, TaskLog['fromState']>();
  for (const row of db.prepare(`SELECT l.task_id,${TASK_RECORD_COLUMNS} FROM task_log l ${TASK_RECORD_JOINS}
    WHERE l.task_id IN (SELECT value FROM json_each(?)) ORDER BY l.task_id,l.ordinal`).iterate(JSON.stringify(ids))) {
    const taskId = String(row.task_id), rowId = String(row.id);
    if (select && !select.decode(row, taskId, rowId)) continue;
    const before = states.get(taskId) ?? null, event = taskEvent(row, before);
    states.set(taskId, stateAfter(event, before));
    if (!select || select.keep(event, taskId, rowId)) logs.get(taskId)!.push(event);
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
