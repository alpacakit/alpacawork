import type { Caller } from '@alpacawork/contract/command-access';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { changeReasonInputSchema, changeReasonSchema, policyKey, type ChangeHistoryKind, type HistoryEntry, type HistoryReason } from '@alpacawork/contract';
import type { AutomationEditApproval } from '@alpacawork/contract/automation-program';
import { parseInput, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { recordHistoryChange } from '../coordinator/changes.js';
import { commitTitle, pullRequestReference } from '../git-references.js';
import { isReplaced, replaceCommit, saveGitRef } from './git-refs.js';
import { checkFieldsReader, type Scope, type CheckFields } from './check-catalog-state.js';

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

type OperationContext = { at: number; actor: unknown; kind: string };
export function validateChangeReason(caller: Pick<Caller, 'kind'>, reason: unknown): string | null {
  const text = parseInput(changeReasonInputSchema, reason);
  if (text) return text;
  if (caller.kind === 'human') return null;
  const message = 'Provide a change reason';
  throw new Problem(PROBLEM_CODE.invalidInput, message, undefined, {
    reason: { kind: 'validation_error' }, issues: [{ path: 'reason', code: 'required', message }],
  });
}

type ReasonSource = Extract<HistoryReason, { status: 'recorded' }>['source'];

export const systemChangeReason = (code: string) => ({ system: code } as const);

export function startChangeOperation(db: DatabaseSync, context: OperationContext) {
  let operationId: number | undefined;
  return {
    addReason(input: { source: ReasonSource; text: unknown }): number {
      const body = parseInput(changeReasonSchema, input.text);
      if (!db.isTransaction) throw new Error('A change operation requires a write transaction');
      if (operationId === undefined) {
        operationId = Number(db.prepare('INSERT INTO change_operations (at,actor,kind) VALUES (?,?,?)')
          .run(Math.trunc(context.at), normalizeHistoryActor(context.actor) ?? 'unknown', context.kind).lastInsertRowid);
      }
      return Number(db.prepare('INSERT INTO change_reasons (operation_id,source,body) VALUES (?,?,?)')
        .run(operationId, input.source, body).lastInsertRowid);
    },
  };
}

export function saveChangeReason(db: DatabaseSync, input: OperationContext & { reason: string | null }): number | null {
  if (input.reason === null) return null;
  return startChangeOperation(db, input).addReason({ source: 'user', text: input.reason });
}

export type HistoryScope = { kind: ChangeHistoryKind; targetId: string; project: string | null };
export type CanReadHistory = (scope: HistoryScope) => boolean;

/** A shared reason is visible only to a reader who can read all the effects it describes. */
export function readStoredChangeReason(db: DatabaseSync, reasonId: number | null, canRead: CanReadHistory): HistoryReason {
  if (reasonId === null) return { status: 'missing' };
  const reason = db.prepare('SELECT source,body FROM change_reasons WHERE id=?').get(reasonId);
  if (!reason) throw new Error(`Change reason is missing: ${reasonId}`);
  const effects = db.prepare('SELECT kind,target_id,project FROM change_history WHERE reason_id=?').all(reasonId);
  if (!effects.length) throw new Error(`Change reason has no history: ${reasonId}`);
  for (const effect of effects) {
    if (!canRead({ kind: String(effect.kind) as ChangeHistoryKind, targetId: String(effect.target_id), project: effect.project as string | null })) {
      return { status: 'restricted' };
    }
  }
  return { status: 'recorded', source: reason.source as ReasonSource, text: String(reason.body) };
}

export type AutomationStateVersion = {
  name: string;
  latest: string;
  live: string | null;
  editApproval: AutomationEditApproval | null;
  deleted: boolean;
};
export type AutomationSnapshot = AutomationStateVersion & {
  id: string;
  uuid: string;
  project: string | null;
};

function storeAutomationStateVersion(db: DatabaseSync, state: AutomationSnapshot): number {
  const row = db.prepare(`INSERT INTO automation_state_versions(target_id,automation_id,name,latest_digest,live_digest,edit_approval,deleted)
    VALUES (?,?,?,?,?,?,?) RETURNING id`).get(state.id, state.uuid, state.name, state.latest, state.live, state.editApproval, +state.deleted)!;
  return Number(row.id);
}

export function readAutomationStateVersion(db: DatabaseSync, id: number | null): AutomationStateVersion | null {
  if (id === null) return null;
  const row = db.prepare('SELECT name,latest_digest,live_digest,edit_approval,deleted FROM automation_state_versions WHERE id=?').get(id);
  if (!row) throw new Error(`Automation state version is missing: ${id}`);
  return decodeAutomationState(row);
}

function decodeAutomationState(row: Record<string, SQLOutputValue>): AutomationStateVersion {
  return {
    name: String(row.name),
    latest: String(row.latest_digest),
    live: row.live_digest as string | null,
    editApproval: (row.edit_approval ?? null) as AutomationEditApproval | null,
    deleted: row.deleted === 1,
  };
}

function storeApprovalVersion(db: DatabaseSync, targetId: string, editApproval: AutomationEditApproval | null): number {
  const row = db.prepare('INSERT INTO automation_approval_versions(target_id,edit_approval) VALUES (?,?) RETURNING id')
    .get(targetId, editApproval)!;
  return Number(row.id);
}

export function readApprovalVersion(db: DatabaseSync, id: number | null): AutomationEditApproval | null {
  if (id === null) return null;
  const row = db.prepare('SELECT edit_approval FROM automation_approval_versions WHERE id=?').get(id);
  if (!row) throw new Error(`Automation approval version is missing: ${id}`);
  return (row.edit_approval ?? null) as AutomationEditApproval | null;
}

/** Where a Git entry comes from: the one record that says more about its commit or pull request. */
export type GitSource =
  | { deliverableVersionId: number; part: string }
  | { runId: number; branch: string | null };

type EntryInput = {
  at: number;
  kind: ChangeHistoryKind;
  targetId: string;
  project: string | null;
  title: string;
  action: HistoryEntry['action'];
  actor: unknown;
  /** The task the change belongs to when that is not the task of the agent that made it. */
  task?: string | null;
  minor?: boolean;
  beforeCheckSeq?: number | null;
  afterCheckSeq?: number | null;
  beforeVersionId?: number | null;
  afterVersionId?: number | null;
  beforePolicyVersionId?: number | null;
  afterPolicyVersionId?: number;
  gitSource?: GitSource;
  /** The work copy a commit, or what is not committed yet, was found in. */
  workCopy?: string;
  reasonId?: number | null;
  beforeModelVersionId?: number | null;
  afterModelVersionId?: number;
  beforeApprovalVersionId?: number | null;
  afterApprovalVersionId?: number;
};

/** The task an agent made a change in; a change by a person or by the coordinator belongs to none. */
function taskOfActor(db: DatabaseSync, actor: unknown): string | null {
  const { placementId } = (actor ?? {}) as { placementId?: string };
  return placementId === undefined ? null : String(db.prepare('SELECT task_id FROM placements WHERE id=?').get(placementId)!.task_id);
}

export function insertHistoryEntry(db: DatabaseSync, input: EntryInput): number {
  const git = input.gitSource;
  const [run, branch, deliverableVersion, part] = !git ? [null, null, null, null]
    : 'runId' in git ? [git.runId, git.branch, null, null] : [null, null, git.deliverableVersionId, git.part];
  const result = db.prepare(`INSERT INTO change_history(at,kind,target_id,project,title,action,actor,task,minor,
    before_check_seq,after_check_seq,before_version_id,after_version_id,before_policy_version_id,after_policy_version_id,reason_id,
    before_model_version_id,after_model_version_id,before_approval_version_id,after_approval_version_id,
    deliverable_version_id,deliverable_part,run_id,git_branch,work_copy)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    Math.trunc(input.at), input.kind, input.targetId, input.project, input.title, input.action,
    normalizeHistoryActor(input.actor), input.task ?? taskOfActor(db, input.actor),
    input.minor ? 1 : 0, input.beforeCheckSeq ?? null, input.afterCheckSeq ?? null,
    input.beforeVersionId ?? null, input.afterVersionId ?? null, 
    input.beforePolicyVersionId ?? null, input.afterPolicyVersionId ?? null,
    input.reasonId ?? null,
    input.beforeModelVersionId ?? null, input.afterModelVersionId ?? null,
    input.beforeApprovalVersionId ?? null, input.afterApprovalVersionId ?? null,
    deliverableVersion, part, run, branch, input.workCopy ?? null);
  const seq = Number(result.lastInsertRowid);
  recordHistoryChange(db, input.actor, input.kind, seq);
  return seq;
}

export function recordPolicyHistory(db: DatabaseSync, input: {
  project: string | null;
  title: string;
  beforeVersionId: number | null;
  afterVersionId: number;
  reasonId: number | null;
  at: number;
  actor: unknown;
  action: HistoryEntry['action'];
}): number {
  return insertHistoryEntry(db, {
    at: input.at, kind: 'policy', targetId: policyKey(input.project), project: input.project,
    title: input.title, action: input.action, actor: input.actor, reasonId: input.reasonId,
    beforePolicyVersionId: input.beforeVersionId, afterPolicyVersionId: input.afterVersionId,
  });
}

function sameAutomationState(a: AutomationStateVersion, b: AutomationStateVersion): boolean {
  return a.name === b.name && a.latest === b.latest && a.live === b.live && a.editApproval === b.editApproval && a.deleted === b.deleted;
}

export function recordAutomationHistory(db: DatabaseSync, input: {
  before: AutomationSnapshot | null;
  after: AutomationSnapshot;
  at: number;
  actor: unknown;
  action: HistoryEntry['action'];
  reasonId: number | null | (() => number | null);
}): number | null {
  const { before, after } = input;
  if (before && sameAutomationState(before, after)) return null;
  let beforeVersionId: number | null = null;
  if (before) {
    const previous = db.prepare(`SELECT v.id,v.name,v.latest_digest,v.live_digest,v.edit_approval,v.deleted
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
    action: input.action, actor: input.actor,
    beforeVersionId, afterVersionId: storeAutomationStateVersion(db, after),
    reasonId: typeof input.reasonId === 'function' ? input.reasonId() : input.reasonId,
  });
}

