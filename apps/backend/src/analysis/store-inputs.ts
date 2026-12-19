import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { type ChangeKey, type ChangeRead } from '@alpacawork/db';
import { decodeRecordChangeRow, type RecordChangeRow } from '../receiver/workspace-records-sql.js';
import type { Slices } from './slices.js';

export type Targets = { tasks: Set<string>; runs: Set<string>; messages: Set<string> };
export const targets = (): Targets => ({ tasks: new Set(), runs: new Set(), messages: new Set() });

const selected = ' IN (SELECT value FROM json_each(?))';
export const jsonIds = (ids: Iterable<string>) => JSON.stringify([...ids]);
export const runNumbers = (ids: Iterable<string>) => JSON.stringify([...ids].map(id => Number(id.slice(1))));

/**
 * Log, decision, checklist and version rows are append-only. The task revision covers mutable task
 * metadata. Placement membership and delivery drops can change without appending a row.
 */
export const taskStampSql = `SELECT t.external_id AS id, json_array(
  t.revision,t.parent_id,t.project_task_id,t.title,t.lifecycle,t.base_state,t.hold,t.user_requested,
  (SELECT max(ordinal) FROM task_log WHERE task_id=t.id),
  (SELECT count(*) FROM result_decisions WHERE task_id=t.external_id),
  (SELECT max(seq) FROM checklist_events WHERE task_id=t.id),
  (SELECT count(*) FROM checklist_events e CROSS JOIN verdict_versions v ON v.event_seq=e.seq WHERE e.task_id=t.id),
  (SELECT json_group_array(id ORDER BY id) FROM placements WHERE task_id=t.external_id AND responsible=0),
  (SELECT json_group_array(json_array(d.id,d.dropped_at,
    (SELECT max(number) FROM deliverable_versions WHERE deliverable_id=d.id)) ORDER BY d.id)
   FROM deliverables d WHERE d.task_id=t.id AND d.for_item IS NULL)
) AS stamp FROM tasks t`;

export const runStamp = (record: string) => createHash('sha256').update(record).digest('base64');

export async function taskStamps(db: DatabaseSync, slices: Slices, ids?: Set<string>) {
  const result = new Map<string, string>();
  if (ids && !ids.size) return result;
  const rows = ids ? db.prepare(taskStampSql + ' WHERE t.external_id' + selected).iterate(jsonIds(ids))
    : db.prepare(taskStampSql).iterate();
  for (const row of rows) {
    result.set(String(row.id), String(row.stamp));
    if (slices.due) await slices.pause();
  }
  return result;
}

export async function reconcileRuns(db: DatabaseSync, slices: Slices, stamps: ReadonlyMap<string, string>, dirty: Set<string>) {
  const missing = new Set(stamps.keys());
  for (const row of db.prepare('SELECT id, record FROM runs WHERE task_id IS NOT NULL').iterate()) {
    const id = 'R' + row.id;
    missing.delete(id);
    if (stamps.get(id) !== runStamp(String(row.record))) dirty.add(id);
    if (slices.due) await slices.pause();
  }
  for (const id of missing) dirty.add(id);
}

type Keys = Map<ChangeKey['kind'], Set<string>>;
const add = (byKind: Keys, { kind, id }: ChangeKey) => {
  let ids = byKind.get(kind);
  if (!ids) byKind.set(kind, ids = new Set());
  ids.add(id);
};

/** Use the committed rows when retained. The live journal also sees file observations. */
export async function changeTargets(db: DatabaseSync, from: number, through: number, live: ChangeRead | undefined,
  sameProcess: boolean, slices: Slices): Promise<Targets | null> {
  const byKind: Keys = new Map();
  const result = targets();
  if (live?.kind === 'overflow' || from > through) return null;
  if (live?.kind === 'changes') for (const batch of live.batches) for (const key of batch.keys) add(byKind, key);
  if (through > from) {
    const rows = db.prepare('SELECT seq,tbl,op,old_pk,new_pk,old_link,new_link FROM record_changes WHERE seq > ? ORDER BY seq');
    let expected = from + 1;
    for (const row of rows.iterate(from) as Iterable<unknown> as Iterable<RecordChangeRow>) {
      if (row.op === 'X') return null;
      if (row.seq !== expected) break;
      expected++;
      const decoded = decodeRecordChangeRow(db, row);
      for (const key of decoded.keys) add(byKind, key);
      for (const task of decoded.extraOwners) result.tasks.add(task);
      if (slices.due) await slices.pause();
    }
    // A gap outside this process cannot be replayed. In-process pruning only removes published commits.
    if (expected !== through + 1 && (!sameProcess || live?.kind !== 'changes' || !live.batches.length)) return null;
  }
  for (const id of byKind.get('task') ?? []) result.tasks.add(id);
  for (const id of byKind.get('run') ?? []) result.runs.add(id);
  for (const id of byKind.get('activity') ?? []) result.runs.add(id);
  for (const id of byKind.get('request') ?? []) result.messages.add(id);
  for (const id of byKind.get('dialogue') ?? []) result.messages.add((JSON.parse(id) as [string, string])[1]);

  const owners = (kind: ChangeKey['kind'], sql: string, ids = byKind.get(kind)) => {
    if (!ids?.size) return;
    for (const row of db.prepare(sql + selected).iterate(jsonIds(ids))) result.tasks.add(String(row.task));
  };
  owners('log', 'SELECT t.external_id AS task FROM task_log l JOIN tasks t ON t.id=l.task_id WHERE l.id');
  owners('decision', 'SELECT task_id AS task FROM result_decisions WHERE id');
  owners('placement', 'SELECT task_id AS task FROM placements WHERE id');
  owners('deliverable', 'SELECT t.external_id AS task FROM deliverables d JOIN tasks t ON t.id=d.task_id WHERE d.id',
    new Set([...(byKind.get('deliverable') ?? [])].map(String)));
  const checklist = byKind.get('checklist');
  if (checklist) {
    const uuids = new Set<string>();
    for (const id of checklist) {
      if (id.startsWith('[')) uuids.add((JSON.parse(id) as [string, number])[0]);
      else result.tasks.add(id);
    }
    owners('checklist', 'SELECT external_id AS task FROM tasks WHERE id', uuids);
  }
  const conversations = byKind.get('conversation');
  if (conversations?.size) {
    for (const row of db.prepare('SELECT id FROM requests WHERE coordinator_turn_no IS NOT NULL AND conversation_id' + selected)
      .iterate(jsonIds(conversations))) result.messages.add(String(row.id));
  }
  return result;
}
