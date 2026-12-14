import { AsyncLocalStorage } from 'node:async_hooks';
import { isRunEnded, type RunId } from '@alpacawork/contract';
import { isFinished } from '@alpacawork/contract/branch';
import type { ChangeSeq } from '@alpacawork/db';
import { openQuestions } from '@alpacawork/raw';
import type { TaskBundle, TaskId, TaskSummary, TaskSummaryFacts } from './projection-contract.js';
import { taskFactOf } from './task-summary.js';

type Status = Pick<TaskSummary, 'kind' | 'state' | 'lifecycle' | 'hold'>;
const ended = (task: Status) => !task.hold &&
  (task.lifecycle !== 'active' || task.kind === 'task' && isFinished(task.state));
const waiting = (request: TaskBundle['requests'][number]) =>
  request.deliveryState === 'waiting_for_session' || request.deliveryState === 'waiting_for_run' ||
  request.deliveryState === 'queued' && request.runId === null;

export function freezeObstacle(bundle: TaskBundle, status: (id: TaskId) => Status | undefined) {
  if (!ended(bundle.task.meta)) return 'task';
  if (bundle.runs.some(run => !isRunEnded(run.state))) return 'run';
  if (openQuestions(bundle.task.meta.log).length) return 'question';
  if (bundle.returns.some(value => !value.resolution && !value.deliveries.some(delivery => delivery.consumedAt !== null))) return 'return';
  if (bundle.requests.some(waiting)) return 'incoming';
  if (bundle.unclosedSent?.some(request => {
    const target = request.taskId && status(request.taskId);
    return !target || !ended(target) || waiting(request);
  })) return 'outgoing';
  return undefined;
}

export function frozenFacts(bundle: TaskBundle): TaskSummaryFacts {
  return {
    unfinished: false, menuRunning: false, watchedRuns: taskFactOf(bundle, 'watchedRuns')!,
    searchText: taskFactOf(bundle, 'searchText')!, finishedAt: taskFactOf(bundle, 'finishedAt')!,
  };
}

export class FrozenRecordsMoved extends Error {
  constructor(readonly through: ChangeSeq) {
    super('Frozen records require a newer publication');
  }
}

/** Retry from an applied floor. The final attempt first keeps the visited tasks resident. */
export async function atFrozenReadPoint<T>(work: (floor?: ChangeSeq, retain?: ReadonlySet<TaskId>) => Promise<T>): Promise<T> {
  let floor: ChangeSeq | undefined;
  const visited = new Set<TaskId>();
  for (let attempt = 0; ; attempt++) {
    try {
      return await operations.run({ memo: new WeakMap(), visited }, () => work(floor, attempt === 3 ? visited : undefined));
    } catch (error) {
      if (!(error instanceof FrozenRecordsMoved) || attempt === 3) throw error;
      floor = error.through;
    }
  }
}

// Decoded values belong to the operation, never to a published frame. A shorter read scope
// can release its decoded values early and still contribute to the retry's visited tasks.
const operations = new AsyncLocalStorage<{ memo: WeakMap<object, Map<string, unknown>>; visited?: Set<TaskId> }>();
export function withFrozenReads<T>(read: () => T): T {
  return operations.run({ memo: new WeakMap(), visited: operations.getStore()?.visited }, read);
}
export function visitedFrozenTask(id: TaskId): void {
  operations.getStore()?.visited?.add(id);
}
export function frozenReadMemo<T>(owner: object, key: string, read: () => T): T {
  const operation = operations.getStore()?.memo;
  let records = operation?.get(owner);
  if (operation && !records) { records = new Map(); operation.set(owner, records); }
  if (records?.has(key)) return records.get(key) as T;
  const value = read();
  records?.set(key, value);
  return value;
}
/** Reuse the identities already decoded from this frame's bundle within the same operation. */
export function rememberFrozenOwners(owner: object, id: TaskId, bundle: TaskBundle): void {
  const reads = operations.getStore()?.memo.get(owner);
  if (!reads) return;
  for (const [kind, rows] of [
    ['log', bundle.task.meta.log], ['request', bundle.requests],
    ['placement', bundle.placements], ['return', bundle.returns],
  ] as const) for (const row of rows) reads.set(`owner:${kind}:${row.id}`, id);
}
export function cachedFrozenBundle(owner: object, id: TaskId): TaskBundle | undefined {
  return operations.getStore()?.memo.get(owner)?.get(`bundle:${id}`) as TaskBundle | undefined;
}
export function readFrozenOnce(owner: object, id: TaskId, read: () => TaskBundle): TaskBundle {
  return frozenReadMemo(owner, `bundle:${id}`, read);
}
