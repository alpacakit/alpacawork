import type { DatabaseSync } from 'node:sqlite';
import { owner } from './deliverable-reads.js';
export { listDeliverables, readDeliverable, readDeliverableGitDiff, listDeliverableVersions, compareDeliverableVersions } from './deliverable-reads.js';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { runNumber } from '@alpacawork/contract/run';
import { touch, type ControlStore } from '@alpacawork/db';
import { authorize, type Caller } from './authorize.js';
export { readDeliverableFile } from './deliverable-blobs.js';
import { appendVersion, type PreparedVersion } from './deliverable-versions.js';
import { recordDeliverableGitHistory } from './deliverable-git-history.js';
import { operationFingerprint } from './task-transition.js';

type Declaration = { task: string; name: string; note?: string; forItem?: number };
type Target = { id: number } | Declaration;
export type DeliverableMutation<Version = PreparedVersion> =
  | ({ kind: 'declare' } & Declaration)
  | ({ kind: 'add'; target: Target } & Version)
  | { kind: 'update'; id: number; name?: string; note?: string; restore?: boolean }
  | { kind: 'drop'; id: number; reason: string };

export function declareDeliverable(db: DatabaseSync, declaration: Declaration, at: string, run: number | null) {
  return Number(db.prepare(`INSERT INTO deliverables(task_id,name,note,for_item,created_at,created_run)
      SELECT id,?,?,?,?,? FROM tasks WHERE external_id=? AND kind='task'`).run(declaration.name, declaration.note ?? '', declaration.forItem ?? null,
      at, run, declaration.task).lastInsertRowid);
}

/** The operation receipt, declarations, version and blob rows commit on the same connection. */
export async function writeDeliverable(store: ControlStore, caller: Caller, opId: string, input: DeliverableMutation) {
  const target = input.kind === 'add' ? input.target : input;
  const run = caller.kind === 'run' || caller.kind === 'coordinator' && caller.source === 'screen' ? runNumber(caller.runId) : null;
  const checkPermission = (db: DatabaseSync) => {
    const task = 'id' in target ? owner(db, target.id) : target.task;
    authorize(db, caller, { name: 'deliverable.write' }, { task, quote: null });
    if (!('id' in target) && !db.prepare("SELECT 1 FROM tasks WHERE external_id=? AND kind='task'").get(task))
      throw new Problem(PROBLEM_CODE.invalidInput, 'A deliverable belongs to a task');
  };
  store.read(checkPermission);
  const receipt = { opId, operation: 'deliverable.' + input.kind, fingerprint: operationFingerprint([caller, input]) };
  try {
    return await store.writeOperationAsync(receipt, () => {
      const db = store.connection;
      const at = new Date().toISOString();
      const id = 'id' in target ? target.id : declareDeliverable(db, target, at, run);
      let body: { id: number; number?: number; basedOn?: number | null; carried?: string[]; changed?: string[]; intervening?: { number: number; run: number | null }[]; addresses?: number[] } = { id };
      switch (input.kind) {
        case 'declare': break;
        case 'add':
          body = appendVersion(db, id, input, run, at, task => authorize(db, caller, { name: 'task.read' }, { task, quote: null }));
          recordDeliverableGitHistory(db, { root: store.root, deliverableId: id, version: body.number!, changed: body.changed ?? [],
            parts: input.parts ?? [], at, caller });
          break;
        case 'drop':
          if (!input.reason.trim()) throw new Problem(PROBLEM_CODE.invalidInput, 'A drop reason is required');
          const dropped = db.prepare('UPDATE deliverables SET dropped_at=?,drop_reason=? WHERE id=? AND dropped_at IS NULL')
            .run(at, input.reason, id);
          if (!dropped.changes) return { status: 200, body };
          break;
        case 'update':
          db.prepare(`UPDATE deliverables SET name=coalesce(?,name),note=coalesce(?,note),
            dropped_at=CASE WHEN ? THEN NULL ELSE dropped_at END,drop_reason=CASE WHEN ? THEN NULL ELSE drop_reason END WHERE id=?`)
            .run(input.name ?? null, input.note ?? null, Number(!!input.restore), Number(!!input.restore), id);
          break;
      }
      touch(db, { kind: 'deliverable', id: String(id) });
      return { status: 200, body };
    }, () => checkPermission(store.connection));
  } catch (error) {
    if (error instanceof Error && 'errcode' in error && error.errcode === 2067 &&
        ['deliverables.task_id, deliverables.name', 'deliverables.for_item, deliverables.name']
          .some(columns => error.message === 'UNIQUE constraint failed: ' + columns))
      throw new Problem(PROBLEM_CODE.conflict, 'An active deliverable has that name. Choose another name to create or restore it.');
    throw error;
  }
}
