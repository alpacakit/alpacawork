import { AsyncLocalStorage } from 'node:async_hooks';
import { isRunEnded, type RunId } from '@alpacawork/contract';
import { isFinished } from '@alpacawork/contract/branch';
import type { ChangeSeq } from '@alpacawork/db';
import { openQuestions } from '@alpacawork/raw';
import { sameResetPosition, type ResetPosition } from '@alpacawork/runs';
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

export function frozenFacts(bundle: TaskBundle, previousReset?: ResetPosition | null): TaskSummaryFacts {
  const nextReset = taskFactOf(bundle, 'reset')!;
  const reset = sameResetPosition(previousReset, nextReset) ? (previousReset ?? null) : (nextReset && Object.freeze(nextReset));
  return {
    unfinished: false, menuRunning: false, watchedRuns: taskFactOf(bundle, 'watchedRuns')!,
    searchText: taskFactOf(bundle, 'searchText')!, finishedAt: taskFactOf(bundle, 'finishedAt')!,
    reset,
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
      return await withFrozenReads(() => work(floor, attempt === 3 ? visited : undefined), visited);
    } catch (error) {
      if (!(error instanceof FrozenRecordsMoved) || attempt === 3) throw error;
      floor = error.through;
    }
  }
}

// Decoded values belong to the operation, never to a published frame.
type FrozenOperation = {
  active: boolean;
  memo: WeakMap<object, Map<string, unknown>>;
  readonly visited?: Set<TaskId>;
};
const operations = new AsyncLocalStorage<FrozenOperation>();

export function withFrozenReads<T>(read: () => T, visited?: Set<TaskId>): T {
  const operation: FrozenOperation = { active: true, memo: new WeakMap(), visited };
  const close = () => { operation.active = false; operation.memo = new WeakMap(); };
  return operations.run(operation, () => {
    try {
      const value = read();
      if (value instanceof Promise) return value.finally(close) as T;
      close();
      return value;
    } catch (error) {
      close();
      throw error;
    }
  });
}

export class FrozenReadOutsideOperation extends Error {
  constructor() { super('Frozen records must be read inside an operation'); }
}

function operation(): FrozenOperation {
  const current = operations.getStore();
  if (!current?.active) throw new FrozenReadOutsideOperation();
  return current;
}

export function visitedFrozenTask(id: TaskId): void {
  operation().visited?.add(id);
}

export function frozenReadMemo<T>(version: object, key: string, read: () => T): T {
  const memo = operation().memo;
  let records = memo.get(version);
  if (!records) { records = new Map(); memo.set(version, records); }
  if (records.has(key)) return records.get(key) as T;
  const value = read();
  records.set(key, value);
  return value;
}

export function frozenParts<T, P>(version: object, id: TaskId, parts: ReadonlySet<P>,
  read: (before: T | undefined, missing: ReadonlySet<P>) => T): T {
  visitedFrozenTask(id);
  const cached = frozenReadMemo(version, id, () => ({ loaded: new Set<P>(), value: undefined as T | undefined }));
  const missing = new Set([...parts].filter(part => !cached.loaded.has(part)));
  if (missing.size || cached.value === undefined) {
    cached.value = read(cached.value, missing);
    for (const part of missing) cached.loaded.add(part);
  }
  return cached.value;
}
