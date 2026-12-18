import type { DatabaseSync } from 'node:sqlite';
import type { AnalysisDrillDeliverable, AnalysisTasksProcessView } from '@alpacawork/contract/analysis';
import type { AcceptedUnit } from './check-metrics.js';
import { accumulatorAt } from './daily-metrics.js';
import type { TaskNode } from './facts.js';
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

export async function readAcceptedDeliverables(db: DatabaseSync, tasks: readonly { node: TaskNode; accepted: AcceptedUnit }[],
  slices: Slices, { detail = false, task }: { detail?: boolean; task?: string } = {}) {
  const sql = db.prepare(`SELECT d.id,${detail ? 'd.name,' : ''}d.created_at,d.dropped_at,v.number,v.source,v.created_at AS version_at
    FROM deliverables d LEFT JOIN deliverable_versions v ON v.deliverable_id=d.id
    WHERE d.task_id=? AND d.for_item IS NULL ORDER BY d.id,v.number`);
  const counts: AnalysisTasksProcessView['deliverables'] = {
    measured: 0, initialOnly: 0, revisedOnce: 0, revisedMultiple: 0, revisionRate: null,
    addedVersions: 0, revisedAgainVersions: 0, revisedAgainRate: null, droppedBeforeAcceptance: 0,
    importedWithoutHistory: 0, importedTimingUnknown: 0, addedAfterAcceptance: 0, versionsAfterAcceptance: 0, withoutVersions: 0,
  };
  const rows: AnalysisDrillDeliverable[] = [];
  for (const { node, accepted: { at, unit } } of tasks) {
    if (task && node.id !== task && unit.node.id !== task) continue;
    const byId = new Map<number, Deliverable>();
    for (const row of sql.iterate(node.internal)) {
      const deliverable = accumulatorAt(byId, Number(row.id), (): Deliverable => ({
        task: node.id, id: 'D' + row.id, name: detail ? String(row.name) : '',
        created: Date.parse(String(row.created_at)), dropped: row.dropped_at === null ? null : Date.parse(String(row.dropped_at)), versions: [],
      }));
      if (row.number !== null) deliverable.versions.push({
        number: Number(row.number), at: Date.parse(String(row.version_at)), imported: row.source === 'import',
      });
      if (slices.due) await slices.pause();
    }
    for (const deliverable of byId.values()) {
      const revision = revisionsAtAcceptance(deliverable, at);
      counts[revision.kind]++;
      counts.versionsAfterAcceptance += revision.later;
      if (revision.kind === 'measured') {
        const { versions, latest } = revision;
        counts[versions === 1 ? 'initialOnly' : versions === 2 ? 'revisedOnce' : 'revisedMultiple']++;
        counts.addedVersions += versions - 1;
        counts.revisedAgainVersions += Math.max(0, versions - 2);
        if (detail) {
          const { id, task, name } = deliverable;
          rows.push({ id, task, name, versions, latest: `${id}@${latest}` });
        }
      }
    }
    if (slices.due) await slices.pause();
  }
  counts.revisionRate = perAcceptedTask(counts.revisedOnce + counts.revisedMultiple, counts.measured);
  counts.revisedAgainRate = perAcceptedTask(counts.revisedAgainVersions, counts.addedVersions);
  return { counts, rows };
}
