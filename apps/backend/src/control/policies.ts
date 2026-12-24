/**
 * The one place that reads and writes `policy_versions`: the policy agents follow, one global for the workspace
 * (project null) and one per project. Each save appends a revision; the latest is in effect and an empty text is none.
 * Which policies reach a launch, and in what order, is project-settings' `policyChain`.
 */
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { GLOBAL_POLICY, policyKey, type HistoryEntry, type Policy, type PolicyList } from '@alpacawork/contract';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import type { TaskLifecycle } from '@alpacawork/raw';
import { recordPolicyHistory } from './change-history-record.js';
import { catalogProjects } from './check-catalog-state.js';
import { assertActive } from './task-store.js';

/** A scope whose policy was never written. */
const unwritten = (project: string | null): Policy => ({ project, revision: 0, text: '', savedAt: null });
const decode = (row: Record<string, SQLOutputValue>): Policy => ({ project: row.project as string | null,
  revision: Number(row.revision), text: String(row.text), savedAt: String(row.created_at) });

/** The policies in effect by `policyKey`: the global one and those of `projects`, each present even when never written. */
export function readPolicies(db: DatabaseSync, projects: readonly string[]): ReadonlyMap<string, Policy> {
  const scopes = [null, ...projects];
  const policies = new Map(scopes.map(project => [policyKey(project), unwritten(project)]));
  for (const row of db.prepare(`SELECT p.project,p.revision,p.text,p.created_at FROM json_each(?) scope
    JOIN policy_versions p ON coalesce(p.project,'')=coalesce(scope.value,'')
      AND p.revision=(SELECT max(revision) FROM policy_versions WHERE coalesce(project,'')=coalesce(scope.value,''))`)
    .iterate(JSON.stringify(scopes))) {
    const policy = decode(row);
    policies.set(policyKey(policy.project), policy);
  }
  return policies;
}

/** One scope's policy: the one in effect, or an earlier revision of it. */
export function readPolicy(db: DatabaseSync, project: string | null, revision?: number): Policy {
  const current = readPolicies(db, project === null ? [] : [project]).get(policyKey(project))!;
  if (revision === undefined || revision === current.revision) return current;
  const row = db.prepare(`SELECT project,revision,text,created_at FROM policy_versions
    WHERE coalesce(project,'')=? AND revision=?`).get(project ?? '', revision);
  if (row) return decode(row);
  throw new Problem(PROBLEM_CODE.notFound, 'This policy has no such revision', { revision: current.revision });
}

/**
 * The policies `canRead` allows, the global one first: then each project's own in the order of the projects' numbers, or,
 * for one `project`, those its agents get, from the root down to its own.
 */
export function listPolicies(db: DatabaseSync, { project, texts = false }: { project?: string; texts?: boolean },
  canRead: (project: string | null) => boolean): PolicyList {
  const projects = (project !== undefined ? catalogProjects(db, project).flatMap(({ id, name }) => id === null ? [] : [{ id, title: name }])
    : db.prepare("SELECT external_id AS id,title FROM tasks WHERE kind='project' AND lifecycle<>'deleted' ORDER BY number").all()
      .map(row => ({ id: String(row.id), title: String(row.title) }))).filter(({ id }) => canRead(id));
  const policies = readPolicies(db, projects.map(({ id }) => id));
  return { policies: [{ id: null, title: null }, ...projects].map(({ id, title }) => {
    const { text, revision, savedAt } = policies.get(policyKey(id))!;
    return { project: id, title, revision, savedAt, ...(texts ? { text } : { characters: [...text].length }) };
  }) };
}

/** The revision of every policy ever written, by `policyKey`: a screen compares these to know its reads are out of date. */
export function readPolicyRevisions(db: DatabaseSync): Record<string, number> {
  return Object.fromEntries(db.prepare(`SELECT max(project) AS project,max(revision) AS revision FROM policy_versions
    GROUP BY coalesce(project,'') ORDER BY coalesce(project,'')`).all()
    .map(row => [policyKey(row.project as string | null), Number(row.revision)]));
}

/** The text of one saved revision by its row, as the change history names it; null for none. */
export function policyTextOf(db: DatabaseSync, id: number | null): string | null {
  if (id === null) return null;
  const row = db.prepare('SELECT text FROM policy_versions WHERE id=?').get(id);
  if (!row) throw new Error(`Policy version is missing: ${id}`);
  return String(row.text) || null;
}

function activeProjectTitle(db: DatabaseSync, project: string): string {
  const row = db.prepare("SELECT title,lifecycle FROM tasks WHERE external_id=? AND kind='project'").get(project);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Project does not exist', undefined, { reason: { kind: 'project_does_not_exist' } });
  assertActive({ id: project, meta: { lifecycle: String(row.lifecycle) as TaskLifecycle } });
  return String(row.title);
}

/**
 * Saves one scope's whole policy inside the caller's write transaction and records it in the change history, whose
 * entry it returns. The save applies only to the revision the caller read. An unchanged text writes nothing: null.
 */
export function writePolicy(db: DatabaseSync, input: { project: string | null; text: string; expectedRevision: number;
  reasonId: () => number | null; actor: unknown; at: string; restored?: true }): number | null {
  if (!db.isTransaction) throw new Error('A policy is saved inside a write transaction');
  const { project, at } = input, text = input.text.trim();
  const title = project === null ? GLOBAL_POLICY : activeProjectTitle(db, project);
  const before = readPolicy(db, project);
  if (input.expectedRevision !== before.revision)
    throw new Problem(PROBLEM_CODE.conflict, 'This policy changed. Read the current revision with policy get.',
      { expectedRevision: input.expectedRevision, revision: before.revision }, { reason: { kind: 'settings_changed' } });
  if (text === before.text) return null;
  const insert = db.prepare('INSERT INTO policy_versions(project,revision,text,created_at) VALUES (?,?,?,?) RETURNING id');
  const afterVersionId = Number(insert.get(project, before.revision + 1, text, at)!.id);
  const beforeVersionId = before.revision === 0 ? null : Number(db.prepare(
    "SELECT id FROM policy_versions WHERE coalesce(project,'')=? AND revision=?").get(project ?? '', before.revision)!.id);
  const action: HistoryEntry['action'] = input.restored ? 'restored' : !before.text ? 'created' : !text ? 'removed' : 'updated';
  touch(db, { kind: 'policy', id: policyKey(project) });
  return recordPolicyHistory(db, { project, title, beforeVersionId, afterVersionId,
    reasonId: input.reasonId(), action, at: Date.parse(at), actor: input.actor });
}
