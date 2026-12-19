import { createHash } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { Problem, PROBLEM_CODE, parseInput } from '@alpacawork/core';
import {
  PROJECT_POLICY, historyGitSchema, historyListInputSchema, historyRestoreApplySchema, historyRestoreInputSchema,
  type ChangeHistoryKind, type HistoryDetail, type HistoryEntry, type HistoryGit, type HistoryList, type HistoryListInput,
  type HistoryRestoreApply, type HistoryRestoreInput, type HistoryRestorePlan, type HistoryRestoreResult, type HistoryValue,
} from '@alpacawork/contract';
import { restoreBundleAutomation } from '../automations/bundle-store.js';
import { appendRestoredCheck, checkRestoreProblem } from './check-catalog.js';
import { checkFieldsAt, checkStateAt, type CheckFields, type CheckSnapshot } from './check-catalog-state.js';
import { readHistoryVersionIfPresent, recordGitReference, type AutomationStateVersion } from './change-history-record.js';
import { readTaskValues, readValueVersionChanges, writeProjectPolicyValue } from './task-values-store.js';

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

function checkSeqValue(value: SQLOutputValue | undefined): number | null {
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

function checkMethodValue(fields: CheckFields | null): string | null {
  if (!fields || fields.method === null) return null;
  return `${fields.method}${fields.command ? `: ${fields.command}` : ''}${fields.methodText ? ` — ${fields.methodText}` : ''}`;
}

function checkFieldsChanges(before: CheckFields | null, after: CheckFields | null): HistoryValue[] {
  const changes: HistoryValue[] = [];
  const push = (label: string, oldValue: string | null, newValue: string | null) => {
    if (oldValue !== newValue) changes.push({ label, before: oldValue, after: newValue });
  };
  push('text', before?.text ?? null, after?.text ?? null);
  push('path', before?.path ?? null, after?.path ?? null);
  push('when', before?.when ?? null, after?.when ?? null);
  push('passCondition', before?.passCondition ?? null, after?.passCondition ?? null);
  push('method', checkMethodValue(before), checkMethodValue(after));
  return changes;
}

function maxCheckSeq(db: DatabaseSync): number {
  return Number(db.prepare('SELECT coalesce(max(seq),0) AS seq FROM check_catalog_events').get()!.seq);
}

function checkFieldsFromSnapshot(db: DatabaseSync, snapshot: CheckSnapshot): CheckFields | null {
  let definition = snapshot.definition;
  const method = snapshot.method ?? snapshot.link;
  if (!definition && snapshot.link) {
    const seq = maxCheckSeq(db);
    definition = checkStateAt(db, snapshot.link.global, seq)?.snapshot.definition;
  }
  if (!definition && !method) return null;
  if (method) {
    const resolved = method as typeof method & { howText?: string };
    return {
      text: definition?.text ?? null, path: definition?.path ?? null, when: definition?.when ?? null,
      passCondition: definition?.pass ?? null, method: resolved.how ?? null,
      command: resolved.command ?? null, methodText: resolved.howText ?? null,
    };
  }
  return {
    text: definition?.text ?? null, path: definition?.path ?? null, when: definition?.when ?? null,
    passCondition: definition?.pass ?? null, method: definition?.how ?? null,
    command: definition?.command ?? null, methodText: null,
  };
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

function automationOrdinals(db: DatabaseSync, uuid: string): Map<string, string> {
  const rows = db.prepare('SELECT digest FROM automation_versions WHERE automation_id=? ORDER BY rowid').all(uuid);
  return new Map(rows.map((row, index) => [String(row.digest), String(index + 1)]));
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

function automationUuid(db: DatabaseSync, externalId: string): string | null {
  const row = db.prepare('SELECT id FROM automations WHERE external_id=?').get(externalId);
  return row ? String(row.id) : null;
}

function currentAutomationLiveVersion(db: DatabaseSync, externalId: string): string | null {
  const row = db.prepare('SELECT id,live_digest FROM automations WHERE external_id=?').get(externalId);
  if (!row || row.live_digest === null || row.live_digest === undefined) return null;
  return automationOrdinals(db, String(row.id)).get(String(row.live_digest)) ?? null;
}

function automationChanges(db: DatabaseSync, uuid: string | null,
  beforeState: AutomationStateVersion | null, afterState: AutomationStateVersion | null, includeLive: boolean): HistoryValue[] {
  const effective = (state: AutomationStateVersion | null) => state && !state.deleted ? state : null;
  const before = effective(beforeState), after = effective(afterState);
  const ordinals = uuid === null ? new Map<string, string>() : automationOrdinals(db, uuid);
  const describe = (state: AutomationStateVersion | null) => {
    if (!state || !uuid) return null;
    const text = automationVersionText(db, uuid, state.latest);
    return {
      name: state.name,
      schedule: text.schedule,
      condition: text.condition,
      limits: text.limits,
      code: text.code,
      savedVersion: ordinals.get(state.latest) ?? null,
      liveVersion: state.live === null ? null : ordinals.get(state.live) ?? null,
    };
  };
  const beforeInfo = describe(before), afterInfo = describe(after);
  const changes: HistoryValue[] = [];
  const push = (label: string, oldValue: string | null, newValue: string | null) => {
    if (oldValue !== newValue) changes.push({ label, before: oldValue, after: newValue });
  };
  push('name', beforeInfo?.name ?? null, afterInfo?.name ?? null);
  push('schedule', beforeInfo?.schedule ?? null, afterInfo?.schedule ?? null);
  push('condition', beforeInfo?.condition ?? null, afterInfo?.condition ?? null);
  push('limits', beforeInfo?.limits ?? null, afterInfo?.limits ?? null);
  push('code', beforeInfo?.code ?? null, afterInfo?.code ?? null);
  push('savedVersion', beforeInfo?.savedVersion ?? null, afterInfo?.savedVersion ?? null);
  if (includeLive) push('liveVersion', beforeInfo?.liveVersion ?? null, afterInfo?.liveVersion ?? null);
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

function automationStateFromVersion(db: DatabaseSync, id: number | null): AutomationStateVersion | null {
  const version = readHistoryVersionIfPresent(db, id);
  if (!version) return null;
  if (version.kind !== 'automation-state') throw new Error('Automation history references another version kind');
  return version.payload;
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

export function readChangeHistory(db: DatabaseSync, seq: number): HistoryDetail {
  const row = historyRow(db, Number(seq));
  const entry = mapEntry(row);
  const kind = entry.target.kind;
  if (kind === 'git') {
    let git: HistoryGit | undefined;
    if (typeof row.git_json === 'string') {
      try { git = historyGitSchema.parse(JSON.parse(row.git_json)); } catch { git = undefined; }
    }
    return { entry, changes: [], ...(git ? { git } : {}) };
  }
  if (kind === 'project-policy') {
    const change = policyChangeForRow(db, row);
    const changes: HistoryValue[] = change.before === change.after ? [] : [{ label: 'policy', before: change.before, after: change.after }];
    const affectedProjects = effectiveProjects(db, entry.target.id);
    return { entry, changes, ...(affectedProjects.length ? { affectedProjects } : {}) };
  }
  if (kind === 'automation') {
    const before = automationStateFromVersion(db, versionIdValue(row.before_version_id));
    const after = automationStateFromVersion(db, versionIdValue(row.after_version_id));
    const uuid = automationUuid(db, entry.target.id);
    const changes = automationChanges(db, uuid, before, after, true);
    const liveVersion = currentAutomationLiveVersion(db, entry.target.id);
    return { entry, changes, liveVersion };
  }
  const beforeSeq = checkSeqValue(row.before_check_seq);
  const afterSeq = checkSeqValue(row.after_check_seq);
  const before = beforeSeq === null ? null : checkFieldsAt(db, entry.target.id, beforeSeq);
  const after = afterSeq === null ? null : checkFieldsAt(db, entry.target.id, afterSeq);
  return { entry, changes: checkFieldsChanges(before, after) };
}

// ---------------------------------------------------------------------------
// Restore planning

type InternalCheck = { kind: 'check'; entry: string; scopeUuid: string | null; snapshot: CheckSnapshot };
type InternalPolicy = { kind: 'project-policy'; project: string; value: string | null; affectedProjects: string[] };
type InternalAutomation = { kind: 'automation'; automationId: string; target: { name: string; latest: string; deleted: boolean }; liveDigest: string | null };
type InternalItem = InternalCheck | InternalPolicy | InternalAutomation;
type Planned = { auto: PlanItem; internal: InternalItem };
type ComputedPlan = {
  request: { seq: number; mode: 'undo' | 'point' };
  items: Planned[];
  git: HistoryEntry[];
};

function checkScopeUuid(db: DatabaseSync, entry: string): string | null {
  const row = db.prepare('SELECT project_task_id FROM check_catalog_events WHERE entry=? ORDER BY seq LIMIT 1').get(entry);
  if (!row) return null;
  return row.project_task_id === null || row.project_task_id === undefined ? null : String(row.project_task_id);
}

function checkSnapshotAtSeq(db: DatabaseSync, entry: string, seq: number | null): CheckSnapshot {
  if (seq === null) return {};
  return checkStateAt(db, entry, seq)?.snapshot ?? {};
}

function currentCheckFields(db: DatabaseSync, entry: string): CheckFields | null {
  const seq = maxCheckSeq(db);
  return seq === 0 ? null : checkFieldsAt(db, entry, seq);
}

function latestHistoryRow(db: DatabaseSync, kind: HistoryEntry['target']['kind'], targetId: string): Row | null {
  const row = db.prepare(`SELECT * FROM change_history WHERE kind=? AND target_id=? ORDER BY seq DESC LIMIT 1`).get(kind, targetId);
  return row ?? null;
}

function currentAutomation(db: DatabaseSync, id: string) {
  const row = db.prepare(`SELECT a.id,a.external_id,p.external_id AS project,a.name,a.latest_digest,a.live_digest,a.deleted,a.builtin
    FROM automations a LEFT JOIN tasks p ON p.id=a.project_task_id WHERE a.external_id=?`).get(id);
  if (!row) return null;
  const uuid = String(row.id);
  const liveDigest = row.live_digest === null || row.live_digest === undefined ? null : String(row.live_digest);
  const liveVersion = liveDigest === null ? null : automationOrdinals(db, uuid).get(liveDigest) ?? null;
  return {
    uuid, id: String(row.external_id), project: row.project === null || row.project === undefined ? null : String(row.project),
    builtin: row.builtin === null || row.builtin === undefined ? null : String(row.builtin),
    state: {
      name: String(row.name), latest: String(row.latest_digest), live: liveDigest, deleted: Number(row.deleted) === 1,
    } satisfies AutomationStateVersion,
    liveVersion,
  };
}

function currentPolicy(db: DatabaseSync, project: string): { title: string; value: string | null } | null {
  const row = db.prepare("SELECT title FROM tasks WHERE external_id=? AND kind='project' AND lifecycle<>'deleted'").get(project);
  if (!row) return null;
  const values = readTaskValues(db, [project]).get(project) ?? {};
  const value = values[PROJECT_POLICY];
  return { title: String(row.title), value: typeof value === 'string' ? value : null };
}

function defaultSelected(mode: 'undo' | 'point', status: PlanItem['status'], entry: HistoryEntry): boolean {
  if (status !== 'ready') return false;
  if (mode === 'undo') return true;
  return !entry.minor && entry.actor !== null && entry.actor !== 'human';
}

function stateAfterRow(db: DatabaseSync, row: Row): { check?: CheckSnapshot; policy?: string | null; automation?: AutomationStateVersion | null } {
  const kind = String(row.kind);
  if (kind === 'check') return { check: checkSnapshotAtSeq(db, String(row.target_id), checkSeqValue(row.after_check_seq)) };
  if (kind === 'project-policy') return { policy: policyChangeForRow(db, row).after };
  return { automation: automationStateFromVersion(db, versionIdValue(row.after_version_id)) };
}

function stateBeforeRow(db: DatabaseSync, row: Row): { check?: CheckSnapshot; policy?: string | null; automation?: AutomationStateVersion | null } {
  const kind = String(row.kind);
  if (kind === 'check') return { check: checkSnapshotAtSeq(db, String(row.target_id), checkSeqValue(row.before_check_seq)) };
  if (kind === 'project-policy') return { policy: policyChangeForRow(db, row).before };
  return { automation: automationStateFromVersion(db, versionIdValue(row.before_version_id)) };
}

function planCheck(db: DatabaseSync, mode: 'undo' | 'point', row: Row, targetSnapshot: CheckSnapshot,
  entry: HistoryEntry, latestSeq: number): Planned | null {
  const entryId = String(row.target_id);
  const currentFields = currentCheckFields(db, entryId);
  const targetFields = checkFieldsFromSnapshot(db, targetSnapshot);
  const changes = checkFieldsChanges(currentFields, targetFields);
  const problem = checkRestoreProblem(db, entryId, targetSnapshot);
  let status: PlanItem['status'];
  if (problem !== null) status = 'unsupported';
  else if (mode === 'undo' && latestSeq !== Number(row.seq)) status = 'changed-later';
  else status = 'ready';
  if (status !== 'unsupported' && changes.length === 0) return null;
  const auto: PlanItem = {
    entry, changes, status, selected: defaultSelected(mode, status, entry), expected: latestSeq,
  };
  return {
    auto,
    internal: { kind: 'check', entry: entryId, scopeUuid: checkScopeUuid(db, entryId), snapshot: targetSnapshot },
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
  const id = String(row.target_id), current = currentAutomation(db, id);
  if (!current) return null;
  const targetEffective = targetState && !targetState.deleted ? targetState : null;
  const savedChanges = automationChanges(db, current.uuid, current.state, targetState, false);
  const targetLive = targetEffective?.live ?? null;
  const liveChanged = current.state.live !== targetLive;
  let changes = savedChanges;
  let liveOnly = false;
  if (changes.length === 0 && liveChanged) {
    liveOnly = true;
    const targetLiveVersion = targetLive === null ? null : automationOrdinals(db, current.uuid).get(targetLive) ?? null;
    changes = [{ label: 'liveVersion', before: current.liveVersion, after: targetLiveVersion }];
  }
  if (changes.length === 0 && !liveOnly) return null;
  let status: PlanItem['status'] = 'ready';
  const wantedDeleted = targetState === null || targetState.deleted;
  if (liveOnly) status = 'unsupported';
  if (wantedDeleted) {
    if (current.state.live !== null || current.builtin !== null) status = 'unsupported';
  } else {
    if (!targetState || !db.prepare('SELECT 1 FROM automation_versions WHERE automation_id=? AND digest=?')
      .get(current.uuid, targetState.latest)) status = 'unsupported';
    else if (!targetState.name.trim()) status = 'unsupported';
  }
  if (status !== 'unsupported' && mode === 'undo' && latestSeq !== Number(row.seq)) status = 'changed-later';
  const target = wantedDeleted
    ? { name: targetState?.name || current.state.name, latest: targetState?.latest || current.state.latest, deleted: true }
    : { name: targetState!.name, latest: targetState!.latest, deleted: false };
  const auto: PlanItem = {
    entry, changes, status, selected: defaultSelected(mode, status, entry), expected: latestSeq,
    liveVersion: current.liveVersion,
  };
  return {
    auto,
    internal: { kind: 'automation', automationId: id, target, liveDigest: current.state.live },
  };
}

function computePlan(db: DatabaseSync, request: { seq: number; mode: 'undo' | 'point' }): ComputedPlan {
  const boundary = historyRow(db, request.seq);
  const boundaryEntry = mapEntry(boundary);
  const items: Planned[] = [];
  const git: HistoryEntry[] = [];
  if (request.mode === 'undo') {
    if (boundaryEntry.target.kind === 'git') {
      return { request, items: [], git: [boundaryEntry] };
    }
    const latest = latestHistoryRow(db, boundaryEntry.target.kind, boundaryEntry.target.id);
    const latestSeq = latest ? Number(latest.seq) : boundaryEntry.seq;
    const before = stateBeforeRow(db, boundary);
    let planned: Planned | null = null;
    if (boundaryEntry.target.kind === 'check')
      planned = planCheck(db, 'undo', boundary, before.check ?? {}, boundaryEntry, latestSeq);
    else if (boundaryEntry.target.kind === 'project-policy')
      planned = planPolicy(db, 'undo', boundary, before.policy ?? null, boundaryEntry, latestSeq);
    else
      planned = planAutomation(db, 'undo', boundary, before.automation ?? null, boundaryEntry, latestSeq);
    if (planned) items.push(planned);
    const related = boundaryEntry.task === null ? [] : db.prepare(`SELECT * FROM change_history
      WHERE kind='git' AND task=? ORDER BY seq DESC`).all(boundaryEntry.task).map(mapEntry);
    return { request, items, git: related };
  }

  const position = [boundaryEntry.at, boundaryEntry.seq] as const;
  const afterRows = db.prepare(`SELECT * FROM change_history WHERE project IS ? AND (at,seq)>(?,?)
    AND kind IN ('check','automation','project-policy') ORDER BY at DESC,seq DESC`).all(boundaryEntry.project, ...position);
  const seen = new Map<string, Row>();
  for (const row of afterRows) {
    const key = `${String(row.kind)}:${String(row.target_id)}`;
    if (!seen.has(key)) seen.set(key, row); // newest change per target
  }
  for (const row of seen.values()) {
    const targetKind = String(row.kind);
    const targetId = String(row.target_id);
    const representative = mapEntry(row);
    const latest = latestHistoryRow(db, targetKind as HistoryEntry['target']['kind'], targetId);
    const latestSeq = latest ? Number(latest.seq) : Number(row.seq);
    const atOrBefore = db.prepare(`SELECT * FROM change_history WHERE kind=? AND target_id=? AND project IS ? AND (at,seq)<=(?,?)
      ORDER BY at DESC,seq DESC LIMIT 1`).get(targetKind, targetId, boundaryEntry.project, ...position);
    let target: ReturnType<typeof stateAfterRow>;
    if (atOrBefore) target = stateAfterRow(db, atOrBefore);
    else {
      const earliest = db.prepare(`SELECT * FROM change_history WHERE kind=? AND target_id=? AND project IS ? AND (at,seq)>(?,?)
        ORDER BY at,seq LIMIT 1`).get(targetKind, targetId, boundaryEntry.project, ...position);
      target = earliest ? stateBeforeRow(db, earliest) : {};
    }
    let planned: Planned | null = null;
    if (targetKind === 'check') planned = planCheck(db, 'point', row, target.check ?? {}, representative, latestSeq);
    else if (targetKind === 'project-policy') planned = planPolicy(db, 'point', row, target.policy ?? null, representative, latestSeq);
    else if (targetKind === 'automation') planned = planAutomation(db, 'point', row, target.automation ?? null, representative, latestSeq);
    if (planned) items.push(planned);
  }
  const gitRows = db.prepare(`SELECT * FROM change_history WHERE project IS ? AND kind='git' AND (at,seq)>(?,?)
    ORDER BY at DESC,seq DESC`).all(boundaryEntry.project, ...position);
  git.push(...gitRows.map(mapEntry));
  return { request, items, git };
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

function userActor(actor: string): 'human' {
  const normalized = actor.trim().toLowerCase();
  if (normalized === 'human' || normalized === 'person' || normalized === 'user') return 'human';
  throw new Problem(PROBLEM_CODE.forbidden, 'Only a person can restore settings');
}

function withTransaction<T>(db: DatabaseSync, work: () => T): T {
  if (db.isTransaction) return work();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function applyChangeRestore(db: DatabaseSync, input: HistoryRestoreApply, actor: string): HistoryRestoreResult {
  const parsed = parseInput(historyRestoreApplySchema, input);
  const storedActor = userActor(actor);
  const run = (): HistoryRestoreResult => {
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
    const atMs = Date.now();
    const atIso = new Date(atMs).toISOString();
    for (const item of chosen) {
      const internal = item.internal;
      if (internal.kind === 'check') {
        const result = appendRestoredCheck(db, {
          entry: internal.entry, scopeUuid: internal.scopeUuid, snapshot: internal.snapshot,
          actor: { kind: 'human' }, at: atIso,
        });
        restored.push(result.historySeq);
      } else if (internal.kind === 'project-policy') {
        const seq = writeProjectPolicyValue(db, internal.project, internal.value, atIso, {
          actor: storedActor, action: 'restored',
        });
        if (seq === null) throw new Problem(PROBLEM_CODE.conflict, 'The project policy did not change');
        restored.push(seq);
      } else {
        const result = restoreBundleAutomation(db, '', internal.automationId, internal.target, storedActor, atMs);
        restored.push(result.historySeq);
      }
    }
    return { restored };
  };
  return withTransaction(db, run);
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
