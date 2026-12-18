/** History names are collected over all records, independently of the page or cursor currently open. */
import { eventOf, PARENT_VISIBLE_EVENTS, type RunId } from '@alpacawork/contract';
import { historyRunKind } from './row-facts.js';
import type { TaskLog } from '@alpacawork/raw';
import type { RecordsReader, TaskBundle, TaskId } from './projection-contract.js';

export type HistoryNamesReader = Pick<RecordsReader, 'runOwner' | 'run' | 'placementOwner' | 'runByRequest'>;
export type HistoryReferrersReader = HistoryNamesReader & Pick<RecordsReader, 'parent' | 'summary' | 'runReferrers'>;

const kindOf = (records: Pick<RecordsReader, 'runOwner' | 'run'>, owner: TaskId, entry: TaskLog) => {
  const kind = entry.kind === 'dependencies_changed' ? 'changed' : eventOf(entry);
  return kind === 'error' && entry.runId && records.runOwner(entry.runId) === owner && historyRunKind(records.run(entry.runId)) ? null : kind;
};
const parentSees = (kind: ReturnType<typeof kindOf>, entry: TaskLog) =>
  !!kind && PARENT_VISIBLE_EVENTS.has(kind) && kind !== 'review' && !(kind === 'question' && !entry.askedTo);

export type HistoryAudience = 'self' | 'parent' | 'project';
export function historyNames(records: HistoryNamesReader, bundle: TaskBundle): ReadonlyMap<TaskId, HistoryAudience> {
  const id = bundle.task.id, names = new Map<TaskId, HistoryAudience>();
  const add = (name: TaskId, audience: HistoryAudience) => {
    const was = names.get(name);
    if (was === undefined || was === 'self' || audience === 'parent') names.set(name, audience);
  };
  const author = (placement: string) => records.placementOwner(placement);
  for (const entry of bundle.task.meta.log) {
    const kind = kindOf(records, id, entry);
    if (!kind) continue;
    const audience = parentSees(kind, entry) ? 'parent' : 'self';
    add(id, audience);
    const writer = entry.actor.kind === 'placement' ? author(entry.actor.placementId) : undefined;
    if (writer !== undefined) add(writer, audience);
    if (entry.kind === 'asked' && entry.askedTo) add(entry.askedTo, audience);
    if (entry.kind === 'dependencies_changed')
      for (const name of [...entry.dependencies?.after ?? [], ...entry.dependencies?.previous ?? []]) add(name, audience);
  }
  const placements = new Map(bundle.placements.map(placement => [placement.id, placement]));
  for (const request of bundle.requests) {
    if (request.purpose === 'return_continuation') continue;
    const runId = records.runByRequest(request.id), role = runId ? records.run(runId)?.role : undefined;
    const audience = (role ? role !== 'worker' : placements.get(request.placementId)?.responsible !== false) ? 'project' : 'self';
    add(id, audience);
    const writer = request.author.kind === 'placement' ? author(request.author.placementId) : undefined;
    if (writer !== undefined) add(writer, audience);
    // A loan shows in the lent Task's History as well.
    if (request.lentTaskId) add(request.lentTaskId, audience);
  }
  if (bundle.dialogues.length) add(id, 'self');
  if (bundle.runs.some(historyRunKind)) add(id, 'parent');
  return names;
}

/** Resolve direct names at this frame's parent, including when the named records are frozen. */
export function historyReferrersOf(records: HistoryReferrersReader, named: TaskId, candidates: Iterable<TaskId>,
  names: (id: TaskId) => ReadonlyMap<TaskId, HistoryAudience> | undefined,
  causedReturns: readonly TaskBundle['returns'][number][], writtenTasks: (run: RunId) => readonly TaskId[],
  logOf: (id: TaskId) => readonly TaskLog[]): readonly TaskId[] {
  const found = new Set<TaskId>();
  const actual = (id: RunId): RunId => {
    const seen = new Set<RunId>();
    while (!seen.has(id)) {
      seen.add(id);
      const run = records.run(id);
      if (run?.state !== 'joined' || !run.into) break;
      id = run.into;
    }
    return id;
  };
  for (const id of new Set([named, ...candidates])) {
    const audience = names(id)?.get(named);
    if (!audience) continue;
    found.add(id);
    const parent = records.parent(id);
    if (parent && (audience === 'parent' || audience === 'project' && records.summary(parent)?.kind === 'project')) found.add(parent);
  }
  // Causes appear on a child's log event in its parent's History. A joined wake can be on another Task.
  for (const value of causedReturns) for (const delivery of value.deliveries) {
    const wake = records.runByRequest(delivery.wakeRequestId);
    if (!wake) continue;
    const receiving = actual(wake), pending = [receiving], seen = new Set<RunId>();
    while (pending.length) {
      const id = pending.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const ref of records.runReferrers(id)) if (records.run(ref)?.state === 'joined' && actual(ref) === receiving) pending.push(ref);
      for (const task of writtenTasks(id)) {
        if (logOf(task).some(entry => entry.runId && entry.kind !== 'review_approved' &&
          parentSees(kindOf(records, task, entry), entry) && actual(entry.runId) === receiving)) {
          const parent = records.parent(task);
          if (parent) found.add(parent);
        }
      }
    }
  }
  return [...found].sort();
}
