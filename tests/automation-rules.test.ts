/**
 * Fast, pure unit tests for automation timing, concurrency gates, deadlines,
 * record schemas, conflict tables, and input note parsing (no DB or server).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { automationInputNote, splitAutomationInputNote } from '@alpacawork/contract/automation';
import {
  automationRunCwd,
  automationRunRecordSchema,
  automationRunTitle,
  formatAutomationRunTitle,
  type RuntimeRunRecord,
} from '@alpacawork/contract/run';
import {
  AUTOMATION_MAX_PHASE_MS,
  AUTOMATION_QUEUE_WAIT_MAX_MS,
  automationDeadlineExceeded,
  automationRunDeadline,
  automationRunMinutes,
  computeAutomationDeadline,
} from '@alpacawork/runs';
import { automationTaskWriteConflict } from '@alpacawork/backend/test-dist/automations/automation-task.js';
import {
  AiWaitTracker,
  executeAutomationAiCandidates,
  RunSlotGate,
} from '@alpacawork/backend/test-dist/automations/bundle-ai-operations.js';
import {
  BUNDLE_PHASE_MARGIN_MS,
  PhaseClock,
  type PhaseClockHandle,
} from '@alpacawork/backend/test-dist/automations/bundle-ipc.js';
import { operationRemainingMs } from '@alpacawork/backend/test-dist/automations/bundle-operation-ledger.js';

const fixedClock = (remainingMs: number): PhaseClockHandle => ({
  hold: () => () => {},
  remainingMs: () => remainingMs,
});

test('PhaseClock preserves paused state across reset and AiWaitTracker pauses only when waiting with zero running', () => {
  const clock = new PhaseClock();
  try {
    clock.attach({ onExpire: () => {} });
    clock.reset(5_000);

    const release = clock.handle().hold();
    const afterReset = clock.reset(60_000);
    assert.equal(afterReset.state, 'paused');
    assert.equal(afterReset.remainingMs, 60_000);
    assert.equal(clock.snapshot().state, 'paused');
    assert.equal(clock.snapshot().remainingMs, 60_000);
    release();
    assert.equal(clock.snapshot().state, 'running');

    // AiWaitTracker pauses only while waiting > 0 && running === 0, so parallel running calls never freeze time.
    let holds = 0;
    let releases = 0;
    const spyClock: PhaseClockHandle = {
      hold: () => {
        holds += 1;
        return () => { releases += 1; };
      },
      remainingMs: () => 10_000,
    };
    const tracker = new AiWaitTracker();
    const waitA = tracker.enterWait(spyClock);
    const waitB = tracker.enterWait(spyClock);
    assert.equal(holds, 1);
    assert.equal(releases, 0);

    // Once call A starts running, the clock resumes even though call B is still waiting.
    waitA.markRunning();
    assert.equal(releases, 1);

    // When call A exits while call B is still waiting, the clock pauses again.
    waitA.exit();
    waitA.exit(); // idempotent
    assert.equal(holds, 2);
    assert.equal(releases, 1);

    // When call B exits, the pause is released.
    waitB.exit();
    assert.equal(releases, 2);
  } finally {
    clock.stop();
  }
});

test('operationRemainingMs enforces the 5s phase margin for waiting/AI operations and preserves normal ops', () => {
  assert.equal(BUNDLE_PHASE_MARGIN_MS, 5_000);
  assert.equal(operationRemainingMs('tasks.wait', 1_000, { timeoutMs: 30_000 }, fixedClock(12_000), 1_000), 7_000);
  assert.equal(operationRemainingMs('tasks.wait', 1_000, { timeoutMs: 3_000 }, fixedClock(12_000), 1_000), 3_000);
  assert.equal(operationRemainingMs('tasks.wait', 1_000, { timeoutMs: 30_000 }, fixedClock(3_000), 1_000), 0);
  assert.equal(operationRemainingMs('agent.run', 1_000, undefined, fixedClock(20_000), 1_000), 15_000);
  assert.equal(operationRemainingMs('agent.run', 1_000, { timeoutMs: 30_000 }, fixedClock(12_000), 1_000), 7_000);
  assert.equal(operationRemainingMs('coordinator.run', 1_000, undefined, fixedClock(20_000), 1_000), 15_000);
  assert.equal(operationRemainingMs('tasks.get', 1_000, undefined, fixedClock(20_000), 1_000), 20_000);
  assert.equal(operationRemainingMs('tasks.get', 1_000, { timeoutMs: 4_000 }, fixedClock(20_000), 1_000), 4_000);
});

test('RunSlotGate enforces slot limit in FIFO order and handles abort/timeout cleanly', async () => {
  const gate = new RunSlotGate(2);
  const ac = new AbortController();
  const order: string[] = [];

  assert.equal(await gate.acquire(() => null, ac.signal), 'acquired');
  assert.equal(await gate.acquire(() => null, ac.signal), 'acquired');

  // 3rd and 4th queue in FIFO order; aborted waiter is skipped without leaking a slot.
  const abortMe = new AbortController();
  const third = gate.acquire(() => null, ac.signal).then(outcome => { order.push('3'); return outcome; });
  const aborted = gate.acquire(() => null, abortMe.signal);
  const fourth = gate.acquire(() => null, ac.signal).then(outcome => { order.push('4'); return outcome; });

  abortMe.abort();
  assert.equal(await aborted, 'aborted');

  // Immediate timeout (remainingMs <= 0) fails with 'timeout' without blocking.
  assert.equal(await gate.acquire(() => 0, ac.signal), 'timeout');

  gate.release();
  assert.equal(await third, 'acquired');
  assert.deepEqual(order, ['3']);
  gate.release();
  assert.equal(await fourth, 'acquired');
  assert.deepEqual(order, ['3', '4']);

  gate.release();
  gate.release();
  gate.release(); // extra release is a safe no-op
});

test('executeAutomationAiCandidates caps cumulative queue wait across fallback candidates at 60 s without sleeping', async () => {
  const seenMaxQueueWaitMs: Array<number | undefined> = [];
  const fakeLaunch = { kind: 'agent' as const, command: 'claude', args: [], values: { model: 'haiku', effort: 'low' } };
  const candidates = [
    { agent: 'claude', model: 'haiku', launch: fakeLaunch },
    { agent: 'codex', model: 'gpt-6.1', launch: fakeLaunch },
    { agent: 'claude', model: 'sonnet', launch: fakeLaunch },
  ];
  const waits = [35_000, AUTOMATION_QUEUE_WAIT_MAX_MS - 35_000, 1_000];
  let attempt = 0;

  const { resolved, refusal } = await executeAutomationAiCandidates<string>({
    root: '/unused-for-unit-test',
    operation: 'coordinator.run',
    label: 'coordinator AI run',
    candidates,
    promptText: 'Plan work',
    buildMeta: deadlineAt => ({
      automationId: 'A1',
      runNumber: 1,
      previewId: null,
      operationId: 'op-queue-cap',
      kind: 'coordinator',
      projectId: 'P1',
      deadlineAt,
      awaitReview: false,
      triggerTaskId: null,
    }),
    gate: new RunSlotGate(1),
    waitTracker: new AiWaitTracker(),
    clock: undefined,
    signal: new AbortController().signal,
    startedAt: Date.now(),
    phaseMarginMs: 5_000,
    detailFor: (runId, attemptedRunIds) => ({ runId, attempted: [...attemptedRunIds] }),
    onSucceeded: () => ({ resolved: 'unexpected' }),
    onCandidateFailed: (_outcome, hasNext) => (hasNext ? 'fallback' : null),
    runAttempt: async (_root, req) => {
      const idx = attempt++;
      seenMaxQueueWaitMs.push(req.maxQueueWaitMs);
      const runId = `R${idx + 1}`;
      req.onStarted?.(runId, true);
      const ended = {
        id: runId,
        role: 'automation',
        agent: req.agent,
        launch: req.launch,
        state: 'failed',
        reason: 'limit',
        availability: { kind: 'limit', until: new Date(Date.now() + 60_000).toISOString() },
      } as unknown as RuntimeRunRecord;
      return {
        runId,
        status: 'failed',
        startedRunning: true,
        queueWaitMs: waits[idx]!,
        ended,
        text: null,
      };
    },
  });

  assert.equal(resolved, null);
  assert.deepEqual(seenMaxQueueWaitMs, [AUTOMATION_QUEUE_WAIT_MAX_MS, AUTOMATION_QUEUE_WAIT_MAX_MS - 35_000]);
  assert.ok(refusal, 'Expected timeout refusal once cumulative queue wait hits 60 s');
  assert.equal(refusal.code, 'timeout');
  assert.equal(refusal.message, 'Timed out waiting for an automation AI slot');
  assert.deepEqual(refusal.detail, { runId: 'R2', attempted: ['R1', 'R2'] });
});

test('automation Run schema, titles, and deadline calculations enforce queued wait vs running ceilings', () => {
  const now = '2026-12-15T00:01:00.000Z';
  const deadlineAt = '2026-12-15T00:06:00.000Z';
  const launch = { adapter: 'codex', argv: ['codex'], env: [], path: '/bin', values: {} };
  const validAutomation = {
    id: 'R3', task: null, placementId: null, requestId: null, agent: 'codex', role: 'automation' as const,
    resumes: null, continues: false, session: null, caller: null, cwd: automationRunCwd('/tmp/root', 'R3'), launch,
    state: 'queued' as const, reason: null, into: null, stop_requested: false, exit: null, usage: null,
    created_at: now, started_at: null, ended_at: null, pids: { manager: null, agent: null },
    automation: { automationId: 'A1', runNumber: 1, previewId: null, operationId: 'op-1', kind: 'agent' as const, projectId: 'P2', deadlineAt },
  };
  const validSavedPreview = {
    ...validAutomation,
    id: 'R30',
    cwd: automationRunCwd('/tmp/root', 'R30'),
    automation: { automationId: 'A1', runNumber: null, previewId: 'prev-saved', operationId: 'op-prev-saved', kind: 'agent' as const, projectId: 'P2', deadlineAt },
  };
  const validUnsavedPreview = {
    ...validAutomation,
    id: 'R31',
    cwd: automationRunCwd('/tmp/root', 'R31'),
    automation: { automationId: null, runNumber: null, previewId: 'prev-unsaved', operationId: 'op-prev-unsaved', kind: 'agent' as const, projectId: null, deadlineAt },
  };
  const validReview = {
    ...validAutomation,
    id: 'R32',
    cwd: automationRunCwd('/tmp/root', 'R32'),
    automation: { automationId: 'A1', runNumber: null, previewId: null, operationId: null, kind: 'review' as const, projectId: null, deadlineAt },
  };

  assert.equal(automationRunTitle(validAutomation.automation), 'A1 #1');
  assert.equal(automationRunTitle(validSavedPreview.automation), 'A1');
  assert.equal(automationRunTitle(validUnsavedPreview.automation), '');
  assert.equal(automationRunTitle(validReview.automation), 'A1 review');
  const previewLabels = {
    preview: 'Automation preview',
    previewFor: (id: string) => `${id} (preview)`,
    reviewFor: (id: string) => `${id} (review)`,
  };
  assert.equal(formatAutomationRunTitle(automationRunTitle(validAutomation.automation), previewLabels), 'A1 #1');
  assert.equal(formatAutomationRunTitle(automationRunTitle(validSavedPreview.automation), previewLabels), 'A1 (preview)');
  assert.equal(formatAutomationRunTitle(automationRunTitle(validUnsavedPreview.automation), previewLabels), 'Automation preview');
  assert.equal(formatAutomationRunTitle(automationRunTitle(validReview.automation), previewLabels), 'A1 (review)');

  assert.equal(automationRunRecordSchema.safeParse(validAutomation).success, true);
  assert.equal(automationRunRecordSchema.safeParse(validSavedPreview).success, true);
  assert.equal(automationRunRecordSchema.safeParse(validUnsavedPreview).success, true);
  assert.equal(automationRunRecordSchema.safeParse(validReview).success, true);
  for (const forbidden of [
    { ...validAutomation, attempt: 1 },
    { ...validAutomation, firstRunId: 'R1' },
    { ...validAutomation, supersededBy: 'R4' },
    { ...validAutomation, context: { tokens: 1 } },
    { ...validAutomation, newConversation: { because: 'asked' } },
    { ...validAutomation, compactions: [] },
    { ...validAutomation, into: 'R1' },
    { ...validAutomation, automation: { ...validAutomation.automation, automationId: 'not-an-id' } },
    { ...validAutomation, automation: { ...validAutomation.automation, automationId: null, runNumber: null, previewId: null } },
    { ...validAutomation, automation: { ...validAutomation.automation, automationId: 'A1', runNumber: null, previewId: null } },
    { ...validAutomation, automation: { ...validAutomation.automation, automationId: 'A1', runNumber: 1, previewId: 'prev-both' } },
    { ...validAutomation, automation: { ...validAutomation.automation, automationId: null, runNumber: 1, previewId: null } },
    { ...validAutomation, automation: { ...validAutomation.automation, automationId: null, runNumber: null, previewId: '' } },
  ]) {
    assert.equal(automationRunRecordSchema.safeParse(forbidden).success, false);
  }

  const t0 = Date.parse('2026-12-15T00:00:00.000Z');
  const createdAt = new Date(t0).toISOString();
  const omittedDeadline = computeAutomationDeadline(t0);
  assert.equal(omittedDeadline, new Date(t0 + AUTOMATION_QUEUE_WAIT_MAX_MS + AUTOMATION_MAX_PHASE_MS).toISOString());
  const queuedOmitted = { state: 'queued' as const, created_at: createdAt, automation: { ...validAutomation.automation, deadlineAt: omittedDeadline } };
  assert.equal(automationRunDeadline(queuedOmitted), t0 + AUTOMATION_QUEUE_WAIT_MAX_MS);
  assert.equal(automationDeadlineExceeded(queuedOmitted, t0 + 59_999), false);
  assert.equal(automationDeadlineExceeded(queuedOmitted, t0 + 60_000), true);
  assert.equal(automationRunMinutes(queuedOmitted, t0 + 50_000), (AUTOMATION_MAX_PHASE_MS + 10_000) / 60_000);
  const runningOmitted = { ...queuedOmitted, state: 'running' as const };
  assert.equal(automationRunDeadline(runningOmitted), t0 + AUTOMATION_QUEUE_WAIT_MAX_MS + AUTOMATION_MAX_PHASE_MS);
  assert.equal(automationDeadlineExceeded(runningOmitted, t0 + 60_000), false);

  const explicitShort = computeAutomationDeadline(t0, { timeoutMs: 15_000 });
  assert.equal(explicitShort, new Date(t0 + 15_000).toISOString());
  const queuedShort = { state: 'queued' as const, created_at: createdAt, automation: { ...validAutomation.automation, deadlineAt: explicitShort } };
  assert.equal(automationRunDeadline(queuedShort), t0 + 15_000);
  assert.equal(automationDeadlineExceeded(queuedShort, t0 + 15_000), true);
  assert.equal(automationRunMinutes(queuedShort, t0 + 10_000), 5_000 / 60_000);
  assert.equal(automationRunDeadline({ ...queuedShort, state: 'running' as const }), t0 + 15_000);

  const explicitLong = computeAutomationDeadline(t0, { timeoutMs: 120_000 });
  const queuedLong = { state: 'queued' as const, created_at: createdAt, automation: { ...validAutomation.automation, deadlineAt: explicitLong } };
  assert.equal(automationRunDeadline(queuedLong), t0 + AUTOMATION_QUEUE_WAIT_MAX_MS);
  assert.equal(automationRunDeadline({ ...queuedLong, state: 'running' as const }), t0 + 120_000);
  assert.equal(automationRunMinutes(queuedLong, t0 + 30_000), 90_000 / 60_000);
});

test('automationTaskWriteConflict enforces instruction vs stop conflict tables and strict input note parsing', () => {
  const instructionDisallowed: Array<[Parameters<typeof automationTaskWriteConflict>[0], string]> = [
    [{ lifecycle: 'archived', baseState: 'todo', hold: false, userRequested: false, openUserQuestion: false }, 'task_archived'],
    [{ lifecycle: 'deleted', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false }, 'task_archived'],
    [{ lifecycle: 'active', baseState: 'todo', hold: true, userRequested: false, openUserQuestion: false }, 'task_held'],
    [{ lifecycle: 'active', baseState: 'done', hold: true, userRequested: false, openUserQuestion: false }, 'task_held'],
    [{ lifecycle: 'active', baseState: 'stopped', hold: false, userRequested: false, openUserQuestion: false }, 'task_stopped'],
    [{ lifecycle: 'active', baseState: 'waiting', hold: false, userRequested: true, openUserQuestion: false }, 'task_awaiting_review'],
    [{ lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: true }, 'task_open_user_question'],
    [{ lifecycle: 'active', baseState: 'error', hold: false, userRequested: true, openUserQuestion: false }, 'task_user_requested_error'],
    [{ lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false, conversationRequiresReview: true }, 'conversation_requires_review'],
  ];
  for (const [facts, expected] of instructionDisallowed) {
    assert.equal(automationTaskWriteConflict(facts, 'instruction'), expected, JSON.stringify(facts));
  }

  const instructionAllowed: Parameters<typeof automationTaskWriteConflict>[0][] = [
    { lifecycle: 'active', baseState: 'todo', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'todo', hold: false, userRequested: true, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'done', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'done', hold: false, userRequested: true, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'error', hold: false, userRequested: false, openUserQuestion: false },
  ];
  for (const facts of instructionAllowed) {
    assert.equal(automationTaskWriteConflict(facts, 'instruction'), null, JSON.stringify(facts));
  }

  const stopDisallowed: Array<[Parameters<typeof automationTaskWriteConflict>[0], string]> = [
    [{ lifecycle: 'archived', baseState: 'todo', hold: false, userRequested: false, openUserQuestion: false }, 'task_archived'],
    [{ lifecycle: 'deleted', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false }, 'task_archived'],
    [{ lifecycle: 'active', baseState: 'waiting', hold: false, userRequested: true, openUserQuestion: false }, 'task_awaiting_review'],
    [{ lifecycle: 'active', baseState: 'waiting', hold: false, userRequested: false, openUserQuestion: false }, 'task_awaiting_review'],
    [{ lifecycle: 'active', baseState: 'error', hold: false, userRequested: true, openUserQuestion: false }, 'task_user_requested_error'],
  ];
  for (const [facts, expected] of stopDisallowed) {
    assert.equal(automationTaskWriteConflict(facts, 'stop'), expected, JSON.stringify(facts));
  }

  const stopAllowed: Parameters<typeof automationTaskWriteConflict>[0][] = [
    { lifecycle: 'active', baseState: 'todo', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'todo', hold: true, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: true },
    { lifecycle: 'active', baseState: 'done', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'done', hold: false, userRequested: true, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'done', hold: true, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'stopped', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'error', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false, conversationRequiresReview: true },
  ];
  for (const facts of stopAllowed) {
    assert.equal(automationTaskWriteConflict(facts, 'stop'), null, JSON.stringify(facts));
  }

  const requestId = randomUUID();
  const note = automationInputNote('T42', requestId);
  const body = `Investigate failure.${note}`;
  assert.deepEqual(splitAutomationInputNote(body), { words: 'Investigate failure.', task: 'T42', request: requestId });
  const legacyNote = note.replace(/ --request [0-9a-f-]{36}$/, '');
  assert.notEqual(legacyNote, note);
  const legacyBody = `Investigate failure.${legacyNote}`;
  assert.deepEqual(splitAutomationInputNote(legacyBody), { words: legacyBody, task: null, request: null });
});
