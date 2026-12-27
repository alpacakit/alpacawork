import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { checkListScopeOf, foldSnippet, matchSnippet, type CatalogCheck, type CheckListScope, type checkGetResultSchema, type checkPromoteInput } from '@alpacawork/contract';
import { runNumber } from '@alpacawork/contract/run';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { serverText } from '@alpacawork/i18n/server';
import { MAX_DETAIL_LENGTH, now, type TaskActor } from '@alpacawork/raw';
import type { z } from 'zod';
import { savedHistoryLocale } from '../receiver/person-state.js';
import { addedByAi } from './added-by-ai.js';
import { authorize, type Caller } from './authorize.js';
import { TaskTransition, withControlWrite } from './task-transition.js';
import { allCatalogProjects, catalogProjects, catalogRevision, catalogScopesOf, catalogState, catalogView, globalScope, registeredCheck, storedCheck, visibleFolders,
  type CatalogEvent, type CheckSnapshot, type Definition, type Entry, type Folder, type Method, type Scope } from './check-catalog-state.js';
import { recordCheckHistory, saveChangeReason, validateChangeReason } from './change-history-record.js';

/** What promoting saves: with `to`, the one source follows that existing global check rather than making one. */
type Promote = Omit<z.output<typeof checkPromoteInput>, 'project' | 'expectedRevision' | 'text' | 'when' | 'pass' | 'reason'>
  & Partial<Pick<z.output<typeof checkPromoteInput>, 'text' | 'when' | 'pass'>> & { to?: string };
type PromotionSource = Entry & { definition: Definition };
/** One change to the check catalog shares one reason across every catalog event, folder and inherited check it records. */
export type CatalogWrite = { reason?: unknown } & (
  | { kind: 'folder'; path: string; when: string }
  | { kind: 'added'; definition: Definition; source?: 'instruction' }
  | { kind: 'changed'; check: string; definition: Partial<Definition> }
  | { kind: 'deleted' | 'unfollowed'; check: string }
  | { kind: 'promoted'; input: Promote }
  | { kind: 'followed'; check?: string; to?: string; method: Partial<Method> });

const pathParent = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const pathParts = (path: string) => path.split('/').map((_part, index, parts) => parts.slice(0, index + 1).join('/'));
const wording = (text: string) => foldSnippet(text).replace(/\s+/gu, ' ');
const snippetOf = (check: CatalogCheck) => ({ id: check.id, text: check.text, key: check.id, category: check.path });
const confirmationOf = ({ text, when, pass }: Definition) => ({ text, when, pass });
const catalogLine = ({ id, path, text, when, project, global, howText, pass, auto }: CatalogCheck) =>
  ({ id, path, text, when, project, ...(global && { global, pass }), ...(howText && { howText }), ...(auto && { auto }) });
const suggestionOf = (check: CatalogCheck) => ({ ...catalogLine(check), revision: check.revision, pass: check.pass, how: check.how });

export function listChecks(db: DatabaseSync, project: string, options: { under?: string; text?: string; scope?: CheckListScope }) {
  const scopes = catalogProjects(db, project), { folders, checks, revisions, registrations } = catalogView(db, scopes);
  const under = options.under ?? '', query = options.text === undefined ? undefined : foldSnippet(options.text);
  const candidates = options.scope === 'global' ? [...registrations.values()] : checks;
  const scoped = candidates.filter(check => options.scope === undefined || checkListScopeOf(check.project) === options.scope);
  const direct = scoped.filter(check => check.path === under);
  const underFolder = (path: string) => scoped.filter(check => check.path === path || check.path.startsWith(path + '/'));
  const listed = [...folders.values()].flatMap(folder => {
    const found = query === undefined ? pathParent(folder.path) === under : foldSnippet(folder.path + ' ' + folder.when).includes(query);
    if (!found) return [];
    const count = underFolder(folder.path).length;
    return options.scope !== undefined && count === 0 ? [] : [{ ...folder, count }];
  });
  return { projects: scopes.map(scope => ({ project: scope.id, revision: revisions.get(scope)! })), folders: listed,
    checks: (query === undefined ? direct : scoped.filter(check => matchSnippet(snippetOf(check), query) !== null ||
      foldSnippet(check.when).includes(query) || check.global?.check.toLowerCase() === query)).map(catalogLine),
    splitSuggested: direct.length > 15,
  };
}

