import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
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
  change: SettingChange): void {
  const saved = db.prepare(`INSERT INTO coordinator_changes(request_id,area,project,summary)
    VALUES (?,?,?,?) ON CONFLICT DO NOTHING`).run(message, change.area, change.project,
      change.summary ? JSON.stringify(change.summary) : null);
  if (saved.changes) touch(db, { kind: 'request', id: message });
}

type SettingChange = Extract<CoordinatorChange, { kind: 'setting' }>;

/** Fold immutable receipts in commit order, keeping the first position even for a bare link. */
function mergeSetting(previous: SettingChange, next: SettingChange): void {
  const first = previous.summary, delta = next.summary;
  if (!delta) return;
  if (!first) previous.summary = delta;
  else if (first.kind === 'exclusions' && delta.kind === 'exclusions') {
    first.added += delta.added;
    first.removed += delta.removed;
  } else if (first.kind === 'general' && delta.kind === 'general') {
    for (const field of delta.fields) {
      const index = first.fields.findIndex(item => item.key === field.key);
      const earlier = first.fields[index];
      if (!earlier) first.fields.push(field);
      else if (earlier.before !== field.after) earlier.after = field.after;
      else first.fields.splice(index, 1);
    }
    // A full reversal still reached this tab, but has no net value change to display.
    if (!first.fields.length) delete previous.summary;
  }
}

// Project just the explicit candidates of this saved order. A stop marker is not a candidate.
const choices = (side: 'before' | 'after') => `(
  SELECT json_group_array(json_object('agent', item.value ->> 'agent',
    'model', item.value ->> '$.values.model', 'effort', item.value ->> '$.values.effort') ORDER BY item.key)
  FROM model_rule_versions v CROSS JOIN json_each(v.content, '$.prefix') item
  WHERE v.id=h.${side}_model_version_id AND v.kind='order' AND item.type='object'
)`;

type Row = Record<string, SQLOutputValue>;

function historySummaries(db: DatabaseSync, rows: Row[]) {
  const checks = rows.flatMap(row => typeof row.check_seq === 'number'
    ? [{ check: String(row.target_id), throughSeq: row.check_seq }] : []);
  const fieldsAt = checks.length ? checkFieldsReader(db, checks, 'summary') : null;
  return (row: Row) => {
    if (row.kind === 'model-rule' && row.before_choices !== row.after_choices) {
      return { summary: { kind: 'model',
        before: JSON.parse(String(row.before_choices)), after: JSON.parse(String(row.after_choices)) } };
    }
    if (fieldsAt && typeof row.check_seq === 'number') {
      // On removal the last visible wording includes global edits up to the removal itself.
      const id = String(row.target_id);
      const fields = fieldsAt(id, row.check_seq) ?? fieldsAt(id, row.check_seq - 1);
      if (fields) return { summary: { kind: 'check', ...fields } };
    }
    return {};
  };
}

/** Only check and model names identify rows. Never return reasons or other history titles. */
export function messageChanges(db: DatabaseSync, requestIdsJson: string): Map<string, CoordinatorChange[]> {
  const changes = new Map<string, CoordinatorChange[]>();
  const settings = new Map<string, SettingChange>();
  // The latest history action already distinguishes unfollowing from removal. Only a restore
  // needs its snapshot to tell whether a definition or a link remains.
  const rows = db.prepare(`SELECT c.request_id,c.area,c.project,c.summary,c.history_seq,h.kind,h.target_id,h.action,h.project AS history_project,
      CASE WHEN h.kind='model-rule' THEN ${choices('before')} END AS before_choices,
      CASE WHEN h.kind='model-rule' THEN ${choices('after')} END AS after_choices,
      CASE WHEN h.kind='check' AND h.target_id NOT LIKE '/%' THEN h.after_check_seq END AS check_seq,
      CASE WHEN h.kind='model-rule' OR (h.kind='check' AND h.target_id NOT LIKE '/%') THEN h.title END AS title,
      CASE WHEN h.kind='check' AND h.target_id NOT LIKE '/%' THEN (
        SELECT CASE latest.action
          WHEN 'removed' THEN 1
          WHEN 'restored' THEN json_type(snapshot.definition,'$.definition') IS NULL AND json_type(snapshot.definition,'$.link') IS NULL
          ELSE 0 END
        FROM change_history latest
        LEFT JOIN check_catalog_events snapshot ON latest.action='restored' AND snapshot.seq=latest.after_check_seq
        WHERE latest.kind='check' AND latest.target_id=h.target_id ORDER BY latest.seq DESC LIMIT 1
      ) ELSE 0 END AS removed,
      h.project IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tasks p WHERE p.external_id=h.project
        AND (p.lifecycle='active' OR h.kind<>'check' AND p.lifecycle<>'deleted')) AS gone
    FROM coordinator_changes c LEFT JOIN change_history h ON h.seq=c.history_seq
    WHERE c.request_id IN (SELECT value FROM json_each(?)) ORDER BY c.request_id,c.id`).all(requestIdsJson);
  const summaryOf = historySummaries(db, rows);
  for (const row of rows) {
    const change = coordinatorChangeSchema.parse(row.history_seq === null
      ? { kind: 'setting', area: row.area, project: row.project,
          ...(row.summary === null ? {} : { summary: JSON.parse(String(row.summary)) }) }
      : { kind: 'history', seq: row.history_seq, target: { kind: row.kind, id: row.target_id },
          action: row.action, project: row.history_project, ...summaryOf(row),
          ...(row.title === null ? {} : { title: row.title }),
          ...(row.gone || row.removed ? { gone: true } : {}) });
    const message = String(row.request_id);
    if (change.kind === 'setting') {
      const key = JSON.stringify([message, change.area, change.project]);
      const previous = settings.get(key);
      if (previous) {
        mergeSetting(previous, change);
        continue;
      }
      settings.set(key, change);
    }
    const list = changes.get(message);
    if (list) list.push(change);
    else changes.set(message, [change]);
  }
  return changes;
}
