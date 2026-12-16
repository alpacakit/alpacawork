/** Pure run relationships, admission rules, and lifecycle decisions. */
import { isAutomationRun, isCoordinatorRun, isRunEnded, isTaskRun, RUN_STATE_REASONS, compareRunIds, runNumber,
  type AutomationRunRecord, type CoordinatorRunRecord, type RunRecord, type RuntimeRunRecord } from '@alpacawork/contract/run';
import { AUTOMATION_MAX_PHASE_MINUTES } from '@alpacawork/contract/automation-program';
import type { RunId } from '@alpacawork/contract/fields';
import { DELIVERY_STATE } from '@alpacawork/contract/control';
import { hasRequesterSeat, isSeatContinuation } from '@alpacawork/contract';
import { speaksForUser } from '@alpacawork/raw';
import type { StoredRequest } from './reads.js';

type Runs = readonly RunRecord[];
type State = RunRecord['state'];
type Reason = RunRecord['reason'];
export const isEnded = (run: Pick<RunRecord, 'state'>): boolean => isRunEnded(run.state);
/** The one in-memory form of `UNFINISHED_SQL`: queued, running, or waiting for review. */
export const isUnfinished = (run: Pick<RunRecord, 'state'>): boolean => !isEnded(run);
export const usesSlot = (run: Pick<RunRecord, 'state' | 'reason'>): boolean =>
  run.state === 'running' || (run.state === 'needs_review' && run.reason !== 'conversation_busy');
/** How a Request starts out by its Run's place in its lane: a continuation with no session yet waits for it, else any unfinished Run ahead. */
export const admittedDelivery = (continues: boolean, session: RunRecord['session'], lane: readonly Pick<RunRecord, 'state'>[]) =>
  continues && !session ? DELIVERY_STATE.waiting_for_session : lane.some(isUnfinished) ? DELIVERY_STATE.waiting_for_run : DELIVERY_STATE.queued;
export const conversationInUse = (runs: readonly Pick<RunRecord, 'session' | 'state' | 'reason'>[], sessionId: string): boolean =>
  runs.some(run => run.session?.id === sessionId && usesSlot(run));

type Lane = Pick<RunRecord, 'role' | 'placementId'> | Pick<CoordinatorRunRecord, 'role' | 'conversationId'> | Pick<AutomationRunRecord, 'role' | 'id'>;
type LanePosition = Lane & Partial<Pick<RuntimeRunRecord, 'id' | 'session'>> & { firstRunId?: RunId };
type OrderedRun = Pick<RuntimeRunRecord, 'id'> & { firstRunId?: RunId };
export const compareRequestOrder = (a: OrderedRun, b: OrderedRun) =>
  runNumber(a.firstRunId ?? a.id) - runNumber(b.firstRunId ?? b.id);
/** Maximum time an automation AI Run may sit `queued` waiting for a workspace concurrency slot (ms). */
export const AUTOMATION_QUEUE_WAIT_MAX_MS = 60_000;
/** Longest allowed automation phase duration, derived from the contract's `AUTOMATION_MAX_PHASE_MINUTES`. */
export const AUTOMATION_MAX_PHASE_MS = AUTOMATION_MAX_PHASE_MINUTES * 60_000;
/**
 * Computes an automation Run's immutable overall ceiling (`deadlineAt`):
 * - Explicit `timeoutMs`: counts from creation (including queue wait): `now + timeoutMs`.
 * - Omitted `timeoutMs`: cleanup ceiling when no caller stops it (`now + maxWaitMs + maxPhaseMs`, default 61 min).
 * Remaining phase time (e.g. phase remaining minus 5 s) is owned by the caller's PhaseClock, not by the Run record.
 */
export function computeAutomationDeadline(nowMs: number, options: {
  timeoutMs?: number; maxWaitMs?: number; maxPhaseMs?: number;
} = {}): string {
  if (options.timeoutMs !== undefined) {
    if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
      throw new Error('Automation Run timeoutMs must be a finite positive number');
    return new Date(nowMs + Math.max(1, Math.floor(options.timeoutMs))).toISOString();
  }
  const maxWaitMs = options.maxWaitMs ?? AUTOMATION_QUEUE_WAIT_MAX_MS;
  const maxPhaseMs = options.maxPhaseMs ?? AUTOMATION_MAX_PHASE_MS;
  if (!Number.isFinite(maxWaitMs) || maxWaitMs < 0)
    throw new Error('Automation maxWaitMs must be a finite non-negative number');
  if (!Number.isFinite(maxPhaseMs) || maxPhaseMs <= 0)
    throw new Error('Automation maxPhaseMs must be a finite positive number');
  return new Date(nowMs + Math.floor(maxWaitMs) + Math.floor(maxPhaseMs)).toISOString();
}
const overallAutomationDeadline = (run: Pick<AutomationRunRecord, 'automation'>): number =>
  Date.parse(run.automation.deadlineAt);
