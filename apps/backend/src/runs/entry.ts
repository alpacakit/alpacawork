/** CLI and HTTP stop boundary. Run changes commit in one write. */
import { isSandboxed, Problem, type ProblemReason } from '@alpacawork/core';
import { isAutomationRun, isCoordinatorRun, runNumber, type RuntimeRunRecord } from '@alpacawork/contract/run';
import type { RunId } from '@alpacawork/contract/fields';
import type { z } from 'zod';
import { runStopInput } from '@alpacawork/contract/inputs';
import { RunStore, UNSETTLED_INPUTS_SQL, stopEffectForRun, type RunTransaction } from '@alpacawork/runs';
import { settle } from './scheduler.js';
import { StopDeliveryOwner, attemptOf } from './execution-control.js';

const options = { busyTimeoutMs: 10_000 };
function refuse(code: 'invalid_input' | 'not_found' | 'sandboxed_caller', message: string, reason: ProblemReason): never {
  throw new Problem(code, message, undefined, { reason });
}
export function refuseSandboxedCaller(): void {
  if (isSandboxed()) refuse('sandboxed_caller', 'Cannot manage runs from inside a sandbox', { kind: 'cannot_manage_runs_from_inside_sandbox' });
}

/** What a stop did: the Runs it cancelled and those it asked to stop, and the Runs whose manager was lost. */
type StopResult = { result: { cancelled: string[]; stop_requested: string[] }; lost: { id: string; pid: number }[] };

/**
 * `roots` and the Runs below them down the caller chain, oldest first: what a stop reads, never the workspace's other
 * Runs. A coordinator's Run is never stopped through here and calls none; Task and automation Runs both share one stop
 * path. A Run of a borrowed Request whose loan ended is its lender's (loan_handbacks), so a stop of the borrower no
 * longer reaches it.
 */
function calledFrom(store: RunStore, tx: RunTransaction, roots: readonly RunId[]): RuntimeRunRecord[] {
  return store.connection.prepare(`WITH RECURSIVE below(id) AS (SELECT value FROM json_each(?)
    UNION SELECT r.id FROM runs r JOIN below b ON r.caller_run = 'R' || b.id
      WHERE NOT EXISTS (SELECT 1 FROM loan_handbacks h WHERE h.request_id=r.request_id)
    UNION SELECT next.id FROM runs current JOIN below b ON current.id=b.id
      JOIN runs next ON 'R'||next.id=json_extract(current.record,'$.supersededBy')) SELECT id FROM below ORDER BY id`)
    .all(JSON.stringify(roots.map(runNumber))).flatMap(row => {
      const run = tx.runtimeGet(`R${Number(row.id)}`);
      return run && !isCoordinatorRun(run) ? [run] : [];
    });
}

/**
 * Stops `roots` and every Run below them in `tx`: each Run's stop effect, with its stop and cancel-input deliveries
 * reserved under `operationId`. requestStop (run stop), stopAutomationRun, and a stopped state report (task-reports) call it.
 */
export function stopRunsIn(store: RunStore, tx: RunTransaction, roots: readonly RunId[], operationId?: string): StopResult {
  const runs = calledFrom(store, tx, roots);
  const result = { cancelled: [] as string[], stop_requested: [] as string[] };
  const lost: { id: string; pid: number }[] = [], stops = new StopDeliveryOwner(store);
  for (const run of runs) {
    const effect = stopEffectForRun(run);
    if (effect) {
      stops.reserve(run.id, operationId);
      const inputs = store.connection.prepare(`SELECT * FROM run_inputs WHERE instruction_run_no=? AND state IN (${UNSETTLED_INPUTS_SQL})`).all(runNumber(run.id));
      for (const reserved of inputs) {
        const target = store.connection.prepare('SELECT run_no FROM run_attempts WHERE attempt_id=?').get(String(reserved.attempt_id))!;
        stops.cancelInput(attemptOf(store, 'R' + target.run_no)!, String(reserved.input_id), run.id, operationId);
      }
    }
    if (effect === 'cancel') {
      tx.update({ ...run, state: 'cancelled', reason: 'stopped', ended_at: run.ended_at ?? new Date().toISOString() });
      result.cancelled.push(run.id);
    } else if (effect === 'request') {
      if (run.state === 'needs_review') lost.push({ id: run.id, pid: run.pids.agent! });
      if (!run.stop_requested) {
        tx.update({ ...run, stop_requested: true }); result.stop_requested.push(run.id);
      }
    } else if (effect === 'hold' && !run.stop_requested) {
      tx.update({ ...run, stop_requested: true }); result.stop_requested.push(run.id);
    }
  }
  return { result, lost };
}

/** Stops one automation Run through the same stop path as Task Runs (cancels if queued, reserves stop if running). */
export function stopAutomationRun(store: RunStore, runId: RunId, operationId?: string): StopResult {
  return store.write(tx => {
    const run = tx.runtimeGet(runId);
    if (!run || !isAutomationRun(run)) refuse('not_found', 'Run does not exist', { kind: 'run_does_not_exist' });
    return stopRunsIn(store, tx, [runId], operationId);
  });
}

/** run stop: the Run and every Run below it. Accepts Task Runs and automation Runs; coordinator Runs are excluded. */
export function requestStop(root: string, input: z.infer<typeof runStopInput>, operationId?: string): StopResult {
  refuseSandboxedCaller();
  const store = new RunStore(root, options);
  try {
    return store.write(tx => {
      const run = tx.runtimeGet(input.run);
      if (!run || isCoordinatorRun(run)) refuse('not_found', 'Run does not exist', { kind: 'run_does_not_exist' });
      const stopped = stopRunsIn(store, tx, [input.run], operationId);
      if (!Object.values(stopped.result).some(ids => ids.length) && !stopped.lost.length) refuse('not_found', 'No runs to stop', { kind: 'no_runs_stop' });
      return stopped;
    });
  } finally { store.close(); }
}
