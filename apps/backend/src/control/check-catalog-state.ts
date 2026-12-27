import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { CatalogCheck, CheckMethod } from '@alpacawork/contract';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import type { Projects } from './task-store.js';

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
export type CheckFields = Pick<CatalogCheck, 'text' | 'path' | 'when' | 'pass' | 'how' | 'command' | 'howText'>;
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
  if (!rows.length) throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist', { project },
    { reason: { kind: 'project_does_not_exist' } });
  return [globalScope, ...rows.map(scopeOf)];
}

export function allCatalogProjects(db: DatabaseSync, { includeInactive = false } = {}): Scope[] {
  return [globalScope, ...db.prepare("SELECT id,external_id,title FROM tasks WHERE kind='project' AND (lifecycle='active' OR ?) ORDER BY number")
    .all(Number(includeInactive)).map(scopeOf)];
}

/** The catalog's scopes for these projects alone, inactive ones included. */
export const catalogScopesOf = (db: DatabaseSync, { ids, global }: Projects): Scope[] => [...global ? [globalScope] : [],
  ...db.prepare("SELECT id,external_id,title FROM tasks WHERE kind='project' AND external_id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify([...ids])).map(scopeOf)];

export const catalogRevision = (db: DatabaseSync, scope: Scope) => Number(db.prepare(
  'SELECT max(seq) AS revision FROM check_catalog_events WHERE project_task_id IS ?').get(scope.uuid)?.revision ?? 0);

export function catalogState(db: DatabaseSync, scopes: readonly Scope[], check?: string) {
  const rows = db.prepare(`SELECT e.seq,e.project_task_id,e.entry,e.kind,e.definition FROM check_catalog_events e
    WHERE (e.project_task_id IN (SELECT value FROM json_each(?)) OR (e.project_task_id IS NULL AND ?))
    ${check === undefined ? '' : 'AND e.entry=?'} ORDER BY e.seq`).iterate(
    JSON.stringify(scopes.map(scope => scope.uuid)), Number(scopes.some(scope => scope.id === null)),
    ...(check === undefined ? [] : [check]));
  const byScope = new Map(scopes.map(scope => [scope.uuid, scope]));
  return foldCatalogEvents(rows, byScope);
}

/** What one event of a registration's own (a folder's is not one) does to it. */
export function applyCatalogEvent(entry: Entry, revision: number, { kind, detail }: CatalogEvent) {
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
}

type CatalogRow = Record<string, SQLOutputValue>;

function foldCatalogEvents(rows: Iterable<CatalogRow>, byScope: ReadonlyMap<string | null, Scope>) {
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
    applyCatalogEvent(entry, revision, { kind, detail } as CatalogEvent);
    entries.set(id, entry);
  }
  return { folders, entries };
}

/** Read each selected registration at its own boundary, using the catalog event named by the timeline as its owner. */
export function checkSnapshotsAt(db: DatabaseSync, versions: readonly { entry: string; anchor: number; through: number | null }[])
  : Map<string, { scope: Scope; snapshot: CheckSnapshot }> {
  if (!versions.length) return new Map();
  // Seek by entry and its boundary so each request reads only that check's events, even in a large catalog.
  const rows = db.prepare(`WITH requested AS MATERIALIZED (
      SELECT json_extract(value,'$.entry') AS entry, json_extract(value,'$.anchor') AS anchor,
        json_extract(value,'$.through') AS boundary FROM json_each(?)
    ) SELECT requested.entry, a.project_task_id, t.external_id, t.title, e.seq, e.kind, e.definition
    FROM requested JOIN check_catalog_events a ON a.seq=requested.anchor AND a.entry=requested.entry
    LEFT JOIN tasks t ON t.id=a.project_task_id
    LEFT JOIN check_catalog_events e INDEXED BY check_catalog_entry
      ON e.entry=requested.entry AND e.project_task_id IS a.project_task_id AND e.seq<=requested.boundary
    ORDER BY e.seq`).all(JSON.stringify(versions));
  const scopes = new Map<string | null, Scope>();
  const result = new Map<string, { scope: Scope; snapshot: CheckSnapshot }>();
  for (const row of rows) {
    const uuid = row.project_task_id as string | null;
    let scope = scopes.get(uuid);
    if (!scope) {
      scope = uuid === null ? globalScope : { uuid, id: String(row.external_id), name: String(row.title) };
      scopes.set(uuid, scope);
    }
    result.set(String(row.entry), { scope, snapshot: {} });
  }
  const { entries } = foldCatalogEvents(rows.filter(row => row.seq !== null), scopes);
  for (const [entry, stored] of entries) {
    const { definition, link, method, auto } = stored;
    result.get(entry)!.snapshot = { definition, link, method, auto };
  }
  return result;
}

type CheckBoundaries = Iterable<{ check: string; throughSeq: number }>;
type CheckSummary = Pick<CheckFields, 'path' | 'pass'>;
type FieldsAt<T> = (check: string, throughSeq: number) => T | null;

/**
 * The visible fields of these checks at an event boundary, up to the last one named for each, including changes to a
 * linked global definition. However many are asked for, their events are read once, and those of the global checks they
 * follow once; what was changed after the boundaries is not read.
 */
export function checkFieldsReader(db: DatabaseSync, versions: CheckBoundaries): FieldsAt<CheckFields>;
export function checkFieldsReader(db: DatabaseSync, versions: CheckBoundaries, view: 'summary'): FieldsAt<CheckSummary>;
export function checkFieldsReader(db: DatabaseSync, versions: CheckBoundaries, view?: 'summary'): FieldsAt<CheckSummary> {
  // Keep only the fields needed to resolve a summary, including link and method presence on restore.
  const detail = view === 'summary' ? `CASE WHEN e.kind='restored' THEN json_object(
    'definition', CASE WHEN e.definition ->> 'definition' IS NOT NULL THEN
      json_object('path', e.definition ->> '$.definition.path', 'pass', e.definition ->> '$.definition.pass') END,
    'link', CASE WHEN e.definition ->> 'link' IS NOT NULL THEN json_object('global', e.definition ->> '$.link.global') END,
    'method', CASE WHEN e.definition ->> 'method' IS NOT NULL THEN json_object('how', e.definition ->> '$.method.how') END)
    ELSE json_object('path', e.definition ->> 'path', 'pass', e.definition ->> 'pass', 'global', e.definition ->> 'global')
    END` : 'e.definition';
  const read = db.prepare(`WITH requested AS MATERIALIZED (SELECT value ->> 0 AS entry, value ->> 1 AS boundary FROM json_each(?))
    SELECT e.seq,e.project_task_id,e.entry,e.kind,${detail} AS definition,t.external_id,t.title
    FROM requested CROSS JOIN check_catalog_events e INDEXED BY check_catalog_entry ON e.entry=requested.entry AND e.seq<=requested.boundary
    LEFT JOIN tasks t ON t.id=e.project_task_id WHERE e.kind<>'folder' ORDER BY e.seq`);
  const events = new Map<string, { seq: number; scope: Scope; event: CatalogEvent }[]>(), boundaries = new Map<string, number>();
  const load = (asked: CheckBoundaries) => {
    const further = new Map<string, number>();
    for (const { check, throughSeq } of asked) if (throughSeq > (further.get(check) ?? boundaries.get(check) ?? -1)) further.set(check, throughSeq);
    if (!further.size) return;
    for (const [check, throughSeq] of further) { events.set(check, []); boundaries.set(check, throughSeq); }
    for (const row of read.all(JSON.stringify([...further]))) events.get(String(row.entry))!.push({
      seq: Number(row.seq),
      scope: row.project_task_id === null ? globalScope : { uuid: String(row.project_task_id), id: String(row.external_id), name: String(row.title) },
      event: { kind: row.kind, detail: row.definition === null ? null : JSON.parse(String(row.definition)) } as CatalogEvent,
    });
  };
  load(versions);
  load([...events].flatMap(([check, own]) => own.flatMap(({ event }) => {
    const link = event.kind === 'followed' ? event.detail : event.kind === 'restored' ? event.detail.link : undefined;
    return link ? [{ check: link.global, throughSeq: boundaries.get(check)! }] : [];
  })));
  const stateAt = (id: string, throughSeq: number): Entry | undefined => {
    let entry: Entry | undefined;
    for (const { seq, scope, event } of events.get(id)!) {
      if (seq > throughSeq) break;
      entry ??= { id, scope, revision: seq };
      applyCatalogEvent(entry, seq, event);
    }
    return entry;
  };
  return (check, throughSeq) => {
    const state = stateAt(check, throughSeq);
    if (!state) return null;
    const fields = registeredCheck(state, state.link && stateAt(state.link.global, throughSeq), state.revision);
    if (!fields) return null;
    return view === 'summary' ? { path: fields.path, pass: fields.pass } : fields;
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
  return { folders: visibleFolders(scopes, folders), entries, checks: [...effective.values()], revisions, registrations, byId };
}
