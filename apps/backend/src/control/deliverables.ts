import type { DatabaseSync } from 'node:sqlite';
import { digestBytes, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { runNumber } from '@alpacawork/contract/run';
import type { ControlStore } from '@alpacawork/db';
import { authorize, type Caller } from './authorize.js';
export { readDeliverableFile } from './deliverable-blobs.js';
import { appendVersion, partsOf, type VersionInput } from './deliverable-versions.js';
import { operationFingerprint } from './task-transition.js';

type Declaration = { task: string; name: string; note?: string; forItem?: number };
type Target = { id: number } | Declaration;
type Mutation =
  | ({ kind: 'declare' } & Declaration)
  | ({ kind: 'add'; target: Target } & VersionInput)
  | { kind: 'update'; id: number; name?: string; note?: string; restore?: boolean }
  | { kind: 'drop'; id: number; reason: string };

function owner(db: DatabaseSync, id: number) {
  const row = db.prepare('SELECT t.external_id FROM deliverables d JOIN tasks t ON t.id=d.task_id WHERE d.id=?').get(id);
  if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Deliverable does not exist');
  return String(row.external_id);
}
function versionId(db: DatabaseSync, id: number, number?: number) {
  const row = number === undefined
    ? db.prepare('SELECT id FROM deliverable_versions WHERE deliverable_id=? ORDER BY number DESC LIMIT 1').get(id)
    : db.prepare('SELECT id FROM deliverable_versions WHERE deliverable_id=? AND number=?').get(id, number);
  if (!row && number !== undefined) throw new Problem(PROBLEM_CODE.notFound, 'Version does not exist');
  return row ? Number(row.id) : null;
}

/** The operation receipt, declarations, version and blob rows commit on the same connection. */
export async function writeDeliverable(store: ControlStore, caller: Caller, opId: string, input: Mutation) {
  input = structuredClone(input);
  const db = store.connection;
  const target = input.kind === 'add' ? input.target : input;
  const run = caller.kind === 'run' || caller.kind === 'coordinator' && caller.source === 'screen' ? runNumber(caller.runId) : null;
  const fingerprintInput = input.kind === 'add' ? { ...input, parts: input.parts?.map(part => {
    if (part.kind !== 'file') return part;
    if (!(part.bytes instanceof Uint8Array)) throw new Problem(PROBLEM_CODE.invalidInput, 'File content is required');
    return { ...part, bytes: digestBytes(part.bytes) };
  }) } : input;
  const receipt = { opId, operation: 'deliverable.' + input.kind, fingerprint: operationFingerprint([caller, fingerprintInput]) };
  return store.writeOperationAsync(receipt, () => {
    const at = new Date().toISOString();
    const id = 'id' in target ? target.id : Number(db.prepare(`INSERT INTO deliverables(task_id,name,note,for_item,created_at,created_run)
      SELECT id,?,?,?,?,? FROM tasks WHERE external_id=? AND kind='task'`).run(target.name, target.note ?? '', target.forItem ?? null,
      at, run, target.task).lastInsertRowid);
    let body: { id: number; number?: number; basedOn?: number | null; carried?: string[]; changed?: string[]; intervening?: { number: number; run: number }[] } = { id };
    switch (input.kind) {
      case 'declare': break;
      case 'add':
        body = appendVersion(store.root, db, id, input, run, at, source => {
          const row = db.prepare('SELECT deliverable_id FROM deliverable_versions WHERE id=?').get(source);
          if (!row) throw new Problem(PROBLEM_CODE.notFound, 'Source version does not exist');
          authorize(db, caller, { name: 'task.read' }, { task: owner(db, Number(row.deliverable_id)), quote: null });
        });
        break;
      case 'drop':
        if (!input.reason.trim()) throw new Problem(PROBLEM_CODE.invalidInput, 'A drop reason is required');
        db.prepare('UPDATE deliverables SET dropped_at=?,drop_reason=? WHERE id=?').run(at, input.reason, id);
        break;
      case 'update':
        db.prepare(`UPDATE deliverables SET name=coalesce(?,name),note=coalesce(?,note),
          dropped_at=CASE WHEN ? THEN NULL ELSE dropped_at END,drop_reason=CASE WHEN ? THEN NULL ELSE drop_reason END WHERE id=?`)
          .run(input.name ?? null, input.note ?? null, Number(!!input.restore), Number(!!input.restore), id);
        break;
    }
    return { status: 200, body };
  }, () => {
    const task = 'id' in target ? owner(db, target.id) : target.task;
    authorize(db, caller, { name: 'deliverable.write' }, { task, quote: null });
    if (!('id' in target) && !db.prepare("SELECT 1 FROM tasks WHERE external_id=? AND kind='task'").get(task))
      throw new Problem(PROBLEM_CODE.invalidInput, 'A deliverable belongs to a task');
  });
}

export function listDeliverables(store: ControlStore, caller: Caller, task: string, includeChecks = false) {
  return store.read(db => {
    authorize(db, caller, { name: 'task.read' }, { task, quote: null });
    return db.prepare(`SELECT d.*, (SELECT max(number) FROM deliverable_versions WHERE deliverable_id=d.id) AS latest
      FROM tasks t JOIN deliverables d ON d.task_id=t.id WHERE t.external_id=? ${includeChecks ? '' : 'AND d.for_item IS NULL'}`).all(task);
  });
}

export function readDeliverable(store: ControlStore, caller: Caller, id: number, number?: number) {
  return store.read(db => {
    authorize(db, caller, { name: 'task.read' }, { task: owner(db, id), quote: null });
    const version = versionId(db, id, number);
    return { deliverable: db.prepare('SELECT * FROM deliverables WHERE id=?').get(id)!,
      version: version === null ? null : db.prepare('SELECT * FROM deliverable_versions WHERE id=?').get(version),
      parts: version === null ? [] : partsOf(db, version) };
  });
}