export function findChecks(db: DatabaseSync, project: string, ids: readonly string[]): CatalogCheck[] {
  const { byId } = catalogView(db, catalogProjects(db, project));
  return ids.map(id => {
    const check = byId(id);
    if (!check) throw new Problem(PROBLEM_CODE.notFound, 'Check does not exist among the checks this project can use', { check: id },
      { reason: { kind: 'check_does_not_exist' } });
    return check;
  });
}

export function getCheck(db: DatabaseSync, project: string, id: string) {
  const { registrations, byId } = catalogView(db, catalogProjects(db, project));
  const check = registrations.get(id);
  if (!check) throw new Problem(PROBLEM_CODE.notFound, 'Check does not exist among the checks this project can use', { check: id },
    { reason: { kind: 'check_does_not_exist' } });
  // Global registrations have their own list. Project registrations appear only when they are effective.
  const effective = check.project === null ? undefined : byId(id);
  return checkReadResult(db, check, effective);
}

/** Read the exact registration named in prose, independent of a selected project's effective catalog. */
export function getReferencedCheck(db: DatabaseSync, caller: Caller, id: string) {
  const missing = () => new Problem(PROBLEM_CODE.notFound, 'Check does not exist', { check: id },
    { reason: { kind: 'check_does_not_exist' } });
  const owner = db.prepare(`SELECT e.project_task_id, p.external_id, p.title
    FROM check_catalog_events e LEFT JOIN tasks p ON p.id=e.project_task_id AND p.kind='project' AND p.lifecycle<>'deleted'
    WHERE e.entry=? ORDER BY e.seq LIMIT 1`).get(id);
  if (!owner || (owner.project_task_id !== null && typeof owner.external_id !== 'string')) throw missing();
  const scope: Scope = owner.project_task_id === null ? globalScope
    : { uuid: String(owner.project_task_id), id: String(owner.external_id), name: String(owner.title) };
  authorize(db, caller, { name: 'task.read' }, { task: scope.id, quote: null });
  const check = checkNow(db, scope, id);
  if (!check) throw missing();
  return checkReadResult(db, check);
}

/** A check of a scope as it now stands, with the global one it follows; undefined once it is deleted. */
function checkNow(db: DatabaseSync, scope: Scope, id: string): CatalogCheck | undefined {
  const entry = catalogState(db, [scope], id).entries.get(id);
  const global = entry?.link && catalogState(db, [globalScope], entry.link.global).entries.get(entry.link.global);
  return entry && registeredCheck(entry, global, catalogRevision(db, scope));
}

/** Whether a check of a project (null: a global one) is still registered, and whether an AI added it on its own judgment. */
export function checkStanding(db: DatabaseSync, project: string | null, id: string): { exists: boolean; auto: boolean } {
  const [scope] = project === null ? [globalScope] : catalogScopesOf(db, { ids: new Set([project]), global: false });
  const check = scope && checkNow(db, scope, id);
  return { exists: !!check, auto: !!check?.auto };
}

function checkReadResult(db: DatabaseSync, check: CatalogCheck, effective?: CatalogCheck) {
  type HistoryEntry = NonNullable<z.output<typeof checkGetResultSchema>['history']>[number];
  // A change lists the wording it replaced, so that a person can have it put back.
  let previous: Definition | undefined;
  const history = db.prepare(`SELECT seq,kind,at,definition FROM check_catalog_events WHERE entry=?
      AND kind IN ('added','changed','promoted','followed','overridden','unfollowed','restored','deleted') ORDER BY seq`).all(check.id).flatMap<HistoryEntry>(row => {
    const detail = JSON.parse(String(row.definition)), revision = Number(row.seq), at = String(row.at);
    if (row.kind === 'restored' || row.kind === 'deleted') {
      previous = detail?.definition;
      return [];
    }
    if (row.kind === 'promoted') previous = detail;
    if (row.kind === 'added' || row.kind === 'changed') {
      const replaced = previous;
      previous = detail;
      return row.kind === 'changed' && replaced ? [{ kind: 'changed', revision, at, previous: {
        path: replaced.path, text: replaced.text, when: replaced.when, pass: replaced.pass, how: replaced.how,
        ...(replaced.command !== undefined && { command: replaced.command }) } }] : [];
    }
    const { kind } = row;
    if (kind !== 'promoted' && kind !== 'followed' && kind !== 'overridden' && kind !== 'unfollowed') return [];
    return [{ kind, revision, at, global: detail.global ?? check.id,
      ...(detail.original && { original: detail.original }), ...(detail.promoted && { promoted: detail.promoted }) }];
  });
  return { check, ...(history.length && { history }),
    ...(effective && effective.id !== check.id && { replacement: { id: effective.id, path: effective.path } }) };
}

