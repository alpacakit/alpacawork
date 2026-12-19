import type { DatabaseSync } from 'node:sqlite';
import type { AnalysisDrillDeliverable, AnalysisTasksProcessView } from '@alpacawork/contract/analysis';
import { acceptedTaskBatches, acceptedTaskRows, type AcceptedTask } from './accepted-selection.js';
import { accumulatorAt } from './daily-metrics.js';
import { perAcceptedTask } from '@alpacawork/contract/analysis';
import type { Slices } from './slices.js';

type Version = { number: number; at: number; imported: boolean };
type Deliverable = { task: string; id: string; name: string; created: number; dropped: number | null; versions: Version[] };
type Eligible = { kind: 'measured'; versions: number; latest: number; later: number };
type Excluded = {
  kind: 'droppedBeforeAcceptance' | 'importedWithoutHistory' | 'importedTimingUnknown' | 'addedAfterAcceptance' | 'withoutVersions';
  later: number;
};

export function revisionsAtAcceptance(deliverable: Deliverable, at: number): Eligible | Excluded {
  const { dropped, created, versions } = deliverable;
  if (dropped !== null && dropped <= at) return { kind: 'droppedBeforeAcceptance', later: 0 };
  const later = versions.filter(version => !version.imported && version.at > at).length;
  const imported = versions.find(version => version.imported);
  if (imported && imported.at > at) return { kind: 'importedTimingUnknown', later };
  if (created > at) return { kind: 'addedAfterAcceptance', later };
  const prior = versions.filter(version => version.at <= at);
  if (!prior.length) return { kind: 'withoutVersions', later };
  if (imported && prior.every(version => version.imported)) return { kind: 'importedWithoutHistory', later };
  return { kind: 'measured', versions: prior.length, latest: prior.at(-1)!.number, later };
}

export function revisionCategory(versions: number) {
  return versions === 1 ? 'initialOnly' : versions === 2 ? 'revisedOnce' : 'revisedMultiple';
}

export async function readDeliverableRevisions(db: DatabaseSync, tasks: readonly AcceptedTask[],
  slices: Slices, { detail = false, task }: { detail?: boolean; task?: string } = {}) {
  const sql = db.prepare(`WITH selected AS (${acceptedTaskRows})
    SELECT s.task,s.accepted_ms,d.id,${detail ? 'd.name,' : ''}d.created_at,d.dropped_at,v.number,v.source,v.created_at AS version_at
    FROM selected s JOIN deliverables d ON d.task_id=s.uuid LEFT JOIN deliverable_versions v ON v.deliverable_id=d.id
    WHERE d.for_item IS NULL ORDER BY d.id,v.number`);
  const revisions: { task: string; id: string; name: string; revision: Eligible | Excluded }[] = [];
  for (const { parameters } of acceptedTaskBatches(tasks, task)) {
    const byId = new Map<number, Deliverable & { acceptedAt: number }>();
    for (const row of sql.iterate(parameters)) {
      const deliverable = accumulatorAt(byId, Number(row.id), () => ({
        task: String(row.task), acceptedAt: Number(row.accepted_ms), id: 'D' + row.id, name: detail ? String(row.name) : '',
        created: Date.parse(String(row.created_at)), dropped: row.dropped_at === null ? null : Date.parse(String(row.dropped_at)), versions: [] as Version[],
      }));
      if (row.number !== null) deliverable.versions.push({
        number: Number(row.number), at: Date.parse(String(row.version_at)), imported: row.source === 'import',
      });
      if (slices.due) await slices.pause();
    }
    for (const deliverable of byId.values()) {
      const { task, id, name, acceptedAt } = deliverable;
      revisions.push({ task, id, name, revision: revisionsAtAcceptance(deliverable, acceptedAt) });
      if (slices.due) await slices.pause();
    }
  }
  return revisions;
}

export type DeliverableRevision = Awaited<ReturnType<typeof readDeliverableRevisions>>[number]['revision'];

export function deliverableCounts() {
  const counts: AnalysisTasksProcessView['deliverables'] = {
    measured: 0, initialOnly: 0, revisedOnce: 0, revisedMultiple: 0, revisionRate: null,
    addedVersions: 0, revisedAgainVersions: 0, revisedAgainRate: null, droppedBeforeAcceptance: 0,
    importedWithoutHistory: 0, importedTimingUnknown: 0, addedAfterAcceptance: 0, versionsAfterAcceptance: 0, withoutVersions: 0,
  };
  return counts;
}

export function addDeliverableRevision(counts: ReturnType<typeof deliverableCounts>, revision: DeliverableRevision) {
  counts[revision.kind]++;
  counts.versionsAfterAcceptance += revision.later;
  if (revision.kind === 'measured') {
    const { versions } = revision;
    counts[revisionCategory(versions)]++;
    counts.addedVersions += versions - 1;
    counts.revisedAgainVersions += Math.max(0, versions - 2);
  }
}

export function finishDeliverableCounts(counts: ReturnType<typeof deliverableCounts>) {
  counts.revisionRate = perAcceptedTask(counts.revisedOnce + counts.revisedMultiple, counts.measured);
  counts.revisedAgainRate = perAcceptedTask(counts.revisedAgainVersions, counts.addedVersions);
  return counts;
}

export async function readAcceptedDeliverables(db: DatabaseSync, tasks: readonly AcceptedTask[],
  slices: Slices, { detail = false, task }: { detail?: boolean; task?: string } = {}) {
  const counts = deliverableCounts(), rows: AnalysisDrillDeliverable[] = [];
  for (const result of await readDeliverableRevisions(db, tasks, slices, { detail, task })) {
    const { id, name, revision } = result;
    addDeliverableRevision(counts, revision);
    if (detail && revision.kind === 'measured')
      rows.push({ id, task: result.task, name, versions: revision.versions, latest: `${id}@${revision.latest}` });
    if (slices.due) await slices.pause();
  }
  return { counts: finishDeliverableCounts(counts), rows };
}
