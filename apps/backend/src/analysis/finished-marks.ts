import type { RecordsReader, TaskSummary } from '../receiver/projection-contract.js';
import { FrozenRecordsMoved } from '../receiver/frozen-records.js';
import { analysisLineage } from './facts.js';
import { hasCorrectionBeforeAcceptance, laterHistoryOf, requestedAtOf, taskEnd, taskOutcome, userQuestions } from './rules.js';

const logPart = new Set(['taskLog'] as const);

type Mark = { project: string; title: string; finishedAt: string; outcome: ReturnType<typeof taskOutcome>['outcome'] };
const metadata = (records: Pick<RecordsReader, 'summary'>, id: string | null) => id === null ? undefined : records.summary(id);

function lineage(records: Pick<RecordsReader, 'summary'>, id: string) {
  return analysisLineage(metadata(records, id), task => metadata(records, task.parentId));
}

function* unitMembers(records: Pick<RecordsReader, 'summary' | 'children'>, task: TaskSummary): Generator<TaskSummary> {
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
  const finishedAt = records.taskFact(top.id, 'finishedAt');
  if (!finishedAt || dayOf(Date.parse(finishedAt)) !== today) return;
  const { log } = records.recordParts(top.id, logPart)!.task.meta;
  const { acceptedAt } = taskEnd(log, top.baseState);
  let questions: ReturnType<typeof userQuestions> = [], corrected = false;
  if (acceptedAt) {
    const logs = [...unitMembers(records, top)].map(task => records.recordParts(task.id, logPart)!.task.meta.log);
    const later = logs.map(laterHistoryOf);
    questions = logs.flatMap(memberLog => userQuestions(memberLog));
    corrected = hasCorrectionBeforeAcceptance(later,
      Date.parse(requestedAtOf(log, finishedAt)), Date.parse(acceptedAt), later[0]?.initial?.id);
  }
  const outcome = taskOutcome(log, top.baseState, finishedAt, questions, corrected).outcome;
  return { project: project.id, title: top.title, finishedAt, outcome };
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
    let old: Mark | undefined;
    try { old = mark(before, id, today, dayOf); }
    catch (error) {
      // A changed frozen record cannot reconstruct the old mark. Invalidate it for the new frame.
      if (error instanceof FrozenRecordsMoved) return true;
      throw error;
    }
    const next = mark(after, id, today, dayOf);
    if (old?.project !== next?.project || old?.title !== next?.title ||
      old?.finishedAt !== next?.finishedAt || old?.outcome !== next?.outcome) return true;
  }
  return false;
}