export function validateCheckMethod(definition: { how: string; command?: string }): void {
  if ((definition.how === 'test') !== (definition.command !== undefined))
    throw new Problem(PROBLEM_CODE.invalidInput, 'A test check needs --command. Other checks have no test command.');
}

function assertFolder(folders: ReadonlyMap<string, Folder>, path: string): void {
  if (path && !folders.has(path))
    throw new Problem(PROBLEM_CODE.notFound, 'Create the folder and describe when it is needed before adding checks', { path },
      { reason: { kind: 'check_folder_does_not_exist' } });
}

export function requireCatalogFolder(db: DatabaseSync, project: string, path: string): void {
  assertFolder(catalogView(db, catalogProjects(db, project)).folders, path);
}

const checkWords = new Intl.Segmenter(undefined, { granularity: 'word' });
const checkTerms = (text: string) => new Set([...checkWords.segment(wording(text))]
  .filter(term => term.isWordLike).map(term => term.segment));
function similarTo<T extends Pick<CatalogCheck, 'id' | 'text' | 'command'>>(
  definition: Pick<Definition, 'text' | 'command'>, checks: readonly T[],
) {
  const terms = checkTerms(definition.text);
  return checks.map(check => ({ check, score: [...checkTerms(check.text)].filter(term => terms.has(term)).length +
    (definition.command && definition.command === check.command ? 1 : 0) }))
    .filter(match => match.score > 0).sort((a, b) => b.score - a.score || a.check.id.localeCompare(b.check.id))
    .slice(0, 5).map(match => match.check);
}

export function similarCatalogChecks(db: DatabaseSync, project: string, definition: Pick<Definition, 'text' | 'command'>) {
  return similarTo(definition, catalogView(db, catalogProjects(db, project)).checks).map(suggestionOf);
}

function promotionSource({ id, scope, revision, definition: { text, when, pass, how } }: PromotionSource) {
  return { id, project: scope.id, projectName: scope.name, text, when, pass, how, revision };
}

function promotionCandidates(db: DatabaseSync, scopes: readonly Scope[], definition: Definition) {
  const visible = new Set(scopes.map(scope => scope.id));
  const other = allCatalogProjects(db).filter(scope => !visible.has(scope.id));
  const { entries } = catalogState(db, other);
  const eligible = [...entries.values()].flatMap(entry => entry.definition && !entry.link
    ? [promotionSource({ ...entry, definition: entry.definition })] : []);
  return similarTo({ text: definition.text }, eligible);
}

function checkSources(db: DatabaseSync, project: Scope, entries: readonly string[]): string[] {
  const ids = [...new Set(entries)];
  const exists = db.prepare("SELECT 1 FROM tasks WHERE external_id=? AND kind='task' AND project_task_id=?");
  for (const id of ids) if (!exists.get(id, project.uuid))
    throw new Problem(PROBLEM_CODE.invalidInput, 'A source must be a task of this project', { task: id });
  return ids;
}

function checkDuplicate(definition: Pick<Definition, 'text'>, checks: readonly CatalogCheck[], except?: string): void {
  const normalized = wording(definition.text);
  const duplicate = checks.find(check => check.id !== except && wording(check.text) === normalized);
  if (duplicate) throw new Problem(PROBLEM_CODE.conflict, 'Use the existing check with the same wording', { check: catalogLine(duplicate) });
}

