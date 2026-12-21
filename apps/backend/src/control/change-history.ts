import type { Caller } from '@alpacawork/contract/command-access';
import { createHash } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { Problem, PROBLEM_CODE, parseInput } from '@alpacawork/core';
import {
  PROJECT_POLICY, modelRuleKeySchema, historyGitSchema, historyListInputSchema, historyRestoreApplySchema, historyRestoreInputSchema,
  type ChangeHistoryKind, type HistoryDetail, type HistoryEntry, type HistoryGit, type HistoryList, type HistoryListInput,
  type ModelRuleKey, type HistoryRestoreApply, type HistoryRestoreInput, type HistoryRestorePlan, type HistoryRestoreResult, type HistoryValue,
} from '@alpacawork/contract';
import { bundleVersionSummaries, readBundleAutomation, restoreBundleAutomation } from '../automations/bundle-store.js';
import { appendRestoredChecks, checkRestoreCatalog } from './check-catalog.js';
import { checkFieldsAt, checkOwner, checkSnapshotsAt, registeredCheck, type CheckFields, type CheckSnapshot, type Scope } from './check-catalog-state.js';
import {
  readApprovalVersion, readAutomationStateVersion, readStoredChangeReason, recordGitReference, saveChangeReason, validateChangeReason,
  type AutomationStateVersion, type CanReadHistory,
} from './change-history-record.js';
import { readValueVersionChanges } from './task-values-store.js';
import { ControlTaskCommands } from './task-commands.js';
import type { ControlTx } from './task-transition.js';

type Row = Record<string, SQLOutputValue>;
type HistoryAction = HistoryEntry['action'];
type PlanItem = HistoryRestorePlan['items'][number];

const mapEntry = (row: Row): HistoryEntry => ({
  seq: Number(row.seq),
  at: Number(row.at),
  target: { kind: String(row.kind) as ChangeHistoryKind, id: String(row.target_id) },
  project: row.project === null || row.project === undefined ? null : String(row.project),
  title: String(row.title),
  action: String(row.action) as HistoryAction,
  actor: row.actor === null || row.actor === undefined ? null : String(row.actor),
  task: row.task === null || row.task === undefined ? null : String(row.task),
  minor: Number(row.minor) === 1,
});

function historyRow(db: DatabaseSync, seq: number): Row {
  const row = db.prepare('SELECT * FROM change_history WHERE seq=?').get(seq);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Change history entry does not exist', { seq });
  return row;
}

