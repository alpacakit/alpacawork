import type { Caller } from '@alpacawork/contract/command-access';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { DatabaseSync, SQLOutputValue, StatementSync } from 'node:sqlite';
import { Problem, PROBLEM_CODE, parseInput } from '@alpacawork/core';
import {
  FILE_CHANGE_KINDS, gitLineKey, isCommitRef, changeCursor, modelRuleKeySchema, historyListInputSchema, historyRestoreApplySchema, historyRestoreInputSchema, historySummaryInputSchema, historyUnreadInputSchema,
  type ChangeHistoryKind, type ChangeHistoryScope, type HistoryDetail, type HistoryEntry, type HistoryList, type HistoryListInput, type HistoryMaker, type HistoryRead, type HistoryReadInput,
  type HistorySummary, type HistorySummaryInput, type HistoryUnreadInput, type ModelRuleEdit, type ModelRuleKey, type HistoryRestoreApply, type HistoryRestoreInput, type HistoryRestorePlan, type HistoryRestoreResult, type HistoryUndoState, type HistoryValue,
} from '@alpacawork/contract';
import {
  bundleLimits, bundleVersionSummaries, bundleWhen, readBundleAutomation, restoreBundleAutomation, runnableConfig, type SavedVersion,
} from '../automations/bundle-store.js';
import { readAiInstructions } from '../automations/ai-instructions.js';
import type { AutomationOrigin } from '@alpacawork/raw/automation';
import { calendar } from '../analysis/calendar.js';
import { automationMadeTaskIds, automationsBehind } from '../automations/automation-task-records.js';
import { readGroup, RECORD_KINDS, type StoredGroup } from './change-groups.js';
import { appendRestoredChecks, checkRestoreCatalog, checkStanding } from './check-catalog.js';
import { checkFieldsReader, checkSnapshotsAt, registeredCheck, type CheckFields, type CheckSnapshot, type Folder, type Scope } from './check-catalog-state.js';
import {
  readApprovalVersion, readAutomationStateVersion, readStoredChangeReason, saveChangeReason, validateChangeReason,
  type AutomationStateVersion, type CanReadHistory,
} from './change-history-record.js';
import { shownFiles } from './change-exclusions.js';
import { fileTest, type FileTest } from './file-tests.js';
import { commitTitle, commitUrl, pullRequestReference } from '../git-references.js';
import { policyTextOf, readPolicy, writePolicy } from './policies.js';
import { taskTreeIds } from './task-store.js';
import { ModelRules, modelRuleRestoration } from './model-rules.js';
import { readAgentsSettings } from '../agents-settings.js';
import type { ControlTx } from './task-transition.js';

type Row = Record<string, SQLOutputValue>;
type HistoryAction = HistoryEntry['action'];
type PlanItem = HistoryRestorePlan['items'][number];

/** The recorded rows, each with its task's present title, its mark while the reader has yet to open it, and why alpacawork made it, if it did so by itself. */
const ENTRIES = `(SELECT c.*,(SELECT t.title FROM tasks t WHERE t.external_id=c.task) AS task_title,(SELECT u.mark FROM change_unread u WHERE u.seq=c.seq) AS unread,
  g.remote AS git_remote,g.merge_sha AS git_merge_sha,v.deliverable_id AS git_deliverable,v.number AS git_deliverable_version,
  (SELECT r.body FROM change_reasons r WHERE r.id=c.reason_id AND r.source='system') AS system_reason FROM change_history c LEFT JOIN git_refs g ON c.kind='git' AND g.ref=c.target_id
  LEFT JOIN deliverable_versions v ON v.id=c.deliverable_version_id)`;

function mapEntries(db: DatabaseSync, rows: readonly Row[]): HistoryEntry[] {
  const changes = checkChanges(db, rows);
  const writers = db.prepare(`SELECT w.seq,w.actor,w.task,(SELECT t.title FROM tasks t WHERE t.external_id=w.task) AS task_title
    FROM json_each(?) j JOIN change_times w ON w.seq=j.value GROUP BY w.seq,w.actor,w.task ORDER BY min(w.started_at)`)
    .all(JSON.stringify(rows.filter(row => FILE_KINDS.has(String(row.kind))).map(row => row.seq)));
  const madeBy = automationsBehind(db, new Set([...rows, ...writers].flatMap(({ task }) => typeof task === 'string' ? [task] : [])));
  return rows.map(row => ({ ...mapEntry(row, changes.get(row), madeBy), ...row.kind === 'git' && gitFacts(db, row), writers: writers.filter(({ seq }) => seq === row.seq).map(writer => mapMaker(writer, madeBy)) }));
}
const FILE_KINDS: ReadonlySet<string> = new Set(FILE_CHANGE_KINDS);
const mapMaker = (row: Row, madeBy: ReadonlyMap<string, AutomationOrigin>): HistoryMaker => ({
  actor: row.actor === null || row.actor === undefined ? null : String(row.actor),
  task: row.task === null || row.task === undefined ? null : String(row.task),
  taskTitle: typeof row.task_title === 'string' ? row.task_title : null,
  madeBy: madeBy.get(String(row.task)) ?? null,
});
const mapEntry = (row: Row, check: CheckChange | undefined, madeBy: ReadonlyMap<string, AutomationOrigin>): Omit<HistoryEntry, 'writers'> => ({
  seq: Number(row.seq),
  at: Number(row.at),
  target: { kind: String(row.kind) as ChangeHistoryKind, id: String(row.target_id) },
  project: row.project === null || row.project === undefined ? null : String(row.project),
  title: String(row.title),
  action: String(row.action) as HistoryAction,
  ...mapMaker(row, madeBy),
  minor: Number(row.minor) === 1,
  unread: row.unread === null ? null : Number(row.unread),
  check: check ? { folder: check.path.split('/').find(Boolean) ?? null } : null,
  workCopy: row.work_copy === null || row.work_copy === undefined ? null : String(row.work_copy),
  git: null,
  files: null, fileNames: [], changes: null, reason: typeof row.system_reason === 'string' ? { source: 'system', text: row.system_reason } : null,
});

/**
 * What is known of the commit or pull request a Git entry is about, the same whichever entry shows it. One recorded
 * without its title takes the newest another record knows, or else goes by its number or short SHA.
 */
