import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { fileKind } from '@alpacawork/contract';
import { runIdOf } from '@alpacawork/contract/run';
import type { ControlStore } from '@alpacawork/db';
import { authorize, type Caller } from './authorize.js';
import { checklistVersionResultsForTask } from './checklist-events.js';
import { owner } from './deliverable-reads.js';
import { partsOf } from './deliverable-versions.js';

export type DeliverablePartPreview = {
  label: string;
  kind: 'file' | 'url' | 'pr' | 'commit';
  path: string | null;
  ref: string | null;
};

export type DeliverableEvidencePart = {
  label: string;
  role: 'whole' | 'change';
  kind: 'file' | 'url' | 'pr' | 'commit';
  path: string | null;
  ref: string | null;
  source_version: string | null;
  source_label: string | null;
  area_x: number | null;
  area_y: number | null;
  area_w: number | null;
  area_h: number | null;
};

export type DeliverableEvidenceVersion = {
  deliverable: string;
  version: number;
  name: string;
  parts: DeliverableEvidencePart[];
};

export type DeliverableCheckVerdict = {
  seq: number;
  kind: 'ok' | 'ng';
  at: string;
  run_id: string | null;
  note: string | null;
  version: number;
  preview: DeliverablePartPreview | null;
  evidence: DeliverableEvidenceVersion[];
  addressedBy: number[];
  final: boolean;
  inEffect: boolean;
};

export type DeliverableCheckItemGroup = {
  task: string;
  item: string;
  text: string;
  verdicts: DeliverableCheckVerdict[];
};

export type DeliverableChecksView = {
  id: string;
  items: DeliverableCheckItemGroup[];
};

export type TaskChecklistVerdictVersion = {
  seq: number;
  role: 'subject' | 'evidence';
  deliverable: string;
  number: number;
  version: string;
  name: string;
};

/** Earliest version number of this deliverable where each part_id was bound under the same label. */
export function partBoundVersions(db: DatabaseSync, deliverableId: number, parts: readonly Record<string, SQLOutputValue>[]) {
  if (!parts.length) return new Map<string, number>();
  const query = db.prepare(`SELECT MIN(v.number) AS n FROM version_parts vp
    JOIN deliverable_versions v ON v.id=vp.version_id
    WHERE v.deliverable_id=? AND vp.part_id=? AND vp.label=?`);
  const bound = new Map<string, number>();
  for (const part of parts) {
    const row = query.get(deliverableId, part.part_id!, part.label!);
    if (row && row.n !== null) bound.set(String(part.label), Number(row.n));
  }
  return bound;
}

/** Count of subject verdicts attached to any version of this deliverable. */
export function deliverableCheckCount(db: DatabaseSync, deliverableId: number): number {
  const row = db.prepare(`SELECT count(*) AS n FROM verdict_versions vv
    JOIN deliverable_versions dv ON dv.id=vv.version_id
    WHERE dv.deliverable_id=? AND vv.role='subject'`).get(deliverableId);
  return Number(row?.n ?? 0);
}

function primaryPreview(db: DatabaseSync, versionId: number): DeliverablePartPreview | null {
  const parts = partsOf(db, versionId).filter(part => part.role === 'whole');
  const chosen = parts.find(part => part.kind === 'file' && typeof part.path === 'string' && fileKind(part.path) === 'image') ?? parts[0];
  if (!chosen) return null;
  return {
    label: String(chosen.label),
    kind: String(chosen.kind) as DeliverablePartPreview['kind'],
    path: chosen.path === null ? null : String(chosen.path),
    ref: chosen.ref === null ? null : String(chosen.ref),
  };
}

