/**
 * The settings a project can decide for itself: the one place that reads, resolves and writes `scoped_settings`.
 * A value comes from the nearest scope that decides it: the project, the projects above it, the workspace-wide row,
 * then the product default. The workspace-wide row keeps only values that differ from the product default.
 */
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  nearestDecision, SCOPED_SETTING_KEYS, scopedSettingDefaults, scopedSettings,
  type AutomaticLimits, type ResolvedScopedSetting, type ResolvedScopedSettings, type ScopedSettingChanges,
  type ScopedSettingKey, type ScopedSettingsResult, type ScopedSettingValue, type ScopedSettingValues, type ScopedSource,
} from '@alpacawork/contract';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import { speaksForUser, type TaskActor } from '@alpacawork/raw';
import { authorize, type Action, type Caller } from './authorize.js';
import { recordAutomationApprovalHistory, saveChangeReason } from './change-history-record.js';

type Row = Record<string, SQLOutputValue>;
/** One scope's own decisions; null where it decides nothing. */
type Explicit = { [Key in ScopedSettingKey]: ScopedSettingValues[Key] | null };
type Scope = { uuid: string; project: string | null; revision: number; values: Explicit };
const GLOBAL = 'global';
const COLUMNS = scopedSettings.map(definition => `s.${definition.column}`).join(',');

function decode(row: Row | undefined): Explicit {
  return Object.fromEntries(scopedSettings.map(definition => {
    const stored = row?.[definition.column] ?? null;
    return [definition.key, stored === null ? null : typeof definition.defaultValue === 'boolean' ? stored === 1
      : typeof definition.defaultValue === 'number' ? Number(stored) : String(stored)];
  })) as Explicit;
}
const encode = (value: ScopedSettingValue | null) => typeof value === 'boolean' ? +value : value;

function globalScope(db: DatabaseSync): Scope {
  const row = db.prepare(`SELECT ${COLUMNS},s.revision FROM scoped_settings s WHERE s.scope='${GLOBAL}'`).get();
  return { uuid: GLOBAL, project: null, revision: Number(row?.revision ?? 0), values: decode(row) };
}

/** A project and the projects above it, nearest first. */
function projectScopes(db: DatabaseSync, projectUuid: string): Scope[] {
  const rows = db.prepare(`WITH RECURSIVE chain(id, external_id, parent_id, depth) AS (
      SELECT id, external_id, parent_id, 0 FROM tasks WHERE id=? AND kind='project'
      UNION ALL
      SELECT p.id, p.external_id, p.parent_id, c.depth + 1
      FROM tasks p JOIN chain c ON p.id=c.parent_id
      WHERE p.kind='project' AND c.depth < 32
    )
    SELECT c.id, c.external_id, coalesce(s.revision, 0) AS revision, ${COLUMNS}
    FROM chain c LEFT JOIN scoped_settings s ON s.scope=c.id
    ORDER BY c.depth ASC`).all(projectUuid);
  if (!rows.length) throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist', undefined, { reason: { kind: 'project_does_not_exist' } });
  return rows.map(row => ({ uuid: String(row.id), project: String(row.external_id), revision: Number(row.revision), values: decode(row) }));
}

function resolveScopes(global: Scope, chain: readonly Scope[]): ResolvedScopedSettings {
  return Object.fromEntries(SCOPED_SETTING_KEYS.map(key => {
    const workspace = { value: global.values[key] ?? scopedSettingDefaults[key], source: { kind: 'global' } as ScopedSource };
    const decided = (scopes: readonly Scope[]) => {
      const nearest = nearestDecision(scopes, scope => scope.values[key]);
      return nearest ? { value: nearest.value, source: { kind: 'project', project: nearest.scope.project! } as ScopedSource } : workspace;
    };
    const self = chain[0], own = decided(chain);
    const resolved: ResolvedScopedSetting = self
      ? { setting: self.values[key], effective: own.value, source: own.source, inherited: decided(chain.slice(1)) }
      : { setting: global.values[key], effective: workspace.value, source: workspace.source, inherited: null };
    return [key, resolved];
  })) as ResolvedScopedSettings;
}

function projectUuidOf(db: DatabaseSync, project: string): string {
  const row = db.prepare("SELECT id FROM tasks WHERE external_id=? AND kind='project'").get(project);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist', undefined, { reason: { kind: 'project_does_not_exist' } });
  return String(row.id);
}

/** The settings as one scope resolves them: workspace-wide for null, otherwise the project with this row ID. */
export function resolveScopedSettings(db: DatabaseSync, projectUuid: string | null): { revision: number; settings: ResolvedScopedSettings } {
  const global = globalScope(db);
  const chain = projectUuid === null ? [] : projectScopes(db, projectUuid);
  return { revision: (chain[0] ?? global).revision, settings: resolveScopes(global, chain) };
}

export function resolveScopedSetting<Key extends ScopedSettingKey>(db: DatabaseSync, key: Key,
  projectUuid: string | null): ResolvedScopedSetting<ScopedSettingValues[Key]> {
  return resolveScopedSettings(db, projectUuid).settings[key];
}

/**
 * The values in effect for Tasks (or projects), named by their public IDs: those of the project each belongs to.
 * Tasks of one project share one resolution.
 */