function versionIdValue(value: SQLOutputValue | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

// ---------------------------------------------------------------------------
// Reading the timeline

export function listChangeHistory(db: DatabaseSync, input: HistoryListInput): HistoryList {
  const parsed = parseInput(historyListInputSchema, input);
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (parsed.project !== undefined) { where.push('project=?'); params.push(parsed.project); }
  if (parsed.kind !== undefined) { where.push('kind=?'); params.push(parsed.kind); }
  if (parsed.target !== undefined) { where.push('target_id=?'); params.push(parsed.target); }
  const query = parsed.q;
  if (query) {
    if ([...query].length >= 3 && !query.includes('\0')) {
      where.push('seq IN (SELECT rowid FROM change_history_search WHERE change_history_search MATCH ?)');
      params.push('"' + query.replaceAll('"', '""') + '"');
    } else {
      // The trigram index cannot match one- or two-character titles and PR numbers.
      where.push(`EXISTS (SELECT 1 FROM change_history_search_terms s WHERE s.seq=change_history.seq
        AND (instr(lower(s.title),lower(?))>0 OR instr(lower(s.target_id),lower(?))>0
          OR instr(lower(s.git_ref),lower(?))>0 OR instr(lower(s.git_branch),lower(?))>0))`);
      params.push(query, query, query, query);
    }
  }
  if (parsed.from !== undefined) { where.push('at>=?'); params.push(parsed.from); }
  if (parsed.to !== undefined) { where.push('at<?'); params.push(parsed.to); }
  if (parsed.before !== undefined) {
    const cursor = historyRow(db, parsed.before);
    where.push('(at,seq)<(?,?)');
    params.push(Number(cursor.at), parsed.before);
  }
  const sql = `SELECT seq,at,kind,target_id,project,title,action,actor,task,minor FROM change_history
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY at DESC,seq DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...params, parsed.limit + 1);
  const hasMore = rows.length > parsed.limit;
  const entries = (hasMore ? rows.slice(0, parsed.limit) : rows).map(mapEntry);
  return { entries, nextBefore: hasMore ? entries.at(-1)!.seq : null };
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

function scheduleText(config: unknown): string | null {
  if (!config || typeof config !== 'object') return null;
  const on = (config as { on?: unknown }).on;
  if (on && typeof on === 'object') {
    const event = (on as { event?: unknown }).event;
    const where = (on as { where?: unknown }).where;
    if (event === 'schedule' && where && typeof where === 'object' && typeof (where as { cron?: unknown }).cron === 'string')
      return (where as { cron: string }).cron;
  }
  return on === undefined ? null : JSON.stringify(on);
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

function automationVersionText(db: DatabaseSync, uuid: string, digest: string) {
  const row = db.prepare(`SELECT v.config,v.docs,b.files FROM automation_versions v
    JOIN automation_bundles b ON b.digest=v.digest WHERE v.automation_id=? AND v.digest=?`).get(uuid, digest);
  if (!row) return { schedule: null, condition: null, limits: null, code: null };
  let config: unknown = null, docs: unknown = null, files: unknown = [];
  try { config = JSON.parse(String(row.config)); } catch { config = null; }
  try { docs = JSON.parse(String(row.docs)); } catch { docs = null; }
  try { files = JSON.parse(String(row.files)); } catch { files = []; }
  const condition = docs && typeof docs === 'object'
    ? (docs as { condition?: { summary?: unknown } | null }).condition
    : null;
  const conditionSummary = condition && typeof condition === 'object' && typeof condition.summary === 'string'
    ? condition.summary : null;
  const limits = config && typeof config === 'object' && 'limits' in config
    ? JSON.stringify((config as { limits?: unknown }).limits ?? null) : null;
  const code = Array.isArray(files)
    ? files.map(file => {
      const entry = file as { path?: unknown; source?: unknown };
      return `// ${typeof entry.path === 'string' ? entry.path : ''}\n${typeof entry.source === 'string' ? entry.source : ''}`;
    }).join('\n')
    : null;
  return { schedule: scheduleText(config), condition: conditionSummary, limits, code };
}

function automationChanges(db: DatabaseSync, uuid: string, versions: ReturnType<typeof automationVersionLabels>,
  beforeState: AutomationStateVersion | null, afterState: AutomationStateVersion | null, includeLive: boolean): HistoryValue[] {
  const effective = (state: AutomationStateVersion | null) => state && !state.deleted ? state : null;
  const before = effective(beforeState), after = effective(afterState);
  const describe = (state: AutomationStateVersion | null) => {
    if (!state) return null;
    const text = automationVersionText(db, uuid, state.latest);
    return {
      name: state.name,
      schedule: text.schedule,
      condition: text.condition,
      limits: text.limits,
      code: text.code,
    };
  };
  const beforeInfo = describe(before), afterInfo = describe(after);
  const changes: HistoryValue[] = [];
  const push = (label: HistoryValue['label'], oldValue: string | null, newValue: string | null) => {
    if (oldValue !== newValue) changes.push({ label, before: oldValue, after: newValue });
  };
  push('name', beforeInfo?.name ?? null, afterInfo?.name ?? null);
  push('schedule', beforeInfo?.schedule ?? null, afterInfo?.schedule ?? null);
  push('condition', beforeInfo?.condition ?? null, afterInfo?.condition ?? null);
  push('limits', beforeInfo?.limits ?? null, afterInfo?.limits ?? null);
  push('code', beforeInfo?.code ?? null, afterInfo?.code ?? null);
  const saved = automationVersionChange('savedVersion', versions(before?.latest), versions(after?.latest));
  if (saved) changes.push(saved);
  if (includeLive) {
    push('editApproval', before?.editApproval ?? null, after?.editApproval ?? null);
    const live = automationVersionChange('liveVersion', versions(before?.live), versions(after?.live));
    if (live) changes.push(live);
  }
  return changes;
}

