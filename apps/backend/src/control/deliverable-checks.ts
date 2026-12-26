import type { DatabaseSync } from 'node:sqlite';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import { authorize, type Caller } from './authorize.js';
import { declareDeliverable } from './deliverables.js';
import { owner } from './deliverable-reads.js';
import { appendVersion, validatePartSelection, type prepareFile } from './deliverable-versions.js';
import type { evidenceInput } from '@alpacawork/contract';
import type { z } from 'zod';

export type Evidence = z.output<typeof evidenceInput> & ReturnType<typeof prepareFile>;
const invalid = (message: string) => new Problem(PROBLEM_CODE.invalidInput, message);

export function linkDeliverable(db: DatabaseSync, caller: Caller, item: number, id: number, remove: boolean, at: string, run: number) {
  authorize(db, caller, { name: 'task.read' }, { task: owner(db, id), quote: null });
  if (remove) db.prepare('DELETE FROM deliverable_checks WHERE item_seq=? AND deliverable_id=?').run(item, id);
  else db.prepare(`INSERT INTO deliverable_checks(item_seq,deliverable_id,linked_at,linked_run) VALUES(?,?,?,?)
    ON CONFLICT(item_seq,deliverable_id) DO NOTHING`).run(item, id, at, run);
  touch(db, { kind: 'deliverable', id: String(id) });
}

export function checklistDeliverableReferences(db: DatabaseSync, task: string, item: number) {
  const linked = db.prepare(`SELECT dc.deliverable_id FROM checklist_events e JOIN deliverable_checks dc ON dc.item_seq=e.seq
    WHERE e.task_id=? AND e.item=? AND e.kind='added' ORDER BY dc.deliverable_id`).all(task, item);
  const versions = db.prepare(`SELECT e.seq,vv.role,v.deliverable_id,v.number FROM checklist_events e
    JOIN verdict_versions vv ON vv.event_seq=e.seq JOIN deliverable_versions v ON v.id=vv.version_id
    WHERE e.task_id=? AND e.item=? ORDER BY e.seq,vv.version_id`).all(task, item);
  return { deliverables: linked.map(row => 'D' + row.deliverable_id), verdictVersions: versions.map(row =>
    ({ seq: Number(row.seq), role: String(row.role), version: 'D' + row.deliverable_id + '@' + row.number })) };
}

/** The verdict and every subject/evidence version are committed by the caller's single checklist write. */
export function recordVerdictVersions(db: DatabaseSync, caller: Caller, task: string, item: number, seq: number, at: string,
  run: number, saw: readonly string[], evidence: readonly Evidence[]) {
  const readTask = (task: string) => authorize(db, caller, { name: 'task.read' }, { task, quote: null });
  function resolveVersion(ref: string) {
    const [id, number] = ref.slice(1).split('@').map(Number);
    if (!id || !number) throw invalid('Expected a deliverable version');
    readTask(owner(db, id));
    const row = db.prepare('SELECT id FROM deliverable_versions WHERE deliverable_id=? AND number=?').get(id, number);
    if (!row) throw invalid('The referenced deliverable version does not exist');
    return { id, version: Number(row.id) };
  }
  const link = db.prepare('INSERT INTO verdict_versions(event_seq,version_id,role) VALUES(?,?,?)');
  for (const subject of new Set(saw)) {
    const { id, version } = resolveVersion(subject);
    link.run(seq, version, 'subject');
    touch(db, { kind: 'deliverable', id: String(id) });
  }
  const groups = new Map<number, Evidence[]>();
  for (const entry of evidence) {
    const row = entry.target
      ? db.prepare('SELECT id FROM deliverables WHERE id=? AND for_item=? AND dropped_at IS NULL').get(Number(entry.target.slice(1)), item)
      : db.prepare('SELECT id FROM deliverables WHERE for_item=? AND name=? AND dropped_at IS NULL').get(item, entry.label);
    if (entry.target && !row) throw invalid('Evidence must belong to an active deliverable for this checklist item');
    const id = row ? Number(row.id) : declareDeliverable(db, { task, name: entry.label, forItem: item }, at, run);
    const group = groups.get(id) ?? [];
    group.push(entry);
    groups.set(id, group);
  }
  for (const [id, group] of groups) {
    const parts = group.map(entry => ({
      kind: 'file' as const, role: entry.source ? 'change' as const : 'whole' as const,
      label: entry.label, path: entry.path, blob: entry.blob, ref: entry.ref,
      // Reconstruct the 4-tuple for non-strict configs (e.g. tsconfig.tests.json) where Zod widens z.tuple output.
      source: entry.source && {
        versionId: resolveVersion(entry.source.version).version,
        label: entry.source.label,
        area: [entry.source.area[0], entry.source.area[1], entry.source.area[2], entry.source.area[3]] as const,
      },
    }));
    validatePartSelection(parts);
    const added = appendVersion(db, id, { parts }, run, at, readTask);
    const version = db.prepare('SELECT id FROM deliverable_versions WHERE deliverable_id=? AND number=?').get(id, added.number)!;
    link.run(seq, version.id!, 'evidence');
    touch(db, { kind: 'deliverable', id: String(id) });
  }
}
