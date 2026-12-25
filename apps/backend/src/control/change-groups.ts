/** Groups of the change history: what each one shows, and up to when its changes were seen. A group holds no change. */
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { changeGroupInputSchema, type ChangeGroupInput, type ChangeGroupRecord, type ChangeHistoryKind } from '@alpacawork/contract';
import { parseInput, Problem, PROBLEM_CODE } from '@alpacawork/core';

export type StoredGroup = { id: number; name: string | null; records: ChangeGroupRecord[]; paths: string[]; widget: boolean; seenAt: number };
const mapGroup = (row: Record<string, SQLOutputValue>): StoredGroup => ({
  id: Number(row.id), name: row.name as string | null,
  records: JSON.parse(String(row.records)) as ChangeGroupRecord[], paths: JSON.parse(String(row.paths)) as string[],
  widget: row.widget === 1, seenAt: Number(row.seen_at),
});

export const readGroups = (db: DatabaseSync): StoredGroup[] => db.prepare('SELECT * FROM change_groups ORDER BY id').all().map(mapGroup);
export const readGroupDefinitions = (db: DatabaseSync) => readGroups(db).map(({ records, paths }) => ({ records, paths }));
export function readGroup(db: DatabaseSync, id: number): StoredGroup {
  const row = db.prepare('SELECT * FROM change_groups WHERE id=?').get(id);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'The group does not exist', { group: String(id) }, { reason: { kind: 'change_group_does_not_exist' } });
  return mapGroup(row);
}

/** The kinds of the history that are a group's records in themselves; the others are told by where the files are. */
export const RECORD_KINDS: Readonly<Record<ChangeGroupRecord, readonly ChangeHistoryKind[]>> = {
  policy: ['policy', 'automation-approval'], check: ['check'], automation: ['automation'], 'model-rule': ['model-rule'], skill: ['skill'], instructions: [],
};

const invalid = (message: string) => new Problem(PROBLEM_CODE.invalidInput, message, undefined, { reason: { kind: 'validation_error' } });

export function createGroup(db: DatabaseSync, input: ChangeGroupInput, now: number): number {
  const { name, records = [], paths = [], widget = false } = parseInput(changeGroupInputSchema, input);
  if (name === undefined) throw invalid('Name the group');
  return Number(db.prepare('INSERT INTO change_groups(name,records,paths,widget,seen_at) VALUES (?,?,?,?,?)')
    .run(name, JSON.stringify(records), JSON.stringify(paths), +widget, now).lastInsertRowid);
}

export function updateGroup(db: DatabaseSync, id: number, input: ChangeGroupInput): void {
  const group = readGroup(db, id), change = parseInput(changeGroupInputSchema, input);
  if (group.name === null && change.name !== undefined) throw invalid('The built-in group keeps its name');
  const next = { ...group, ...change };
  db.prepare('UPDATE change_groups SET name=?,records=?,paths=?,widget=? WHERE id=?')
    .run(next.name, JSON.stringify(next.records), JSON.stringify(next.paths), +next.widget, id);
}

export function deleteGroup(db: DatabaseSync, id: number): void {
  if (readGroup(db, id).name === null) throw invalid('The built-in group cannot be deleted');
  db.prepare('DELETE FROM change_groups WHERE id=?').run(id);
}

/** What was seen stays seen. */
export function markGroupSeen(db: DatabaseSync, id: number, at: number): void {
  readGroup(db, id);
  db.prepare('UPDATE change_groups SET seen_at=max(seen_at,?) WHERE id=?').run(at, id);
}
