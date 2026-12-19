import type { DatabaseSync } from 'node:sqlite';
import type { AcceptedTask } from './accepted-selection.js';
import { countedVerdicts, readAcceptedChecks, summarizeAcceptedCheck, type CheckSummary } from './check-metrics.js';
import { accumulatorAt } from './daily-metrics.js';
import { addDeliverableRevision, deliverableCounts, finishDeliverableCounts, readDeliverableRevisions,
  type DeliverableRevision } from './deliverable-metrics.js';
import type { TaskNode } from './facts.js';
import type { Slices } from './slices.js';

type Check = Omit<CheckSummary, 'task' | 'at' | 'withSubject'> & {
  // One group per counted NG with subjects. Any visible owner makes that NG count once.
  subjectOwners?: readonly (readonly string[])[];
};
export type ProcessFacts = {
  at: number;
  checks: readonly Check[];
  addedAfterAcceptance: number;
  verdictsAfterAcceptance: number;
  revisions: readonly DeliverableRevision[];
};

export async function buildProcessFacts(db: DatabaseSync, tasks: readonly AcceptedTask[], slices: Slices) {
  const { items, laterByTask } = await readAcceptedChecks(db, tasks, { kind: 'owners' }, slices);
  const checks = new Map<string, Check[]>();
  for (const item of items) {
    const verdicts = countedVerdicts(item);
    const { withSubject: _, ...summary } = summarizeAcceptedCheck(item, verdicts);
    const subjectOwners = verdicts.flatMap(({ links }) => links.subjectOwners ? [links.subjectOwners] : []);
    accumulatorAt(checks, item.task, () => []).push(subjectOwners.length ? { ...summary, subjectOwners } : summary);
    if (slices.due) await slices.pause();
  }
  const revisions = new Map<string, DeliverableRevision[]>();
  for (const { task, revision } of await readDeliverableRevisions(db, tasks, slices)) {
    accumulatorAt(revisions, task, () => []).push(revision);
    if (slices.due) await slices.pause();
  }
  const result = new Map<string, ProcessFacts>();
  for (const { node, accepted } of tasks) {
    const later = laterByTask.get(node.internal);
    const taskChecks = checks.get(node.id) ?? [], taskRevisions = revisions.get(node.id) ?? [];
    if (later || taskChecks.length || taskRevisions.length) result.set(node.id, {
      at: accepted.at, checks: taskChecks, revisions: taskRevisions,
      addedAfterAcceptance: later?.added ?? 0, verdictsAfterAcceptance: later?.verdicts ?? 0,
    });
    if (slices.due) await slices.pause();
  }
  return result;
}

export async function summarizeProcessFacts(tasks: readonly AcceptedTask[], stored: ReadonlyMap<string, ProcessFacts>,
  nodes: ReadonlyMap<string, TaskNode>, allows: (project: string) => boolean, slices: Slices) {
  const items: CheckSummary[] = [];
  const deliverables = deliverableCounts();
  let addedAfterAcceptance = 0, verdictsAfterAcceptance = 0;
  const visible = (id: string) => {
    const node = nodes.get(id);
    if (!node || node.lifecycle === 'deleted') return false;
    const project = node.project ?? node.id;
    return nodes.get(project)?.lifecycle !== 'deleted' && allows(project);
  };
  for (const { node, accepted } of tasks) {
    if (slices.due) await slices.pause();
    const fact = stored.get(node.id);
    if (!fact) continue;
    if (fact.at !== accepted.at) throw new Error('Analysis process facts have a different acceptance time');
    addedAfterAcceptance += fact.addedAfterAcceptance;
    verdictsAfterAcceptance += fact.verdictsAfterAcceptance;
    for (const { subjectOwners, ...check } of fact.checks) {
      const withSubject = subjectOwners?.filter(owners => owners.some(visible)).length ?? 0;
      items.push({ ...check, withSubject, at: accepted.at, task: node.id });
      if (slices.due) await slices.pause();
    }
    for (const revision of fact.revisions) addDeliverableRevision(deliverables, revision);
  }
  return { items, addedAfterAcceptance, verdictsAfterAcceptance, deliverables: finishDeliverableCounts(deliverables) };
}