/**
 * Single effective deadline Owner for an automation Run (UTC epoch ms):
 * - While `queued`: the earlier of `deadlineAt` and `created_at + AUTOMATION_QUEUE_WAIT_MAX_MS` (60 s), so callers never need a queue-wait timer.
 * - While running (or ending/recovering): `deadlineAt` (the overall call ceiling).
 */
export function automationRunDeadline(
  run: Pick<AutomationRunRecord, 'state' | 'created_at' | 'automation'>,
): number {
  const overall = overallAutomationDeadline(run);
  return run.state === 'queued' ? Math.min(overall, Date.parse(run.created_at) + AUTOMATION_QUEUE_WAIT_MAX_MS) : overall;
}
export const automationRemainingMs = (
  run: Pick<AutomationRunRecord, 'state' | 'created_at' | 'automation'>,
  nowMs = Date.now(),
): number => Math.max(0, automationRunDeadline(run) - nowMs);
export const automationDeadlineExceeded = (
  run: Pick<AutomationRunRecord, 'state' | 'created_at' | 'automation'>,
  nowMs = Date.now(),
): boolean => nowMs >= automationRunDeadline(run);
/** Positive launch `runMinutes` derived directly from the automation Run's overall deadline (`deadlineAt`), independent of `limits.run_minutes`. */
export const automationRunMinutes = (run: Pick<AutomationRunRecord, 'automation'>, nowMs = Date.now()): number =>
  Math.max(1, overallAutomationDeadline(run) - nowMs) / 60_000;
const sameLane = (a: Lane, b: Lane): boolean => isCoordinatorRun(a)
  ? isCoordinatorRun(b) && a.conversationId === b.conversationId
  : isAutomationRun(a)
    ? isAutomationRun(b) && a.id === b.id
    : isTaskRun(b) && a.placementId === b.placementId;
/**
 * What must leave a lane before this Run (or a new message with no ID) can go. Delivery holds precede ordinary
 * admission checks in the scheduler; turn order follows them. Keeping the reason preserves that decision order.
 * Settings, capacity and launch preparation are not turn order and do not belong here.
 */
export function laneAhead(runs: readonly RuntimeRunRecord[], position: LanePosition,
  blocked: ReadonlySet<number>, reservations: ReadonlySet<number>): { kind: 'delivery' | 'turn'; run: RunId } | null {
  if (position.id && reservations.has(runNumber(position.id))) return { kind: 'delivery', run: position.id };
  const held = runs.find(run => blocked.has(runNumber(run.id)) &&
    !(isCoordinatorRun(run) && run.state !== 'succeeded' && run.state !== 'queued' && !usesSlot(run)) &&
    (sameLane(run, position) || run.session && run.session.id === position.session?.id));
  if (held) return { kind: 'delivery', run: held.id };
  const ahead = runs.find(run => sameLane(run, position) &&
    (!position.id || compareRequestOrder(run, { id: position.id, firstRunId: position.firstRunId }) < 0) && (run.state === 'queued' || usesSlot(run)));
  return ahead ? { kind: 'turn', run: ahead.id } : null;
}

type AutomaticRequest = Pick<StoredRequest, 'id' | 'taskId' | 'placementId' | 'purpose' | 'author' | 'deliveryState' | 'submittedAt'>;
/** One accepted Request's durable ordering key (`submittedAt`, then ID in SQLite text order). */
export interface ResetPosition {
  readonly submittedAt: string;
  readonly id: string;
}
export type ResetLookup = (taskId: string) => ResetPosition | null | undefined;

const acceptedForAutomatic = (request: Pick<AutomaticRequest, 'deliveryState'>): boolean =>
  request.deliveryState !== DELIVERY_STATE.aborted && request.deliveryState !== DELIVERY_STATE.recorded_unconfirmed;

const countsAsAutomatic = (request: Pick<AutomaticRequest, 'author' | 'purpose'>): boolean =>
  hasRequesterSeat(request) || isSeatContinuation(request.purpose);

/** Strictly-after order for Request positions (`submittedAt`, then SQLite binary ID order). */
const afterResetPosition = (position: ResetPosition, prior: ResetPosition): boolean => {
  const order = position.submittedAt.localeCompare(prior.submittedAt);
  return order > 0 || order === 0 && position.id > prior.id;
};

