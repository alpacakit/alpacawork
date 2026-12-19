import type { DatabaseSync } from 'node:sqlite';
import type { CatalogCheck, CheckMethod } from '@alpacawork/contract';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';

export type Scope = { uuid: string | null; id: string | null; name: string };
export type Folder = { path: string; when: string };
export type Confirmation = { text: string; when: string; pass: string };
export type Method = { how: CheckMethod; command?: string; howText?: string };
export type Definition = Folder & Confirmation & Method & { from: string[] };
export type Link = Method & { global: string; original?: Confirmation; promoted: Confirmation };
/** The complete stored state of one check registration, as a restored event sets it. */
export type CheckSnapshot = { definition?: Definition; link?: Link; method?: Method; auto?: true };
export type CatalogEvent =
  | { kind: 'folder'; detail: Folder }
  | { kind: 'added'; detail: Definition & { auto?: true } }
  | { kind: 'changed'; detail: Definition }
  | { kind: 'promoted'; detail: Definition & { sources: { check: string; revision: number }[]; auto?: true } }
  | { kind: 'followed'; detail: Link }
  | { kind: 'overridden'; detail: Method & { global: string } }
  | { kind: 'deleted'; detail: null }
  | { kind: 'unfollowed'; detail: { global: string } }
  | { kind: 'restored'; detail: CheckSnapshot };
export type CheckFields = {
  text: string | null; path: string | null; when: string | null; passCondition: string | null;
  method: CheckMethod | null; command: string | null; methodText: string | null;
};
/** `auto`: kept from the event that made the check (`added`, or `promoted` for a global one) alone, so later changes do not touch it. */
export type Entry = { id: string; scope: Scope; revision: number; definition?: Definition; link?: Link; method?: Method; auto?: true };

export const globalScope: Scope = { uuid: null, id: null, name: 'Global' };
const scopeOf = (row: Record<string, unknown>): Scope => ({ uuid: String(row.id), id: String(row.external_id), name: String(row.title) });

/** Farthest first, so the same replacement rule applies to folders and project overrides. */
export function catalogProjects(db: DatabaseSync, project: string): Scope[] {
  const rows = db.prepare(`WITH RECURSIVE ancestry(id,kind,parent_id,external_id,title,depth) AS (
      SELECT id,kind,parent_id,external_id,title,0 FROM tasks WHERE external_id=? AND kind='project'
      UNION ALL SELECT t.id,t.kind,t.parent_id,t.external_id,t.title,a.depth+1 FROM tasks t JOIN ancestry a ON a.parent_id=t.id
    )
    SELECT id,external_id,title FROM ancestry WHERE kind='project' ORDER BY depth DESC`).all(project);
  if (!rows.length) throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist', { project });
  return [globalScope, ...rows.map(scopeOf)];
}

export function allCatalogProjects(db: DatabaseSync, { includeInactive = false } = {}): Scope[] {
  return [globalScope, ...db.prepare("SELECT id,external_id,title FROM tasks WHERE kind='project' AND (lifecycle='active' OR ?)")
    .all(Number(includeInactive)).map(scopeOf)];
}

export const catalogRevision = (db: DatabaseSync, scope: Scope) => Number(db.prepare(
  'SELECT max(seq) AS revision FROM check_catalog_events WHERE project_task_id IS ?').get(scope.uuid)?.revision ?? 0);

export function catalogState(db: DatabaseSync, scopes: readonly Scope[], check?: string, throughSeq?: number) {
  const rows = db.prepare(`SELECT e.seq,e.project_task_id,e.entry,e.kind,e.definition FROM check_catalog_events e
    WHERE (e.project_task_id IN (SELECT value FROM json_each(?)) OR (e.project_task_id IS NULL AND ?))
    ${check === undefined ? '' : 'AND e.entry=?'}
    ${throughSeq === undefined ? '' : 'AND e.seq<=?'} ORDER BY e.seq`).iterate(
    JSON.stringify(scopes.map(scope => scope.uuid)), Number(scopes.some(scope => scope.id === null)),
    ...(check === undefined ? [] : [check]), ...(throughSeq === undefined ? [] : [throughSeq]));
  const byScope = new Map(scopes.map(scope => [scope.uuid, scope]));
  const folders = new Map<Scope['uuid'], Map<string, Folder>>(), entries = new Map<string, Entry>();
  for (const row of rows) {
    const scope = byScope.get(row.project_task_id as string | null)!;
    const id = String(row.entry), revision = Number(row.seq);
    const { kind, detail } = { kind: row.kind, detail: row.definition === null ? null : JSON.parse(String(row.definition)) } as CatalogEvent;
    if (kind === 'folder') {
      const paths = folders.get(scope.uuid) ?? new Map<string, Folder>();
      paths.set(detail.path, detail);
      folders.set(scope.uuid, paths);
      continue;
    }
    const entry = entries.get(id) ?? { id, scope, revision };
    entry.revision = revision;
    switch (kind) {
      case 'added': case 'promoted': {
        const { auto, sources: _sources, ...definition } = detail as Definition & { auto?: true; sources?: unknown };
        entry.definition = definition;
        if (auto) entry.auto = auto;
        break;
      }
      case 'changed': entry.definition = detail; break;
      case 'followed': entry.link = detail; entry.method = detail; break;
      case 'overridden': entry.method = detail; break;
      case 'unfollowed': delete entry.link; delete entry.method; break;
      case 'deleted': delete entry.definition; delete entry.link; delete entry.method; break;
      case 'restored': {
        const snapshot = detail as CheckSnapshot;
        if (snapshot?.definition) entry.definition = snapshot.definition; else delete entry.definition;
        if (snapshot?.link) entry.link = snapshot.link; else delete entry.link;
        if (snapshot?.method) entry.method = snapshot.method; else delete entry.method;
        if (snapshot?.auto) entry.auto = snapshot.auto; else delete entry.auto;
        break;
      }
    }
    entries.set(id, entry);
  }
  return { folders, entries };
}