export function scopedSettingsOfTasks(db: DatabaseSync, tasks: readonly string[]): Map<string, ScopedSettingValues> {
  const global = globalScope(db), byProject = new Map<string, ScopedSettingValues>();
  const projects = new Map(db.prepare(`SELECT external_id, coalesce(project_task_id, id) AS project FROM tasks
    WHERE external_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(tasks)).map(row => [String(row.external_id), String(row.project)]));
  return new Map(tasks.map(task => {
    const project = projects.get(task);
    if (project === undefined) throw new Problem(PROBLEM_CODE.notFound, 'Task does not exist', { task }, { reason: { kind: 'task_does_not_exist' } });
    let values = byProject.get(project);
    if (!values) {
      const settings = resolveScopes(global, projectScopes(db, project));
      values = Object.fromEntries(SCOPED_SETTING_KEYS.map(key => [key, settings[key].effective])) as ScopedSettingValues;
      byProject.set(project, values);
    }
    return [task, values];
  }));
}
export const scopedSettingsOfTask = (db: DatabaseSync, task: string): ScopedSettingValues => scopedSettingsOfTasks(db, [task]).get(task)!;

/** The automatic-request limit as every seat reads it: the workspace's value and each project's own decision. */
export function automaticLimits(db: DatabaseSync): AutomaticLimits {
  const projects: Record<string, number> = {};
  for (const row of db.prepare(`SELECT t.external_id, s.automatic_per_placement FROM scoped_settings s
    JOIN tasks t ON t.id=s.project_task_id WHERE s.automatic_per_placement IS NOT NULL`).all())
    projects[String(row.external_id)] = Number(row.automatic_per_placement);
  return { global: globalScope(db).values['limits.automatic_per_placement'] ?? scopedSettingDefaults['limits.automatic_per_placement'], projects };
}

/**
 * What a caller reads: every setting for whoever speaks for the user; a Run reads the ones that decide its own work,
 * workspace-wide or for its own project.
 */
export function readScopedSettings(db: DatabaseSync, caller: Caller, project: string | undefined): ScopedSettingsResult {
  const decision = authorize(db, caller, { name: 'scoped-settings.read' }, { task: project ?? null, quote: null });
  if (project !== undefined && decision.readScope !== null && decision.readScope !== project)
    throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist', undefined, { reason: { kind: 'project_does_not_exist' } });
  const user = decision.actor !== undefined && speaksForUser(decision.actor);
  const { revision, settings } = resolveScopedSettings(db, project === undefined ? null : projectUuidOf(db, project));
  return {
    project: project ?? null, revision,
    settings: Object.fromEntries(scopedSettings.filter(definition => user || definition.readers === 'everyone')
      .map(definition => [definition.key, settings[definition.key]])),
  };
}

/** The action a save needs: a setting only a person changes makes the whole save a person's. */
export function scopedSettingsWriteAction(changes: ScopedSettingChanges): Action {
  const person = scopedSettings.some(definition => changes[definition.key] !== undefined && definition.writers === 'person');
  return { name: person ? 'scoped-settings.set.person' : 'scoped-settings.set' };
}

/**
 * Saves one scope's decisions inside the caller's write transaction. The save applies only to the revision the
 * caller read; a scope without a row is revision 0. An unchanged save writes nothing and keeps the revision.
 */
export function writeScopedSettings(db: DatabaseSync, input: {
  project: string | null; expectedRevision: number; changes: ScopedSettingChanges; reason: string | null; actor: TaskActor | { kind: 'system' }; at: string;
}): void {
  if (!db.isTransaction) throw new Error('Scoped settings are saved inside a write transaction');
  const scope = input.project === null ? globalScope(db) : projectScopes(db, projectUuidOf(db, input.project))[0]!;
  const conflict = () => new Problem(PROBLEM_CODE.conflict, 'These settings changed. Read the current revision with settings get.',
    { expectedRevision: input.expectedRevision, revision: scope.revision }, { reason: { kind: 'settings_changed' } });
  if (input.expectedRevision !== scope.revision) throw conflict();
  const changed = scopedSettings.flatMap(definition => {
    const requested = input.changes[definition.key];
    if (requested === undefined) return [];
    // The workspace-wide row keeps only what differs from the product default.
    const after = scope.project === null && requested === definition.defaultValue ? null : requested;
    const before = scope.values[definition.key];
    return before === after ? [] : [{ definition, before, after }];
  });
  if (!changed.length) return;
  const assignments = changed.map(change => change.definition.column);
  const values = changed.map(change => encode(change.after));
  if (scope.revision === 0) {
    db.prepare(`INSERT INTO scoped_settings(scope,project_task_id,${assignments.join(',')},updated_at)
      VALUES (?,?,${assignments.map(() => '?').join(',')},?)`)
      .run(scope.uuid, scope.project === null ? null : scope.uuid, ...values, input.at);
  } else {
    const saved = db.prepare(`UPDATE scoped_settings SET ${assignments.map(column => `${column}=?`).join(',')},updated_at=?,revision=revision+1
      WHERE scope=? AND revision=?`).run(...values, input.at, scope.uuid, scope.revision).changes;
    if (saved !== 1) throw conflict();
  }
  const atMs = Date.parse(input.at);
  for (const { definition, before, after } of changed) {
    if (!definition.history) continue;
    const reasonId = saveChangeReason(db, { at: atMs, actor: input.actor, kind: 'scoped-settings/set', reason: input.reason });
    // The workspace always decides this one, so its history reads the value in effect; a project's reads its own decision.
    const shown = (value: typeof before) => (scope.project === null ? value ?? definition.defaultValue : value) as 'manual' | 'auto' | null;
    const title = scope.project === null ? GLOBAL
      : String(db.prepare('SELECT title FROM tasks WHERE id=?').get(scope.uuid)?.title ?? scope.project);
    recordAutomationApprovalHistory(db, { targetId: scope.project ?? GLOBAL, project: scope.project, title,
      before: shown(before), after: shown(after), at: atMs, actor: input.actor, reasonId });
  }
  touch(db, { kind: 'scoped_settings', id: scope.uuid });
}
