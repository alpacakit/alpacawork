import { setTimeout as sleep } from 'node:timers/promises';
import { isAutomationRun, isRunEnded, type AutomationRunMeta, type RunRecord, type RuntimeRunRecord } from '@alpacawork/contract/run';
import { RunStore, automationDeadlineExceeded } from '@alpacawork/runs';
import { assignedSession } from '../agents-settings.js';
import { settleStoppedOrExpiredQueuedAutomation } from '../runs/automation-lifetime.js';
import { stopAutomationRun } from '../runs/entry.js';
import { publishCommands } from '../runs/execution-control.js';

const DEFAULT_POLL_INTERVAL_MS = 30;
const STOP_SETTLE_WAIT_MS = 3_000;

export type AutomationAiRunRequest = {
  agent: string;
  launch: RunRecord['launch'];
  automation: AutomationRunMeta;
  prompt: string;
  signal: AbortSignal;
  /** Optional remaining call budget in ms (e.g. `operationRemainingMs`), evaluated once the Run leaves `queued`. */
  remainingMs?: () => number | null;
  /** Optional remaining queue-wait budget in ms for this attempt (caps Stage A queue waiting across fallback retries). */
  maxQueueWaitMs?: number;
  /**
   * Called once when the Run leaves `queued` (or ends before starting) with the Run ID and whether execution actually
   * began, so callers can resume clocks and retain `runId` even if Stage B throws unexpectedly.
   */
  onStarted?: (runId: RunRecord['id'], startedRunning: boolean) => void;
  pollIntervalMs?: number;
};

export type AutomationAiRunStatus = 'succeeded' | 'timeout' | 'aborted' | 'failed';

export type AutomationAiRunOutcome = {
  runId: RunRecord['id'];
  /**
   * Normalized outcome owned in one place: translates a clock-stopped Run (`cancelled/stopped` when
   * `remainingMs` expired) and Run-layer `failed/timeout` uniformly into `'timeout'`.
   */
  status: AutomationAiRunStatus;
  startedRunning: boolean;
  /** Elapsed milliseconds spent waiting in Stage A (`queued`) before leaving the queue. */
  queueWaitMs: number;
  ended: RuntimeRunRecord | null;
  text: ReturnType<RunStore['getText']>;
};

async function waitWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  try { await sleep(ms, undefined, { signal }); }
  catch { /* Aborted wait returns immediately so the caller checks stop/timeout state. */ }
}

async function stopAndSettleRun(
  store: RunStore,
  runId: RunRecord['id'],
  operationId: string | null,
  pollIntervalMs: number,
): Promise<void> {
  try { stopAutomationRun(store, runId, operationId ?? undefined); } catch { /* Already ended. */ }
  try { publishCommands(store); } catch { /* Best-effort immediate spool delivery. */ }
  const settleUntil = Date.now() + STOP_SETTLE_WAIT_MS;
  while (Date.now() < settleUntil) {
    const latest = store.runtimeGet(runId);
    if (!latest || isRunEnded(latest.state)) break;
    await sleep(pollIntervalMs);
  }
}

/**
 * Single lifecycle owner for automation-initiated AI Runs (`agent.run`, pre-enable review, and `coordinator.run`):
 * creates the Run, waits through workspace slot queuing and execution, stops and settles it on abort, timeout, or any
 * post-creation exception, and returns its final Run record and captured text.
 */
