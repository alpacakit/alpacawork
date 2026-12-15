/** Key identity reads at the caller's SQLite read point; old identities are retained by WorkspaceRecords. */
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { ChangeKey } from '@alpacawork/db';
import type { DatabaseChangeKind, KeyOwner, OwnerLookup, TaskBundle, TaskId } from './projection-contract.js';
const text = (value: unknown) => value == null ? null : String(value);
const runNumber = (id: string) => /^R?\d+$/.test(id) ? Number(id.replace(/^R/, '')) : null;
const single = (read: (db: DatabaseSync, id: string) => KeyOwner | undefined) => (db: DatabaseSync, ids: readonly string[]) =>
  new Map(ids.flatMap(id => { const owner = read(db, id); return owner ? [[id, owner] as const] : []; }));
const ownTask = single((db, id) => db.prepare('SELECT 1 FROM tasks WHERE external_id=?').get(id) ? { task: id, coordinator: null } : undefined);
const byTaskColumn = (table: string, column = 'id') => single((db, id) => {
  const row = db.prepare(`SELECT task_id FROM ${table} WHERE ${column}=?`).get(id);
  return row ? { task: text(row.task_id), coordinator: null } : undefined;
});
const request = single((db, id) => {
  const row = db.prepare('SELECT task_id,conversation_id FROM requests WHERE id=?').get(id);
  return row ? { task: text(row.task_id), coordinator: row.task_id == null ? id : null } : undefined;
});
const run = single((db, id) => {
  const row = db.prepare('SELECT task_id,request_id FROM runs WHERE id=?').get(runNumber(id));
  return row ? { task: text(row.task_id), coordinator: row.task_id == null ? text(row.request_id) : null } : undefined;
});
const attempt = single((db, id) => {
  const row = db.prepare(`SELECT r.task_id,r.request_id FROM run_attempts a JOIN runs r ON r.id=a.run_no WHERE a.attempt_id=?`).get(id);
  return row ? { task: text(row.task_id), coordinator: row.task_id == null ? text(row.request_id) : null } : run(db, [id]).get(id);
});
const returnOwner = single((db, id) => {
  const row = db.prepare('SELECT to_task_id FROM returns WHERE id=?').get(id);
  return row ? { task: String(row.to_task_id), coordinator: null } : undefined;
});
const uuidOwner = (id: string, last = false) => last ? id.slice(id.lastIndexOf(':') + 1) : id.slice(0, id.indexOf(':'));
const taskUuid = (uuid: string, db: DatabaseSync) => {
  const row = db.prepare('SELECT external_id FROM tasks WHERE id=?').get(uuid);
  return row ? { task: String(row.external_id), coordinator: null } : undefined;
};
export const ownerLookup: OwnerLookup = {
  task: ownTask, task_value: ownTask, dependency: ownTask, stop_epoch: ownTask, project_field: ownTask, checklist: ownTask,
  deliverable: single((db, id) => {
    const row = db.prepare('SELECT task_id FROM deliverables WHERE id=?').get(id);
    return row ? taskUuid(String(row.task_id), db) : undefined;
  }),
  log: (db, ids) => new Map(ids.length ? db.prepare(`SELECT l.id,t.external_id FROM task_log l
    JOIN tasks t ON t.id=l.task_id WHERE l.id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(ids)).map(row => [String(row.id), { task: String(row.external_id), coordinator: null }]) : []),
  decision: byTaskColumn('result_decisions'), placement: byTaskColumn('placements'), wait_cycle: byTaskColumn('wait_cycles'), request, start_grant: request, run, attempt,
  input: single((db, id) => {
    const row = db.prepare(`SELECT r.task_id,r.request_id FROM run_inputs i JOIN run_attempts a USING(attempt_id)
      JOIN runs r ON r.id=a.run_no WHERE i.input_id=?`).get(id);
    return row ? { task: text(row.task_id), coordinator: row.task_id == null ? text(row.request_id) : null } : undefined;
  }),
  return: returnOwner, resolution: returnOwner,
  delivery: (db, ids) => new Map(ids.flatMap(id => {
    const owner = returnOwner(db, [id.slice(0, id.indexOf(':'))]).values().next().value;
    return owner ? [[id, owner] as const] : [];
  })),
  dialogue: single((db, id) => taskUuid(uuidOwner(id), db)),
  refusal: single((db, id) => taskUuid(uuidOwner(id, true), db)),
  conversation: (_db, ids) => new Map(ids.map(id => [id, { task: null, coordinator: id }])),
  field_def: () => new Map(),
  automation: () => new Map(), automation_run: () => new Map(), automation_signal: () => new Map(),
};

type BundlePart = keyof TaskBundle;
export type BundleRead = readonly [task: TaskId, parts: readonly BundlePart[]];
type ReadRoute = 'owner' | 'verdict' | 'sender' | 'conversation';
type ColumnChange = { key: ChangeKey['kind']; route: ReadRoute; parts: readonly BundlePart[] };
type ColumnRule = { columns: string; changes: readonly ColumnChange[]; fixedBy?: string; ownerLink?: true };
type KeySpec =
  | { readonly type: 'col'; readonly col: string }
  | { readonly type: 'text'; readonly col: string }
  | { readonly type: 'prefix'; readonly prefix: string; readonly col: string }
  | { readonly type: 'pair'; readonly first: string; readonly second: string };

const colKey = (col: string): KeySpec => ({ type: 'col', col });
const textKey = (col: string): KeySpec => ({ type: 'text', col });
const prefixKey = (prefix: string, col: string): KeySpec => ({ type: 'prefix', prefix, col });
const pairKey = (first: string, second: string): KeySpec => ({ type: 'pair', first, second });

const keySpecSql = (spec: KeySpec, prefix: 'NEW' | 'OLD'): string => {
  switch (spec.type) {
    case 'col': return `${prefix}.${spec.col}`;
    case 'text': return `CAST(${prefix}.${spec.col} AS TEXT)`;
    case 'prefix': return `'${spec.prefix}' || ${prefix}.${spec.col}`;
    case 'pair': return `json_array(${prefix}.${spec.first}, ${prefix}.${spec.second})`;
  }
};

const keySpecValue = (spec: KeySpec, row: Record<string, SQLOutputValue>): string => {
  switch (spec.type) {
    case 'col':
    case 'text': return String(row[spec.col]!);
    case 'prefix': return `${spec.prefix}${row[spec.col]!}`;
    case 'pair': return JSON.stringify([row[spec.first], row[spec.second]]);
  }
};

type TableChangeSpec = {
  /** Key identity stored in `record_changes.old_pk`/`new_pk` and shared with row-to-key audit helpers. */
  readonly pk: KeySpec;
  /** ChangeKey kind emitted directly from a committed row (omitted when resolution needs a join). */
  readonly keyKind?: ChangeKey['kind'];
  /** Optional alternate KeySpec when a committed row's ChangeKey ID uses a column other than `pk`. */
  readonly rowKeySpec?: KeySpec;
  /** Optional owner/link KeySpec stored in `old_link` / `new_link` so DELETE and owner moves keep both sides. */
  readonly link?: KeySpec;
  readonly rules: readonly ColumnRule[];
};
const reads = (key: ChangeKey['kind'], route: ReadRoute, ...parts: BundlePart[]): ColumnChange => ({ key, route, parts });
const own = (key: ChangeKey['kind'], ...parts: BundlePart[]) => reads(key, 'owner', ...parts);
const fixed = (columns: string, fixedBy: string, changes: readonly ColumnChange[] = []): ColumnRule => ({ columns, changes, fixedBy });
const link = (columns: string, fixedBy: string, changes: readonly ColumnChange[] = []): ColumnRule =>
  ({ columns, changes, fixedBy, ownerLink: true });
const mutable = (columns: string, ...changes: ColumnChange[]): ColumnRule => ({ columns, changes });

const taskRow = own('task', 'task');
const logs = own('log', 'task', 'answerTexts', 'requestedByUser', 'dialogues');
const requestRow = own('request', 'requests', 'task', 'dialogues', 'requestedByUser', 'unclosedSent');
const runRow = own('run', 'runs', 'requests', 'inputs', 'unclosedSent');
const returnRow = own('return', 'returns', 'unclosedSent');
const checklist = own('checklist', 'checklist');
const sharedMessage = (key: 'request' | 'run' | 'conversation') => reads(key, 'conversation', 'dialogues', 'requestedByUser');

/**
 * Single authoritative ledger of SQLite tables, columns, trigger identities, and bundle read dependencies.
 * `recordColumnRules`, SQLite `record_changes` triggers, row-to-key formulas, and row decoding all derive from here.
 */
const recordTableLedger: Readonly<Record<string, TableChangeSpec>> = {
  tasks: {
    pk: colKey('external_id'),
    keyKind: 'task',
    rules: [
      fixed('id number external_id created_at', 'taskWriter inserts the identity once; tasks_shape_update fixes kind', [taskRow]),
      fixed('kind project_task_id', 'tasks_shape_update', [taskRow]),
      mutable('parent_id title lifecycle base_state hold state user_requested settings analysis_subject revision updated_at', taskRow),
    ],
  },
  task_values: {
    pk: pairKey('task_id', 'field_id'),
    keyKind: 'task_value',
    link: colKey('task_id'),
    rules: [mutable('task_id field_id value', own('task_value', 'task'))],
  },
  task_dependencies: {
    pk: pairKey('task_id', 'after_task_id'),
    keyKind: 'dependency',
    link: colKey('task_id'),
    rules: [mutable('task_id after_task_id', own('dependency', 'after'))],
  },
  task_log: {
    pk: colKey('id'),
    keyKind: 'log',
    link: colKey('task_id'),
    rules: [
      link('task_id', 'task_log_update', [logs]),
      fixed('ROWID id ordinal entry request_id note_title note_description', 'task_log_update and task_log_delete', [logs]),
      // Unique-indexed and populated by task_log_event_sequence_assign, so UPDATE must watch it without marking it fixed.
      mutable('event_sequence'),
    ],
  },
  log_texts: {
    pk: colKey('log_id'),
    keyKind: 'log',
    rules: [fixed('log_id text', 'log_texts_update and log_texts_delete; inserted with its answer log', [logs])],
  },
  result_decisions: {
    pk: colKey('id'),
    keyKind: 'decision',
    link: colKey('task_id'),
    rules: [
      link('task_id', 'result_decisions_update', [own('decision', 'task')]),
      fixed('ROWID actor_context actor_kind actor_placement_id actor_run_id actor_task_id aspects at cause code id note origin question_id source_id subject_log_id subject_request_id subject_run_id',
        'result_decisions_update and result_decisions_delete', [own('decision', 'task')]),
    ],
  },
  placements: {
    pk: colKey('id'),
    keyKind: 'placement',
    link: colKey('task_id'),
    rules: [
      link('task_id', 'placements assigns it in INSERT'),
      fixed('id started_at', 'placements assigns them in INSERT', [own('placement', 'placements')]),
      mutable('agent_id ai_prefix ended_at profile_key responsible revision', own('placement', 'placements')),
    ],
  },
  wait_cycles: {
    pk: colKey('id'),
    keyKind: 'wait_cycle',
    link: colKey('task_id'),
    rules: [
      link('task_id', 'wait_cycles_update'),
      fixed('id opened_at', 'wait_cycles_update', [own('wait_cycle', 'waitCycles')]),
      mutable('closed_at', own('wait_cycle', 'waitCycles')),
    ],
  },
  requests: {
    pk: colKey('id'),
    keyKind: 'request',
    link: pairKey('task_id', 'conversation_id'),
    rules: [
      link('task_id conversation_id', 'requests_immutable', [requestRow, sharedMessage('request')]),
      fixed('ROWID id about_run_id answers_question author body head_run_id mode placement_id placement_revision purpose reason reply_to submitted_at task_hash wait_cycle_id',
        'requests_immutable (ROWID is from INSERT)', [requestRow, sharedMessage('request')]),
      mutable('delivery_state', requestRow, reads('request', 'sender', 'unclosedSent'), sharedMessage('request')),
      mutable('coordinator_files_expired_at coordinator_tasks_set coordinator_input coordinator_turn_no ai_stack ai_explicit ai_prefix', sharedMessage('request')),
    ],
  },
  runs: {
    pk: prefixKey('R', 'id'),
    keyKind: 'run',
    link: pairKey('task_id', 'conversation_id'),
    rules: [
      link('task_id', 'runs_witness_update and RunStore.checkUpdate', [runRow]),
      fixed('id placement_id request_id caller_run conversation_id attempt', 'runs_witness_update', [runRow, reads('run', 'sender', 'unclosedSent'), sharedMessage('run')]),
      mutable('record result result_state state into_id', runRow, sharedMessage('run')),
    ],
  },
  run_usage_observations: {
    pk: prefixKey('R', 'run_no'),
    keyKind: 'run',
    link: prefixKey('R', 'run_no'),
    rules: [mutable('run_no evidence', own('run', 'runs'))],
  },
  run_attempts: {
    pk: colKey('attempt_id'),
    keyKind: 'attempt',
    link: prefixKey('R', 'run_no'),
    rules: [
      link('run_no', 'reserveAttempt assigns it in INSERT'),
      fixed('attempt_id', 'reserveAttempt assigns it in INSERT', [own('attempt', 'inputs')]),
      mutable('diagnostic', own('attempt', 'inputs')),
    ],
  },
  run_inputs: {
    pk: colKey('input_id'),
    keyKind: 'input',
    link: colKey('attempt_id'),
    rules: [
      link('attempt_id', 'the input writers assign it in INSERT'),
      fixed('input_id instruction_run_no content_digest initial', 'the input writers assign them in INSERT', [own('input', 'inputs')]),
      mutable('state receipt_json', own('input', 'inputs')),
    ],
  },
  returns: {
    pk: colKey('id'),
    keyKind: 'return',
    link: pairKey('to_task_id', 'request_id'),
    rules: [
      link('to_task_id', 'ReturnLifecycle assigns it in INSERT', [returnRow]),
      fixed('id request_id boundary_run_id outcome cause_log_id created_at', 'returns_ownership and ReturnLifecycle insert', [returnRow]),
      mutable('hold_reason', returnRow),
    ],
  },
  return_deliveries: {
    pk: pairKey('return_id', 'wake_request_id'),
    keyKind: 'delivery',
    link: colKey('return_id'),
    rules: [mutable('return_id wake_request_id reserved_at received_at consumed_at released_at release_reason', own('delivery', 'returns', 'unclosedSent'))],
  },
  return_resolutions: {
    pk: colKey('return_id'),
    keyKind: 'resolution',
    link: colKey('return_id'),
    rules: [fixed('return_id reason at', 'ReturnLifecycle inserts the resolution once', [own('resolution', 'returns', 'unclosedSent')])],
  },
  task_dialogues: {
    pk: pairKey('task_uuid', 'request_id'),
    keyKind: 'dialogue',
    link: colKey('task_uuid'),
    rules: [mutable('task_uuid request_id', own('dialogue', 'dialogues'))],
  },
  coordinator_refusals: {
    pk: pairKey('request_id', 'task_uuid'),
    keyKind: 'refusal',
    link: colKey('task_uuid'),
    rules: [mutable('request_id task_uuid refused_at problem_json code_only', own('refusal', 'dialogues'))],
  },
  coordinator_conversations: {
    pk: colKey('id'),
    keyKind: 'conversation',
    rules: [mutable('id started_at cleared_at memo_text memo_updated_at memo_through_turn_no', sharedMessage('conversation'))],
  },
  checklist_events: {
    pk: pairKey('task_id', 'seq'),
    keyKind: 'checklist',
    link: colKey('task_id'),
    rules: [
      link('task_id', 'checklist_events_update', [checklist]),
      fixed('seq at because detail item kind run_id', 'checklist_events_update and checklist_events_delete', [checklist]),
    ],
  },
  verdict_versions: {
    pk: pairKey('event_seq', 'version_id'),
    link: textKey('event_seq'),
    rules: [fixed('event_seq role version_id', 'verdict_versions_update and verdict_versions_delete', [checklist])],
  },
  deliverable_versions: {
    pk: textKey('id'),
    keyKind: 'deliverable',
    rowKeySpec: textKey('deliverable_id'),
    link: textKey('deliverable_id'),
    rules: [fixed('deliverable_id id number', 'deliverable_versions_update and deliverable_versions_delete', [checklist])],
  },
  deliverables: {
    pk: textKey('id'),
    keyKind: 'deliverable',
    link: colKey('task_id'),
    rules: [
      link('task_id', 'deliverables_identity', [own('deliverable', 'deliverableCount')]),
      fixed('id for_item', 'deliverables_identity', [own('deliverable', 'deliverableCount')]),
      mutable('dropped_at', own('deliverable', 'deliverableCount')),
      mutable('name', reads('deliverable', 'verdict', 'checklist')),
    ],
  },
  project_fields: {
    pk: pairKey('project_task_id', 'position'),
    keyKind: 'project_field',
    link: colKey('project_task_id'),
    rules: [mutable('project_task_id position field_id', own('project_field'))],
  },
};

/** SQL dependencies of a bundle, its inputs and reverse relations. Fixed columns still have an insertion key. */
export const recordColumnRules: Readonly<Record<string, readonly ColumnRule[]>> = Object.fromEntries(
  Object.entries(recordTableLedger).map(([table, spec]) => [table, spec.rules]),
);

/** Ledger-selected columns for `coordinator_conversations`, shared by trigger generation and projection reads. */
export const conversationColumns: string = [
  ...new Set(recordColumnRules.coordinator_conversations!.flatMap(rule => rule.columns.split(' '))),
].join(', ');

/** Tables whose committed-row ChangeKey is defined directly by `recordTableLedger` (shared with audit helpers). */
export const recordKeyTables: readonly string[] = Object.entries(recordTableLedger)
  .filter(([, spec]) => spec.keyKind !== undefined)
  .map(([table]) => table);

/** Compute the ChangeKey for a committed row of any ledger table whose key does not require a join. */
export function recordTableKeyOfRow(table: string, row: Record<string, SQLOutputValue>): ChangeKey | undefined {
  const spec = recordTableLedger[table];
  if (!spec?.keyKind) return undefined;
  return { kind: spec.keyKind, id: keySpecValue(spec.rowKeySpec ?? spec.pk, row) };
}

export interface RecordChangeTriggerSpec {
  readonly name: string;
  readonly table: string;
  readonly sql: string;
}

const buildRecordChangeTrigger = (
  table: string,
  suffix: 'i' | 'u' | 'd',
  event: string,
  opSql: string,
  oldPk: string,
  newPk: string,
  oldLink: string,
  newLink: string,
): RecordChangeTriggerSpec => ({
  name: `record_changes_${table}_${suffix}`,
  table,
  sql: `CREATE TRIGGER record_changes_${table}_${suffix} ${event} BEGIN INSERT INTO record_changes(tbl, op, old_pk, new_pk, old_link, new_link) VALUES ('${table}', ${opSql}, ${oldPk}, ${newPk}, ${oldLink}, ${newLink}); END`,
});

/** Generate the exact SQLite trigger definitions for `record_changes` from the single `recordTableLedger`. */
export function recordChangeTriggerSpecs(): readonly RecordChangeTriggerSpec[] {
  const specs: RecordChangeTriggerSpec[] = [];
  for (const [table, spec] of Object.entries(recordTableLedger)) {
    const newPk = keySpecSql(spec.pk, 'NEW');
    const oldPk = keySpecSql(spec.pk, 'OLD');
    const newLink = spec.link ? keySpecSql(spec.link, 'NEW') : 'NULL';
    const oldLink = spec.link ? keySpecSql(spec.link, 'OLD') : 'NULL';
    const updateCols = [...new Set(['rowid', ...spec.rules.flatMap(rule => rule.columns.split(' ')).map(col => col === 'ROWID' ? 'rowid' : col)])];
    const whenChanged = updateCols.map(col => `OLD.${col} IS NOT NEW.${col}`).join(' OR ');
    const fixedCols = [...new Set(spec.rules
      .filter(rule => rule.fixedBy !== undefined && !rule.ownerLink)
      .flatMap(rule => rule.columns.split(' '))
      .map(col => col === 'ROWID' ? 'rowid' : col))];
    const updateOp = fixedCols.length
      ? `CASE WHEN ${fixedCols.map(col => `OLD.${col} IS NOT NEW.${col}`).join(' OR ')} THEN 'X' ELSE 'U' END`
      : `'U'`;
    specs.push(
      buildRecordChangeTrigger(table, 'i', `AFTER INSERT ON ${table}`, `'I'`, 'NULL', newPk, 'NULL', newLink),
      buildRecordChangeTrigger(table, 'u', `AFTER UPDATE ON ${table} WHEN ${whenChanged}`, updateOp, oldPk, newPk, oldLink, newLink),
      buildRecordChangeTrigger(table, 'd', `AFTER DELETE ON ${table}`, `'D'`, oldPk, 'NULL', oldLink, 'NULL'),
    );
  }
  specs.push(
    {
      name: 'record_changes_record_changes_u',
      table: 'record_changes',
      sql: "CREATE TRIGGER record_changes_record_changes_u AFTER UPDATE ON record_changes BEGIN INSERT INTO record_changes(tbl, op) VALUES ('record_changes', 'X'); END",
    },
    {
      name: 'record_changes_record_changes_i',
      table: 'record_changes',
      sql: "CREATE TRIGGER record_changes_record_changes_i AFTER INSERT ON record_changes WHEN NEW.seq < (SELECT max(seq) FROM record_changes) BEGIN INSERT INTO record_changes(tbl, op) VALUES ('record_changes', 'X'); END",
    },
  );
  return specs;
}

export const RECORD_CHANGES_TABLE_SQL =
  'CREATE TABLE `record_changes` (\n\t`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`tbl` text NOT NULL,\n\t`op` text NOT NULL,\n\t`old_pk` text,\n\t`new_pk` text,\n\t`old_link` text,\n\t`new_link` text\n) STRICT';

const normalizeSql = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

/** Format the complete DDL for the `record_changes` table and all ledger-derived triggers. */
export function recordChangeTriggersSql(): string {
  const statements = [
    `${RECORD_CHANGES_TABLE_SQL};`,
    ...recordChangeTriggerSpecs().map(spec => `${spec.sql};`),
  ];
  return statements.join('\n--> statement-breakpoint\n') + '\n';
}

/** True when the `record_changes` table and every `record_changes_*` trigger match the ledger definition. */
export function recordWatchIntact(db: DatabaseSync): boolean {
  const tableRow = db.prepare(
    "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'record_changes'",
  ).get() as { sql?: string } | undefined;
  if (!tableRow?.sql || normalizeSql(tableRow.sql) !== normalizeSql(RECORD_CHANGES_TABLE_SQL)) return false;
  const expected = recordChangeTriggerSpecs();
  const actualRows = db.prepare(
    "SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'record_changes_%'",
  ).all() as Array<{ name?: string; sql?: string }>;
  if (actualRows.length !== expected.length) return false;
  const actualByName = new Map(actualRows.map(row => [String(row.name), normalizeSql(String(row.sql ?? ''))]));
  for (const spec of expected) {
    if (actualByName.get(spec.name) !== normalizeSql(spec.sql)) return false;
  }
  return true;
}

/** Restore the `record_changes` table (if altered or missing) and all `record_changes_*` triggers from the ledger. */
export function repairRecordWatch(db: DatabaseSync): void {
  const existingTriggers = db.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'record_changes_%'",
  ).all() as Array<{ name?: string }>;
  for (const row of existingTriggers) {
    const name = String(row.name ?? '');
    db.exec(`DROP TRIGGER IF EXISTS "${name.replace(/"/g, '""')}"`);
  }
  const tableRow = db.prepare(
    "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'record_changes'",
  ).get() as { sql?: string } | undefined;
  if (!tableRow?.sql || normalizeSql(tableRow.sql) !== normalizeSql(RECORD_CHANGES_TABLE_SQL)) {
    db.exec('DROP TABLE IF EXISTS record_changes');
    db.exec(`${RECORD_CHANGES_TABLE_SQL};`);
  }
  for (const spec of recordChangeTriggerSpecs()) {
    db.exec(`${spec.sql};`);
  }
}

export interface RecordChangeRow {
  readonly seq: number;
  readonly tbl: string;
  readonly op: string;
  readonly old_pk: string | null;
  readonly new_pk: string | null;
  readonly old_link: string | null;
  readonly new_link: string | null;
}

export interface DecodedRecordChange {
  readonly keys: readonly ChangeKey[];
  readonly extraOwners: readonly TaskId[];
  readonly closedRequests: readonly string[];
  readonly conversations: readonly string[];
}

const parseJsonPair = (value: string | null): readonly [string | null, string | null] | null => {
  if (!value || !value.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    return [parsed[0] == null ? null : String(parsed[0]), parsed[1] == null ? null : String(parsed[1])];
  } catch { return null; }
};

/** Decode one `record_changes` row into ChangeKeys plus extra owner/request/conversation links retained across DELETE/move. */
export function decodeRecordChangeRow(db: DatabaseSync, row: RecordChangeRow,
  knownOwner?: (kind: 'run' | 'attempt' | 'return', id: string) => TaskId | null | undefined): DecodedRecordChange {
  const keys: ChangeKey[] = [];
  const seenKeys = new Set<string>();
  const addKey = (key: ChangeKey) => {
    const token = `${key.kind}:${key.id}`;
    if (!seenKeys.has(token)) { seenKeys.add(token); keys.push(key); }
  };
  const extraOwners = new Set<TaskId>();
  const closedRequests = new Set<string>();
  const conversations = new Set<string>();
  const uuidToExternal = (uuid: string | null) => {
    if (!uuid) return undefined;
    const found = db.prepare('SELECT external_id FROM tasks WHERE id=?').get(uuid);
    return found ? String(found.external_id) : undefined;
  };
  const addUuidOwner = (uuid: string | null) => { const ext = uuidToExternal(uuid); if (ext) extraOwners.add(ext); };
  const addExtOwner = (ext: string | null) => { if (ext) extraOwners.add(ext); };
  const links = [row.old_link, row.new_link].filter((value): value is string => value !== null);
  const pks: string[] = [];
  if (row.old_pk !== null) pks.push(row.old_pk);
  if (row.new_pk !== null && row.new_pk !== row.old_pk) pks.push(row.new_pk);

  const spec = recordTableLedger[row.tbl];
  const decodePk = (pk: string) => {
    if (!spec?.keyKind || spec.rowKeySpec) return;
    addKey({ kind: spec.keyKind, id: pk });
    if (row.tbl === 'tasks') addExtOwner(pk);
    if (row.tbl === 'coordinator_conversations') conversations.add(pk);
  };
  for (const pk of pks) decodePk(pk);

  switch (row.tbl) {
    case 'task_values':
      for (const linkVal of links) {
        const ext = uuidToExternal(linkVal);
        if (ext) { extraOwners.add(ext); addKey({ kind: 'task_value', id: ext }); }
      }
      break;
    case 'task_dependencies':
      for (const linkVal of links) { addExtOwner(linkVal); addKey({ kind: 'dependency', id: linkVal }); }
      break;
    case 'task_log':
    case 'task_dialogues':
    case 'coordinator_refusals':
    case 'deliverables':
      for (const linkVal of links) addUuidOwner(linkVal);
      break;
    case 'result_decisions':
    case 'placements':
    case 'wait_cycles':
      for (const linkVal of links) addExtOwner(linkVal);
      break;
    case 'requests':
    case 'runs':
      for (const linkVal of links) {
        const pair = parseJsonPair(linkVal);
        if (!pair) continue;
        addExtOwner(pair[0]);
        if (pair[0] === null && pair[1] !== null) conversations.add(pair[1]);
      }
      break;
    case 'run_usage_observations':
    case 'run_attempts':
      for (const linkVal of links) {
        const owner = ownerLookup.run(db, [linkVal]).get(linkVal)?.task ?? knownOwner?.('run', linkVal);
        if (owner) extraOwners.add(owner);
      }
      break;
    case 'run_inputs':
      for (const linkVal of links) {
        const owner = ownerLookup.attempt(db, [linkVal]).get(linkVal)?.task ?? knownOwner?.('attempt', linkVal);
        if (owner) extraOwners.add(owner);
      }
      break;
    case 'returns':
      for (const linkVal of links) {
        const pair = parseJsonPair(linkVal);
        if (!pair) continue;
        addExtOwner(pair[0]);
        if (pair[1] !== null) closedRequests.add(pair[1]);
      }
      break;
    case 'return_deliveries':
    case 'return_resolutions':
      for (const linkVal of links) {
        const owner = ownerLookup.return(db, [linkVal]).get(linkVal)?.task ?? knownOwner?.('return', linkVal);
        if (owner) extraOwners.add(owner);
      }
      break;
    case 'checklist_events':
      for (const linkVal of links) {
        const ext = uuidToExternal(linkVal);
        if (ext) { extraOwners.add(ext); addKey({ kind: 'checklist', id: ext }); }
      }
      break;
    case 'verdict_versions':
      for (const linkVal of links) {
        const eventRow = db.prepare('SELECT t.external_id FROM checklist_events e JOIN tasks t ON t.id=e.task_id WHERE e.seq=?').get(Number(linkVal));
        if (eventRow) {
          const ext = String(eventRow.external_id);
          addKey({ kind: 'checklist', id: ext });
          extraOwners.add(ext);
        }
      }
      break;
    case 'deliverable_versions':
      for (const linkVal of links) addKey({ kind: 'deliverable', id: linkVal });
      break;
    case 'project_fields':
      for (const linkVal of links) {
        const ext = uuidToExternal(linkVal);
        if (ext) { extraOwners.add(ext); addKey({ kind: 'project_field', id: ext }); }
      }
      break;
  }
  return { keys, extraOwners: [...extraOwners], closedRequests: [...closedRequests], conversations: [...conversations] };
}
const externalReads = [own('activity', 'runs'), own('files', 'fileVersion')];
const partsByRoute = new Map<ChangeKey['kind'], Map<ReadRoute, Set<BundlePart>>>();
for (const { key, route, parts } of [...Object.values(recordColumnRules).flatMap(rules => rules.flatMap(rule => rule.changes)), ...externalReads]) {
  const routes = partsByRoute.get(key) ?? new Map<ReadRoute, Set<BundlePart>>();
  const affected = routes.get(route) ?? new Set<BundlePart>();
  for (const part of parts) affected.add(part);
  routes.set(route, affected);
  partsByRoute.set(key, routes);
}
const partsFor = (key: ChangeKey['kind'], route: ReadRoute): readonly BundlePart[] => [...partsByRoute.get(key)?.get(route) ?? []];

/** Resolve joined Requests once per conversation at this read point, including those joined into an earlier trial. */
export function joinedMessagesAt(db: DatabaseSync) {
  type Joined = { trial: number; message: string };
  const conversations = new Map<string, Map<string, Joined[]>>();
  return (carrier: string | { request: string }): string[] => {
    const trial = typeof carrier === 'string';
    const host = db.prepare(`SELECT id,request_id,conversation_id FROM runs WHERE task_id IS NULL AND
      ${trial ? 'id=?' : 'request_id=? ORDER BY attempt DESC LIMIT 1'}`).get(trial ? runNumber(carrier) : carrier.request);
    if (!host) return [];
    const conversation = String(host.conversation_id);
    let byHost = conversations.get(conversation);
    if (!byHost) {
      byHost = new Map();
      const joined = db.prepare(`SELECT preceding.request_id AS host, preceding.id AS trial, child.request_id AS message
        FROM runs child JOIN runs preceding ON preceding.id=CAST(substr(child.into_id,2) AS INTEGER)
        WHERE child.conversation_id=? AND child.state='joined' AND child.into_id='R'||preceding.id`).all(conversation);
      for (const row of joined) {
        const key = String(row.host);
        const messages = byHost.get(key) ?? [];
        messages.push({ trial: Number(row.trial), message: String(row.message) });
        byHost.set(key, messages);
      }
      conversations.set(conversation, byHost);
    }
    const children = byHost.get(String(host.request_id)) ?? [];
    return [...new Set(children.filter(join => join.trial <= Number(host.id)).map(join => join.message))];
  };
}

/** A changed row can supply facts to its owner's bundle and to other bundles that refer to it. */
export function* bundleReadsForKey(db: DatabaseSync, key: ChangeKey, owners: readonly TaskId[], related: {
    previousSender?: TaskId | null;
    messages?: readonly string[];
    joinedToRequest?: (id: string) => Iterable<string>;
    messageTasks?: (id: string) => Iterable<TaskId>;
  } = {}): Iterable<BundleRead> {
  const ownerParts = partsFor(key.kind, 'owner');
  for (const id of owners) yield [id, ownerParts];
  const verdictParts = partsFor(key.kind, 'verdict');
  if (verdictParts.length) {
    const readers = db.prepare(`SELECT DISTINCT t.external_id FROM deliverable_versions v
      JOIN verdict_versions vv ON vv.version_id=v.id JOIN checklist_events e ON e.seq=vv.event_seq
      JOIN tasks t ON t.id=e.task_id WHERE v.deliverable_id=?`).all(key.id);
    for (const row of readers) yield [String(row.external_id), verdictParts];
  }
  if (owners.length && (key.kind === 'request' || key.kind === 'run')) {
    // Sent requests keep the receiver's mutable delivery and current attempt, even in their sender's bundle.
    const row = db.prepare(`SELECT caller.task_id FROM runs r JOIN runs caller ON caller.id=CAST(substr(r.caller_run,2) AS INTEGER)
      WHERE ${key.kind === 'request' ? 'r.request_id=? AND r.attempt=0' : 'r.id=?'}`)
      .get(key.kind === 'request' ? key.id : runNumber(key.id));
    const senderParts = partsFor(key.kind, 'sender');
    if (row?.task_id != null) yield [String(row.task_id), senderParts];
    if (related.previousSender && related.previousSender !== row?.task_id) yield [related.previousSender, senderParts];
  }

  const messages = new Set(related.messages);
  if (key.kind === 'conversation') {
    for (const row of db.prepare('SELECT id FROM requests WHERE conversation_id=?').all(key.id)) messages.add(String(row.id));
  } else if (key.kind === 'request' && messages.has(key.id)) {
    // Reply attachments are kept by the host Request, even when the task links only to a message taken into it.
    for (const message of related.joinedToRequest?.(key.id) ?? []) messages.add(message);
  }
  const conversationParts = partsFor(key.kind, 'conversation');
  for (const message of messages) {
    const linked = db.prepare('SELECT t.external_id FROM task_dialogues d JOIN tasks t ON t.id=d.task_uuid WHERE d.request_id=?').all(message);
    for (const row of linked) yield [String(row.external_id), conversationParts];
    for (const task of related.messageTasks?.(message) ?? []) yield [task, conversationParts];
  }
}
/**
 * A committed write's keys in the form these records read them. A writer names a row of a compound key as the JSON
 * array of its parts (packages/db touch sites: a Task value by its Task's UUID and field, a dependency by its Task and
 * the Task after, a project's field by the project's UUID and position, a checklist event by its Task's UUID and sequence, a delivery by its return and wake Request, a
 * dialogue by its Task's UUID and Request, a refusal by its Request and Task's UUID); the records name Task rows by
 * their public ID and pairs as `a:b`. A key already in that form, or of a single part, passes as it is.
 */
export function recordKeys(db: DatabaseSync, keys: readonly ChangeKey[]): ChangeKey[] {
  const external = (uuid: string) => { const row = db.prepare('SELECT external_id FROM tasks WHERE id=?').get(uuid); return row ? String(row.external_id) : uuid; };
  return keys.map(key => {
    if (!key.id.startsWith('[')) return key;
    let parts: unknown;
    try { parts = JSON.parse(key.id); } catch { return key; }
    if (!Array.isArray(parts) || parts.length !== 2) return key;
    const [first, second] = parts.map(String) as [string, string];
    switch (key.kind) {
      case 'task_value': case 'project_field': case 'checklist': return { kind: key.kind, id: external(first) };
      case 'dependency': return { kind: key.kind, id: first };
      case 'delivery': case 'dialogue': case 'refusal': return { kind: key.kind, id: `${first}:${second}` };
      default: return key;
    }
  });
}
/** The identities intentionally outside a Task's startup slice. */
export function coordinatorIdentityKeys(db: DatabaseSync): ChangeKey[] {
  const sources: readonly [DatabaseChangeKind, string][] = [
    ['request', 'SELECT id FROM requests WHERE task_id IS NULL'],
    ['run', "SELECT 'R'||id AS id FROM runs WHERE task_id IS NULL"],
    ['attempt', 'SELECT a.attempt_id AS id FROM run_attempts a JOIN runs r ON r.id=a.run_no WHERE r.task_id IS NULL'],
    ['input', 'SELECT i.input_id AS id FROM run_inputs i JOIN run_attempts a USING(attempt_id) JOIN runs r ON r.id=a.run_no WHERE r.task_id IS NULL'],
    ['conversation', 'SELECT id FROM coordinator_conversations'],
  ];
  return sources.flatMap(([kind, sql]) => db.prepare(sql).all().map(row => ({ kind, id: String(row.id) })));
}
export function inputInstruction(db: DatabaseSync, id: string): KeyOwner | undefined {
  const row = db.prepare(`SELECT r.task_id,r.request_id FROM run_inputs i JOIN runs r ON r.id=i.instruction_run_no WHERE i.input_id=?`).get(id);
  return row ? { task: text(row.task_id), coordinator: row.task_id == null ? text(row.request_id) : null } : undefined;
}
export function readPoint<T>(db: DatabaseSync, read: () => T): T {
  if (db.isTransaction) return read();
  db.exec('BEGIN');
  try { const value = read(); db.exec('COMMIT'); return value; }
  catch (error) {
    try { db.exec('ROLLBACK'); } catch (rollback) { throw new AggregateError([error, rollback], 'Record read and rollback failed'); }
    throw error;
  }
}