function gitFacts(db: DatabaseSync, row: Row): Pick<HistoryEntry, 'title' | 'git'> {
  const ref = String(row.target_id), own = String(row.title);
  const recorded = {
    branch: row.git_branch === null ? null : String(row.git_branch),
    deliverable: row.git_deliverable === null ? null
      : { id: `D${Number(row.git_deliverable)}`, version: Number(row.git_deliverable_version), part: String(row.deliverable_part) },
  };
  if (row.action === 'uncommitted') return { title: own, git: { url: null, merged: false, titled: true, ...recorded } };
  const commit = isCommitRef(ref), pull = commit ? null : pullRequestReference(ref), bare = pull ? pull.title : commitTitle(ref);
  // A commit saved before its subject was kept is titled by its SHA after a word for it.
  const known = (title: string) => pull ? title !== bare : !title.endsWith(bare);
  const title = known(own) ? own : db.prepare("SELECT title FROM change_history WHERE kind='git' AND target_id=? ORDER BY seq DESC").all(ref)
    .map(other => String(other.title)).find(known);
  return { title: title ?? bare, git: {
    url: pull ? pull.url : commitUrl(row.git_remote as string | null, ref),
    merged: !commit && (row.action === 'merged' || row.git_merge_sha !== null), titled: title !== undefined, ...recorded,
  } };
}

function historyRow(db: DatabaseSync, seq: number): Row {
  const row = db.prepare(`SELECT * FROM ${ENTRIES} WHERE seq=?`).get(seq);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Change history entry does not exist', { seq },
    { reason: { kind: 'change_history_entry_does_not_exist' } });
  return row;
}

