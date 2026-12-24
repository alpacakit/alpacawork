/**
 * 0.1.15 kept seven workspace-wide values in files that 0.2.0 keeps in `scoped_settings`: the five notification
 * choices in `.alpacawork/personal-settings.json` and two limits in `config.yaml`. The migration carries the ones that
 * differ from the product default into the workspace-wide row and writes a `config.yaml` without the two limits,
 * which 0.2.0 no longer reads there. The old workspace's files stay as they are.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { parseDocument } from 'yaml';
import { scopedSetting, scopedSettings, type ScopedSettingKey, type ScopedSettingValue } from '@alpacawork/contract';
import { platform, Problem, PROBLEM_CODE } from '@alpacawork/core';

const CONFIG_FILE = 'config.yaml';
const PERSONAL_SETTINGS = join('.alpacawork', 'personal-settings.json');
/** Where 0.1.15 kept each value: a key of the saved personal settings, or a key under config.yaml's `limits`. */
const LEGACY_PLACE: Partial<Record<ScopedSettingKey, { file: 'personal'; key: string } | { file: 'config'; key: string }>> = {
  'push.review': { file: 'personal', key: 'push.review' },
  'push.question': { file: 'personal', key: 'push.question' },
  'push.followup': { file: 'personal', key: 'push.followup' },
  'push.done': { file: 'personal', key: 'push.done' },
  'push.stopped': { file: 'personal', key: 'push.stopped' },
  'limits.run_minutes': { file: 'config', key: 'run_minutes' },
  'limits.automatic_per_placement': { file: 'config', key: 'automatic_per_placement' },
};
const CONFIG_KEYS = Object.values(LEGACY_PLACE).flatMap(place => place.file === 'config' ? [place.key] : []);

const readText = (path: string) => existsSync(path) ? readFileSync(path, 'utf8') : null;
function configDocument(workspace: string) {
  const text = readText(join(workspace, CONFIG_FILE));
  return text === null ? null : parseDocument(text);
}

/** The workspace-wide row's columns as the old files decide them: a value equal to the product default stays NULL. */
export function legacyScopedValues(sourceWorkspace: string): Map<ScopedSettingKey, ScopedSettingValue> {
  const personalText = readText(join(sourceWorkspace, PERSONAL_SETTINGS));
  const personal: unknown = personalText === null ? {} : (JSON.parse(personalText) as { value?: unknown }).value ?? {};
  const limits: unknown = configDocument(sourceWorkspace)?.toJS()?.limits ?? {};
  const values = new Map<ScopedSettingKey, ScopedSettingValue>();
  for (const definition of scopedSettings) {
    const place = LEGACY_PLACE[definition.key];
    if (!place) continue;
    const raw = ((place.file === 'personal' ? personal : limits) as Record<string, unknown> | null)?.[place.key];
    if (raw === undefined) continue;
    const parsed = scopedSetting(definition.key).value.safeParse(raw);
    if (!parsed.success)
      throw new Problem(PROBLEM_CODE.conflict,
        `Cannot migrate ${definition.key}: ${place.file === 'personal' ? PERSONAL_SETTINGS : CONFIG_FILE} holds ${JSON.stringify(raw)}`);
    if (parsed.data !== definition.defaultValue) values.set(definition.key, parsed.data);
  }
  return values;
}

export function writeLegacyScopedSettings(target: DatabaseSync, sourceWorkspace: string, at: string): void {
  const values = legacyScopedValues(sourceWorkspace);
  if (!values.size) return;
  const columns = [...values.keys()].map(key => scopedSetting(key).column);
  target.prepare(`INSERT INTO scoped_settings(scope,project_task_id,${columns.join(',')},updated_at)
    VALUES ('global',NULL,${columns.map(() => '?').join(',')},?)`)
    .run(...[...values.values()].map(value => typeof value === 'boolean' ? +value : value), at);
}

/** config.yaml for the new workspace: the old one without the two limits, its comments and other fields kept. */
function migratedConfig(sourceWorkspace: string) {
  const document = configDocument(sourceWorkspace);
  if (!document) return null;
  for (const key of CONFIG_KEYS) if (document.hasIn(['limits', key])) document.deleteIn(['limits', key]);
  return document;
}

export function writeMigratedConfig(sourceWorkspace: string, targetWorkspace: string): void {
  const document = migratedConfig(sourceWorkspace);
  if (document) platform.files.writePrivate(join(targetWorkspace, CONFIG_FILE), document.toString());
}

/** The new row holds exactly what the old files decide, and the new config.yaml is the old one without the two limits. */
export function verifyMigratedScopedSettings(db: DatabaseSync, sourceWorkspace: string, targetWorkspace: string): string[] {
  const failures: string[] = [];
  const expected = legacyScopedValues(sourceWorkspace);
  const row = db.prepare("SELECT * FROM scoped_settings WHERE scope='global'").get();
  for (const definition of scopedSettings) {
    if (!LEGACY_PLACE[definition.key]) continue;
    const want = expected.get(definition.key) ?? null;
    const stored = row?.[definition.column] ?? null;
    const got = stored === null ? null : typeof definition.defaultValue === 'boolean' ? stored === 1 : Number(stored);
    if (got !== want)
      failures.push(`scoped_settings ${definition.key}: migrated ${JSON.stringify(got)}, the 0.1.x files decide ${JSON.stringify(want)}`);
  }
  const wanted = migratedConfig(sourceWorkspace), migrated = configDocument(targetWorkspace);
  if (wanted && !migrated) failures.push(`${CONFIG_FILE} is missing from the migrated workspace`);
  else if (!isDeepStrictEqual(migrated?.toJS() ?? null, wanted?.toJS() ?? null))
    failures.push(`${CONFIG_FILE} is not the 0.1.x file without ${CONFIG_KEYS.map(key => `limits.${key}`).join(' and ')}`);
  return failures;
}
