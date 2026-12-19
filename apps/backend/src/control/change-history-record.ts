import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { HistoryEntry } from '@alpacawork/contract';
import { checkFieldsAt, type Scope } from './check-catalog-state.js';

/** The actor text shared by change-history writers; the screen translates human/system and shows others as recorded. */
export function normalizeHistoryActor(actor: unknown): string | null {
  if (actor === null || actor === undefined) return null;
  if (typeof actor === 'string') {
    const text = actor.trim();
    if (!text) return null;
    if (text === 'person' || text === 'user') return 'human';
    return text;
  }
  if (typeof actor !== 'object') return null;
  const kind = (actor as { kind?: unknown }).kind;
  if (kind === 'human') return 'human';
  if (kind === 'main' || kind === 'coordinator') return 'coordinator';
  if (kind === 'placement') return 'run';
  if (kind === 'automation') return 'automation';
  if (kind === 'system') return 'system';
  return typeof kind === 'string' ? kind : null;
}

export type AutomationStateVersion = { name: string; latest: string; live: string | null; deleted: boolean };
export type AutomationSnapshot = AutomationStateVersion & {
  id: string;
  uuid: string;
  project: string | null;
};

function storeAutomationStateVersion(db: DatabaseSync, state: AutomationSnapshot): number {
  const row = db.prepare(`INSERT INTO automation_state_versions(target_id,automation_id,name,latest_digest,live_digest,deleted)
    VALUES (?,?,?,?,?,?) RETURNING id`).get(state.id, state.uuid, state.name, state.latest, state.live, +state.deleted)!;
  return Number(row.id);
}

export function readAutomationStateVersion(db: DatabaseSync, id: number | null): AutomationStateVersion | null {
  if (id === null) return null;
  const row = db.prepare('SELECT name,latest_digest,live_digest,deleted FROM automation_state_versions WHERE id=?').get(id);
  if (!row) throw new Error(`Automation state version is missing: ${id}`);
  return decodeAutomationState(row);
}

function decodeAutomationState(row: Record<string, SQLOutputValue>): AutomationStateVersion {
  return { name: String(row.name), latest: String(row.latest_digest), live: row.live_digest as string | null, deleted: row.deleted === 1 };
}

type EntryInput = {
  at: number;
  kind: 'check' | 'automation' | 'project-policy' | 'git';
  targetId: string;
  project: string | null;
  title: string;
  action: HistoryEntry['action'];
  actor: string | null;
  task: string | null;
  minor?: boolean;
  beforeCheckSeq?: number | null;
  afterCheckSeq?: number | null;
  beforeVersionId?: number | null;
  afterVersionId?: number | null;
  taskVersionId?: number | null;
  gitJson?: string | null;
  sourceKey?: string | null;
};