/** Checklist verdicts that inspected versions of one deliverable, grouped by checklist item with evidence and addresses. */
export function readDeliverableChecks(store: ControlStore, caller: Caller, id: number): DeliverableChecksView {
  return store.read(db => {
    authorize(db, caller, { name: 'task.read' }, { task: owner(db, id), quote: null });
    const rows = db.prepare(`SELECT e.seq, t.external_id AS task, e.task_id, e.item, e.kind, e.at, e.run_id, e.detail,
      dv.id AS version_id, dv.number AS version_number,
      (SELECT a.detail FROM checklist_events a WHERE a.task_id=e.task_id AND a.item=e.item AND a.kind='added' ORDER BY a.seq ASC LIMIT 1) AS added_detail
      FROM verdict_versions vv
      JOIN deliverable_versions dv ON dv.id=vv.version_id
      JOIN checklist_events e ON e.seq=vv.event_seq
      JOIN tasks t ON t.id=e.task_id
      WHERE dv.deliverable_id=? AND vv.role='subject' AND e.kind IN ('ok', 'ng')
      ORDER BY e.task_id, e.item, e.seq, dv.number`).all(id);
    if (!rows.length) return { id: 'D' + id, items: [] };

    const resultsByTask = new Map([...new Set(rows.map(row => String(row.task_id)))]
      .map(taskId => [taskId, checklistVersionResultsForTask(db, taskId)] as const));
    const seqs = [...new Set(rows.map(row => Number(row.seq)))];
    const placeholders = seqs.map(() => '?').join(',');

    const evidenceBySeq = new Map<number, DeliverableEvidenceVersion[]>();
    const evidenceRows = db.prepare(`SELECT vv.event_seq, dv.id AS version_id, dv.deliverable_id, dv.number, d.name
      FROM verdict_versions vv
      JOIN deliverable_versions dv ON dv.id=vv.version_id
      JOIN deliverables d ON d.id=dv.deliverable_id
      WHERE vv.event_seq IN (${placeholders}) AND vv.role='evidence'
      ORDER BY vv.event_seq, dv.deliverable_id, dv.number`).all(...seqs);
    for (const row of evidenceRows) {
      const seq = Number(row.event_seq);
      const list = evidenceBySeq.get(seq) ?? [];
      list.push({
        deliverable: 'D' + row.deliverable_id,
        version: Number(row.number),
        name: String(row.name),
        parts: partsOf(db, Number(row.version_id)).map(part => ({
          label: String(part.label),
          role: String(part.role) as 'whole' | 'change',
          kind: String(part.kind) as DeliverableEvidencePart['kind'],
          path: part.path === null ? null : String(part.path),
          ref: part.ref === null ? null : String(part.ref),
          source_version: part.source_number == null ? null : 'D' + part.source_deliverable + '@' + part.source_number,
          source_label: part.source_label === null ? null : String(part.source_label),
          area_x: part.area_x === null ? null : Number(part.area_x),
          area_y: part.area_y === null ? null : Number(part.area_y),
          area_w: part.area_w === null ? null : Number(part.area_w),
          area_h: part.area_h === null ? null : Number(part.area_h),
        })),
      });
      evidenceBySeq.set(seq, list);
    }

    const addressedBySeq = new Map<number, number[]>();
    const addrRows = db.prepare(`SELECT va.event_seq, dv.number
      FROM version_addresses va
      JOIN deliverable_versions dv ON dv.id=va.version_id
      WHERE dv.deliverable_id=? AND va.event_seq IN (${placeholders})
      ORDER BY va.event_seq, dv.number`).all(id, ...seqs);
    for (const row of addrRows) {
      const seq = Number(row.event_seq);
      const list = addressedBySeq.get(seq) ?? [];
      list.push(Number(row.number));
      addressedBySeq.set(seq, list);
    }

    const previewCache = new Map<number, DeliverablePartPreview | null>();
    const groups = new Map<string, DeliverableCheckItemGroup>();
    for (const row of rows) {
      const task = String(row.task);
      const itemNum = Number(row.item);
      const itemKey = `${task}:C${itemNum}`;
      let group = groups.get(itemKey);
      if (!group) {
        let text = `C${itemNum}`;
        if (typeof row.added_detail === 'string') {
          try {
            const parsed = JSON.parse(row.added_detail) as { text?: string };
            if (typeof parsed.text === 'string' && parsed.text) text = parsed.text;
          } catch { /* fallback to item id */ }
        }
        group = { task, item: 'C' + itemNum, text, verdicts: [] };
        groups.set(itemKey, group);
      }
      let note: string | null = null;
      if (typeof row.detail === 'string') {
        try {
          const parsed = JSON.parse(row.detail) as { note?: string };
          if (typeof parsed.note === 'string' && parsed.note) note = parsed.note;
        } catch { /* ignore */ }
      }
      const versionId = Number(row.version_id);
      if (!previewCache.has(versionId)) previewCache.set(versionId, primaryPreview(db, versionId));
      const seq = Number(row.seq);
      const result = resultsByTask.get(String(row.task_id))?.get(`${itemNum}:${versionId}`);
      group.verdicts.push({
        seq,
        kind: String(row.kind) as 'ok' | 'ng',
        at: String(row.at),
        run_id: runIdOf(row.run_id),
        note,
        version: Number(row.version_number),
        preview: previewCache.get(versionId) ?? null,
        evidence: evidenceBySeq.get(seq) ?? [],
        addressedBy: addressedBySeq.get(seq) ?? [],
        final: result?.seq === seq,
        inEffect: result?.seq === seq && result.inEffect,
      });
    }

    return { id: 'D' + id, items: [...groups.values()] };
  });
}

