import type { DatabaseSync } from 'node:sqlite';
import { foldSnippet, matchSnippet, type CatalogCheck } from '@alpacawork/contract';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { now, type TaskActor } from '@alpacawork/raw';
import type { Caller } from './authorize.js';
import { TaskTransition, withControlWrite } from './task-transition.js';

type Project = { uuid: string; id: string };
type Folder = { path: string; when: string; project: string };
type Add = Omit<CatalogCheck, 'id' | 'project' | 'revision' | 'catalogRevision'>;
export type CatalogWrite =
  | { kind: 'folder'; path: string; when: string }
  | { kind: 'added'; definition: Add }
  | { kind: 'changed'; check: string; definition: Partial<Add> }
  | { kind: 'deleted'; check: string };

const pathParent = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const projectOf = (row: Record<string, unknown>): Project => ({ uuid: String(row.id), id: String(row.external_id) });

export function catalogProjects(db: DatabaseSync, project: string): Project[] {
  const rows = db.prepare(`WITH RECURSIVE ancestry(id,kind,parent_id,external_id,depth) AS (
      SELECT id,kind,parent_id,external_id,0 FROM tasks WHERE external_id=? AND kind='project'
      UNION ALL SELECT t.id,t.kind,t.parent_id,t.external_id,a.depth+1 FROM tasks t JOIN ancestry a ON a.parent_id=t.id
    )
    SELECT id,external_id FROM ancestry WHERE kind='project' ORDER BY depth`).all(project);
  if (!rows.length) throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist', { project });
  return rows.map(projectOf);
}

const catalogRevision = (db: DatabaseSync, project: Project) => Number(db.prepare(
  'SELECT max(seq) AS revision FROM check_catalog_events WHERE project_task_id=?').get(project.uuid)?.revision ?? 0);
function catalog(db: DatabaseSync, projects: readonly Project[]) {
  const rows = db.prepare(`WITH latest AS (
      SELECT project_task_id,entry,max(seq) AS seq FROM check_catalog_events
      WHERE project_task_id IN (SELECT value FROM json_each(?)) GROUP BY project_task_id,entry
    )
    SELECT e.seq, e.entry, e.kind, e.definition, t.external_id AS project
    FROM latest l JOIN check_catalog_events e ON e.seq=l.seq JOIN tasks t ON t.id=e.project_task_id
    WHERE e.kind!='deleted' ORDER BY e.seq`).all(JSON.stringify(projects.map(project => project.uuid)));
  const folders: Folder[] = [], checks: CatalogCheck[] = [];
  const revisions = new Map(projects.map(project => [project.id, catalogRevision(db, project)]));
  for (const row of rows) {
    const definition = JSON.parse(String(row.definition)), project = String(row.project);
    if (row.kind === 'folder') folders.push({ ...definition, project });
    else checks.push({ ...definition, id: String(row.entry), project, revision: Number(row.seq), catalogRevision: revisions.get(project)! });
  }
  return { folders, checks };
}

const snippetOf = (check: CatalogCheck) => ({ id: check.id, text: check.text, key: check.id, category: check.path });
const catalogLine = (check: CatalogCheck) => ({ id: check.id, path: check.path, text: check.text, when: check.when, project: check.project });

export function listChecks(db: DatabaseSync, project: string, options: { under?: string; search?: string }) {
  const projects = catalogProjects(db, project), { folders, checks } = catalog(db, projects);
  const under = options.under ?? '';
  const query = options.search === undefined ? undefined : foldSnippet(options.search);
  const direct = checks.filter(check => check.path === under);
  const listed = folders.filter(folder => pathParent(folder.path) === under).map(folder => ({
    ...folder, count: checks.filter(check => check.project === folder.project &&
      (check.path === folder.path || check.path.startsWith(folder.path + '/'))).length,
  }));
  return { projects: projects.map(item => ({ project: item.id, revision: catalogRevision(db, item) })),
    folders: query === undefined ? listed : folders.filter(folder => foldSnippet(folder.path + ' ' + folder.when).includes(query)),
    checks: (query === undefined ? direct : checks.filter(check =>
      matchSnippet(snippetOf(check), query) !== null || foldSnippet(check.when).includes(query)))
      .map(catalogLine),
    splitSuggested: direct.length > 15,
  };
}

export function findChecks(db: DatabaseSync, project: string, ids: readonly string[]): CatalogCheck[] {
  const { checks } = catalog(db, catalogProjects(db, project));
  const byId = new Map(checks.map(check => [check.id, check]));
  return ids.map(id => {
    const check = byId.get(id);
    if (!check) throw new Problem(PROBLEM_CODE.notFound, 'Check does not exist in the project catalog', { check: id });
    return check;
  });
}

