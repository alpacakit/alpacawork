import type { Query as QueryRecord } from '@tanstack/react-query';

type Query = QueryRecord<any, any, any, any>;

/** One opening asks for a read from several places as they are drawn: what came for one of them stands for the others. */
export const OPENING_READ_MS = 3_000;

/**
 * What one execution reads: the resource again (`full`; for a History window, its newest part as history-window.ts asks
 * for it), or the next page below what is held (`older`). A Query runs one execution at a time, so a History window
 * gets one request at a time: a demand that arrives during an execution is served by the next one.
 */
export type HistoryPosition = { kind: 'latest' } | { kind: 'at'; cursor: string };
type ReadPlan = { kind: 'full'; depth: number; position?: HistoryPosition } | { kind: 'older'; before: string; depth: number };
export type ReadExecution = { through: number; recovery: number; plan: ReadPlan };
type NeedState = {
  requested: number; served: number; failedThrough: number; recovery: number; recovered: number;
  fullThrough: number; projected?: { through: number; requiredPv: number };
  older?: { through: number; before: string; depth: number };
  position?: { through: number; target: HistoryPosition };
  running?: ReadExecution; failedPlan?: ReadPlan;
  waiters: { through: number; settle: () => void }[];
};
const needs = new WeakMap<Query, NeedState>();
const stateFor = (query: Query) => {
  let state = needs.get(query);
  if (!state) { state = { requested: 0, served: 0, failedThrough: -1, recovery: 0, recovered: 0, fullThrough: 0, waiters: [] }; needs.set(query, state); }
  return state;
};
const fullReadPending = (state: NeedState) => Math.max(state.fullThrough, state.projected?.through ?? 0) > state.served;
export const readDemandPending = (query: Query) => stateFor(query).requested > stateFor(query).served;
/** A missing older page owes acquisition without making the already acquired head out of date. */
export const readFreshnessPending = (query: Query) => {
  if (query.queryKey[0] !== 'task-history') return readDemandPending(query);
  const s = stateFor(query);
  return fullReadPending(s) || !!s.running && s.running.plan.kind !== 'older' && s.running.through > s.served
    || !!s.failedPlan && s.failedPlan.kind !== 'older' && s.failedThrough > s.served;
};
export const readDemandReady = (query: Query) => readDemandPending(query) && stateFor(query).requested > stateFor(query).failedThrough;
export const readRecoveryPending = (query: Query) => stateFor(query).recovery > stateFor(query).recovered;
export const readHasLaterDemand = (query: Query) => { const s = stateFor(query); return !!s.running && s.requested > s.running.through; };
export const pendingReadPage = (query: Query) => !!stateFor(query).older && stateFor(query).failedPlan?.kind !== 'older';
export const readPageFailed = (query: Query) => stateFor(query).failedPlan?.kind === 'older';
export const readExecution = (query: Query) => stateFor(query).running;

/** A projected update can be covered by a GET already in flight. An explicit read needs a new execution. */
export function requestRead(query: Query, requiredPv?: number) {
  const s = stateFor(query), through = ++s.requested;
  if (requiredPv === undefined) s.fullThrough = through;
  else s.projected = { through, requiredPv };
  if (query.state.isInvalidated) query.setState({}); else query.invalidate();
  return through;
}
/** Positions replace the range; a page queued for the previous range no longer applies. */
export function requestHistoryPosition(query: Query, target: HistoryPosition) {
  const s = stateFor(query);
  s.older = undefined;
  s.failedPlan = undefined;
  s.position = { through: s.requested + 1, target };
  requestRead(query);
}
/** Translate native History invalidation once; application requests already have their own generation. */
export function noteReadInvalidation(query: Query) {
  if (query.queryKey[0] === 'task-history' && !readDemandReady(query)) requestRead(query);
}
export function requestReadRecovery(query: Query) {
  const s = stateFor(query); s.recovery++;
  // Preserve a failed older cursor. A failed full read needs a new full acquisition.
  if (s.failedPlan?.kind === 'older' && s.older) { s.older.through = ++s.requested; query.invalidate(); }
  else if (s.failedPlan?.kind === 'full' && s.failedPlan.position) requestHistoryPosition(query, s.failedPlan.position);
  else requestRead(query);
  s.failedPlan = undefined;
}
/**
 * Ask for what lies below the held History window. While another execution runs, it waits its turn: the window is
 * read again first and widened after (never both at once, so news cannot drop what was just widened).
 */