export async function executeAutomationAiRun(
  root: string,
  request: AutomationAiRunRequest,
): Promise<AutomationAiRunOutcome> {
  const pollMs = request.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const store = new RunStore(root, { busyTimeoutMs: 10_000 });
  let createdId: RunRecord['id'] | null = null;
  let startedRunning = false;
  let timedOut = false;
  let aborted = false;
  let queueWaitMs = 0;

  try {
    const created = store.write(tx => tx.createAutomationRun({
      agent: request.agent,
      session: assignedSession(request.launch, request.agent),
      launch: request.launch,
      automation: request.automation,
    }, request.prompt));
    createdId = created.id;
    store.prepareFolder(created.id);

    const queueStartedAt = Date.now();
    const queueDeadlineAt = request.maxQueueWaitMs !== undefined
      ? queueStartedAt + Math.max(0, request.maxQueueWaitMs)
      : null;

    let endedBeforeRunStage = false;
    // Stage A: wait for a workspace automation AI slot while queued.
    // The Run layer owns both the 60 s queue-wait ceiling and explicit `timeoutMs` (`automationRunDeadline`), while
    // `maxQueueWaitMs` caps cumulative queue wait across fallback attempts of a single call.
    // This loop observes Run termination, start, caller abort, or queue-wait exhaustion, and settles an expired
    // queued Run via `settleStoppedOrExpiredQueuedAutomation` or `stopAndSettleRun`.
    for (;;) {
      const current = store.runtimeGet(created.id);
      if (!current || isRunEnded(current.state)) {
        startedRunning = Boolean(current?.started_at);
        queueWaitMs = Math.max(0, Date.now() - queueStartedAt);
        request.onStarted?.(created.id, startedRunning);
        endedBeforeRunStage = true;
        break;
      }
      if (current.state !== 'queued') {
        startedRunning = true;
        queueWaitMs = Math.max(0, Date.now() - queueStartedAt);
        request.onStarted?.(created.id, true);
        break;
      }
      if (request.signal.aborted) {
        aborted = true;
        await stopAndSettleRun(store, created.id, request.automation.operationId, pollMs);
        const afterStop = store.runtimeGet(created.id);
        startedRunning = Boolean(afterStop?.started_at);
        queueWaitMs = Math.max(0, Date.now() - queueStartedAt);
        request.onStarted?.(created.id, startedRunning);
        endedBeforeRunStage = true;
        break;
      }
      if (isAutomationRun(current) && automationDeadlineExceeded(current)) {
        const nowMs = Date.now(), nowIso = new Date(nowMs).toISOString();
        const expired = store.write(tx => {
          const latest = tx.runtimeGet(created.id);
          return latest && isAutomationRun(latest)
            ? settleStoppedOrExpiredQueuedAutomation(tx, latest, nowIso, nowMs)
            : false;
        });
        if (expired) {
          timedOut = true;
          queueWaitMs = Math.max(0, nowMs - queueStartedAt);
          request.onStarted?.(created.id, false);
          endedBeforeRunStage = true;
          break;
        }
      }
      if (queueDeadlineAt !== null && Date.now() >= queueDeadlineAt) {
        timedOut = true;
        await stopAndSettleRun(store, created.id, request.automation.operationId, pollMs);
        const afterStop = store.runtimeGet(created.id);
        startedRunning = Boolean(afterStop?.started_at);
        queueWaitMs = Math.max(0, Date.now() - queueStartedAt);
        request.onStarted?.(created.id, startedRunning);
        endedBeforeRunStage = true;
        break;
      }
      const waitMs = queueDeadlineAt === null ? pollMs : Math.min(pollMs, Math.max(1, queueDeadlineAt - Date.now()));
      await waitWithSignal(waitMs, request.signal);
    }

    // Stage B: AI is executing; the Run layer enforces `deadlineAt`, while `remainingMs` enforces
    // the caller's remaining call budget (`min(explicit timeoutMs, phase remaining - 5 s)`).
    if (!endedBeforeRunStage) {
      for (;;) {
        const current = store.runtimeGet(created.id);
        if (!current || isRunEnded(current.state)) break;
        if (request.signal.aborted) {
          aborted = true;
          await stopAndSettleRun(store, created.id, request.automation.operationId, pollMs);
          break;
        }
        if (isAutomationRun(current) && automationDeadlineExceeded(current)) {
          timedOut = true;
          await stopAndSettleRun(store, created.id, request.automation.operationId, pollMs);
          break;
        }
        const remaining = request.remainingMs ? request.remainingMs() : null;
        if (remaining !== null && remaining <= 0) {
          timedOut = true;
          await stopAndSettleRun(store, created.id, request.automation.operationId, pollMs);
          break;
        }
        const waitMs = remaining === null ? pollMs : Math.min(pollMs, Math.max(1, remaining));
        await waitWithSignal(waitMs, request.signal);
      }
    }

    const ended = store.runtimeGet(created.id);
    const text = store.getText(created.id);
    if (ended && isAutomationRun(ended) && ended.started_at !== null) startedRunning = true;
    const status: AutomationAiRunStatus = timedOut || (ended?.state === 'failed' && ended.reason === 'timeout')
      ? 'timeout'
      : aborted || request.signal.aborted || ended?.state === 'cancelled'
        ? 'aborted'
        : ended?.state === 'succeeded' && text?.resultState === 'present' && text.result !== null
          ? 'succeeded'
          : 'failed';
    return { runId: created.id, status, startedRunning, queueWaitMs, ended, text };
  } catch (error) {
    if (createdId !== null) {
      try { await stopAndSettleRun(store, createdId, request.automation.operationId, pollMs); }
      catch { /* Best-effort cleanup so an unexpected failure never leaves an orphan Run. */ }
    }
    throw error;
  } finally {
    store.close();
  }
}