export function validateCheckMethod(definition: { how: string; command?: string }): void {
  if ((definition.how === 'test') !== (definition.command !== undefined))
    throw new Problem(PROBLEM_CODE.invalidInput, 'A test check needs --command. Other checks have no test command.');
}

function assertFolder(folders: readonly Folder[], path: string): void {
  if (path && !folders.some(folder => folder.path === path))
    throw new Problem(PROBLEM_CODE.notFound, 'Create the folder and describe when it is needed before adding checks', { path });
}

export function requireCatalogFolder(db: DatabaseSync, project: string, path: string): void {
  assertFolder(catalog(db, catalogProjects(db, project)).folders, path);
}

function checkSources(db: DatabaseSync, project: Project, entries: readonly string[]): string[] {
  const ids = [...new Set(entries)];
  for (const id of ids) {
    if (!db.prepare("SELECT 1 FROM tasks WHERE external_id=? AND kind='task' AND project_task_id=?").get(id, project.uuid))
      throw new Problem(PROBLEM_CODE.invalidInput, 'A source must be a task of this project', { task: id });
  }
  return ids;
}

export function writeCatalog(root: string, projectId: string, expectedRevision: number, input: CatalogWrite,
  actor: TaskActor, caller: Caller, opId: string) {
  return withControlWrite(root, (tx, db) => {
    const project = catalogProjects(db, projectId)[0]!;
    const received = catalogRevision(db, project);
    if (received !== expectedRevision) throw new Problem(PROBLEM_CODE.conflict, 'The check catalog changed. Read its current revision.',
      { project: project.id, revision: received });
    const { folders, checks } = catalog(db, [project]);
    const at = now();
    const source = caller.kind === 'run' ? db.prepare('SELECT id FROM tasks WHERE external_id=?').get(caller.taskId) : null;
    const prev = 'check' in input ? checks.find(check => check.id === input.check) : undefined;
    if ('check' in input && !prev)
      throw new Problem(PROBLEM_CODE.notFound, 'Check does not exist in this project', { check: input.check });
    const seq = Number(db.prepare('SELECT coalesce(max(seq),0)+1 AS seq FROM check_catalog_events').get()!.seq);
    let entry: string, detail: Add | { path: string; when: string } | null;
    if (input.kind === 'folder') {
      assertFolder(folders, pathParent(input.path));
      if (caller.kind === 'run' && folders.some(folder => folder.path === input.path))
        throw new Problem(PROBLEM_CODE.forbidden, 'A person or the coordinator changes existing folders');
      entry = '/' + input.path; detail = { path: input.path, when: input.when };
    } else if (input.kind === 'deleted') {
      entry = input.check; detail = null;
    } else {
      const definition = input.kind === 'added' ? input.definition : { ...catalogDefinition(prev!), ...input.definition };
      if (input.kind === 'changed' && input.definition.how && input.definition.how !== 'test' && input.definition.command === undefined)
        delete definition.command;
      validateCheckMethod(definition);
      assertFolder(folders, definition.path);
      const peers = checks.filter(check => check.path === definition.path && check.id !== prev?.id);
      if (peers.some(check => foldSnippet(check.text).replace(/\s+/gu, ' ') === foldSnippet(definition.text).replace(/\s+/gu, ' ')))
        throw new Problem(PROBLEM_CODE.conflict, 'A check with the same wording already exists in this folder', { checks: peers.map(catalogLine) });
      entry = prev?.id ?? 'K' + seq;
      detail = { ...definition, from: checkSources(db, project, definition.from) };
    }
    db.prepare(`INSERT INTO check_catalog_events(seq,project_task_id,entry,kind,definition,at,actor,source_task_id,run_id)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(seq, project.uuid, entry, input.kind, detail === null ? null : JSON.stringify(detail), at,
      JSON.stringify(actor), source?.id ?? null, caller.kind === 'run' ? caller.runId : null);
    if (input.kind === 'added' && caller.kind === 'run')
      new TaskTransition().appendRecord(tx, caller.taskId, { id: opId, at, kind: 'reported', actor,
        title: `Check added to the catalog: ${entry}`, description: input.definition.text, fromState: null, toState: null,
        runId: caller.runId });
    return { project: project.id, revision: seq, entry: input.kind === 'folder' ? input.path : entry,
      ...(input.kind === 'added' && { checks: listChecks(db, project.id, { under: input.definition.path }).checks }) };
  });
}

function catalogDefinition(check: CatalogCheck): Add {
  const { id: _id, project: _project, revision: _revision, catalogRevision: _catalogRevision, ...definition } = check;
  return definition;
}
