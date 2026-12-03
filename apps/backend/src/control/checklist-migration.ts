import type { DatabaseSync } from 'node:sqlite';
import { now } from '@alpacawork/raw';
import { appendChecklistEvent } from './checklist-events.js';

export const CHECKLIST_MIGRATION = 'task-checklists-v1';

// The localized labels plus unambiguous completion words used in the retired field.
const STATUS_END = '(?=\\s*(?:$|[(（:：,，、。.;；—]))';
const statusWords = (...words: string[]) => new RegExp('^(?:' + words.join('|') + ')' + STATUS_END, 'iu');
const LEGACY_OK = statusWords(
  'met|satisfied|passed|complete(?:d)?|done|verified|ok|✅',
  'atendid[ao]|cumprid[ao]|satisfeit[ao]|cumplid[ao]|satisfech[ao]',
  '充足(?:を維持|済み?|した|・確認済み?)?|満たした|満たす|(?:合成試験で)?確認済み?|済み?|(?:対応|達成|完了)済み?|達成|合格|完了|守った',
  '\\d+(?:項目|単位|件)(?:とも|すべて)充足|(?:試験|(?:再)?点検|審査)(?:に)?合格',
  // A round count is evidence when its annotation identifies the review rounds.
  '合格\\s+\\d+/\\d+(?=\\s*[(（]\\s*\\d+回目)',
  '已[满滿]足|已完成|已[确確][认認]|通过|通過',
);
const LEGACY_UNCHECKED = statusWords(
  'not\\s+(?:met|satisfied|checked|verified|complete)|unchecked|failed|partially\\s+met',
  'não\\s+(?:atendid[ao]|verificad[ao]|cumprid[ao])|no\\s+cumplid[ao]|sin\\s+comprobar',
  '未(?:充足|確認|达成|達成|達|完了|検証)?|一部(?:未充足|充足|未確認)?',
  '未[满滿]足|未确认|未完成|部分满足|部分滿足',
);
export function legacyCondition(original: string) {
  // An annotation can contain another dash. Only an explicit status can make a nonstandard separator count.
  for (const { index } of [...original.matchAll(/—/gu)].reverse()) {
    const text = original.slice(0, index).trim(), suffix = original.slice(index + 1).trim();
    if (!text) continue;
    if (LEGACY_UNCHECKED.test(suffix)) return { text, status: 'unchecked' as const };
    if (LEGACY_OK.test(suffix)) return { text, status: 'ok' as const };
  }
  const separator = original.lastIndexOf(' — ');
  const suffix = separator < 0 ? '' : original.slice(separator + 3).trim();
  return { text: original.trim(), status: suffix ? 'unrecognized' as const : 'unchecked' as const };
}

export function migrateChecklistConditions(db: DatabaseSync) {
  const at = now();
  // Conditions could be placed inside custom fields. Changing those fields is a separate migration decision.
  const customMember = db.prepare(`SELECT f.id FROM field_defs f, json_each(f.definition, '$.members') m
    WHERE m.value='conditions' LIMIT 1`).get();
  if (customMember) throw new Error(`Remove the conditions member from field ${customMember.id} before migrating`);

  const rows = db.prepare("SELECT task_id,value FROM task_values WHERE field_id='conditions' ORDER BY task_id").all();
  const retire = db.prepare(`INSERT INTO task_value_versions(task_id,field_id,replaced_at,value)
    VALUES (?,'conditions',?,?)`);
  for (const row of rows) {
    const task = String(row.task_id), value: unknown = JSON.parse(String(row.value));
    if (!Array.isArray(value) || value.some(original => typeof original !== 'string'))
      throw new Error(`Invalid legacy conditions for task ${task}`);
    for (const [index, original] of (value as string[]).entries()) {
      const { text: wording, status } = legacyCondition(original);
      const shared = { item: index + 1, at, run: null, because: null };
      appendChecklistEvent(db, task, { ...shared, kind: 'added', detail: {
        text: wording, pass: wording, path: null, how: 'self', source: { kind: 'migration', original },
      } });
      if (status === 'ok') appendChecklistEvent(db, task, { ...shared, kind: 'ok',
        detail: { how: 'self', via: 'migration', version: 1, generation: 0, receivedVersion: 1, receivedGeneration: 0 } });
    }
    // A read as of an earlier date still sees the archived value. Current values use only the checklist.
    retire.run(task, at, String(row.value));
  }
  db.exec(`DELETE FROM task_values WHERE field_id='conditions';
    DELETE FROM project_fields WHERE field_id='conditions';
    DELETE FROM field_defs WHERE id='conditions';`);
}
