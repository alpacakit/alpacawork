import type { DatabaseSync } from 'node:sqlite';
import type { HistoryEntry } from '@alpacawork/contract';
import { checkFieldsAt } from './check-catalog-state.js';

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

export type AutomationSnapshot = {
  id: string;
  project: string | null;
  name: string;
  latest: string;
  live: string | null;
  deleted: boolean;
};

export type AutomationStateVersion = { name: string; latest: string; live: string | null; deleted: boolean };
export type StoredHistoryVersion = { id: number; kind: 'automation-state'; targetId: string; payload: AutomationStateVersion; createdAt: number };

export function storeHistoryVersion(db: DatabaseSync, targetId: string, payload: AutomationStateVersion, createdAt: number): number {
  const result = db.prepare(`INSERT INTO change_history_versions(kind,target_id,payload,created_at) VALUES ('automation-state',?,?,?)`)
    .run(targetId, JSON.stringify(payload), createdAt);
  return Number(result.lastInsertRowid);
}

export function readHistoryVersion(db: DatabaseSync, id: number): StoredHistoryVersion {
  const row = db.prepare('SELECT id,kind,target_id,payload,created_at FROM change_history_versions WHERE id=?').get(id);
  if (!row) throw new Error(`Change history version is missing: ${id}`);
  const base = { id: Number(row.id), targetId: String(row.target_id), createdAt: Number(row.created_at) };
  const payload = JSON.parse(String(row.payload)) as unknown;
  const state = (payload ?? {}) as Record<string, unknown>;
  return {
    ...base, kind: 'automation-state',
    payload: {
      name: typeof state.name === 'string' ? state.name : '',
      latest: typeof state.latest === 'string' ? state.latest : '',
      live: typeof state.live === 'string' ? state.live : null,
      deleted: state.deleted === true,
    },
  };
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
  before: string | null;
  after: string | null;
  at: number;
  actor: unknown;
  action?: 'restored';
  task?: string | null;
  minor?: boolean;
}): number | null {
  if (input.before === input.after && input.action !== 'restored') return null;
  const action = input.action ?? (input.before === null ? 'created' : input.after === null ? 'removed' : 'updated');
  return insertHistoryEntry(db, {
    at: input.at, kind: 'project-policy', targetId: input.project, project: input.project,
    title: input.projectTitle, action, actor: normalizeHistoryActor(input.actor), task: input.task ?? null,
    minor: input.minor ?? false, taskVersionId: input.versionId,
  });
}

function sameAutomationSnapshot(a: AutomationSnapshot, b: AutomationSnapshot): boolean {
  return a.name === b.name && a.latest === b.latest && a.live === b.live && a.deleted === b.deleted;
}

function automationAction(before: AutomationSnapshot | null, after: AutomationSnapshot | null): HistoryEntry['action'] {
  if (!before && after) return 'created';
  if (before && !after) return 'removed';
  if (!before || !after) return 'updated';
  if (!before.deleted && after.deleted) return 'removed';
  if (before.deleted && !after.deleted) return 'restored';
  if (before.latest !== after.latest || before.name !== after.name) return 'updated';
  if (before.live !== after.live) return after.live ? 'activated' : 'deactivated';
  return 'updated';
}

function automationVersionPayload(state: AutomationSnapshot): AutomationStateVersion {
  return { name: state.name, latest: state.latest, live: state.live, deleted: state.deleted };
}

export function recordAutomationHistory(db: DatabaseSync, input: {
  before: AutomationSnapshot | null;
  after: AutomationSnapshot | null;
  at: number;
  actor: unknown;
  action?: HistoryEntry['action'];
  task?: string | null;
  minor?: boolean;
}): number | null {
  const { before, after } = input;
  if (!before && !after) return null;
  if (before && after && sameAutomationSnapshot(before, after)) return null;
  const reference = after ?? before!;
  const action = input.action ?? automationAction(before, after);
  const beforeVersionId = before
    ? storeHistoryVersion(db, reference.id, automationVersionPayload(before), Math.trunc(input.at))
    : null;
  const afterVersionId = after
    ? storeHistoryVersion(db, reference.id, automationVersionPayload(after), Math.trunc(input.at))
    : null;
  const title = after && !after.deleted ? after.name : before?.name ?? after?.name ?? reference.name;
  return insertHistoryEntry(db, {
    at: input.at, kind: 'automation', targetId: reference.id, project: reference.project,
    title, action, actor: normalizeHistoryActor(input.actor), task: input.task ?? null,
    minor: input.minor ?? false, beforeVersionId, afterVersionId,
  });
}

function checkAction(db: DatabaseSync, entry: string, eventKind: string, previousSeq: number | null, eventSeq: number): HistoryEntry['action'] {
  if (eventKind === 'restored') return 'restored';
  if (eventKind === 'deleted') return 'removed';
  if (eventKind === 'changed' || eventKind === 'overridden') return 'updated';
  if (eventKind === 'unfollowed') {
    const afterSnapshot = checkFieldsAt(db, entry, eventSeq);
    return afterSnapshot ? 'updated' : 'removed';
  }
  return previousSeq === null ? 'created' : 'updated';
}

export function recordCheckHistory(db: DatabaseSync, input: {
  eventSeq: number;
  previousSeq: number | null;
  entry: string;
  eventKind: string;
  project: string | null;
  at: number;
  actor: unknown;
  task: string | null;
}): number {
  const after = checkFieldsAt(db, input.entry, input.eventSeq);
  const before = input.previousSeq === null ? null : checkFieldsAt(db, input.entry, input.previousSeq);
  const title = after?.text ?? before?.text ?? input.entry;
  // Moving a check only changes its position in the catalog.
  const minor = input.eventKind === 'changed' && before !== null && after !== null &&
    before.path !== after.path && before.text === after.text && before.when === after.when &&
    before.passCondition === after.passCondition && before.method === after.method &&
    before.command === after.command && before.methodText === after.methodText;
  return insertHistoryEntry(db, {
    at: input.at, kind: 'check', targetId: input.entry, project: input.project, title,
    action: checkAction(db, input.entry, input.eventKind, input.previousSeq, input.eventSeq),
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

export function readHistoryVersionIfPresent(db: DatabaseSync, id: number | null): StoredHistoryVersion | null {
  return id === null ? null : readHistoryVersion(db, id);
}