export const sameResetPosition = (a: ResetPosition | null | undefined, b: ResetPosition | null | undefined): boolean =>
  a === b || !!a && !!b && a.submittedAt === b.submittedAt && a.id === b.id;

/** The latest accepted user-reset Request position in `requests`, or null when none exists. */
export function latestResetPosition(
  requests: readonly Pick<StoredRequest, 'id' | 'author' | 'deliveryState' | 'submittedAt'>[],
): ResetPosition | null {
  let latest: ResetPosition | null = null;
  for (const request of requests) {
    if (!acceptedForAutomatic(request) || !speaksForUser(request.author)) continue;
    const candidate: ResetPosition = { submittedAt: request.submittedAt, id: request.id };
    if (!latest || afterResetPosition(candidate, latest)) latest = candidate;
  }
  return latest;
}

/** The automatic limit's derived facts, fixed when its Requests are captured, never retaining their mutable rows. */
export interface AutomaticIndex {
  count(placementId: string, ancestry: readonly string[]): number;
  reached(placementId: string, ancestry: readonly string[], limit: number): boolean;
}

/** Capture one read point's last user reset per Task and automatic Request positions per placement, indexed once. */
export function automaticIndex(requests: readonly AutomaticRequest[], resetOf?: ResetLookup): AutomaticIndex {
  const resets = new Map<string, ResetPosition>(), automatic = new Map<string, ResetPosition[]>();
  for (const request of requests) {
    if (!acceptedForAutomatic(request)) continue;
    const position: ResetPosition = { submittedAt: request.submittedAt, id: request.id };
    if (speaksForUser(request.author)) {
      const prior = resets.get(request.taskId);
      if (!prior || afterResetPosition(position, prior)) resets.set(request.taskId, position);
    }
    // A user-authored continuation can reset an ancestor and still count for a seat outside that ancestry.
    if (countsAsAutomatic(request)) {
      const group = automatic.get(request.placementId);
      if (group) group.push(position); else automatic.set(request.placementId, [position]);
    }
  }
  const count = (placementId: string, ancestry: readonly string[]): number => {
    const group = automatic.get(placementId);
    if (!group?.length) return 0;
    let reset: ResetPosition | undefined;
    const seen = new Set<string>();
    for (const taskId of ancestry) {
      if (seen.has(taskId)) continue;
      seen.add(taskId);
      const own = resets.get(taskId);
      if (own && (!reset || afterResetPosition(own, reset))) reset = own;
      const external = resetOf?.(taskId);
      if (external && (!reset || afterResetPosition(external, reset))) reset = external;
    }
    if (!reset) return group.length;
    let total = 0;
    // Strictly after excludes the reset itself, including a user-authored continuation.
    for (const position of group) if (afterResetPosition(position, reset)) total++;
    return total;
  };
  return {
    count,
    reached: (placementId, ancestry, limit) => count(placementId, ancestry) >= limit,
  };
}

/** The one automatic-limit test, shared with each read point's captured AutomaticIndex. */
export function automaticLimitReached(requests: readonly AutomaticRequest[],
  placementId: string, ancestry: readonly string[], limit: number): boolean {
  return automaticIndex(requests).reached(placementId, ancestry, limit);
}

function isSameSeat(run: Pick<RunRecord, 'task' | 'role'>,
  caller: Pick<RunRecord, 'task' | 'role'>): boolean {
  return run.task === caller.task && run.role === caller.role;
}