function insertHistoryEntry(db: DatabaseSync, input: EntryInput): number {
  const result = db.prepare(`INSERT INTO change_history(at,kind,target_id,project,title,action,actor,task,minor,
    before_check_seq,after_check_seq,before_version_id,after_version_id,task_version_id,git_json,source_key)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    Math.trunc(input.at), input.kind, input.targetId, input.project, input.title, input.action, input.actor, input.task,
    input.minor ? 1 : 0, input.beforeCheckSeq ?? null, input.afterCheckSeq ?? null,
    input.beforeVersionId ?? null, input.afterVersionId ?? null, input.taskVersionId ?? null,
    input.gitJson ?? null, input.sourceKey ?? null);
  return Number(result.lastInsertRowid);
}

export function recordProjectPolicyHistory(db: DatabaseSync, input: {
  project: string;
  projectTitle: string;
  versionId: number;
  at: number;
  actor: unknown;
  action: 'created' | 'removed' | 'updated' | 'restored';
  task?: string | null;
  minor?: boolean;
}): number {
  return insertHistoryEntry(db, {
    at: input.at, kind: 'project-policy', targetId: input.project, project: input.project,
    title: input.projectTitle, action: input.action, actor: normalizeHistoryActor(input.actor), task: input.task ?? null,
    minor: input.minor ?? false, taskVersionId: input.versionId,
  });
}

function sameAutomationState(a: AutomationStateVersion, b: AutomationStateVersion): boolean {
  return a.name === b.name && a.latest === b.latest && a.live === b.live && a.deleted === b.deleted;
}

export function recordAutomationHistory(db: DatabaseSync, input: {
  before: AutomationSnapshot | null;
  after: AutomationSnapshot;
  at: number;
  actor: unknown;
  action: HistoryEntry['action'];
}): number | null {
  const { before, after } = input;
  if (before && sameAutomationState(before, after)) return null;
  let beforeVersionId: number | null = null;
  if (before) {
    const previous = db.prepare(`SELECT v.id,v.name,v.latest_digest,v.live_digest,v.deleted
      FROM change_history h JOIN automation_state_versions v ON v.id=h.after_version_id
      WHERE h.kind='automation' AND h.target_id=? ORDER BY h.seq DESC LIMIT 1`).get(after.id);
    if (previous) {
      if (!sameAutomationState(decodeAutomationState(previous), before))
        throw new Error(`Automation settings diverged from history: ${after.id}`);
      beforeVersionId = Number(previous.id);
    } else {
      // The first recorded edit anchors settings that predate change history.
      beforeVersionId = storeAutomationStateVersion(db, before);
    }
  }
  return insertHistoryEntry(db, {
    at: input.at, kind: 'automation', targetId: after.id, project: after.project,
    title: after.deleted ? before?.name ?? after.name : after.name,
    action: input.action, actor: normalizeHistoryActor(input.actor), task: null,
    beforeVersionId, afterVersionId: storeAutomationStateVersion(db, after),
  });
}

function checkAction(eventKind: string, previousSeq: number | null, available: boolean): HistoryEntry['action'] {
  if (eventKind === 'restored') return 'restored';
  if (eventKind === 'deleted' || eventKind === 'unfollowed' && !available) return 'removed';
  return previousSeq === null ? 'created' : 'updated';
}

export function recordCheckHistory(db: DatabaseSync, input: {
  eventSeq: number;
  previousSeq: number | null;
  entry: string;
  eventKind: string;
  scope: Scope;
  at: number;
  actor: unknown;
  task: string | null;
}): number {
  const after = checkFieldsAt(db, input.scope, input.entry, input.eventSeq);
  const before = input.previousSeq === null ? null : checkFieldsAt(db, input.scope, input.entry, input.eventSeq - 1);
  const title = after?.text ?? before?.text ?? input.entry;
  // Moving a check only changes its position in the catalog.
  const minor = input.eventKind === 'changed' && before !== null && after !== null &&
    before.path !== after.path && before.text === after.text && before.when === after.when &&
    before.pass === after.pass && before.how === after.how &&
    before.command === after.command && before.howText === after.howText;
  return insertHistoryEntry(db, {
    at: input.at, kind: 'check', targetId: input.entry, project: input.scope.id, title,
    action: checkAction(input.eventKind, input.previousSeq, after !== null),
    actor: normalizeHistoryActor(input.actor), task: input.task, minor,
    beforeCheckSeq: input.previousSeq, afterCheckSeq: input.eventSeq,
  });
}

export function recordGitReference(db: DatabaseSync, input: {
  at: number;
  project: string | null;
  actor: unknown;
  task: string | null;
  title: string;
  targetId: string;
  action: HistoryEntry['action'];
  git: unknown;
  sourceKey?: string | null;
}): number | null {
  if (input.sourceKey) {
    const existing = db.prepare('SELECT seq FROM change_history WHERE source_key=?').get(input.sourceKey);
    if (existing) return Number(existing.seq);
  }
  return insertHistoryEntry(db, {
    at: input.at, kind: 'git', targetId: input.targetId, project: input.project, title: input.title,
    action: input.action, actor: normalizeHistoryActor(input.actor), task: input.task, minor: false,
    gitJson: JSON.stringify(input.git), sourceKey: input.sourceKey ?? null,
  });
}