/** All deliverable versions referenced by checklist verdicts of a Task, for checklist list rendering without N+1 reads. */
export function taskChecklistVerdictVersions(db: DatabaseSync, task: string): TaskChecklistVerdictVersion[] {
  const rows = db.prepare(`SELECT e.seq, vv.role, dv.deliverable_id, dv.number, d.name
    FROM tasks t
    JOIN checklist_events e ON e.task_id=t.id
    JOIN verdict_versions vv ON vv.event_seq=e.seq
    JOIN deliverable_versions dv ON dv.id=vv.version_id
    JOIN deliverables d ON d.id=dv.deliverable_id
    WHERE t.external_id=?
    ORDER BY e.seq, CASE vv.role WHEN 'subject' THEN 0 ELSE 1 END, dv.deliverable_id, dv.number`).all(task);
  return rows.map(row => ({
    seq: Number(row.seq),
    role: String(row.role) as 'subject' | 'evidence',
    deliverable: 'D' + row.deliverable_id,
    number: Number(row.number),
    version: 'D' + row.deliverable_id + '@' + row.number,
    name: String(row.name),
  }));
}

export type CheckItemSubject = {
  deliverable: string;
  name: string;
  version: number;
  preview: DeliverablePartPreview | null;
};

export type CheckItemVerdict = {
  seq: number;
  kind: 'ok' | 'ng';
  at: string;
  run_id: string | null;
  note: string | null;
  subjects: CheckItemSubject[];
  evidence: DeliverableEvidenceVersion[];
  addressedBy: { deliverable: string; version: number }[];
};

export type CheckItemHistoryView = {
  task: string;
  item: string;
  text: string;
  verdicts: CheckItemVerdict[];
};

