/**
 * Single lifetime Owner for automation Runs (`agent.run` and `coordinator.run`).
 * Invariant: every automation Run terminates when its call stops, expires, fails, or loses its server process,
 * releasing its concurrency slot without ever remaining in `needs_review`.
 */
import { digestBytes } from '@alpacawork/core';
import { touch } from '@alpacawork/db';
import { isAutomationRun, type AutomationRunRecord } from '@alpacawork/contract/run';
import type { RunId } from '@alpacawork/contract/fields';
import { automationDeadlineExceeded, isUnfinished, type RunStore, type RunTransaction } from '@alpacawork/runs';
import { releaseReserved } from './event-importer.js';
import { stopRunsIn } from './entry.js';

export type AutomationTerminalOutcome =
  | { state: 'cancelled'; reason: 'stopped' }
  | { state: 'failed'; reason: 'timeout' | 'exit' | 'launch' | 'output' };

/** Authoritative terminal state/reason when an automation Run ends abnormally instead of entering `needs_review`. */
export function automationTerminalFailure(run: Pick<AutomationRunRecord, 'stop_requested' | 'automation'>,
  nowMs: number, fallback: 'exit' | 'launch' | 'output'): AutomationTerminalOutcome {
  if (run.stop_requested) return { state: 'cancelled', reason: 'stopped' };
  if (automationDeadlineExceeded(run, nowMs)) return { state: 'failed', reason: 'timeout' };
  return { state: 'failed', reason: fallback };
}

/** Ends a queued automation Run immediately if it was stopped or its deadline already elapsed. */
export function settleStoppedOrExpiredQueuedAutomation(tx: RunTransaction, run: AutomationRunRecord,
  nowIso: string, nowMs: number): boolean {
  if (run.state !== 'queued') return false;
  if (!run.stop_requested && !automationDeadlineExceeded(run, nowMs)) return false;
  const outcome = automationTerminalFailure(run, nowMs, 'launch');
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
  return store.readUnfinished().some(run => isAutomationRun(run) &&
    (run.state === 'needs_review' || (run.state === 'queued' && (run.stop_requested || automationDeadlineExceeded(run, nowMs)))));
}