function scopeAtUuid(db: DatabaseSync, uuid: string): Scope | undefined {
  const row = db.prepare('SELECT id,external_id,title FROM tasks WHERE id=?').get(uuid);
  return row ? { uuid, id: String(row.external_id), name: String(row.title) } : undefined;
}

/** One check registration's own stored state at `seq`, or null when it did not exist yet. */
export function checkStateAt(db: DatabaseSync, entry: string, seq: number): { scopeUuid: string | null; snapshot: CheckSnapshot } | null {
  const row = db.prepare(`SELECT project_task_id FROM check_catalog_events
    WHERE entry=? AND seq<=? ORDER BY seq LIMIT 1`).get(entry, seq);
  if (!row) return null;
  const scopeUuid = row.project_task_id === null || row.project_task_id === undefined ? null : String(row.project_task_id);
  const scope = scopeUuid === null ? globalScope : scopeAtUuid(db, scopeUuid);
  if (!scope) return null;
  const state = catalogState(db, [scope], entry, seq).entries.get(entry);
  if (!state) return null;
  const snapshot: CheckSnapshot = {};
  if (state.definition) snapshot.definition = state.definition;
  if (state.link) snapshot.link = state.link;
  if (state.method) snapshot.method = state.method;
  if (state.auto) snapshot.auto = state.auto;
  return { scopeUuid, snapshot };
}

/** The effective wording and method a check registration shows at `seq`, resolving its global link then. */
export function checkFieldsAt(db: DatabaseSync, entry: string, seq: number): CheckFields | null {
  const own = checkStateAt(db, entry, seq);
  if (!own) return null;
  const { definition, link, method } = own.snapshot;
  let effectiveDefinition = definition;
  if (!effectiveDefinition && link) {
    const global = checkStateAt(db, link.global, seq);
    effectiveDefinition = global?.snapshot.definition;
  }
  const effectiveMethod = method ?? link ?? (effectiveDefinition ? {
    how: effectiveDefinition.how,
    ...(effectiveDefinition.command === undefined ? {} : { command: effectiveDefinition.command }),
  } : undefined);
  if (!effectiveDefinition && !effectiveMethod) return null;
  return {
    text: effectiveDefinition?.text ?? null,
    path: effectiveDefinition?.path ?? null,
    when: effectiveDefinition?.when ?? null,
    passCondition: effectiveDefinition?.pass ?? null,
    method: effectiveMethod?.how ?? null,
    command: effectiveMethod?.command ?? null,
    methodText: effectiveMethod?.howText ?? null,
  };
}

export function visibleFolders(scopes: readonly Scope[], folders: ReturnType<typeof catalogState>['folders']) {
  const paths = new Map<string, Folder & { project: Scope['id'] }>();
  for (const scope of scopes) for (const [path, folder] of folders.get(scope.uuid) ?? []) {
    paths.set(path, { ...folder, project: scope.id });
  }
  return paths;
}

export function storedCheck(entry: Entry, definition: Definition, catalogRevision: number): CatalogCheck {
  const { from, ...rest } = definition;
  return { ...rest, sourceTasks: from, id: entry.id, project: entry.scope.id, revision: entry.revision, catalogRevision,
    ...entry.auto && { auto: entry.auto } };
}

/** The registration keeps its own identity and method even when its wording comes from a global check. */
export function registeredCheck(entry: Entry, global: Entry | undefined, revision: number): CatalogCheck | undefined {
  const own = entry.definition;
  if (global?.definition && entry.method) {
    const { how, command, howText } = entry.method;
    const check = storedCheck({ ...entry, auto: global.auto }, { ...global.definition,
      path: own?.path ?? global.definition.path, from: own?.from ?? [], how, command, howText }, revision);
    check.global = { check: global.id, revision: global.revision };
    return check;
  }
  if (!own) return undefined;
  const check = storedCheck(entry, own, revision);
  if (entry.scope.id === null) check.global = { check: entry.id, revision: entry.revision };
  return check;
}

export function catalogView(db: DatabaseSync, scopes: readonly Scope[]) {
  const { folders, entries } = catalogState(db, scopes);
  const revisions = new Map(scopes.map(scope => [scope, catalogRevision(db, scope)]));
  const registrations = new Map<string, CatalogCheck>(), effective = new Map<string, CatalogCheck>();
  for (const scope of scopes) for (const entry of entries.values()) {
    if (entry.scope !== scope) continue;
    const global = entry.link && entries.get(entry.link.global);
    const check = registeredCheck(entry, global, revisions.get(scope)!);
    if (!check) continue;
    registrations.set(check.id, check);
    effective.set(check.global?.check ?? check.id, check);
  }
  const byId = (id: string) => effective.get(registrations.get(id)?.global?.check ?? id);
  return { folders: visibleFolders(scopes, folders), checks: [...effective.values()], revisions, registrations, byId };
}