/** Build once per decision pass; these indexes never outlive their input snapshot. */
export function relationships(runs: Runs) {
  const records = new Map(runs.map(run => [run.id, run]));
  const kids = new Map<RunId, RunRecord[]>();
  for (const run of runs) {
    if (run.caller) {
      const group = kids.get(run.caller.run) ?? [];
      group.push(run); kids.set(run.caller.run, group);
    }
  }
  const children = (id: RunId): RunRecord[] => (kids.get(id) ?? []).slice().sort(compareRunIds);
  function ancestors(caller: RunRecord['caller']): RunRecord[] {
    const result: RunRecord[] = [], seen = new Set<RunId>();
    while (caller) {
      if (seen.has(caller.run)) throw new Error('Cyclic caller chain');
      seen.add(caller.run);
      const parent = records.get(caller.run);
      if (!parent) throw new Error('Missing caller run');
      result.push(parent); caller = parent.caller;
    }
    return result;
  }
  function delegationDepth(run: Pick<RunRecord, 'caller' | 'task' | 'role' | 'resumes'>): number {
    let count = 1;
    let child = run;
    for (const parent of ancestors(run.caller)) {
      // A request-backed resume of the same Task and role is causally below
      // its caller for stopping, but does not add a delegation level.
      if (!isSameSeat(child, parent))
        count++;
      child = parent;
    }
    return count;
  }
  function descendants(id: RunId): RunRecord[] {
    const found = new Map<RunId, RunRecord>(), pending = [id];
    while (pending.length) {
      const run = records.get(pending.pop()!);
      if (!run || found.has(run.id)) continue;
      found.set(run.id, run);
      pending.push(...children(run.id).map(child => child.id));
      if (run.supersededBy) pending.push(run.supersededBy);
    }
    return [...found.values()].sort(compareRunIds);
  }
  return { children, ancestors, delegationDepth, descendants, stopEffect: stopEffectForRun };
}
export const children = (runs: Runs, id: RunId): RunRecord[] => relationships(runs).children(id);
export const depth = (runs: Runs, run: Pick<RunRecord, 'caller' | 'task' | 'role' | 'resumes'>): number =>
  relationships(runs).delegationDepth(run);
export const descendants = (runs: Runs, id: RunId): RunRecord[] => relationships(runs).descendants(id);
/** What stop does to one targeted run (design §2.3); null when the run needs nothing. */
export type StopEffect = 'cancel' | 'request' | 'hold';
export function stopEffectForRun(run: RuntimeRunRecord): StopEffect | null {
  if (run.state === 'queued') return 'cancel';
  if (run.state === 'needs_review')
    return run.reason === 'conversation_busy' ? 'cancel' : run.pids.agent !== null ? 'request' : 'hold';
  if (run.state === 'running') return 'request';
  return isEnded(run) && run.role === 'owner' ? 'hold' : null;
}
export const stopEffect = (runs: Runs, run: RunRecord): StopEffect | null => relationships(runs).stopEffect(run);
/** A Run still working cannot be found busy by failing; only a Run already waiting for review can (`needs_review`). */
const WORK_FAILURES = RUN_STATE_REASONS.failed.filter(reason => reason !== 'conversation_busy');
const RUN_TRANSITIONS = {
  queued: { running: [null], cancelled: RUN_STATE_REASONS.cancelled, failed: ['launch', 'timeout'], joined: [null] },
  running: { succeeded: [null], failed: WORK_FAILURES, cancelled: ['stopped'], needs_review: RUN_STATE_REASONS.needs_review },
  needs_review: { cancelled: ['stopped'], failed: RUN_STATE_REASONS.failed, succeeded: [null], needs_review: RUN_STATE_REASONS.needs_review },
  succeeded: {}, failed: {}, cancelled: {}, joined: {},
} as const;
export function canTransition(before: Pick<RunRecord, 'state' | 'reason'>, after: Pick<RunRecord, 'state' | 'reason'>): boolean {
  const reasons: readonly Reason[] = RUN_STATE_REASONS[after.state];
  if (!reasons.includes(after.reason)) return false;
  if (before.state === after.state && before.reason === after.reason) return true;
  // Generic faults and manager loss are provisional. A durable observation can resolve
  // either to contention; already confirmed contention cannot become execution.
  if (before.state === 'needs_review') {
    if (before.reason === 'conversation_busy' && after.state !== 'cancelled' && after.reason !== 'conversation_busy') return false;
  }
  const transitions: Partial<Record<State, readonly Reason[]>> = RUN_TRANSITIONS[before.state];
  return transitions[after.state]?.includes(after.reason) ?? false;
}

type RunLimitRefusal = 'too_deep' | 'too_many_children';
// Admission marks the same seat's automatic continuation before the persisted Run is created.
type RunLimitIdentity = Pick<RunRecord, 'caller' | 'task' | 'role' | 'resumes'> & { continues: boolean };
/** Request reservations use the caller-chain limits. */
export function checkRunLimits(runs: Runs, identity: RunLimitIdentity,
  limits: { depth: number; children_per_run: number }): RunLimitRefusal | null {
  const graph = relationships(runs);
  const ancestors = graph.ancestors(identity.caller);
  if (graph.delegationDepth(identity) > limits.depth) return 'too_deep';
  const parent = ancestors[0];
  // The same seat's automatic continuation goes on with existing work; it does not add a child.
  if (parent && !identity.continues && graph.children(parent.id).filter(child => child.attempt === undefined).length >= limits.children_per_run)
    return 'too_many_children';
  return null;
}