function catalogChange(db: DatabaseSync, input: {
  actor: TaskActor; caller: Caller; at?: string; reason: () => number | null;
}) {
  const { actor, caller } = input;
  const at = input.at ?? now();
  const source = caller.kind === 'run' ? db.prepare('SELECT id FROM tasks WHERE external_id=?').get(caller.taskId) : null;
  const run = caller.kind === 'run' ? caller.runId : null;
  const insert = db.prepare(`INSERT INTO check_catalog_events(seq,project_task_id,entry,kind,definition,at,actor,source_task_id,run_id)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  let sequence = Number(db.prepare('SELECT coalesce(max(seq),0) AS seq FROM check_catalog_events').get()!.seq);
  const state: { lastEventSeq: number; lastHistorySeq: number | null } = { lastEventSeq: 0, lastHistorySeq: null };
  let reasonId: number | null | undefined;
  const reason = () => reasonId === undefined ? reasonId = input.reason() : reasonId;
  return { at, run, state, append(scope: Scope, event: CatalogEvent, id?: string) {
    const seq = ++sequence, entry = id ?? 'K' + seq;
    const previousSeq = Number(db.prepare('SELECT max(seq) AS seq FROM check_catalog_events WHERE entry=? AND project_task_id IS ?')
      .get(entry, scope.uuid)?.seq ?? 0);
    const currentReason = reason();
    insert.run(seq, scope.uuid, entry, event.kind, event.detail === null ? null : JSON.stringify(event.detail), at,
      JSON.stringify(actor), source?.id ?? null, run === null ? null : runNumber(run));
    state.lastEventSeq = seq;
    // Folder events keep the same history shape: their catalog event carries the folder's path and when.
    state.lastHistorySeq = recordCheckHistory(db, {
      eventSeq: seq, previousSeq: previousSeq === 0 ? null : previousSeq, entry, eventKind: event.kind,
      scope, at: Date.parse(at), actor, reasonId: currentReason,
    });
    return entry;
  } };
}
type CatalogChange = ReturnType<typeof catalogChange>;

function checkRevision(db: DatabaseSync, scope: Scope, expected: number): void {
  const received = catalogRevision(db, scope);
  if (received !== expected) throw new Problem(PROBLEM_CODE.conflict, 'The checks changed. Read the current revision with checklist list.',
    { project: scope.id, revision: received });
}

function saveFolders(change: CatalogChange, scope: Scope, path: string, owned: ReadonlyMap<string, Folder>,
  whenAt: (path: string) => string): void {
  for (const item of pathParts(path)) if (!owned.has(item))
    change.append(scope, { kind: 'folder', detail: { path: item, when: whenAt(item) } }, '/' + item);
}

function fitOf(input: Promote, entries: readonly PromotionSource[]): Map<string, string> {
  const fit = new Map<string, string>();
  for (const value of input.fit) {
    const [, id, revision, note] = /^(K[0-9]+)@([0-9]+)=(.+)$/u.exec(value)!;
    const entry = entries.find(source => source.id === id);
    if (!entry || fit.has(id!) || note!.trim().length > 500)
      throw new Problem(PROBLEM_CODE.invalidInput, 'Supply one --fit with a single line for each source check', { check: id });
    if (Number(revision) !== entry.revision)
      throw new Problem(PROBLEM_CODE.conflict, 'A source check changed. Compare its current definition and update --fit.',
        { check: promotionSource(entry) });
    fit.set(id!, note!.trim());
  }
  if (fit.size !== entries.length) throw new Problem(PROBLEM_CODE.invalidInput, 'Supply --fit with the read revision for every source check');
  return fit;
}

function promote(db: DatabaseSync, change: CatalogChange, project: Scope, input: Promote, caller: Caller) {
  const { entries, folders } = catalogState(db, allCatalogProjects(db));
  const sources = input.checks.map(id => {
    const source = entries.get(id);
    if (!source?.definition || source.scope.id === null || source.link)
      throw new Problem(PROBLEM_CODE.invalidInput, 'Promotion sources must be existing project checks that are not following a global check', { check: id });
    return { ...source, definition: source.definition };
  });
  const projects = new Set(sources.map(source => source.scope.id));
  if (projects.size !== sources.length)
    throw new Problem(PROBLEM_CODE.invalidInput, 'Use only one source check per project');
  if (caller.kind === 'run' && !projects.has(project.id))
    throw new Problem(PROBLEM_CODE.forbidden, 'A responsible Run must promote a source check from its own project');
  const sourceScopes = sources.map(source => catalogProjects(db, source.scope.id!));
  if (!input.to && sourceScopes.some(scopes => {
    const ancestors = new Set(scopes.map(scope => scope.id));
    return [...projects].every(id => ancestors.has(id));
  })) throw new Problem(PROBLEM_CODE.invalidInput, 'Use the parent project check for projects in the same ancestor chain');
  const fits = fitOf(input, sources);
  const first = sources[0]!;
  let globalId: string, globalDefinition: Definition;
  if (input.to) {
    const target = entries.get(input.to);
    if (!target?.definition || target.scope.id !== null)
      throw new Problem(PROBLEM_CODE.notFound, 'The global check does not exist', { check: input.to });
    if ([...entries.values()].some(entry => entry.scope.id === first.scope.id && entry.link?.global === target.id))
      throw new Problem(PROBLEM_CODE.conflict, 'This project already follows the global check', { check: target.id });
    globalId = target.id;
    globalDefinition = target.definition;
  } else {
    if (!input.path && sources.some(source => source.definition.path !== first.definition.path))
      throw new Problem(PROBLEM_CODE.invalidInput, 'Supply --path when the source paths differ');
    if (!input.how && sources.some(source => source.definition.how !== first.definition.how))
      throw new Problem(PROBLEM_CODE.invalidInput, 'Supply --how when the source methods differ');
    globalDefinition = { path: input.path ?? first.definition.path, text: input.text!, when: input.when!, pass: input.pass!,
      how: input.how ?? first.definition.how, from: [] };
    checkDuplicate(globalDefinition, [...entries.values()].flatMap(entry => entry.scope.id === null && entry.definition
      ? [storedCheck(entry, entry.definition, entry.revision)] : []));
    const globals = folders.get(globalScope.uuid) ?? new Map<string, Folder>();
    if (!globals.has(globalDefinition.path)) {
      const origin = sourceScopes.map(scopes => visibleFolders(scopes, folders))
        .find(paths => paths.has(globalDefinition.path));
      if (!origin) throw new Problem(PROBLEM_CODE.notFound, 'Choose a folder of the global checks or of a source project',
        { path: globalDefinition.path });
      saveFolders(change, globalScope, globalDefinition.path, globals, path => origin.get(path)!.when);
    }
    globalId = change.append(globalScope, { kind: 'promoted', detail: { ...globalDefinition,
      sources: sources.map(source => ({ check: source.id, revision: source.revision })), ...addedByAi(caller, input.source) && { auto: true as const } } });
  }
  for (const source of sources) {
    const { how, command } = source.definition;
    change.append(source.scope, { kind: 'followed', detail: { global: globalId, how, command, howText: fits.get(source.id)!,
      original: confirmationOf(source.definition), promoted: confirmationOf(globalDefinition) } }, source.id);
  }
  return globalId;
}

function override(db: DatabaseSync, change: CatalogChange, scopes: readonly Scope[], check: string, method: Partial<Method>, caller: Caller) {
  const project = scopes.at(-1)!;
  const { entries } = catalogState(db, scopes), resolved = catalogView(db, scopes).byId(check);
  if (!resolved?.global) throw new Problem(PROBLEM_CODE.notFound, 'The global check does not exist', { check });
  const global = resolved.global.check, current = [...entries.values()].find(entry => entry.scope === project && entry.link?.global === global);
  if (caller.kind === 'run' && (current || method.how !== undefined))
    throw new Problem(PROBLEM_CODE.forbidden, 'Only a person or the coordinator changes how this project verifies a check it follows, or sets its method');
  const merged = { how: method.how ?? resolved.how, command: method.command ?? resolved.command, howText: method.howText ?? resolved.howText };
  if (merged.how !== 'test' && method.command === undefined) delete merged.command;
  validateCheckMethod(merged);
  if (current) {
    if (current.method && current.method.how === merged.how && current.method.command === merged.command &&
        current.method.howText === merged.howText) return current.id;
    return change.append(project, { kind: 'overridden', detail: { ...merged, global } }, current.id);
  }
  return change.append(project, { kind: 'followed', detail: { ...merged, global,
    promoted: confirmationOf(entries.get(global)!.definition!) } });
}

function remove(db: DatabaseSync, change: CatalogChange, entry: Entry, kind: 'deleted' | 'unfollowed') {
  if (kind === 'unfollowed' && !entry.link)
    throw new Problem(PROBLEM_CODE.invalidInput, 'The check is not following a global check', { check: entry.id });
  // Deletion clears the link and definition together. A separate detach would expose the dormant local definition.
  if (kind === 'unfollowed' && entry.link)
    change.append(entry.scope, { kind: 'unfollowed', detail: { global: entry.link.global } }, entry.id);
  if (kind === 'deleted') change.append(entry.scope, { kind, detail: null }, entry.id);
  if (entry.scope.id === null) {
    const { entries } = catalogState(db, allCatalogProjects(db, { includeInactive: true }));
    for (const follower of entries.values()) if (follower.link?.global === entry.id)
      change.append(follower.scope, { kind: 'unfollowed', detail: { global: entry.id } }, follower.id);
  }
  return entry.id;
}

type ServerText = ReturnType<typeof serverText>;
/** The fields a change shows in History, in the order the check reads. */
const shownFields = ['text', 'when', 'pass', 'how', 'command', 'path'] as const;

/**
 * One line per field the change touched, each value cut so that the lines fit a History record. The full earlier wording
 * stays in the catalog's own events, which `checklist get` lists.
 */
function describeChange(t: ServerText, before: Definition, after: Definition): string | undefined {
  const labels = { text: t('server:checklistHistory.fields.text'), when: t('server:checklistHistory.fields.when'),
    pass: t('server:checklistHistory.fields.pass'), how: t('server:checklistHistory.fields.how'),
    command: t('server:checklistHistory.fields.command'), path: t('server:checklistHistory.fields.path') };
  const methods = { review: t('server:checklistHistory.how.review'), self: t('server:checklistHistory.how.self'),
    test: t('server:checklistHistory.how.test') };
  const shown = (definition: Definition, field: typeof shownFields[number]) =>
    field === 'how' ? methods[definition.how] : definition[field] ?? '';
  const fields = shownFields.filter(field => before[field] !== after[field]);
  if (!fields.length) return undefined;
  const lines = (limit: number) => fields.map(field => {
    const [old, next] = [shown(before, field), shown(after, field)];
    return t('server:checklistHistory.changedField',
      { field: labels[field], before: cut(old, next, limit), after: cut(next, old, limit) });
  }).join('\n');
  const whole = lines(Infinity);
  if (whole.length <= MAX_DETAIL_LENGTH) return whole;
  // Each value takes at most `limit` characters and two ellipses, so the frame plus the values stays within the limit.
  return lines(Math.max(1, Math.floor((MAX_DETAIL_LENGTH - lines(0).length) / (fields.length * 2)) - 2));
}
/** `value` cut to `limit` characters from a little before where it starts to differ from `other`, so the change shows. */
function cut(value: string, other: string, limit: number): string {
  if (value.length <= limit) return value;
  let same = 0;
  while (same < value.length && value[same] === other[same]) same++;
  const start = Math.max(0, Math.min(same - 20, value.length - limit));
  return (start ? '…' : '') + value.slice(start, start + limit) + (start + limit < value.length ? '…' : '');
}

export function writeCatalog(root: string, projectId: string, expectedRevision: number, input: CatalogWrite,
  actor: TaskActor, caller: Caller, opId: string) {
  return withControlWrite(root, (tx, db) => {
    const scopes = catalogProjects(db, projectId), project = scopes.at(-1)!;
    const { folders, entries } = catalogState(db, scopes);
    const target = 'check' in input && input.check !== undefined ? entries.get(input.check) : undefined;
    const scope = input.kind === 'promoted' || (input.kind === 'changed' || input.kind === 'deleted') && target?.scope.id === null
      ? globalScope : project;
    if (input.kind === 'changed' && scope.id === null && caller.kind === 'run')
      throw new Problem(PROBLEM_CODE.forbidden, 'A person or the coordinator changes global checks', { check: input.check });
    const owned = folders.get(scope.uuid) ?? new Map<string, Folder>();
    checkRevision(db, scope, expectedRevision);
    const at = now();
    const reason = validateChangeReason(caller, input.reason);
    const change = catalogChange(db, { actor, caller, at, reason: () => saveChangeReason(db, {
      at: Date.parse(at), actor, kind: 'check', reason,
    }) });
    const t = caller.kind === 'run' ? serverText(savedHistoryLocale(root)) : undefined;
    /** What a Run's change records in its Task's History. */
    let record: { title: string; description: string } | undefined;
    let entry: string;
    let suggestions: { checks?: ReturnType<typeof listChecks>['checks']; similar?: ReturnType<typeof similarCatalogChecks>;
      promotionCandidates?: ReturnType<typeof promotionCandidates> } = {};
    switch (input.kind) {
      case 'promoted':
        entry = promote(db, change, project, input.input, caller);
        if (t) record = { title: t('server:checklistHistory.globalLinked', { entry }), description: input.input.text ?? entry };
        break;
      case 'followed': {
        // A project check of its own comes to follow the global check, keeping its wording as how it verifies it.
        if (input.check !== undefined && input.to !== undefined) {
          const source = entries.get(input.check);
          if (source?.scope.id !== project.id) throw new Problem(PROBLEM_CODE.notFound, 'Check does not exist in the selected project', { check: input.check },
            { reason: { kind: 'check_does_not_exist' } });
          entry = promote(db, change, project, { checks: [input.check], to: input.to,
            fit: [`${input.check}@${source.revision}=${input.method.howText!}`] }, caller);
          if (t) record = { title: t('server:checklistHistory.globalLinked', { entry }), description: entry };
        } else entry = override(db, change, scopes, (input.to ?? input.check)!, input.method, caller);
        break;
      }
      case 'folder': {
        const parent = pathParent(input.path), visible = visibleFolders(scopes, folders);
        assertFolder(visible, parent);
        if (caller.kind === 'run' && owned.has(input.path))
          throw new Problem(PROBLEM_CODE.forbidden, 'A person or the coordinator changes existing folders');
        entry = input.path;
        if (owned.get(input.path)?.when === input.when) break;
        if (parent) saveFolders(change, scope, parent, owned, path => visible.get(path)!.when);
        change.append(scope, { kind: 'folder', detail: { path: input.path, when: input.when } }, '/' + input.path);
        break;
      }
      case 'deleted': case 'unfollowed': case 'changed': {
        if (!target || target.scope !== scope || !(target.definition || target.link))
          throw new Problem(PROBLEM_CODE.notFound, 'Check does not exist in the selected project', { check: input.check },
            { reason: { kind: 'check_does_not_exist' } });
        if (input.kind !== 'changed') {
          entry = remove(db, change, target, input.kind);
          break;
        }
        if (target.link) throw new Problem(PROBLEM_CODE.conflict, 'Edit the global definition, or use checklist follow for verification',
          { check: target.id, global: target.link.global });
        const definition = { ...target.definition!, ...input.definition };
        if (input.definition.how && input.definition.how !== 'test' && input.definition.command === undefined) delete definition.command;
        if (scope.id !== null) {
          validateCheckMethod(definition);
          definition.from = checkSources(db, scope, definition.from);
        } else if (input.definition.command !== undefined || input.definition.from !== undefined) {
          throw new Problem(PROBLEM_CODE.invalidInput, 'A global check defines the method. Supply project commands with checklist follow.');
        }
        const visible = catalogView(db, scope.id === null ? [scope] : scopes);
        assertFolder(visible.folders, definition.path);
        checkDuplicate(definition, visible.checks, target.id);
        entry = target.id;
        if (isDeepStrictEqual(definition, target.definition)) break;
        saveFolders(change, scope, definition.path, owned, path => visible.folders.get(path)!.when);
        entry = change.append(scope, { kind: 'changed', detail: definition }, target.id);
        // It shows what it replaced, so that the person can have it put back.
        if (t) {
          const description = describeChange(t, target.definition!, definition);
          if (description) record = { title: t('server:checklistHistory.catalogChanged', { entry }), description };
        }
        break;
      }
      case 'added': {
        const visible = catalogView(db, scopes), definition = { ...input.definition };
        validateCheckMethod(definition);
        assertFolder(visible.folders, definition.path);
        checkDuplicate(definition, visible.checks);
        definition.from = checkSources(db, scope, definition.from);
        const similar = similarTo(definition, visible.checks).map(suggestionOf);
        const candidates = promotionCandidates(db, scopes, definition);
        saveFolders(change, scope, definition.path, owned, path => visible.folders.get(path)!.when);
        entry = change.append(scope, { kind: 'added', detail: { ...definition, ...addedByAi(caller, input.source) && { auto: true as const } } });
        if (t) record = { title: t('server:checklistHistory.catalogAdded', { entry }), description: definition.text };
        suggestions = { checks: listChecks(db, projectId, { under: definition.path }).checks.slice(0, 15),
          similar, promotionCandidates: candidates };
        break;
      }
    }
    if (record && caller.kind === 'run')
      new TaskTransition().appendRecord(tx, caller.taskId, { id: opId, at: change.at, kind: 'reported', actor, ...record,
        fromState: null, toState: null, runId: caller.runId });
    return { project: scope.id, revision: catalogRevision(db, scope), entry, ...suggestions };
  });
}

/** A planning pass shares the catalog view and duplicate index for all affected checks in each project. */
export function checkRestoreCatalog(db: DatabaseSync) {
  const activeProject = db.prepare("SELECT 1 FROM tasks WHERE id=? AND kind='project' AND lifecycle='active'");
  const contexts = new Map<string | null, {
    active: boolean;
    folders: ReturnType<typeof catalogView>['folders'];
    definitions: Map<string, Set<string>>;
    entries: ReturnType<typeof catalogState>['entries'];
  }>();
  let globalFollowers: Set<string> | undefined;
  const context = (scope: Scope) => {
    const cached = contexts.get(scope.id);
    if (cached) return cached;
    const scopes = scope.id === null ? [globalScope] : catalogProjects(db, scope.id);
    const view = catalogView(db, scopes);
    const definitions = new Map<string, Set<string>>();
    for (const check of view.checks) {
      const text = wording(check.text);
      const ids = definitions.get(text) ?? new Set<string>();
      ids.add(check.id);
      definitions.set(text, ids);
    }
    const result = { active: scope.uuid === null || !!activeProject.get(scope.uuid),
      folders: view.folders, entries: view.entries, definitions };
    contexts.set(scope.id, result);
    return result;
  };
  const sourceTask = db.prepare("SELECT 1 FROM tasks WHERE external_id=? AND kind='task' AND project_task_id=?");
  return {
    current(scope: Scope, entry: string) { return context(scope).entries.get(entry); },
    global(entry: string) { return context(globalScope).entries.get(entry); },
    problem(scope: Scope, entry: string, snapshot: CheckSnapshot): string | null {
      const catalog = context(scope);
      if (!catalog.active) return 'project_missing';
      try {
        if (snapshot.link) {
          if (scope.uuid === null) return 'invalid_link';
          validateCheckMethod(snapshot.method ?? snapshot.link);
          const global = catalog.entries.get(snapshot.link.global);
          if (!global?.definition || global.scope.uuid !== null) return 'global_check_missing';
          for (const registration of catalog.entries.values()) {
            if (registration.id !== entry && registration.scope.uuid === scope.uuid && registration.link?.global === global.id)
              return 'duplicate_link';
          }
        } else if (scope.uuid === null && !snapshot.definition) {
          globalFollowers ??= new Set([...catalogState(db, allCatalogProjects(db, { includeInactive: true })).entries.values()]
            .flatMap(registration => registration.link ? [registration.link.global] : []));
          // Removing a followed global check would also remove its followers' individual settings.
          if (globalFollowers.has(entry)) return 'check_has_followers';
        }
        if (snapshot.definition) {
          if (scope.uuid !== null) validateCheckMethod(snapshot.definition);
          assertFolder(catalog.folders, snapshot.definition.path);
          if (!snapshot.link && [...catalog.definitions.get(wording(snapshot.definition.text)) ?? []].some(id => id !== entry))
            return 'duplicate_check';
          if (scope.uuid !== null)
            for (const source of snapshot.definition.from) if (!sourceTask.get(source, scope.uuid)) return 'source_task_missing';
        }
        return null;
      } catch (error) {
        if (error instanceof Problem) return 'invalid_check';
        throw error;
      }
    },
  };
}

/** Validate selected checks at one read point, then append their restored snapshots in the caller's write. */
export function appendRestoredChecks(db: DatabaseSync, input: {
  checks: readonly { entry: string; scope: Scope; snapshot: CheckSnapshot }[];
  actor: TaskActor;
  at: string;
  reasonId: number | null;
}): Map<string, number> {
  const applied = new Map<string, number>();
  if (!input.checks.length) return applied;
  const catalog = checkRestoreCatalog(db);
  const names = new Set<string>(), links = new Set<string>();
  for (const { entry, scope, snapshot } of input.checks) {
    const problem = catalog.problem(scope, entry, snapshot);
    if (problem !== null)
      throw new Problem(PROBLEM_CODE.conflict, 'This check cannot be restored safely', { check: entry, reason: problem },
        { reason: { kind: 'check_restore_refused' } });

    if (snapshot.link || snapshot.definition) {
      const key = JSON.stringify([scope.id, snapshot.link?.global ?? wording(snapshot.definition!.text)]);
      const used = snapshot.link ? links : names;
      if (used.has(key))
        throw new Problem(PROBLEM_CODE.conflict, 'The selected checks cannot be restored together', { check: entry },
          { reason: { kind: 'checks_restore_conflict' } });
      used.add(key);
    }
  }
  const change = catalogChange(db, { actor: input.actor, caller: { kind: 'human' }, at: input.at, reason: () => input.reasonId });
  for (const { entry, scope, snapshot } of input.checks) {
    change.append(scope, { kind: 'restored', detail: snapshot }, entry);
    if (change.state.lastHistorySeq === null) throw new Error('Restored check event was not indexed');
    applied.set(entry, change.state.lastHistorySeq);
  }
  return applied;
}