function policyChangeForRow(db: DatabaseSync, row: Row): { before: string | null; after: string | null } {
  const versionId = versionIdValue(row.task_version_id);
  if (versionId === null) throw new Error(`Project policy history is missing its value version: ${String(row.seq)}`);
  const change = readValueVersionChanges(db, [versionId]).get(versionId);
  if (!change || change.id !== PROJECT_POLICY) throw new Error(`Project policy version is missing: ${versionId}`);
  const text = (value: unknown) => typeof value === 'string' ? value : null;
  return { before: text(change.before), after: text(change.after) };
}

function effectiveProjects(db: DatabaseSync, project: string): string[] {
  const rows = db.prepare(`WITH RECURSIVE scope(id) AS (
      SELECT id FROM tasks WHERE external_id=? AND kind='project'
      UNION ALL
      SELECT t.id FROM tasks t JOIN scope s ON t.parent_id=s.id WHERE t.kind='project'
    ) SELECT t.external_id FROM tasks t JOIN scope s ON s.id=t.id
    WHERE t.lifecycle<>'deleted' ORDER BY t.number`).all(project);
  return rows.map(row => String(row.external_id));
}

function historyReasonDetails(db: DatabaseSync, row: Row, canRead: CanReadHistory) {
  const reasonId = versionIdValue(row.reason_id);
  const reason = readStoredChangeReason(db, reasonId, canRead);
  if (reasonId === null) return { reason };
  const relatedEntries = db.prepare(`SELECT h.* FROM change_history h JOIN change_reasons r ON r.id=h.reason_id
      WHERE r.operation_id=(SELECT operation_id FROM change_reasons WHERE id=?) AND h.seq<>? ORDER BY h.seq DESC`)
    .all(reasonId, Number(row.seq)).map(mapEntry)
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

function modelChanges(db: DatabaseSync, row: Row, key: ModelRuleKey): HistoryValue[] {
  const before = readModelVersion(db, versionIdValue(row.before_model_version_id));
  const after = readModelVersion(db, versionIdValue(row.after_model_version_id));
  const descriptors = [
    [key.kind === 'order' ? 'modelOrder' : 'modelPolicy', 'content'],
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

function folderChanges(db: DatabaseSync, row: Row): HistoryValue[] {
  const get = (seq: SQLOutputValue | undefined) => {
    if (seq == null) return null;
    const event = db.prepare("SELECT definition FROM check_catalog_events WHERE seq=? AND kind='folder'").get(seq);
    if (!event) throw new Error(`Check folder event is missing: ${seq}`);
    return JSON.parse(String(event.definition)) as { path: string; when: string };
  };
  const before = get(row.before_check_seq);
  const after = get(row.after_check_seq);
  const fields = ['path', 'when'] as const;
  return fields.flatMap(label => {
    const left = before?.[label] ?? null;
    const right = after?.[label] ?? null;
    return left === right ? [] : [{ label, before: left, after: right }];
  });
}

const hasSelectableRestoreItem = (plan: ComputedPlan) => plan.items.some(item => item.auto.status === 'ready');

export function readChangeHistory(db: DatabaseSync, seq: number, canRead: CanReadHistory): HistoryDetail {
  const row = historyRow(db, Number(seq));
  const entry = mapEntry(row);
  const kind = entry.target.kind;
  if (!canRead({ kind, targetId: entry.target.id, project: entry.project })) {
    throw new Problem(PROBLEM_CODE.notFound, 'Change history entry does not exist', { seq });
  }
  const capabilities = {
    canUndo: hasSelectableRestoreItem(computePlan(db, { seq: entry.seq, mode: 'undo' })),
    canRestorePoint: hasSelectableRestoreItem(computePlan(db, { seq: entry.seq, mode: 'point' })),
  };
  if (kind === 'git') {
    let git: HistoryGit | undefined;
    if (typeof row.git_json === 'string') {
      try { git = historyGitSchema.parse(JSON.parse(row.git_json)); } catch { git = undefined; }
    }
    return { entry, changes: [], ...capabilities, ...(git ? { git } : {}) };
  }
  const reasons = historyReasonDetails(db, row, canRead);
  if (kind === 'model-rule') {
    const modelKey = modelRuleKeySchema.parse(JSON.parse(entry.target.id));
    return { entry, changes: modelChanges(db, row, modelKey), ...capabilities, modelKey, ...reasons };
  }
  if (kind === 'automation-approval') {
    const before = readApprovalVersion(db, versionIdValue(row.before_approval_version_id));
    const after = readApprovalVersion(db, versionIdValue(row.after_approval_version_id));
    const changes: HistoryValue[] = before === after ? [] : [{ label: 'editApproval', before, after }];
    return { entry, changes, ...capabilities, ...reasons };
  }
  if (kind === 'project-policy') {
    const change = policyChangeForRow(db, row);
    const changes: HistoryValue[] = change.before === change.after ? [] : [{ label: 'policy', before: change.before, after: change.after }];
    const affectedProjects = effectiveProjects(db, entry.target.id)
      .filter(project => canRead({ kind, targetId: project, project }));
    return { entry, changes, ...capabilities, ...reasons, ...(affectedProjects.length ? { affectedProjects } : {}) };
  }
  if (kind === 'automation') {
    const before = readAutomationStateVersion(db, versionIdValue(row.before_version_id));
    const after = readAutomationStateVersion(db, versionIdValue(row.after_version_id));
    const current = readBundleAutomation(db, entry.target.id);
    const versions = automationVersionLabels(db, current.uuid);
    const changes = automationChanges(db, current.uuid, versions, before, after, true);
    const live = versions(current.live);
    return { entry, changes, ...capabilities, liveVersion: live ? String(live.number) : null, ...reasons };
  }
  if (entry.target.id.startsWith('/')) return { entry, changes: folderChanges(db, row), ...capabilities, ...reasons };
  const scope = checkOwner(db, entry.target.id);
  const afterSeq = versionIdValue(row.after_check_seq);
  if (!scope || afterSeq === null) throw new Error(`Check history is missing its registration: ${entry.seq}`);
  const before = row.before_check_seq === null ? null : checkFieldsAt(db, scope, entry.target.id, afterSeq - 1);
  const after = checkFieldsAt(db, scope, entry.target.id, afterSeq);
  return { entry, changes: checkFieldsChanges(before, after), ...capabilities, ...reasons };
}

// ---------------------------------------------------------------------------
// Restore planning

type InternalCheck = { kind: 'check'; entry: string; scope: Scope; snapshot: CheckSnapshot };
type InternalPolicy = { kind: 'project-policy'; project: string; value: string | null; affectedProjects: string[] };
type InternalAutomation = { kind: 'automation'; automationId: string; target: { name: string; latest: string; deleted: boolean }; liveDigest: string | null };
type InternalItem = InternalCheck | InternalPolicy | InternalAutomation;
type Planned = { auto: PlanItem; internal: InternalItem };
type ComputedPlan = {
  request: { seq: number; mode: 'undo' | 'point' };
  items: Planned[];
  git: HistoryEntry[];
};

function latestHistoryRow(db: DatabaseSync, kind: HistoryEntry['target']['kind'], targetId: string): Row | null {
  const row = db.prepare(`SELECT * FROM change_history WHERE kind=? AND target_id=? ORDER BY seq DESC LIMIT 1`).get(kind, targetId);
  return row ?? null;
}

function currentPolicy(db: DatabaseSync, project: string): { value: string | null } | null {
  const row = db.prepare(`SELECT v.value FROM tasks t LEFT JOIN task_values v ON v.task_id=t.id AND v.field_id=?
    WHERE t.external_id=? AND t.kind='project' AND t.lifecycle='active'`).get(PROJECT_POLICY, project);
  if (!row) return null;
  const value: unknown = row.value === null ? null : JSON.parse(String(row.value));
  return { value: typeof value === 'string' ? value : null };
}

function defaultSelected(mode: 'undo' | 'point', status: PlanItem['status'], entry: HistoryEntry): boolean {
  if (status !== 'ready') return false;
  if (mode === 'undo') return true;
  return !entry.minor && entry.actor !== null && entry.actor !== 'human';
}

function planCheck(catalog: ReturnType<typeof checkRestoreCatalog>, mode: 'undo' | 'point',
  targetCheck: { scope: Scope; snapshot: CheckSnapshot }, entry: HistoryEntry, latestSeq: number): Planned | null {
  const { scope, snapshot } = targetCheck;
  const entryId = entry.target.id;
  const current = catalog.current(scope, entryId);
  const currentFields = current && registeredCheck(current, current.link && catalog.global(current.link.global), current.revision);
  const target = { id: entryId, scope, revision: 0, ...snapshot };
  const targetFields = registeredCheck(target, target.link && catalog.global(target.link.global), target.revision);
  const changes = checkFieldsChanges(currentFields ?? null, targetFields ?? null);
  const problem = catalog.problem(scope, entryId, snapshot);
  let status: PlanItem['status'];
  if (problem !== null) status = 'unsupported';
  else if (mode === 'undo' && latestSeq !== entry.seq) status = 'changed-later';
  else status = 'ready';
  if (status !== 'unsupported' && changes.length === 0) return null;
  const auto: PlanItem = {
    entry, changes, status, selected: defaultSelected(mode, status, entry), expected: latestSeq,
  };
  return {
    auto,
    internal: { kind: 'check', entry: entryId, scope, snapshot },
  };
}

function planPolicy(db: DatabaseSync, mode: 'undo' | 'point', row: Row, targetValue: string | null,
  entry: HistoryEntry, latestSeq: number): Planned | null {
  const project = String(row.target_id);
  const current = currentPolicy(db, project);
  const currentValue = current?.value ?? null;
  const changes: HistoryValue[] = currentValue === targetValue ? [] : [{ label: 'policy', before: currentValue, after: targetValue }];
  const affectedProjects = current ? effectiveProjects(db, project) : [];
  let status: PlanItem['status'];
  if (!current) status = 'unsupported';
  else if (mode === 'undo' && latestSeq !== Number(row.seq)) status = 'changed-later';
  else status = 'ready';
  if (status !== 'unsupported' && changes.length === 0) return null;
  const auto: PlanItem = {
    entry, changes, status, selected: defaultSelected(mode, status, entry), expected: latestSeq,
    ...(affectedProjects.length ? { affectedProjects } : {}),
  };
  return {
    auto,
    internal: { kind: 'project-policy', project, value: targetValue, affectedProjects },
  };
}

function planAutomation(db: DatabaseSync, mode: 'undo' | 'point', row: Row, targetState: AutomationStateVersion | null,
  entry: HistoryEntry, latestSeq: number): Planned | null {
  const id = String(row.target_id), current = readBundleAutomation(db, id);
  const versions = automationVersionLabels(db, current.uuid);
  const changes = automationChanges(db, current.uuid, versions, current, targetState, false);
  const live = versions(current.live);
  let status: PlanItem['status'] = 'ready';
  const wantedDeleted = targetState === null || targetState.deleted;
  if (changes.length === 0) {
    const change = automationVersionChange('liveVersion', live, versions(wantedDeleted ? null : targetState.live));
    if (!change) return null;
    changes.push(change);
    status = 'unsupported';
  }
  if (wantedDeleted && (current.live !== null || current.builtin !== null)) status = 'unsupported';
  if (status !== 'unsupported' && mode === 'undo' && latestSeq !== Number(row.seq)) status = 'changed-later';
  const { name, latest } = targetState ?? current;
  const target = { name, latest, deleted: wantedDeleted };
  const auto: PlanItem = {
    entry, changes, status, selected: defaultSelected(mode, status, entry), expected: latestSeq,
    liveVersion: live ? String(live.number) : null,
  };
  return {
    auto,
    internal: { kind: 'automation', automationId: id, target, liveDigest: current.live },
  };
}

type RestoreTarget = { row: Row; version: Row; side: 'before' | 'after'; latestSeq: number };

function planTargets(db: DatabaseSync, mode: 'undo' | 'point', targets: readonly RestoreTarget[]): Planned[] {
  const checks = checkSnapshotsAt(db, targets.flatMap(({ row, version, side }) => row.kind === 'check'
    ? [{ entry: String(row.target_id), anchor: Number(version.after_check_seq), through: versionIdValue(version[`${side}_check_seq`]) }]
    : []));
  const catalog = checkRestoreCatalog(db);
  const items: Planned[] = [];
  for (const { row, version, side, latestSeq } of targets) {
    const entry = mapEntry(row);
    let planned: Planned | null = null;
    if (entry.target.kind === 'check') {
      const check = checks.get(entry.target.id);
      if (!check) throw new Error(`Check history is missing its registration: ${entry.seq}`);
      planned = planCheck(catalog, mode, check, entry, latestSeq);
    } else if (entry.target.kind === 'project-policy') {
      planned = planPolicy(db, mode, row, policyChangeForRow(db, version)[side], entry, latestSeq);
    } else if (entry.target.kind === 'automation') {
      const state = readAutomationStateVersion(db, versionIdValue(version[`${side}_version_id`]));
      planned = planAutomation(db, mode, row, state, entry, latestSeq);
    }
    if (planned) items.push(planned);
  }
  return items;
}

function computePlan(db: DatabaseSync, request: { seq: number; mode: 'undo' | 'point' }): ComputedPlan {
  const boundary = historyRow(db, request.seq);
  const boundaryEntry = mapEntry(boundary);
  if (request.mode === 'undo') {
    if (boundaryEntry.target.kind === 'git') {
      return { request, items: [], git: [boundaryEntry] };
    }
    if (boundaryEntry.target.kind === 'model-rule' ||
        boundaryEntry.target.kind === 'automation-approval' ||
        boundaryEntry.target.kind === 'check' && boundaryEntry.target.id.startsWith('/')) {
      return { request, items: [], git: [] };
    }
    const latest = latestHistoryRow(db, boundaryEntry.target.kind, boundaryEntry.target.id);
    const latestSeq = latest ? Number(latest.seq) : boundaryEntry.seq;
    const items = planTargets(db, 'undo', [{ row: boundary, version: boundary, side: 'before', latestSeq }]);
    const related = boundaryEntry.task === null ? [] : db.prepare(`SELECT * FROM change_history
      WHERE kind='git' AND task=? ORDER BY seq DESC`).all(boundaryEntry.task).map(mapEntry);
    return { request, items, git: related };
  }

  const position = [boundaryEntry.at, boundaryEntry.seq] as const;
  // The timeline order is (at, seq). The newest write sequence separately guards
  // the restore against changes since confirmation, including backdated entries.
  const afterRows = db.prepare(`WITH affected AS (
      SELECT DISTINCT h.kind,h.target_id FROM change_history h
      WHERE h.project IS :project AND (h.at,h.seq)>(:at,:seq) AND h.kind IN ('check','automation','project-policy')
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
  const versionRows = new Map(db.prepare(`SELECT * FROM change_history WHERE seq IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(afterRows.map(row => row.at_or_before ?? row.first_after)))
    .map(row => [Number(row.seq), row]));
  const targets = afterRows.map((row): RestoreTarget => {
    const version = versionRows.get(Number(row.at_or_before ?? row.first_after));
    if (!version) throw new Error(`Restore target has no version: ${String(row.seq)}`);
    return { row, version, side: row.at_or_before === null ? 'before' : 'after', latestSeq: Number(row.latest_seq) };
  });
  const items = planTargets(db, 'point', targets);
  const gitRows = db.prepare(`SELECT * FROM change_history WHERE project IS ? AND kind='git' AND (at,seq)>(?,?)
    ORDER BY at DESC,seq DESC`).all(boundaryEntry.project, ...position);
  return { request, items, git: gitRows.map(mapEntry) };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().filter(key => object[key] !== undefined)
    .map(key => `${JSON.stringify(key)}:${stableStringify(object[key])}`).join(',')}}`;
}

function planToken(plan: ComputedPlan): string {
  const proof = {
    v: 1,
    request: plan.request,
    items: plan.items.map(({ auto, internal }) => ({
      seq: auto.entry.seq, expected: auto.expected, status: auto.status, selected: auto.selected,
      entry: auto.entry, changes: auto.changes,
      ...(auto.affectedProjects === undefined ? {} : { affectedProjects: auto.affectedProjects }),
      ...(auto.liveVersion === undefined ? {} : { liveVersion: auto.liveVersion }),
      internal,
    })),
  };
  const hash = createHash('sha256').update(stableStringify(proof)).digest('base64url');
  return `ch1.${hash}`;
}

export function planChangeRestore(db: DatabaseSync, request: HistoryRestoreInput): HistoryRestorePlan {
  const parsed = parseInput(historyRestoreInputSchema, request);
  const computed = computePlan(db, parsed);
  return {
    request: computed.request,
    token: planToken(computed),
    items: computed.items.map(item => item.auto),
    git: computed.git,
  };
}

export function applyChangeRestore(tx: ControlTx, input: HistoryRestoreApply, caller: Caller): HistoryRestoreResult {
  if (caller.kind !== 'human') throw new Problem(PROBLEM_CODE.forbidden, 'Only a person can restore settings');
  const parsed = parseInput(historyRestoreApplySchema, input);
  const reason = validateChangeReason(caller, parsed.reason);
  const storedActor = caller.kind;
  const db = tx.store.connection;
  const fresh = computePlan(db, { seq: parsed.seq, mode: parsed.mode });
  if (parsed.token !== planToken(fresh))
    throw new Problem(PROBLEM_CODE.conflict, 'The settings changed after the restore plan; review the plan again');
  const bySeq = new Map(fresh.items.map(item => [item.auto.entry.seq, item]));
  const chosen: Planned[] = [];
  for (const selection of parsed.items) {
    const item = bySeq.get(selection.seq);
    if (!item || item.auto.expected !== selection.expected || item.auto.status !== 'ready')
      throw new Problem(PROBLEM_CODE.conflict, 'The settings changed after the restore plan; review the plan again');
    chosen.push(item);
  }
  const restored: number[] = [];
  const atIso = new Date().toISOString();
  const reasonId = saveChangeReason(db, { at: Date.parse(atIso), actor: storedActor, kind: 'restore', reason });
  const checks = chosen.flatMap(({ internal }) => internal.kind === 'check' ? [internal] : []);
  const checked = appendRestoredChecks(db, { checks, actor: { kind: 'human' }, at: atIso, reasonId });
  for (const item of chosen) {
    const internal = item.internal;
    if (internal.kind === 'check') {
      restored.push(checked.get(internal.entry)!);
    } else if (internal.kind === 'project-policy') {
      const commands = new ControlTaskCommands(tx.store.root, { kind: storedActor });
      restored.push(commands.restoreProjectPolicy(tx, internal.project, internal.value, reasonId));
    } else {
      restored.push(restoreBundleAutomation(db, internal.automationId, internal.target, { kind: storedActor }, atIso, reasonId));
    }
  }
  return { restored };
}

/** Records a commit or pull-request reference already saved on a deliverable or observed in a Run. */
export function recordGitHistory(db: DatabaseSync, input: {
  at: number | string;
  project: string | null;
  actor: string | null;
  task: string | null;
  title: string;
  git: HistoryGit;
  sourceKey?: string;
  action?: HistoryEntry['action'];
}): void {
  const git = historyGitSchema.parse(input.git);
  const at = typeof input.at === 'number' ? Math.trunc(input.at) : Date.parse(input.at);
  const safeAt = Number.isFinite(at) ? at : Date.now();
  const action: HistoryAction = input.action ?? (git.deliverable !== undefined ? 'referenced'
    : git.type === 'commit' ? 'committed'
      : git.status === 'merged' ? 'merged' : 'referenced');
  const title = input.title.trim() || (git.type === 'commit' ? `Commit ${git.ref.slice(0, 7)}` : 'PR');
  recordGitReference(db, {
    at: safeAt, project: input.project, actor: input.actor, task: input.task, title,
    targetId: gitTargetId(git), action, git, sourceKey: input.sourceKey ?? null,
  });
}

function gitTargetId(git: HistoryGit): string {
  if (git.type === 'commit') return git.ref.slice(0, 7);
  const match = /\/pull\/(\d+)/.exec(git.ref) ?? (git.url === null ? null : /\/pull\/(\d+)/.exec(git.url));
  if (match) return `PR#${match[1]}`;
  return git.ref;
}
