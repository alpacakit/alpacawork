import type { DatabaseSync } from 'node:sqlite';
import { checklistId, fileKind, type ChecklistItem } from '@alpacawork/contract';
import { runIdOf } from '@alpacawork/contract/run';
import type { ControlStore } from '@alpacawork/db';
import { authorize, type Caller } from './authorize.js';
import { checklistVersionResultsForTask, foldChecklist, taskChecklistEvents, type ChecklistEvent } from './checklist-events.js';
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
  path: string | null;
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

type PartBinding = { deliverableId: number; label: string; partId: number };

/** Earliest version exposing each stored part under the same label, in the input's order. */
export function partBoundVersions(db: DatabaseSync, bindings: readonly PartBinding[]) {
  if (!bindings.length) return [];
  const key = ({ deliverableId, partId, label }: PartBinding) => `${deliverableId}:${partId}:${label}`;
  const distinct = new Map(bindings.map(binding => [key(binding), binding]));
  const rows = db.prepare(`SELECT b.key AS binding, (
    SELECT v.number FROM deliverable_versions v JOIN version_parts vp ON vp.version_id=v.id
    WHERE v.deliverable_id=b.value->>'$.deliverableId' AND vp.label=b.value->>'$.label' AND vp.part_id=b.value->>'$.partId'
    ORDER BY v.number LIMIT 1
  ) AS number FROM json_each(?) b`).all(JSON.stringify(Object.fromEntries(distinct)));
  const versions = new Map(rows.map(row => [String(row.binding), row.number === null ? undefined : Number(row.number)]));
  return bindings.map(binding => versions.get(key(binding)));
}

/** Count of subject verdicts attached to any version of this deliverable. */
export function deliverableCheckCount(db: DatabaseSync, deliverableId: number): number {
  const row = db.prepare(`SELECT count(*) AS n FROM verdict_versions vv
    JOIN deliverable_versions dv ON dv.id=vv.version_id
    WHERE dv.deliverable_id=? AND vv.role='subject'`).get(deliverableId);
  return Number(row?.n ?? 0);
}

function primaryPreview(db: DatabaseSync, versionId: number): DeliverablePartPreview | null {
  const parts = db.prepare(`SELECT v.label,p.kind,p.path,p.ref FROM version_parts v JOIN deliverable_parts p ON p.id=v.part_id
    WHERE v.version_id=? AND v.role='whole' ORDER BY v.ordinal`).all(versionId);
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
export function readDeliverableChecks(store: ControlStore, caller: Caller, id: number, all = false): DeliverableChecksView {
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
    const kept = rows.flatMap(row => {
      const result = resultsByTask.get(String(row.task_id))?.get(`${Number(row.item)}:${Number(row.version_id)}`);
      const inEffect = result?.seq === Number(row.seq) && result.inEffect;
      return all || inEffect ? [{ row, result }] : [];
    });
    if (!kept.length) return { id: 'D' + id, items: [] };
    const seqs = [...new Set(kept.map(({ row }) => Number(row.seq)))];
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
    for (const { row, result } of kept) {
      const task = String(row.task);
      const itemNum = Number(row.item);
      const itemKey = `${task}:C${itemNum}`;
      let group = groups.get(itemKey);
      if (!group) {
        let text = `C${itemNum}`, path: string | null = null;
        if (typeof row.added_detail === 'string') {
          try {
            const parsed = JSON.parse(row.added_detail) as { text?: string; path?: string | null };
            if (typeof parsed.text === 'string' && parsed.text) text = parsed.text;
            if (typeof parsed.path === 'string') path = parsed.path;
          } catch { /* fallback to item id */ }
        }
        group = { task, item: 'C' + itemNum, text, path, verdicts: [] };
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
  now: CheckItemStanding;
  through: number;
  asOf: CheckItemStanding | null;
};

/** Where a checklist item stands: its state and the verdict that decides it (null when reopened, set aside or unchecked). */
type CheckItemStanding = { status: ChecklistItem['status']; verdict: number | null };

function standingOf({ items, currentVerdictSeq }: ReturnType<typeof foldChecklist>, item: number): CheckItemStanding | null {
  const folded = items.find(each => each.id === checklistId(item));
  return folded ? { status: folded.status, verdict: currentVerdictSeq.get(item) ?? null } : null;
}

/**
 * The results that counted on one checklist item, oldest first, with inspected deliverable snapshots, evidence areas,
 * and addressing versions. Which results count is the checklist fold's (`foldChecklist`): one sent from a check started
 * before the item's latest NG, reopening or setting aside stays out, as it does in the checklist itself, so the n-th
 * verdict here is the item's n-th result everywhere. `now` is where the item stands after `through`, its last event that counted, and, with `at`, `asOf` is where it
 * stood just after that event; the same fold decides both, so the opened check agrees with every list of checks.
 */
export function readCheckItemHistory(store: ControlStore, caller: Caller, task: string, item: string, at?: number): CheckItemHistoryView {
  return store.read(db => {
    authorize(db, caller, { name: 'task.read' }, { task, quote: null });
    const itemNum = Number(item.replace(/^C/, ''));
    const events = taskChecklistEvents(db, task, itemNum);
    const added = events.find(event => event.kind === 'added');
    const text = added?.kind === 'added' && added.detail.text ? added.detail.text : `C${itemNum}`;
    const folded = foldChecklist(events);
    const now = standingOf(folded, itemNum) ?? { status: 'unchecked', verdict: null }, through = events.filter(event => !folded.uncounted.has(event.seq)).at(-1)?.seq ?? 0;
    const asOf = at === undefined ? null : standingOf(foldChecklist(events.filter(event => event.seq <= at)), itemNum);
    const results = events.filter((event): event is Extract<ChecklistEvent, { kind: 'ok' | 'ng' }> => folded.counted.has(event.seq));
    if (!results.length) return { task, item: `C${itemNum}`, text, verdicts: [], now, through, asOf };

    const seqs = results.map(event => event.seq);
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

    const verdicts: CheckItemVerdict[] = results.map(event => ({
      seq: event.seq,
      kind: event.kind,
      at: event.at,
      run_id: event.run,
      note: event.detail.note || null,
      subjects: subjectsBySeq.get(event.seq) ?? [],
      evidence: evidenceBySeq.get(event.seq) ?? [],
      addressedBy: addressedBySeq.get(event.seq) ?? [],
    }));

    return { task, item: `C${itemNum}`, text, verdicts, now, through, asOf };
  });
}