export function recordAutomationApprovalHistory(db: DatabaseSync, input: {
  targetId: string;
  project: string | null;
  title: string;
  before: AutomationEditApproval | null;
  after: AutomationEditApproval | null;
  at: number;
  actor: unknown;
  reasonId: number | null;
}): number | null {
  if (input.before === input.after) return null;
  const previous = db.prepare(`SELECT v.id,v.edit_approval
    FROM change_history h JOIN automation_approval_versions v ON v.id=h.after_approval_version_id
    WHERE h.kind='automation-approval' AND h.target_id=? ORDER BY h.seq DESC LIMIT 1`).get(input.targetId);
  const beforeApprovalVersionId = previous && ((previous.edit_approval ?? null) as AutomationEditApproval | null) === input.before
    ? Number(previous.id)
    : storeApprovalVersion(db, input.targetId, input.before);
  const afterApprovalVersionId = storeApprovalVersion(db, input.targetId, input.after);
  return insertHistoryEntry(db, {
    at: input.at, kind: 'automation-approval', targetId: input.targetId, project: input.project,
    title: input.title, action: 'updated', actor: input.actor,
    beforeApprovalVersionId, afterApprovalVersionId, reasonId: input.reasonId,
  });
}

function checkAction(eventKind: string, previousSeq: number | null, available: boolean): HistoryEntry['action'] {
  if (eventKind === 'restored') return 'restored';
  if (eventKind === 'deleted' || eventKind === 'unfollowed' && !available) return 'removed';
  return previousSeq === null ? 'created' : 'updated';
}

