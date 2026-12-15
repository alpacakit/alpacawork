/**
 * Single lifetime Owner for automation Runs (`agent.run`, `coordinator.run`, and pre-enable `review`).
 * Invariant: every automation Run terminates when its call stops, expires, fails, or loses its server process,
 * releasing its concurrency slot without ever remaining in `needs_review`.
 */
import { digestBytes } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import { isAutomationRun, type AutomationRunRecord } from '@alpacawork/contract/run';
import type { RunId } from '@alpacawork/contract/fields';
import { UNFINISHED_SQL, automationDeadlineExceeded, isUnfinished, type RunStore, type RunTransaction } from '@alpacawork/runs';
import { releaseReserved } from './event-importer.js';
import { stopRunsIn } from './entry.js';

export type AutomationTerminalOutcome =
  | { state: 'cancelled'; reason: 'stopped' }
  | { state: 'failed'; reason: 'timeout' | 'exit' | 'launch' | 'output' };

/** Authoritative terminal state/reason when an automation Run ends abnormally instead of entering `needs_review`. */
export function automationTerminalFailure(run: Pick<AutomationRunRecord, 'state' | 'created_at' | 'stop_requested' | 'automation'>,
  nowMs: number, fallback: 'exit' | 'launch' | 'output'): AutomationTerminalOutcome {
  if (run.stop_requested) return { state: 'cancelled', reason: 'stopped' };
  if (automationDeadlineExceeded(run, nowMs)) return { state: 'failed', reason: 'timeout' };
  return { state: 'failed', reason: fallback };
}

/** Ends a queued automation Run immediately if it was stopped or its deadline already elapsed. */
export function settleStoppedOrExpiredQueuedAutomation(tx: RunTransaction, run: AutomationRunRecord,
  nowIso: string, nowMs: number, options?: { expired?: boolean }): boolean {
  if (run.state !== 'queued') return false;
  const expired = Boolean(options?.expired) || automationDeadlineExceeded(run, nowMs);
  if (!run.stop_requested && !expired) return false;
  const outcome: AutomationTerminalOutcome = run.stop_requested
    ? { state: 'cancelled', reason: 'stopped' }
    : { state: 'failed', reason: 'timeout' };
  tx.update({ ...run, state: outcome.state, reason: outcome.reason, ended_at: run.ended_at ?? nowIso });
  return true;
}

/**
 * Terminates a launched automation Run whose manager or journal cannot settle normally, releasing its reserved inputs
 * and clearing any blocking diagnostic so the automation concurrency slot is guaranteed free.
 */
export function finishUnrecoverableAutomationRun(store: RunStore, tx: RunTransaction, run: AutomationRunRecord,
  attemptId: string | null, nowIso: string, nowMs: number, fallback: 'exit' | 'launch' | 'output', evidence: string): void {
  const outcome = automationTerminalFailure(run, nowMs, fallback);
  const finished: AutomationRunRecord = {
    ...run,
    state: outcome.state,
    reason: outcome.reason,
    ended_at: run.ended_at ?? nowIso,
  };
  tx.finish(finished, { state: 'missing', text: null });
  if (attemptId !== null) {
    const db = store.connection;
    const digest = digestBytes(JSON.stringify({ attemptId, evidence, state: outcome.state, reason: outcome.reason }));
    releaseReserved(db, attemptId, { evidence, completedDigest: digest });
    db.prepare('UPDATE run_attempts SET completed_digest = coalesce(completed_digest, ?), diagnostic = NULL WHERE attempt_id = ?')
      .run(digest, attemptId);
    touch(db, { kind: 'attempt', id: attemptId });
  }
}

/**
 * Re-reads an automation Run inside a write transaction and terminates it if still `needs_review`, returning true once
 * it is no longer in `needs_review`. Single entry used by recovery when an automation Run cannot settle normally.
 */
export function closeUnrecoverableAutomationRun(store: RunStore, runId: RunId, attemptId: string | null,
  fallback: 'exit' | 'launch' | 'output', evidence: string): boolean {
  const nowMs = Date.now(), nowIso = new Date(nowMs).toISOString();
  store.write(tx => {
    const current = tx.runtimeGet(runId);
    if (current && isAutomationRun(current) && current.state === 'needs_review')
      finishUnrecoverableAutomationRun(store, tx, current, attemptId, nowIso, nowMs, fallback, evidence);
  });
  return store.runtimeGet(runId)?.state !== 'needs_review';
}

/**
 * Startup recovery rule: an automation Run's caller lives inside the server process, so any automation Run left
 * unfinished when the server restarts has no caller left. Queued ones cancel immediately; launched ones get a
 * persisted stop reservation so `stopDelivery.gate()` and `recoverExecution()` terminate them and free their slots.
 */
export function abortOrphanedAutomationRuns(store: RunStore): RunId[] {
  if (!store.readUnfinished().some(run => isAutomationRun(run) && isUnfinished(run))) return [];
  return store.write(tx => {
    const orphaned = tx.forSettle().filter(run => isAutomationRun(run) && isUnfinished(run)).map(run => run.id);
    if (!orphaned.length) return [];
    stopRunsIn(store, tx, orphaned);
    return orphaned;
  });
}

/** True when any unfinished automation Run needs prompt settling (expired while queued or awaiting recovery). */
export function hasDueAutomationRun(store: RunStore, nowMs = Date.now()): boolean {
  // Fast SQL check avoids parsing unfinished Task/Coordinator rows on every periodic server tick when no automation Run is open.
  // Check `$.role = 'automation'` so saved runs, unsaved previews, and pre-enable review Runs are all covered.
  const hasAny = store.connection.prepare(
    `SELECT 1 FROM runs WHERE state IN (${UNFINISHED_SQL}) AND json_extract(record,'$.role') = 'automation' LIMIT 1`,
  ).get();
  if (!hasAny) return false;
  return store.readUnfinished().some(run => isAutomationRun(run) &&
    (run.state === 'needs_review' || (run.state === 'queued' && (run.stop_requested || automationDeadlineExceeded(run, nowMs)))));
}