export function requestOlder(query: Query): Promise<void> {
  const s = stateFor(query);
  const before = (query.state.data as { pages?: { nextBefore: string | null }[] } | undefined)?.pages?.at(-1)?.nextBefore;
  if (!before) return Promise.resolve();
  const through = ++s.requested;
  s.older = { through, before, depth: 1 }; s.failedPlan = undefined;
  const waiting = new Promise<void>(settle => s.waiters.push({ through, settle }));
  query.invalidate();
  if (query.state.fetchStatus === 'idle') void query.fetch(undefined, { cancelRefetch: false }).catch(() => {});
  return waiting;
}
export function planRead(query: Query): ReadExecution {
  const s = stateFor(query), pages = (query.state.data as { pages?: unknown[] } | undefined)?.pages;
  const historyWindow = query.queryKey[0] === 'task-history';
  const appending = !historyWindow && !!pages?.length && !!query.state.fetchMeta?.fetchMore;
  // Native pagination reads only its cursor, even when a refresh of the head is already queued.
  const headPending = fullReadPending(s);
  const through = appending && headPending ? s.served : s.requested;
  const recovery = appending && headPending ? s.recovered : s.recovery;
  if (appending) {
    const last = (query.state.data as { pages?: { nextAfter?: string | null; nextBefore?: string | null }[] } | undefined)?.pages?.at(-1);
    s.older = { through, before: last?.nextAfter ?? last?.nextBefore ?? '', depth: pages.length + 1 };
  }
  // A History window chooses its next range itself. Native refetches restart at the first held page.
  const depth = Math.max(1, pages?.length ?? 1, historyWindow && s.requested > s.failedThrough ? s.older?.depth ?? 1 : 1);
  const readOlder = appending || historyWindow && !headPending && s.requested > s.failedThrough && !!pages?.length;
  const plan: ReadPlan = s.older && readOlder
    ? { kind: 'older', before: s.older.before, depth: s.older.depth } : { kind: 'full', depth,
      ...(s.position && s.position.through <= through ? { position: s.position.target } : {}) };
  const run = { through, recovery, plan };
  s.running = run;
  return run;
}
const settle = (s: NeedState, through: number) => {
  const done = s.waiters.filter(w => w.through <= through); s.waiters = s.waiters.filter(w => w.through > through);
  done.forEach(w => w.settle());
};
export function completeReadDemand(query: Query, run: ReadExecution, sourcePv?: number) {
  const s = stateFor(query);
  let through = run.through;
  if (run.plan.kind === 'full') {
    // Keep later explicit reads and recoveries queued even when the response covers the projected update.
    if (s.projected && sourcePv !== undefined && sourcePv >= s.projected.requiredPv
      && s.fullThrough <= run.through && s.recovery === run.recovery) {
      through = Math.max(through, s.projected.through);
    }
    if (s.fullThrough <= through) s.fullThrough = 0;
    if (s.projected && s.projected.through <= through) s.projected = undefined;
  }
  s.served = Math.max(s.served, through); s.recovered = Math.max(s.recovered, run.recovery);
  if (s.position && s.position.through <= run.through) s.position = undefined;
  // A History window's wider read waits for the newer one to land, then follows as its own demand.
  if (query.queryKey[0] === 'task-history' && run.plan.kind === 'full' && s.older) {
    const was = s.older.through; s.older.through = ++s.requested;
    for (const waiter of s.waiters) if (waiter.through === was) waiter.through = s.older.through;
  } else if (s.older && s.older.through <= run.through) {
    const pages = (query.state.data as { pages?: { nextAfter?: string | null; nextBefore?: string | null }[] } | undefined)?.pages;
    const last = pages?.at(-1);
    if (query.queryKey[0] === 'task-history' || !pages || pages.length >= s.older.depth || last?.nextAfter === null || last?.nextBefore === null) s.older = undefined;
  }
  s.failedPlan = undefined;
  if (s.running === run) s.running = undefined;
  settle(s, through);
}
export function failReadDemand(query: Query, run = stateFor(query).running) {
  if (!run) return;
  const s = stateFor(query);
  if (s.position && s.position.through <= run.through) s.position = undefined;
  s.failedThrough = Math.max(s.failedThrough, run.through); s.recovered = Math.max(s.recovered, run.recovery); s.failedPlan = run.plan;
  if (s.running === run) s.running = undefined;
  settle(s, run.through);
}
export function retireReadDemand(query: Query) { const s = stateFor(query); settle(s, Infinity); needs.delete(query); }