/** Full chronological verdict history of one checklist item, with inspected deliverable snapshots, evidence areas, and addressing versions. */
export function readCheckItemHistory(store: ControlStore, caller: Caller, task: string, item: string): CheckItemHistoryView {
  return store.read(db => {
    authorize(db, caller, { name: 'task.read' }, { task, quote: null });
    const itemNum = Number(item.replace(/^C/, ''));
    const addedRow = db.prepare(`SELECT e.detail FROM checklist_events e
      JOIN tasks t ON t.id=e.task_id
      WHERE t.external_id=? AND e.item=? AND e.kind='added'
      ORDER BY e.seq ASC LIMIT 1`).get(task, itemNum);
    let text = `C${itemNum}`;
    if (addedRow && typeof addedRow.detail === 'string') {
      try {
        const parsed = JSON.parse(addedRow.detail) as { text?: string };
        if (typeof parsed.text === 'string' && parsed.text) text = parsed.text;
      } catch { /* fallback to item id */ }
    }

    const eventRows = db.prepare(`SELECT e.seq, e.kind, e.at, e.run_id, e.detail
      FROM checklist_events e
      JOIN tasks t ON t.id=e.task_id
      WHERE t.external_id=? AND e.item=? AND e.kind IN ('ok', 'ng')
      ORDER BY e.seq ASC`).all(task, itemNum);
    if (!eventRows.length) return { task, item: `C${itemNum}`, text, verdicts: [] };

    const seqs = eventRows.map(row => Number(row.seq));
    const placeholders = seqs.map(() => '?').join(',');

    const previewCache = new Map<number, DeliverablePartPreview | null>();
    const subjectsBySeq = new Map<number, CheckItemSubject[]>();
    const subjectRows = db.prepare(`SELECT vv.event_seq, dv.id AS version_id, dv.deliverable_id, dv.number, d.name
      FROM verdict_versions vv
      JOIN deliverable_versions dv ON dv.id=vv.version_id
      JOIN deliverables d ON d.id=dv.deliverable_id
      WHERE vv.event_seq IN (${placeholders}) AND vv.role='subject'
      ORDER BY vv.event_seq, dv.deliverable_id, dv.number`).all(...seqs);
    for (const row of subjectRows) {
      const seq = Number(row.event_seq);
      const versionId = Number(row.version_id);
      if (!previewCache.has(versionId)) previewCache.set(versionId, primaryPreview(db, versionId));
      const list = subjectsBySeq.get(seq) ?? [];
      list.push({
        deliverable: 'D' + row.deliverable_id,
        name: String(row.name),
        version: Number(row.number),
        preview: previewCache.get(versionId) ?? null,
      });
      subjectsBySeq.set(seq, list);
    }

    const evidenceBySeq = new Map<number, DeliverableEvidenceVersion[]>();
    const evidenceRows = db.prepare(`SELECT vv.event_seq, dv.id AS version_id, dv.deliverable_id, dv.number, d.name
      FROM verdict_versions vv
      JOIN deliverable_versions dv ON dv.id=vv.version_id
      JOIN deliverables d ON d.id=dv.deliverable_id
      WHERE vv.event_seq IN (${placeholders}) AND vv.role='evidence'
      ORDER BY vv.event_seq, dv.deliverable_id, dv.number`).all(...seqs);
    for (const row of evidenceRows) {
      const seq = Number(row.event_seq);
      const list = evidenceBySeq.get(seq) ?? [];
      list.push({
        deliverable: 'D' + row.deliverable_id,
        version: Number(row.number),
        name: String(row.name),
        parts: partsOf(db, Number(row.version_id)).map(part => ({
          label: String(part.label),
          role: String(part.role) as 'whole' | 'change',
          kind: String(part.kind) as DeliverableEvidencePart['kind'],
          path: part.path === null ? null : String(part.path),
          ref: part.ref === null ? null : String(part.ref),
          source_version: part.source_number == null ? null : 'D' + part.source_deliverable + '@' + part.source_number,
          source_label: part.source_label === null ? null : String(part.source_label),
          area_x: part.area_x === null ? null : Number(part.area_x),
          area_y: part.area_y === null ? null : Number(part.area_y),
          area_w: part.area_w === null ? null : Number(part.area_w),
          area_h: part.area_h === null ? null : Number(part.area_h),
        })),
      });
      evidenceBySeq.set(seq, list);
    }

    const addressedBySeq = new Map<number, { deliverable: string; version: number }[]>();
    const addrRows = db.prepare(`SELECT va.event_seq, dv.deliverable_id, dv.number
      FROM version_addresses va
      JOIN deliverable_versions dv ON dv.id=va.version_id
      WHERE va.event_seq IN (${placeholders})
      ORDER BY va.event_seq, dv.deliverable_id, dv.number`).all(...seqs);
    for (const row of addrRows) {
      const seq = Number(row.event_seq);
      const list = addressedBySeq.get(seq) ?? [];
      list.push({ deliverable: 'D' + row.deliverable_id, version: Number(row.number) });
      addressedBySeq.set(seq, list);
    }

    const verdicts: CheckItemVerdict[] = eventRows.map(row => {
      const seq = Number(row.seq);
      let note: string | null = null;
      if (typeof row.detail === 'string') {
        try {
          const parsed = JSON.parse(row.detail) as { note?: string };
          if (typeof parsed.note === 'string' && parsed.note) note = parsed.note;
        } catch { /* ignore */ }
      }
      return {
        seq,
        kind: String(row.kind) as 'ok' | 'ng',
        at: String(row.at),
        run_id: runIdOf(row.run_id),
        note,
        subjects: subjectsBySeq.get(seq) ?? [],
        evidence: evidenceBySeq.get(seq) ?? [],
        addressedBy: addressedBySeq.get(seq) ?? [],
      };
    });

    return { task, item: `C${itemNum}`, text, verdicts };
  });
}
