import type { DatabaseSync } from 'node:sqlite';
import { coordinatorChangeSchema, type CoordinatorChange } from '@alpacawork/contract/coordinator';
import type { ChangeHistoryKind } from '@alpacawork/contract';
import { touch } from '@alpacawork/db';
import { checkFieldsReader } from '../control/check-catalog-state.js';

export function recordHistoryChange(db: DatabaseSync, actor: unknown, kind: ChangeHistoryKind, seq: number): void {
  if (kind !== 'model-rule' && kind !== 'policy' && kind !== 'check' && kind !== 'automation-approval') return;
  if (!actor || typeof actor !== 'object' || !('kind' in actor) || actor.kind !== 'main' ||
      !('message' in actor) || typeof actor.message !== 'string') return;
  db.prepare('INSERT INTO coordinator_changes(request_id,history_seq) VALUES (?,?)').run(actor.message, seq);
  touch(db, { kind: 'request', id: actor.message });
}

export function recordSettingChange(db: DatabaseSync, message: string,
  change: Extract<CoordinatorChange, { kind: 'setting' }>): void {
  const saved = db.prepare(`INSERT INTO coordinator_changes(request_id,area,project)
    VALUES (?,?,?) ON CONFLICT DO NOTHING`).run(message, change.area, change.project);
  if (saved.changes) touch(db, { kind: 'request', id: message });
}

/** Only check and model names identify rows. Never return settings, reasons or other history titles. */
export function messageChanges(db: DatabaseSync, requestIdsJson: string): Map<string, CoordinatorChange[]> {
  const changes = new Map<string, CoordinatorChange[]>();
  const rows = db.prepare(`SELECT c.request_id,c.area,c.project,c.history_seq,h.kind,h.target_id,h.action,h.project AS history_project,
      CASE WHEN h.kind IN ('check','model-rule') THEN h.title END AS title,
      h.project IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tasks p WHERE p.external_id=h.project
        AND (p.lifecycle='active' OR h.kind<>'check' AND p.lifecycle<>'deleted')) AS gone
    FROM coordinator_changes c LEFT JOIN change_history h ON h.seq=c.history_seq
    WHERE c.request_id IN (SELECT value FROM json_each(?)) ORDER BY c.request_id,c.id`).all(requestIdsJson);
  // Resolve each registration once, including checks following a global definition and restored snapshots.
  const checks = new Set(rows.flatMap(row => row.kind === 'check' && !row.gone && !String(row.target_id).startsWith('/')
    ? [String(row.target_id)] : []));
  const missing = new Set<string>();
  if (checks.size) {
    const throughSeq = Number.MAX_SAFE_INTEGER;
    const fieldsAt = checkFieldsReader(db, Array.from(checks, check => ({ check, throughSeq })));
    for (const check of checks) if (!fieldsAt(check, throughSeq)) missing.add(check);
  }
  for (const row of rows) {
    const change = coordinatorChangeSchema.parse(row.history_seq === null
      ? { kind: 'setting', area: row.area, project: row.project }
      : { kind: 'history', seq: row.history_seq, target: { kind: row.kind, id: row.target_id },
          action: row.action, project: row.history_project,
          ...(row.title === null ? {} : { title: row.title }),
          ...(row.gone || row.kind === 'check' && missing.has(String(row.target_id)) ? { gone: true } : {}) });
    const message = String(row.request_id);
    const list = changes.get(message);
    if (list) list.push(change);
    else changes.set(message, [change]);
  }
  return changes;
}
