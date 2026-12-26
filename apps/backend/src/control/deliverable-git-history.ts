import type { DatabaseSync } from 'node:sqlite';
import { pullRequestReference } from '../git-references.js';
import type { Caller } from './authorize.js';
import { recordGitReference } from './change-history-record.js';

export type DeliverableGitPart = { kind: string; label: string; ref?: string | null };

/** The stable actor text shared by change-history writers. */
export function historyActor(caller: Caller): string {
  if (caller.kind === 'human') return 'human';
  if (caller.kind === 'coordinator') return 'coordinator';
  if (caller.kind === 'run') return 'run';
  return 'automation';
}

function deliverableScope(db: DatabaseSync, id: number): { task: string; project: string } {
  const row = db.prepare(`SELECT t.external_id AS task, p.external_id AS project
    FROM deliverables d JOIN tasks t ON t.id=d.task_id
    JOIN tasks p ON p.id=coalesce(t.project_task_id,t.id) WHERE d.id=?`).get(id);
  if (!row) throw new Error(`Deliverable disappeared: D${id}`);
  return { task: String(row.task), project: String(row.project) };
}

export type DeliverableGitHistoryInput = {
  deliverableId: number;
  version: number;
  /** Parts this save added or replaced; inherited parts are not in this list. */
  changed: readonly string[];
  parts: readonly DeliverableGitPart[];
  at: string;
  caller: Caller;
};

/**
 * Record only the commit and pull-request references added by this deliverable version, at the version's save time: a
 * part that names either, or holds a pull request's diff. An inherited part keeps its earlier reference.
 */
export function recordDeliverableGitHistory(db: DatabaseSync, input: DeliverableGitHistoryInput): void {
  if (!db.isTransaction) throw new Error('Recording deliverable Git references requires a write transaction');
  const changed = new Set(input.changed);
  const selected = input.parts.filter(part => changed.has(part.label) && part.kind !== 'url' && part.ref);
  if (!selected.length) return;
  const scope = deliverableScope(db, input.deliverableId);
  const actor = historyActor(input.caller);
  const at = Date.parse(input.at);
  if (!Number.isFinite(at)) throw new Error(`Invalid deliverable save time: ${input.at}`);
  const version = Number(db.prepare('SELECT id FROM deliverable_versions WHERE deliverable_id=? AND number=?')
    .get(input.deliverableId, input.version)!.id);
  for (const part of selected) recordGitReference(db, {
    at, project: scope.project, actor, task: scope.task, type: part.kind === 'commit' ? 'commit' : 'pr',
    ref: part.kind === 'commit' ? part.ref! : pullRequestReference(part.ref!).ref,
    action: 'referenced', source: { deliverableVersionId: version, part: part.label },
  });
}
