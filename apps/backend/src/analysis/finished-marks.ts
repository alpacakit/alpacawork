import type { ControlMetadata } from '@alpacawork/raw';
import type { RecordsReader } from '../receiver/projection-contract.js';
import { analysisLineage } from './facts.js';
import { taskEnd, taskOutcome, userQuestions } from './rules.js';

type Mark = { project: string; title: string; finishedAt: string; outcome: ReturnType<typeof taskOutcome>['outcome'] };
const metadata = (records: RecordsReader, id: string | null) => id === null ? undefined : records.bundle(id)?.task.meta;

function lineage(records: RecordsReader, id: string) {
  return analysisLineage(metadata(records, id), task => metadata(records, task.parentId));
}

function* unitMembers(records: RecordsReader, task: ControlMetadata): Generator<ControlMetadata> {
  yield task;
  for (const child of records.children(task.id)) {
    const next = metadata(records, child);
    if (next?.kind === 'task' && next.lifecycle !== 'deleted') yield* unitMembers(records, next);
  }
}

function mark(records: RecordsReader, id: string, today: string, dayOf: (time: number) => string): Mark | undefined {
  const unit = lineage(records, id);
  if (!unit || unit.top.id !== id) return;
  const { top, project } = unit;
  if (!top.userRequested) return;
  const end = taskEnd(top.log, top.baseState);
  if (!end.finishedAt || dayOf(Date.parse(end.finishedAt)) !== today) return;
  const questions = end.acceptedAt ? [...unitMembers(records, top)].flatMap(task => userQuestions(task.log)) : [];
  const outcome = taskOutcome(top.log, top.baseState, end.finishedAt, questions).outcome;
  return { project: project.id, title: top.title, finishedAt: end.finishedAt, outcome };
}

/** Only changed task records can affect the plain finished rows. Compare their old and new analysis units. */
export function finishedMarksChanged(before: RecordsReader, after: RecordsReader, tasks: Iterable<string>,
  today: string, dayOf: (time: number) => string): boolean {
  const units = new Set<string>();
  for (const id of tasks) {
    const old = metadata(before, id), next = metadata(after, id);
    // Project moves and deletions can change which scopes include all the units below them.
    if ((old?.kind === 'project' || next?.kind === 'project') && (old?.kind !== next?.kind ||
      old?.parentId !== next?.parentId || (old?.lifecycle === 'deleted') !== (next?.lifecycle === 'deleted'))) return true;
    for (const records of [before, after]) {
      const unit = lineage(records, id);
      if (unit && !unit.hasDeletedTask) units.add(unit.top.id);
    }
  }
  for (const id of units) {
    const old = mark(before, id, today, dayOf), next = mark(after, id, today, dayOf);
    if (old?.project !== next?.project || old?.title !== next?.title ||
      old?.finishedAt !== next?.finishedAt || old?.outcome !== next?.outcome) return true;
  }
  return false;
}
