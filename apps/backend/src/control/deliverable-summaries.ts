import { fileKind } from '@alpacawork/contract';
import type { DatabaseSync } from 'node:sqlite';
import { checklistVersionResultsForTask } from './checklist-events.js';

export type DeliverableFilter = { checks?: boolean; active?: boolean };

function listCondition({ checks, active }: DeliverableFilter) {
  return [!checks && 'd.for_item IS NULL', active && 'd.dropped_at IS NULL'].filter(Boolean).join(' AND ');
}

export const visibleTaskDeliverable = listCondition({ active: true });

export function isThumbnailPart(row: Record<string, unknown>) {
  return row.kind === 'file' && typeof row.path === 'string' && fileKind(row.path) === 'image';
}

/** Read the named parts of the latest snapshot; neither prompts nor lists need its file contents. */
export function taskDeliverableSummaries(db: DatabaseSync, task: string, filter: DeliverableFilter) {
  const condition = listCondition(filter);
  const rows = db.prepare(`SELECT d.id,d.name,d.note,e.item AS for_item,d.dropped_at,d.drop_reason,v.id AS version_id,v.number,v.change,
    COALESCE(v.created_at,d.created_at) AS updated_at,vp.label,p.kind,p.ref,p.path FROM tasks t JOIN deliverables d ON d.task_id=t.id
    LEFT JOIN checklist_events e ON e.seq=d.for_item
    LEFT JOIN deliverable_versions v ON v.id=(SELECT id FROM deliverable_versions
      WHERE deliverable_id=d.id ORDER BY number DESC LIMIT 1)
    LEFT JOIN version_parts vp ON vp.version_id=v.id AND vp.role='whole'
    LEFT JOIN deliverable_parts p ON p.id=vp.part_id
    WHERE t.external_id=? ${condition ? `AND ${condition}` : ''} ORDER BY updated_at DESC,d.id DESC,vp.ordinal`).all(task);
  type Summary = { id: number; name: string; note: string; for_item: number | null; dropped_at: string | null; drop_reason: string | null;
    updated_at: string; primary_path: string | null; verdict_summary: { ok: number; ng: number };
    latest: number | null; change: string | null; thumbnail: string | null; labels: string[]; parts: { label: string; description: string }[] };
  const summaries = new Map<number, Summary>();
  const versionToDeliverable = new Map<number, number>();
  for (const row of rows) {
    const id = Number(row.id);
    let summary = summaries.get(id);
    if (!summary) {
      summary = { id, name: String(row.name), note: String(row.note), for_item: row.for_item === null ? null : Number(row.for_item),
        updated_at: String(row.updated_at), dropped_at: row.dropped_at === null ? null : String(row.dropped_at),
        drop_reason: row.drop_reason === null ? null : String(row.drop_reason), latest: row.number === null ? null : Number(row.number),
        primary_path: null, verdict_summary: { ok: 0, ng: 0 },
        change: row.change === null ? null : String(row.change), thumbnail: null, labels: [], parts: [] };
      summaries.set(id, summary);
      if (row.version_id !== null) versionToDeliverable.set(Number(row.version_id), id);
    }
    if (row.label !== null) {
      const label = String(row.label);
      const pr = row.kind === 'pr' && /\/(?:pull|merge_requests)\/(\d+)\/?$/.exec(String(row.ref));
      const description = row.kind === 'commit' ? label + ' ' + String(row.ref).slice(0, 7) : pr ? label + ' #' + pr[1] : label;
      if (!summary.primary_path && row.kind === 'file' && typeof row.path === 'string') summary.primary_path = row.path;
      if (!summary.thumbnail && isThumbnailPart(row)) summary.thumbnail = label;
      summary.labels.push(label);
      summary.parts.push({ label, description });
    }
  }
  const deliverableIds = [...summaries.keys()];
  if (deliverableIds.length) {
    const tasks = db.prepare(`SELECT DISTINCT e.task_id AS id
      FROM verdict_versions vv
      JOIN deliverable_versions dv ON dv.id=vv.version_id
      JOIN checklist_events e ON e.seq=vv.event_seq
      WHERE dv.deliverable_id IN (${deliverableIds.map(() => '?').join(',')})`).all(...deliverableIds);
    for (const row of tasks) {
      for (const [key, result] of checklistVersionResultsForTask(db, String(row.id))) {
        if (!result.inEffect) continue;
        const versionId = Number(key.slice(key.indexOf(':') + 1));
        const deliverableId = versionToDeliverable.get(versionId);
        const summary = deliverableId === undefined ? undefined : summaries.get(deliverableId);
        if (summary) summary.verdict_summary[result.kind] += 1;
      }
    }
  }
  return [...summaries.values()];
}

export function activeDeliverableLines(db: DatabaseSync, task: string) {
  return taskDeliverableSummaries(db, task, { active: true }).map(item => {
    const parts = item.parts.slice(0, 8).map(part => part.description);
    if (item.parts.length > parts.length) parts.push('and ' + (item.parts.length - parts.length) + ' more');
    const version = item.latest === null ? '' : ' — @' + item.latest + (parts.length ? ' (' + parts.join(', ') + ')' : '');
    return 'D' + item.id + ' ' + item.name + version;
  });
}