function versionIdValue(value: SQLOutputValue | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

// ---------------------------------------------------------------------------
// Reading the timeline

/** A row names the task that made it by its number and title, so either finds it. */
const NAMED_BY_TASK = '(instr(lower(task),lower(?))>0 OR instr(lower(task_title),lower(?))>0)';

/**
 * The test of a file `f` being at one of the places, or in one. Every row asked about brings few files and looks them up
 * by itself, so a read costs what it returns, however much the places have collected and however many there are.
 */
const inPlaces = (db: DatabaseSync, places: readonly string[]): FileTest => fileTest(db, 'change_in_places', JSON.stringify(places), (path, given) => {
  if (asked.given !== given) asked = { given, places: new Set(JSON.parse(given) as string[]) };
  for (let at = path; at; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) if (asked.places.has(at)) return true;
  return false;
});
/** The places last asked about, which one query asks of file after file. */
let asked = { given: '[]', places: new Set<string>() };

/** Where the files a read is about are: the places of the group it is of. */
export type GroupPlaces = (group: StoredGroup) => string[];

/**
 * The conditions for what a read is about, shared by the list and its summary so the two count the same rows. Each scope
 * that names tasks takes their subtrees. What is not committed yet is no record, and shows only in a group. An entry about
 * files shows while the rules of the history leave one of them in. `shown` tests one file of an entry that is shown.
 */
function historyScope(db: DatabaseSync, scope: ChangeHistoryScope & { project?: string; group?: number }, placesOf: GroupPlaces = () => []) {
  const where: string[] = [];
  const params: Array<string | number> = [];
  const left = shownFiles(db);
  let shown = left;
  if (scope.group === undefined) where.push("action<>'uncommitted'");
  else {
    const group = readGroup(db, scope.group);
    const inside = inPlaces(db, placesOf(group));
    shown = left ? { test: `${inside.test} AND ${left.test}`, params: [...inside.params, ...left.params] } : inside;
    where.push(`(kind IN (SELECT value FROM json_each(?)) OR EXISTS (SELECT 1 FROM change_files f WHERE f.seq=h.seq AND ${shown.test})
      OR kind='git' AND action<>'uncommitted' AND EXISTS (SELECT 1 FROM git_ref_files f WHERE f.ref=h.target_id AND ${shown.test}))`);
    params.push(JSON.stringify(group.records.flatMap(record => RECORD_KINDS[record])), ...shown.params, ...shown.params);
  }
  if (left) for (const [files, at] of [['change_files', 'f.seq=h.seq'], ['git_ref_files', 'f.ref=h.target_id']] as const) {
    const some = (test: string) => `EXISTS (SELECT 1 FROM ${files} f WHERE ${at} AND ${test})`;
    where.push(`(${files === 'git_ref_files' ? "kind<>'git' OR action='uncommitted' OR " : ''}NOT ${some('1')} OR ${some(left.test)})`);
    params.push(...left.params);
  }
  // A group is the workspace's, so what belongs to no project shows in it whichever project is chosen.
  if (scope.project !== undefined) { where.push(scope.group === undefined ? 'project=?' : '(project=? OR project IS NULL)'); params.push(scope.project); }
  if (scope.taskProject !== undefined) {
    where.push(`task IN (SELECT t.external_id FROM tasks t JOIN tasks p ON p.id=coalesce(t.project_task_id,t.id) WHERE p.external_id=?)`);
    params.push(scope.taskProject);
  }
  if (scope.kind !== undefined) { where.push('kind=?'); params.push(scope.kind); }
  if (scope.target !== undefined) { where.push('target_id=?'); params.push(scope.target); }
  const taskSets = [
    ...scope.taskTree === undefined ? [] : [[scope.taskTree]],
    ...scope.madeBy === undefined ? [] : [automationMadeTaskIds(db, scope.madeBy, scope.madeByRun)],
  ];
  for (const roots of taskSets) {
    where.push('task IN (SELECT value FROM json_each(?))');
    params.push(JSON.stringify(taskTreeIds(db, roots)));
  }
  return { where, params, shown };
}

const NAMES = 3;
/** Which of the files that are shown each entry is about. Those of a commit are told in a group, which picked it for them. */
function withFiles(db: DatabaseSync, entries: HistoryEntry[], shown: FileTest | null, inGroup: boolean): HistoryEntry[] {
  const { test, params } = shown ?? { test: '1', params: [] };
  const own = db.prepare(`SELECT count(*) AS total FROM change_files f WHERE f.seq=? AND ${test}`);
  const names = db.prepare(`SELECT path FROM change_files f WHERE f.seq=? AND ${test} ORDER BY path LIMIT ?`);
  const git = inGroup && {
    own: db.prepare(`SELECT count(*) AS total FROM git_ref_files f WHERE f.ref=? AND ${test}`),
    names: db.prepare(`SELECT path FROM git_ref_files f WHERE f.ref=? AND ${test} ORDER BY path LIMIT ?`),
  };
  const files = (from: { own: StatementSync; names: StatementSync }, key: number | string, itself?: string) => ({
    files: Number(from.own.get(key, ...params)!.total),
    fileNames: from.names.all(key, ...params, NAMES).map(row => String(row.path)).filter(path => path !== itself).map(path => basename(path)),
  });
  return entries.map(entry => {
    if (entry.action === 'uncommitted') return { ...entry, ...files({ own, names }, entry.seq) };
    if (entry.target.kind === 'skill' || entry.target.kind === 'file') return { ...entry, ...files({ own, names }, entry.seq, entry.target.id) };
    return entry.target.kind === 'git' && git ? { ...entry, ...files(git, entry.target.id) } : entry;
  });
}

/** How much of a reason a list gives: a line of it. */
const REASON_START = 200;
function reasonStart(db: DatabaseSync, reasonId: SQLOutputValue | undefined, canRead: CanReadHistory): HistoryEntry['reason'] {
  if (typeof reasonId !== 'number') return null;
  const reason = readStoredChangeReason(db, reasonId, canRead);
  return reason.status === 'recorded' ? { source: reason.source, text: [...reason.text].slice(0, REASON_START).join('') } : null;
}

const whereClause = (where: readonly string[]) => where.length ? 'WHERE ' + where.join(' AND ') : '';

const ENTRY_COLUMNS = 'seq,at,kind,target_id,project,title,action,actor,task,task_title,minor,unread,work_copy,git_remote,git_merge_sha,git_branch,git_deliverable,git_deliverable_version,deliverable_part,reason_id,system_reason,before_check_seq,after_check_seq';

/** How many of the latest changes a summary names. */
const SUMMARY_LATEST = 3;

export function summarizeChangeHistory(db: DatabaseSync, input: HistorySummaryInput): HistorySummary {
  const { timeZone, ...scope } = parseInput(historySummaryInputSchema, input);
  const { where, params } = historyScope(db, scope);
  const settings = Number(db.prepare(`SELECT count(*) AS total FROM change_history h ${whereClause([...where, "kind<>'git'"])}`)
    .get(...params)!.total);
  const refs = db.prepare(`SELECT task,target_id,work_copy,at FROM change_history h ${whereClause([...where, "kind='git'"])}`).all(...params);
  // As many as the list has lines: each setting change, and each line the Git entries make on each day.
  const day = calendar(timeZone);
  const gitLines = new Set(refs.map(row =>
    `${gitLineKey({ task: row.task as string | null, workCopy: row.work_copy as string | null, targetId: String(row.target_id) })} ${day(Number(row.at))}`)).size;
  // A pull request or commit is counted once however often it was recorded, as the list names it.
  const git = new Set(refs.map(row => String(row.target_id))).size;
  const latest = db.prepare(`SELECT ${ENTRY_COLUMNS} FROM ${ENTRIES} h ${whereClause([...where, "kind<>'git'"])}
    ORDER BY at DESC,seq DESC LIMIT ?`).all(...params, SUMMARY_LATEST);
  return { lines: settings + gitLines, settings, git, latest: mapEntries(db, latest) };
}

export function listChangeHistory(db: DatabaseSync, input: HistoryListInput, placesOf: GroupPlaces = () => [],
  canRead: CanReadHistory = () => false): HistoryList {
  const parsed = parseInput(historyListInputSchema, input);
  const { where, params, shown } = historyScope(db, parsed, placesOf), inGroup = parsed.group !== undefined;
  const query = parsed.q;
  if (query) {
    if ([...query].length >= 3 && !query.includes('\0')) {
      where.push(`(seq IN (SELECT rowid FROM change_history_search WHERE change_history_search MATCH ?) OR ${NAMED_BY_TASK})`);
      params.push('"' + query.replaceAll('"', '""') + '"', query, query);
    } else {
      // The trigram index cannot match one- or two-character titles and PR numbers.
      where.push(`(${NAMED_BY_TASK} OR EXISTS (SELECT 1 FROM change_history_search_terms s WHERE s.seq=h.seq
        AND (instr(lower(s.title),lower(?))>0 OR instr(lower(s.target_id),lower(?))>0
          OR instr(lower(s.git_branch),lower(?))>0)))`);
      params.push(query, query, query, query, query);
    }
  }
  if (parsed.from !== undefined) { where.push('at>=?'); params.push(parsed.from); }
  if (parsed.to !== undefined) { where.push('at<?'); params.push(parsed.to); }
  if (parsed.before !== undefined) {
    const [at, seq] = parsed.before.split(':').map(Number);
    where.push('(at,seq)<(?,?)');
    params.push(at!, seq!);
  }
  const sql = `SELECT ${ENTRY_COLUMNS} FROM ${ENTRIES} h ${whereClause(where)} ORDER BY at DESC,seq DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...params, parsed.limit + 1);
  const hasMore = rows.length > parsed.limit;
  const page = hasMore ? rows.slice(0, parsed.limit) : rows;
  const entries = mapEntries(db, page).map((entry, index) => inGroup ? { ...entry, reason: reasonStart(db, page[index]!.reason_id, canRead) } : entry);
  const last = entries.at(-1);
  const newest = db.prepare('SELECT max(mark) AS mark FROM change_unread').get()!.mark;
  return { entries: withFiles(db, entries, shown, inGroup), nextBefore: hasMore ? changeCursor(last!) : null, through: newest === null ? null : Number(newest) };
}

/** What a list holds that is unread: read from the marks, which are few however long the history is. */
function unreadOf(db: DatabaseSync, scope: Parameters<typeof historyScope>[1], placesOf: GroupPlaces) {
  const { where, params } = historyScope(db, scope, placesOf);
  return { from: 'change_unread u CROSS JOIN change_history h ON h.seq=u.seq', where, params };
}

export function hasUnreadBefore(db: DatabaseSync, input: HistoryUnreadInput, placesOf: GroupPlaces): boolean {
  const { to, ...scope } = parseInput(historyUnreadInputSchema, input);
  const { from, where, params } = unreadOf(db, scope, placesOf);
  return db.prepare(`SELECT 1 FROM ${from} ${whereClause([...where, 'at<?'])} LIMIT 1`).get(...params, to) !== undefined;
}

/**
 * Takes away the marks of what was read, and gives them back. What came or changed after the reader read it has a newer
 * mark, and stays unread; put back, an older mark leaves that one standing.
 */
export function readChanges(db: DatabaseSync, input: HistoryReadInput, placesOf: GroupPlaces): HistoryRead {
  if ('unread' in input) {
    db.prepare(`INSERT INTO change_unread(mark,seq) SELECT j.value->>'mark',h.seq FROM json_each(?) j
      JOIN change_history h ON h.seq=j.value->>'seq' WHERE true ON CONFLICT DO NOTHING`).run(JSON.stringify(input.unread));
    return { read: [] };
  }
  const taken = (marks: string, params: Array<string | number>) => ({
    read: db.prepare(`DELETE FROM change_unread WHERE mark IN (${marks}) RETURNING seq,mark`).all(...params)
      .map(({ seq, mark }) => ({ seq: Number(seq), mark: Number(mark) })),
  });
  if ('marks' in input) return taken('SELECT value FROM json_each(?)', [JSON.stringify(input.marks)]);
  const { from, where, params } = unreadOf(db, input.list, placesOf);
  return taken(`SELECT mark FROM ${from} ${whereClause([...where, 'mark<=?'])}`, [...params, input.through]);
}

function checkFieldsChanges(before: CheckFields | null, after: CheckFields | null): HistoryValue[] {
  const changes: HistoryValue[] = [];
  const push = (label: HistoryValue['label'], oldValue: string | null, newValue: string | null) => {
    if (oldValue !== newValue) changes.push({ label, before: oldValue, after: newValue });
  };
  push('text', before?.text ?? null, after?.text ?? null);
  push('path', before?.path ?? null, after?.path ?? null);
  push('when', before?.when ?? null, after?.when ?? null);
  push('pass', before?.pass ?? null, after?.pass ?? null);
  push('how', before?.how ?? null, after?.how ?? null);
  push('command', before?.command ?? null, after?.command ?? null);
  push('howText', before?.howText ?? null, after?.howText ?? null);
  return changes;
}

type AutomationVersionSummary = ReturnType<typeof bundleVersionSummaries>[number];

function automationVersionLabels(db: DatabaseSync, uuid: string) {
  const versions = new Map(bundleVersionSummaries(db, uuid).map(version => [version.digest, version]));
  return (digest: string | null | undefined) => digest == null ? undefined : versions.get(digest);
}

function automationVersionChange(label: 'savedVersion' | 'liveVersion',
  before: AutomationVersionSummary | undefined, after: AutomationVersionSummary | undefined): HistoryValue | null {
  if (before?.digest === after?.digest) return null;
  return {
    label, before: before ? String(before.number) : null, after: after ? String(after.number) : null,
    ...(before && { beforeSavedAt: before.savedAt }),
    ...(after && { afterSavedAt: after.savedAt }),
  };
}

/**
 * What a saved version's code declares, one value per history field, in the order the automation's own
 * page has them. Structured values are JSON that the screen words.
 * A version whose code names no time zone shows the workspace's, as it runs.
 * It reads only these, since a version saved under an earlier contract can lack what running one needs.
 */
function automationVersionValues(db: DatabaseSync, root: string, uuid: string, digest: string) {
  const row = db.prepare('SELECT config,docs FROM automation_versions WHERE automation_id=? AND digest=?').get(uuid, digest);
  if (!row) throw new Error(`Automation version is missing: ${digest}`);
  const config = runnableConfig(root, JSON.parse(String(row.config)) as SavedVersion['config']);
  const { condition, run } = JSON.parse(String(row.docs)) as SavedVersion['docs'];
  const said = (doc: typeof condition) => doc && [doc.summary, doc.body].filter(Boolean).join('\n\n');
  const ai = Object.values(config.uses?.ai ?? {}), coordinator = Boolean(config.uses?.coordinator), destinations = config.uses?.destinations ?? [];
  return {
    trigger: JSON.stringify({ when: bundleWhen(config, null), timezone: config.timezone }),
    condition: said(condition),
    run: said(run),
    ai: ai.length ? JSON.stringify(ai) : null,
    destinations: destinations.length ? destinations.join('\n') : null,
    coordinator: coordinator ? 'true' : null,
    limits: JSON.stringify(bundleLimits(config)),
  } satisfies Partial<Record<HistoryValue['label'], string | null>>;
}

const automationCode = (db: DatabaseSync, digest: string) =>
  String(db.prepare('SELECT files FROM automation_bundles WHERE digest=?').get(digest)!.files);

/** What a version's code tells AI, each text under what its call is for. */
function automationInstructions(code: string): string | null {
  const told = readAiInstructions(JSON.parse(code) as SavedVersion['files']);
  return told.length ? told.map(({ purpose, text }) => purpose ? `[${purpose}]\n${text}` : text).join('\n\n') : null;
}

/**
 * `live`: which version runs and how a new one is approved are told too; `code`: so are the whole code, which is long,
 * and what it tells AI, which takes reading all of it.
 */
function automationChanges(db: DatabaseSync, root: string, uuid: string, versions: ReturnType<typeof automationVersionLabels>,
  beforeState: AutomationStateVersion | null, afterState: AutomationStateVersion | null, told: { live: boolean; code: boolean }): HistoryValue[] {
  const effective = (state: AutomationStateVersion | null) => state && !state.deleted ? state : null;
  const before = effective(beforeState), after = effective(afterState);
  const beforeValues = before && automationVersionValues(db, root, uuid, before.latest);
  const afterValues = after && automationVersionValues(db, root, uuid, after.latest);
  const changes: HistoryValue[] = [];
  const push = (label: HistoryValue['label'], oldValue: string | null, newValue: string | null) => {
    if (oldValue !== newValue) changes.push({ label, before: oldValue, after: newValue });
  };
  push('name', before?.name ?? null, after?.name ?? null);
  const code = told.code && before?.latest !== after?.latest
    ? { before: before && automationCode(db, before.latest), after: after && automationCode(db, after.latest) } : null;
  for (const label of ['trigger', 'condition', 'run'] as const) push(label, beforeValues?.[label] ?? null, afterValues?.[label] ?? null);
  if (code) push('instructions', code.before && automationInstructions(code.before), code.after && automationInstructions(code.after));
  for (const label of ['ai', 'destinations', 'coordinator', 'limits'] as const)
    push(label, beforeValues?.[label] ?? null, afterValues?.[label] ?? null);
  if (code) push('code', code.before, code.after);
  const saved = automationVersionChange('savedVersion', versions(before?.latest), versions(after?.latest));
  if (saved) changes.push(saved);
  if (told.live) {
    push('editApproval', before?.editApproval ?? null, after?.editApproval ?? null);
    const live = automationVersionChange('liveVersion', versions(before?.live), versions(after?.live));
    if (live) changes.push(live);
  }
  return changes;
}

/** The projects whose agents a policy reaches: the project and those below it, or every project for the global one. */
function effectiveProjects(db: DatabaseSync, project: string | null): string[] {
  const rows = db.prepare(`WITH RECURSIVE scope(id) AS (
      SELECT id FROM tasks WHERE kind='project' AND CASE WHEN ?1 IS NULL THEN parent_id IS NULL ELSE external_id=?1 END
      UNION ALL
      SELECT t.id FROM tasks t JOIN scope s ON t.parent_id=s.id WHERE t.kind='project'
    ) SELECT t.external_id FROM tasks t JOIN scope s ON s.id=t.id
    WHERE t.lifecycle<>'deleted' ORDER BY t.number`).all(project);
  return rows.map(row => String(row.external_id));
}

/** Whether a project (null: all of them) has not been deleted. */
const projectExists = (db: DatabaseSync, project: string | null) =>
  project === null || !!db.prepare(`SELECT 1 FROM tasks WHERE external_id=? AND lifecycle<>'deleted'`).get(project);

function historyReasonDetails(db: DatabaseSync, row: Row, canRead: CanReadHistory) {
  const reasonId = versionIdValue(row.reason_id);
  const reason = readStoredChangeReason(db, reasonId, canRead);
  if (reasonId === null) return { reason };
  const relatedEntries = mapEntries(db, db.prepare(`SELECT h.* FROM ${ENTRIES} h JOIN change_reasons r ON r.id=h.reason_id
      WHERE r.operation_id=(SELECT operation_id FROM change_reasons WHERE id=?) AND h.seq<>? ORDER BY h.seq DESC`)
    .all(reasonId, Number(row.seq)))
    .filter(entry => canRead({ kind: entry.target.kind, targetId: entry.target.id, project: entry.project }));
  return { reason, ...(relatedEntries.length ? { relatedEntries } : {}) };
}

function readModelVersion(db: DatabaseSync, id: number | null) {
  if (id === null) return null;
  const version = db.prepare('SELECT content,state,expires_at,trial,return_version FROM model_rule_versions WHERE id=?').get(id);
  if (!version) throw new Error(`Model rule version is missing: ${id}`);
  return version;
}

function modelVersionText(value: SQLOutputValue | undefined): string | null {
  return value === undefined || value === null ? null : String(value);
}

function modelChanges(db: DatabaseSync, key: ModelRuleKey, from: number | null, to: number | null): HistoryValue[] {
  const before = readModelVersion(db, from), after = readModelVersion(db, to);
  const descriptors = [
    [key.kind === 'order' ? 'modelOrder' : 'modelRow', 'content'],
    ['modelState', 'state'],
    ['modelExpiry', 'expires_at'],
    ['modelTrial', 'trial'],
    ['modelReturnVersion', 'return_version'],
  ] satisfies Array<[HistoryValue['label'], string]>;
  return descriptors.flatMap(([label, field]) => {
    const left = modelVersionText(before?.[field]);
    const right = modelVersionText(after?.[field]);
    return left === right ? [] : [{ label, before: left, after: right }];
  });
}

/** A folder of the catalog is recorded by its path; a check by its ID. */
const isFolder = (target: string) => target.startsWith('/');

type CheckChange = { /** The folder the check is in, or the folder itself. */ path: string; changes: HistoryValue[] };

/** What each of the rows about checks and their folders changed. The catalog is read once for them all. */
function checkChanges(db: DatabaseSync, rows: readonly Row[]): Map<Row, CheckChange> {
  const about = rows.filter(row => row.kind === 'check'), changed = new Map<Row, CheckChange>();
  if (!about.length) return changed;
  const folders = about.filter(row => isFolder(String(row.target_id)));
  const fieldsAt = checkFieldsReader(db, about.filter(row => !folders.includes(row))
    .map(row => ({ check: String(row.target_id), throughSeq: versionIdValue(row.after_check_seq) ?? 0 })));
  const folderAt = folderReader(db, folders.flatMap(row => [row.before_check_seq, row.after_check_seq]));
  for (const row of about) {
    const id = String(row.target_id), afterSeq = versionIdValue(row.after_check_seq);
    if (isFolder(id)) {
      const before = folderAt(row.before_check_seq), after = folderAt(row.after_check_seq);
      changed.set(row, { path: id, changes: (['path', 'when'] as const).flatMap(label => {
        const values = { before: before?.[label] ?? null, after: after?.[label] ?? null };
        return values.before === values.after ? [] : [{ label, ...values }];
      }) });
      continue;
    }
    const before = afterSeq === null || row.before_check_seq === null ? null : fieldsAt(id, afterSeq - 1);
    const after = afterSeq === null ? null : fieldsAt(id, afterSeq);
    if (!before && !after) throw new Error(`Check history is missing its registration: ${Number(row.seq)}`);
    changed.set(row, { path: (after ?? before)!.path, changes: checkFieldsChanges(before, after) });
  }
  return changed;
}

function folderReader(db: DatabaseSync, seqs: readonly (SQLOutputValue | undefined)[]) {
  const events = new Map(db.prepare("SELECT seq,definition FROM check_catalog_events WHERE kind='folder' AND seq IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(seqs.filter(seq => seq != null))).map(event => [event.seq, JSON.parse(String(event.definition)) as Folder]));
  return (seq: SQLOutputValue | undefined): Folder | null => {
    if (seq == null) return null;
    const folder = events.get(seq);
    if (!folder) throw new Error(`Check folder event is missing: ${seq}`);
    return folder;
  };
}

/** Why no restore here ever puts this change back, whatever stands now; null where one may. */
function undoNever(db: DatabaseSync, root: string, row: Row, entry: HistoryEntry): HistoryUndoState | null {
  const { kind, id } = entry.target, restore = RESTORES[kind];
  if (restore === 'files' || restore === 'settings') return restore;
  if (kind === 'check') return isFolder(id) ? 'folder' : null;
  // How an automation's new versions are approved is a setting too, and which version runs is switched on the automation.
  if (kind === 'automation') {
    const [label, ...others] = new Set(entryChanges(db, root, row, entry).map(change => change.label));
    return others.length > 0 ? null : label === 'editApproval' ? 'settings' : label === 'liveVersion' ? 'live-version' : null;
  }
  return null;
}

/** Whether a change can be undone by itself, or why not. */
function undoState(db: DatabaseSync, root: string, entry: HistoryEntry): HistoryUndoState {
  const { never, items } = computePlan(db, root, { seq: entry.seq, mode: 'undo' });
  return never ?? items[0]?.auto.status ?? 'unchanged';
}

/** How many settings changed after an entry can be put back to it; undefined where none changed. */
function laterRestorable(db: DatabaseSync, root: string, entry: HistoryEntry): number | undefined {
  const ready = computePlan(db, root, { seq: entry.seq, mode: 'point' }).items.filter(({ auto }) => auto.status === 'ready').length;
  if (ready > 0) return ready;
  return db.prepare(`SELECT 1 FROM change_history WHERE project IS ? AND (at,seq)>(?,?)
    AND kind IN (${SETTING_KINDS}) LIMIT 1`).get(entry.project, entry.at, entry.seq) && 0;
}

export function readChangeHistory(db: DatabaseSync, root: string, seq: number, canRead: CanReadHistory): HistoryDetail {
  const entry = readHistoryEntry(db, Number(seq), canRead), row = historyRow(db, entry.seq);
  const kind = entry.target.kind;
  // A change to files is undone in the files.
  if (FILE_KINDS.has(kind)) return { entry: withFiles(db, [entry], shownFiles(db), false)[0]!, changes: [], undo: 'files' };
  const later = laterRestorable(db, root, entry), restorable = later === undefined ? {} : { laterRestorable: later };
  if (kind === 'git') return { entry, changes: [], ...restorable };
  const standing = kind === 'check' && !isFolder(entry.target.id) ? checkStanding(db, entry.project, entry.target.id) : null;
  const targetGone = kind === 'automation' ? readBundleAutomation(db, entry.target.id).deleted
    : standing ? !standing.exists : false;
  const gone = !projectExists(db, entry.project) ? 'project' as const : targetGone ? 'target' as const : undefined;
  const detail = {
    entry, changes: entryChanges(db, root, row, entry), undo: undoState(db, root, entry), ...restorable, ...(gone ? { gone } : {}),
    ...historyReasonDetails(db, row, canRead),
  };
  if (kind === 'model-rule') return { ...detail, modelKey: modelRuleKeySchema.parse(JSON.parse(entry.target.id)) };
  if (kind === 'policy') {
    const affectedProjects = effectiveProjects(db, entry.project)
      .filter(project => canRead({ kind, targetId: project, project }));
    return { ...detail, ...(affectedProjects.length ? { affectedProjects } : {}) };
  }
  return { ...detail, ...(standing?.auto ? { auto: standing.auto } : {}) };
}

/** One entry its reader may read. */
export function readHistoryEntry(db: DatabaseSync, seq: number, canRead: CanReadHistory): HistoryEntry {
  const entry = mapEntries(db, [historyRow(db, seq)])[0]!;
  if (!canRead({ kind: entry.target.kind, targetId: entry.target.id, project: entry.project }))
    throw new Problem(PROBLEM_CODE.notFound, 'Change history entry does not exist', { seq }, { reason: { kind: 'change_history_entry_does_not_exist' } });
  return entry;
}

/** What one entry changed, value by value. The caller has checked that its reader may read it. */
function entryChanges(db: DatabaseSync, root: string, row: Row, entry: HistoryEntry): HistoryValue[] {
  const { kind, id } = entry.target;
  switch (kind) {
    case 'check': return checkChanges(db, [row]).get(row)!.changes;
    case 'automation': {
      const before = readAutomationStateVersion(db, versionIdValue(row.before_version_id));
      const after = readAutomationStateVersion(db, versionIdValue(row.after_version_id));
      const current = readBundleAutomation(db, id);
      return automationChanges(db, root, current.uuid, automationVersionLabels(db, current.uuid), before, after, { live: true, code: true });
    }
    case 'automation-approval': {
      const before = readApprovalVersion(db, versionIdValue(row.before_approval_version_id));
      const after = readApprovalVersion(db, versionIdValue(row.after_approval_version_id));
      return before === after ? [] : [{ label: 'editApproval', before, after }];
    }
    case 'policy': {
      const before = policyTextOf(db, versionIdValue(row.before_policy_version_id));
      const after = policyTextOf(db, versionIdValue(row.after_policy_version_id));
      return before === after ? [] : [{ label: 'policy', before, after }];
    }
    case 'model-rule': return modelChanges(db, modelRuleKeySchema.parse(JSON.parse(id)),
      versionIdValue(row.before_model_version_id), versionIdValue(row.after_model_version_id));
    case 'skill': case 'file': case 'git': throw new Error(`A change of this kind has no values: ${entry.seq}`);
  }
}

/** What the entry `seq` changed, without planning how to restore it. The caller has checked that its reader may read it. */
export function readHistoryChanges(db: DatabaseSync, root: string, seq: number): HistoryValue[] {
  const row = historyRow(db, seq);
  return entryChanges(db, root, row, mapEntries(db, [row])[0]!);
}

/**
 * The list of one automation's own changes, each with what it changed: its rows all name the same thing, so only that
 * tells them apart. The caller has checked that its reader may read them.
 */
export function withAutomationChanges(db: DatabaseSync, root: string, automation: string, list: HistoryList): HistoryList {
  if (!list.entries.length) return list;
  const { uuid } = readBundleAutomation(db, automation), versions = automationVersionLabels(db, uuid);
  return { ...list, entries: list.entries.map(entry => {
    const row = historyRow(db, entry.seq);
    return { ...entry, changes: automationChanges(db, root, uuid, versions, readAutomationStateVersion(db, versionIdValue(row.before_version_id)),
      readAutomationStateVersion(db, versionIdValue(row.after_version_id)), { live: true, code: false }) };
  }) };
}

// ---------------------------------------------------------------------------
// Restore planning

type InternalCheck = { kind: 'check'; entry: string; scope: Scope; snapshot: CheckSnapshot };
type InternalPolicy = { kind: 'policy'; project: string | null; text: string; expectedRevision: number; affectedProjects: string[] };
type InternalAutomation = { kind: 'automation'; automationId: string; target: { name: string; latest: string; deleted: boolean }; liveDigest: string | null };
type InternalModelRule = { kind: 'model-rule'; edit: ModelRuleEdit };
type InternalItem = InternalCheck | InternalPolicy | InternalAutomation | InternalModelRule;
type Planned = { auto: PlanItem; internal: InternalItem };
type ComputedPlan = {
  request: { seq: number; mode: 'undo' | 'point' };
  /** Why the change is of a kind no restore puts back. */
  never?: HistoryUndoState;
  items: Planned[];
  git: HistoryEntry[];
};

function latestHistoryRow(db: DatabaseSync, kind: HistoryEntry['target']['kind'], targetId: string): Row | null {
  const row = db.prepare(`SELECT * FROM ${ENTRIES} WHERE kind=? AND target_id=? ORDER BY seq DESC LIMIT 1`).get(kind, targetId);
  return row ?? null;
}

/** Whether a restore may write a scope's policy or model rules: always the global ones, and an active project's own. */
const scopeWritable = (db: DatabaseSync, project: string | null) => project === null ||
  db.prepare("SELECT 1 FROM tasks WHERE external_id=? AND kind='project' AND lifecycle='active'").get(project) !== undefined;

type RestoreTarget = { row: Row; version: Row; side: 'before' | 'after'; latestSeq: number };
/** One thing to put back, with its entry and what is read once for all that are planned together. */
type Planning = RestoreTarget & {
  db: DatabaseSync; root: string; mode: 'undo' | 'point'; entry: HistoryEntry;
  checks: ReturnType<typeof checkSnapshotsAt>; catalog: ReturnType<typeof checkRestoreCatalog>;
};

/** What stands in the way of the thing itself comes first; then, where one change is undone, a later change to the same thing. */
const planStatus = ({ mode, entry, latestSeq }: Planning, inTheWay: PlanItem['status'] | null): PlanItem['status'] =>
  inTheWay ?? (mode === 'undo' && latestSeq !== entry.seq ? 'changed-later' : 'ready');

function planCheck(planning: Planning): Planned | null {
  const { checks, catalog, entry, latestSeq } = planning, entryId = entry.target.id;
  const targetCheck = checks.get(entryId);
  if (!targetCheck) throw new Error(`Check history is missing its registration: ${entry.seq}`);
  const { scope, snapshot } = targetCheck;
  const current = catalog.current(scope, entryId);
  const currentFields = current && registeredCheck(current, current.link && catalog.global(current.link.global), current.revision);
  const target = { id: entryId, scope, revision: 0, ...snapshot };
  const targetFields = registeredCheck(target, target.link && catalog.global(target.link.global), target.revision);
  const changes = checkFieldsChanges(currentFields ?? null, targetFields ?? null);
  const problem = catalog.problem(scope, entryId, snapshot);
  if (problem === null && changes.length === 0) return null;
  const status = planStatus(planning, problem === null ? null : problem === 'project_missing' ? 'project-gone' : 'catalog-conflict');
  return {
    auto: { entry, changes, status, expected: latestSeq },
    internal: { kind: 'check', entry: entryId, scope, snapshot },
  };
}

function planPolicy(planning: Planning): Planned | null {
  const { db, version, side, entry, latestSeq } = planning, { project } = entry;
  const targetValue = policyTextOf(db, versionIdValue(version[`${side}_policy_version_id`]));
  const current = readPolicy(db, project), writable = scopeWritable(db, project);
  const currentValue = current.text || null;
  const changes: HistoryValue[] = currentValue === targetValue ? [] : [{ label: 'policy', before: currentValue, after: targetValue }];
  if (writable && changes.length === 0) return null;
  const affectedProjects = writable ? effectiveProjects(db, project) : [];
  return {
    auto: {
      entry, changes, status: planStatus(planning, writable ? null : 'project-gone'), expected: latestSeq,
      ...(affectedProjects.length ? { affectedProjects } : {}),
    },
    internal: { kind: 'policy', project, text: targetValue ?? '', expectedRevision: current.revision, affectedProjects },
  };
}

function planModelRule(planning: Planning): Planned | null {
  const { db, version, side, entry, latestSeq } = planning;
  const key = modelRuleKeySchema.parse(JSON.parse(entry.target.id));
  const restoration = modelRuleRestoration(db, key, versionIdValue(version[`${side}_model_version_id`]));
  if (!restoration) return null;
  return {
    auto: {
      entry, changes: modelChanges(db, key, restoration.from, restoration.to),
      status: planStatus(planning, scopeWritable(db, entry.project) ? null : 'project-gone'), expected: latestSeq,
    },
    internal: { kind: 'model-rule', edit: restoration.edit },
  };
}

function planAutomation(planning: Planning): Planned | null {
  const { db, root, version, side, entry, latestSeq } = planning, { id } = entry.target;
  const targetState = readAutomationStateVersion(db, versionIdValue(version[`${side}_version_id`]));
  const current = readBundleAutomation(db, id), versions = automationVersionLabels(db, current.uuid);
  const changes = automationChanges(db, root, current.uuid, versions, current, targetState, { live: false, code: true });
  const live = versions(current.live);
  let inTheWay: PlanItem['status'] | null = null;
  const wantedDeleted = targetState === null || targetState.deleted;
  if (changes.length === 0) {
    const change = automationVersionChange('liveVersion', live, versions(wantedDeleted ? null : targetState.live));
    if (!change) return null;
    changes.push(change);
    inTheWay = 'live-version';
  }
  if (wantedDeleted && current.live !== null) inTheWay = 'live-automation';
  const { name, latest } = targetState ?? current;
  return {
    auto: {
      entry, changes, status: planStatus(planning, inTheWay), expected: latestSeq,
      liveVersion: live ? String(live.number) : null,
    },
    internal: { kind: 'automation', automationId: id, target: { name, latest, deleted: wantedDeleted }, liveDigest: current.live },
  };
}

/**
 * How a change of each kind is put back, or where it is instead: a setting no restore writes, the files themselves, or
 * Git, which a restore only lists. What a return to an earlier point takes in and counts is read from here too.
 */
const RESTORES: Record<ChangeHistoryKind, ((planning: Planning) => Planned | null) | 'settings' | 'files' | 'git'> = {
  check: planCheck, automation: planAutomation, policy: planPolicy, 'model-rule': planModelRule,
  'automation-approval': 'settings', skill: 'files', file: 'files', git: 'git',
};
/** The kinds whose way back passes a test, as an SQL list. */
const kindsWhere = (test: (restore: typeof RESTORES[ChangeHistoryKind]) => boolean) =>
  Object.entries(RESTORES).flatMap(([kind, restore]) => test(restore) ? [`'${kind}'`] : []).join(',');
const RESTORED_KINDS = kindsWhere(restore => typeof restore === 'function');
const SETTING_KINDS = kindsWhere(restore => typeof restore === 'function' || restore === 'settings');

function planTargets(db: DatabaseSync, root: string, mode: 'undo' | 'point', targets: readonly RestoreTarget[]): Planned[] {
  const checks = checkSnapshotsAt(db, targets.flatMap(({ row, version, side }) => row.kind === 'check'
    ? [{ entry: String(row.target_id), anchor: Number(version.after_check_seq), through: versionIdValue(version[`${side}_check_seq`]) }]
    : []));
  const catalog = checkRestoreCatalog(db);
  const entries = mapEntries(db, targets.map(({ row }) => row));
  return targets.flatMap((target, index) => {
    const entry = entries[index]!, restore = RESTORES[entry.target.kind];
    const planned = typeof restore === 'function' ? restore({ ...target, db, root, mode, entry, checks, catalog }) : null;
    return planned ? [planned] : [];
  });
}

function computePlan(db: DatabaseSync, root: string, request: { seq: number; mode: 'undo' | 'point' }): ComputedPlan {
  const boundary = historyRow(db, request.seq);
  const boundaryEntry = mapEntries(db, [boundary])[0]!;
  if (request.mode === 'undo') {
    if (boundaryEntry.target.kind === 'git') {
      return { request, items: [], git: [boundaryEntry] };
    }
    const never = undoNever(db, root, boundary, boundaryEntry);
    if (never) return { request, never, items: [], git: [] };
    const latest = latestHistoryRow(db, boundaryEntry.target.kind, boundaryEntry.target.id);
    const latestSeq = latest ? Number(latest.seq) : boundaryEntry.seq;
    const items = planTargets(db, root, 'undo', [{ row: boundary, version: boundary, side: 'before', latestSeq }]);
    const related = boundaryEntry.task === null ? [] : db.prepare(`SELECT * FROM ${ENTRIES}
      WHERE kind='git' AND action<>'uncommitted' AND task=? ORDER BY seq DESC`).all(boundaryEntry.task);
    return { request, items, git: mapEntries(db, related) };
  }

  const position = [boundaryEntry.at, boundaryEntry.seq] as const;
  // The timeline order is (at, seq). The newest write sequence separately guards
  // the restore against changes since confirmation, including backdated entries.
  const afterRows = db.prepare(`WITH affected AS (
      SELECT DISTINCT h.kind,h.target_id FROM change_history h
      WHERE h.project IS :project AND (h.at,h.seq)>(:at,:seq) AND h.kind IN (${RESTORED_KINDS})
        AND (h.kind<>'check' OR substr(h.target_id,1,1)<>'/')
    )
    SELECT newest.*, (
        SELECT seq FROM change_history h WHERE h.kind=a.kind AND h.target_id=a.target_id
        ORDER BY h.seq DESC LIMIT 1
      ) AS latest_seq, (
        SELECT seq FROM change_history h WHERE h.kind=a.kind AND h.target_id=a.target_id
          AND h.project IS :project AND (h.at,h.seq)<=(:at,:seq)
        ORDER BY h.at DESC,h.seq DESC LIMIT 1
      ) AS at_or_before, (
        SELECT seq FROM change_history h WHERE h.kind=a.kind AND h.target_id=a.target_id
          AND h.project IS :project AND (h.at,h.seq)>(:at,:seq)
        ORDER BY h.at,h.seq LIMIT 1
      ) AS first_after
    FROM affected a JOIN change_history newest ON newest.seq=(
      SELECT seq FROM change_history h WHERE h.kind=a.kind AND h.target_id=a.target_id
        AND h.project IS :project AND (h.at,h.seq)>(:at,:seq)
      ORDER BY h.at DESC,h.seq DESC LIMIT 1
    ) ORDER BY newest.at DESC,newest.seq DESC`).all({ project: boundaryEntry.project, at: position[0], seq: position[1] });
  const versionRows = new Map(db.prepare(`SELECT * FROM ${ENTRIES} WHERE seq IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(afterRows.map(row => row.at_or_before ?? row.first_after)))
    .map(row => [Number(row.seq), row]));
  const targets = afterRows.map((row): RestoreTarget => {
    const version = versionRows.get(Number(row.at_or_before ?? row.first_after));
    if (!version) throw new Error(`Restore target has no version: ${String(row.seq)}`);
    return { row, version, side: row.at_or_before === null ? 'before' : 'after', latestSeq: Number(row.latest_seq) };
  });
  const items = planTargets(db, root, 'point', targets);
  const gitRows = db.prepare(`SELECT * FROM ${ENTRIES} WHERE project IS ? AND kind='git' AND action<>'uncommitted' AND (at,seq)>(?,?)
    ORDER BY at DESC,seq DESC`).all(boundaryEntry.project, ...position);
  return { request, items, git: mapEntries(db, gitRows) };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().filter(key => object[key] !== undefined)
    .map(key => `${JSON.stringify(key)}:${stableStringify(object[key])}`).join(',')}}`;
}

/** An entry never changes once recorded, so its sequence stands for it; what is read beside it (its task's name) is no setting. */
function planToken(plan: ComputedPlan): string {
  const proof = {
    v: 1,
    request: plan.request,
    items: plan.items.map(({ auto, internal }) => ({
      seq: auto.entry.seq, expected: auto.expected, status: auto.status,
      changes: auto.changes,
      ...(auto.affectedProjects === undefined ? {} : { affectedProjects: auto.affectedProjects }),
      ...(auto.liveVersion === undefined ? {} : { liveVersion: auto.liveVersion }),
      internal,
    })),
  };
  const hash = createHash('sha256').update(stableStringify(proof)).digest('base64url');
  return `ch1.${hash}`;
}

export function planChangeRestore(db: DatabaseSync, root: string, request: HistoryRestoreInput): HistoryRestorePlan {
  const parsed = parseInput(historyRestoreInputSchema, request);
  const computed = computePlan(db, root, parsed);
  return {
    request: computed.request,
    token: planToken(computed),
    items: computed.items.map(item => item.auto),
    git: computed.git,
  };
}

export function applyChangeRestore(tx: ControlTx, root: string, input: HistoryRestoreApply, caller: Caller): HistoryRestoreResult {
  if (caller.kind !== 'human') throw new Problem(PROBLEM_CODE.forbidden, 'Only a person can restore settings');
  const parsed = parseInput(historyRestoreApplySchema, input);
  const reason = validateChangeReason(caller, parsed.reason);
  const storedActor = caller.kind;
  const db = tx.store.connection;
  const fresh = computePlan(db, root, { seq: parsed.seq, mode: parsed.mode });
  if (parsed.token !== planToken(fresh))
    throw new Problem(PROBLEM_CODE.conflict, 'The settings changed after the restore plan; review the plan again', undefined,
      { reason: { kind: 'restore_plan_changed' } });
  const bySeq = new Map(fresh.items.map(item => [item.auto.entry.seq, item]));
  const chosen: Planned[] = [];
  for (const selection of parsed.items) {
    const item = bySeq.get(selection.seq);
    if (!item || item.auto.expected !== selection.expected || item.auto.status !== 'ready')
      throw new Problem(PROBLEM_CODE.conflict, 'The settings changed after the restore plan; review the plan again', undefined,
        { reason: { kind: 'restore_plan_changed' } });
    chosen.push(item);
  }
  const restored: number[] = [];
  const atIso = new Date().toISOString();
  const reasonId = saveChangeReason(db, { at: Date.parse(atIso), actor: storedActor, kind: 'restore', reason });
  const checks = chosen.flatMap(({ internal }) => internal.kind === 'check' ? [internal] : []);
  const checked = appendRestoredChecks(db, { checks, actor: { kind: 'human' }, at: atIso, reasonId });
  // Rules that name one another are saved together, so each is checked against what all of them become.
  const rules = chosen.flatMap(({ internal }) => internal.kind === 'model-rule' ? [internal.edit] : []);
  if (rules.length) {
    const settings = readAgentsSettings(root);
    if (!settings.ok) throw settings.error;
    restored.push(...new ModelRules(db, settings.config, atIso).putBack(rules, { actor: { kind: storedActor }, caller, reasonId }));
  }
  const restoreOne = (internal: Exclude<InternalItem, InternalModelRule>): number => {
    switch (internal.kind) {
      case 'check': return checked.get(internal.entry)!;
      case 'policy': {
        const { project, text, expectedRevision } = internal;
        const seq = writePolicy(db, { project, text, expectedRevision, reasonId: () => reasonId, actor: { kind: storedActor }, at: atIso, restored: true });
        if (seq === null) throw new Problem(PROBLEM_CODE.conflict, 'The policy did not change', undefined, { reason: { kind: 'restore_already_current' } });
        return seq;
      }
      case 'automation': return restoreBundleAutomation(db, internal.automationId, internal.target, { kind: storedActor }, atIso, reasonId);
    }
  };
  for (const { internal } of chosen) if (internal.kind !== 'model-rule') restored.push(restoreOne(internal));
  return { restored };
}
