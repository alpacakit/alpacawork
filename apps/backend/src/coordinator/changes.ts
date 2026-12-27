import type { DatabaseSync } from 'node:sqlite';
import { coordinatorChangeSchema, type CoordinatorChange } from '@alpacawork/contract/coordinator';
import type { ChangeHistoryKind } from '@alpacawork/contract';
import { touch } from '@alpacawork/db';

export function recordHistoryChange(db: DatabaseSync, actor: unknown, kind: ChangeHistoryKind, seq: number): void {
  if (kind !== 'model-rule' && kind !== 'policy' && kind !== 'check' && kind !== 'automation-approval') return;
  if (!actor || typeof actor !== 'object' || !('kind' in actor) || actor.kind !== 'main' ||
      !('message' in actor) || typeof actor.message !== 'string') return;
  db.prepare('INSERT INTO coordinator_changes(request_id,history_seq) VALUES (?,?)').run(actor.message, seq);
  touch(db, { kind: 'request', id: actor.message });
}

export function recordSettingChange(db: DatabaseSync, message: string, opId: string,
  change: Extract<CoordinatorChange, { kind: 'setting' }>): void {
  const saved = db.prepare(`INSERT INTO coordinator_changes(request_id,op_id,area,project)
    VALUES (?,?,?,?) ON CONFLICT DO NOTHING`).run(message, opId, change.area, change.project);
  if (saved.changes) touch(db, { kind: 'request', id: message });
}

/** Read only the identity and action, never the setting, reason or history title. */
export function messageChanges(db: DatabaseSync, requestIdsJson: string): Map<string, CoordinatorChange[]> {
  const changes = new Map<string, CoordinatorChange[]>();
  const rows = db.prepare(`SELECT c.request_id,c.area,c.project,c.history_seq,h.kind,h.target_id,h.action,h.project AS history_project
    FROM coordinator_changes c LEFT JOIN change_history h ON h.seq=c.history_seq
    WHERE c.request_id IN (SELECT value FROM json_each(?)) ORDER BY c.request_id,c.id`).iterate(requestIdsJson);
  for (const row of rows) {
    const change = coordinatorChangeSchema.parse(row.history_seq === null
      ? { kind: 'setting', area: row.area, project: row.project }
      : { kind: 'history', seq: row.history_seq, target: { kind: row.kind, id: row.target_id },
          action: row.action, project: row.history_project });
    const message = String(row.request_id);
    const list = changes.get(message);
    if (list) list.push(change);
    else changes.set(message, [change]);
  }
  return changes;
}