/** Whether two readings of a check hold the same content; where it stands in the catalog is not part of it. */
export const sameCheckContent = (before: CheckFields, after: CheckFields) => before.text === after.text &&
  before.when === after.when && before.pass === after.pass && before.how === after.how &&
  before.command === after.command && before.howText === after.howText;

export function recordCheckHistory(db: DatabaseSync, input: {
  eventSeq: number;
  previousSeq: number | null;
  entry: string;
  eventKind: string;
  scope: Scope;
  at: number;
  actor: unknown;
  reasonId: number | null;
}): number {
  const common = {
    at: input.at, kind: 'check' as const, targetId: input.entry, project: input.scope.id,
    actor: input.actor, reasonId: input.reasonId,
    beforeCheckSeq: input.previousSeq, afterCheckSeq: input.eventSeq,
  };
  if (input.eventKind === 'folder') {
    return insertHistoryEntry(db, {
      ...common, title: input.entry.slice(1), action: input.previousSeq === null ? 'created' : 'updated',
    });
  }
  const fieldsAt = checkFieldsReader(db, [{ check: input.entry, throughSeq: input.eventSeq }]);
  const after = fieldsAt(input.entry, input.eventSeq);
  const before = input.previousSeq === null ? null : fieldsAt(input.entry, input.eventSeq - 1);
  const title = after?.text ?? before?.text ?? input.entry;
  // Moving a check only changes its position in the catalog.
  const minor = input.eventKind === 'changed' && before !== null && after !== null &&
    before.path !== after.path && sameCheckContent(before, after);
  return insertHistoryEntry(db, {
    ...common, title, action: checkAction(input.eventKind, input.previousSeq, after !== null), minor,
  });
}

export function recordModelRuleHistory(db: DatabaseSync, input: {
  at: number;
  actor: unknown;
  project: string | null;
  title: string;
  targetId: string;
  action: HistoryEntry['action'];
  beforeVersionId: number | null;
  afterVersionId: number;
  reasonId: number | null;
}): number {
  return insertHistoryEntry(db, {
    at: input.at, kind: 'model-rule', targetId: input.targetId, project: input.project,
    title: input.title, action: input.action, actor: input.actor,
    reasonId: input.reasonId, beforeModelVersionId: input.beforeVersionId, afterModelVersionId: input.afterVersionId,
  });
}

/**
 * Records a commit or pull request that a Run made or a deliverable version added. `ref` is its whole SHA or its
 * address. A Run's occurrence is recorded once, a merge has one entry, and so has a commit whoever tells of it: one its work copy
 * already told of (file-changes.ts) becomes the Run's, and one that was amended since is not recorded again.
 */
export function recordGitReference(db: DatabaseSync, input: {
  at: number;
  project: string | null;
  actor: unknown;
  task: string | null;
  type: 'commit' | 'pr';
  ref: string;
  action: 'referenced' | 'committed' | 'created' | 'merged';
  source: GitSource;
  /** A commit's subject, or a pull request's title. */
  title?: string;
  remote?: string | null;
  /** The commit this one amended. */
  replaces?: string | null;
  /** The commit that merged a pull request. */
  mergeSha?: string;
}): void {
  const { source, action, ref } = input;
  if (action === 'committed' || action === 'merged') saveGitRef(db, { ref, remote: input.remote, mergeSha: input.mergeSha });
  if ('runId' in source) {
    if (action === 'committed') {
      // One that was amended in turn, told late, still took the place of the one before it.
      if (input.replaces) replaceCommit(db, input.replaces, ref);
      if (isReplaced(db, ref)) return;
      const found = db.prepare("SELECT seq,run_id FROM change_history WHERE action='committed' AND target_id=?").get(ref);
      if (found) {
        if (found.run_id === null) db.prepare('UPDATE change_history SET run_id=?,git_branch=?,actor=?,task=?,project=? WHERE seq=?')
          .run(source.runId, source.branch, normalizeHistoryActor(input.actor), input.task, input.project, found.seq!);
        return;
      }
    } else if (action === 'merged' && db.prepare("SELECT 1 FROM change_history WHERE action='merged' AND target_id=?").get(ref)) return;
    else if (db.prepare('SELECT 1 FROM change_history WHERE run_id=? AND action=? AND target_id=?').get(source.runId, action, ref)) return;
  }
  insertHistoryEntry(db, {
    at: input.at, kind: 'git', targetId: ref, project: input.project,
    title: input.title || (input.type === 'commit' ? commitTitle(ref) : pullRequestReference(ref).title),
    action, actor: input.actor, task: input.task, gitSource: source,
  });
}
