import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { readWaitingForPoint, waitingForFromFacts, waitingForOf, type WaitingForFacts } from '@alpacawork/backend/test-dist/control/waiting-for.js';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { readControl } from '@alpacawork/backend/test-dist/control/task-store.js';
import { taskFlow } from './task-flow.fixture.ts';

const baseFacts: WaitingForFacts = {
  ownerRunning: false,
  held: false,
  ownerQueued: false,
  ball: 'owner',
  hasPendingReturn: false,
  ownerEndPendingError: false,
};

test('waitingForFromFacts implements all 13 rows and top-down priority order', () => {
  // Row 1: owner running wins over hold, review, question, error
  assert.equal(waitingForFromFacts({ ...baseFacts, ownerRunning: true, held: true, ball: 'review' }), 'ai');
  assert.equal(waitingForFromFacts({ ...baseFacts, ownerRunning: true, ball: 'question' }), 'ai');

  // Row 2: held wins over ownerQueued, review, question, child, owner
  assert.equal(waitingForFromFacts({ ...baseFacts, held: true, ownerQueued: true, ball: 'review' }), null);
  assert.equal(waitingForFromFacts({ ...baseFacts, held: true, ball: 'question' }), null);
  assert.equal(waitingForFromFacts({ ...baseFacts, held: true, ball: 'child' }), null);

  // Row 3: owner queued wins over ball codes
  assert.equal(waitingForFromFacts({ ...baseFacts, ownerQueued: true, ball: 'none' }), 'ai');
  assert.equal(waitingForFromFacts({ ...baseFacts, ownerQueued: true, ball: 'review' }), 'ai');

  // Row 4: ball === 'none'
  assert.equal(waitingForFromFacts({ ...baseFacts, ball: 'none' }), null);

  // Row 5: ball === 'review'
  assert.equal(waitingForFromFacts({ ...baseFacts, ball: 'review' }), 'review');

  // Row 6: ball === 'gate'
  assert.equal(waitingForFromFacts({ ...baseFacts, ball: 'gate' }), null);

  // Row 7: ball === 'question'
  assert.equal(waitingForFromFacts({ ...baseFacts, ball: 'question' }), 'answer');

  // Row 8: ball === 'failed_user' or 'failed_parent'
  assert.equal(waitingForFromFacts({ ...baseFacts, ball: 'failed_user' }), null);
  assert.equal(waitingForFromFacts({ ...baseFacts, ball: 'failed_parent' }), null);

  // Row 9: ball === 'parent_question'
  assert.equal(waitingForFromFacts({ ...baseFacts, ball: 'parent_question' }), 'ai');

  // Row 10: ball === 'child'
  assert.equal(waitingForFromFacts({ ...baseFacts, ball: 'child' }), 'ai');

  // Row 11: ball === 'owner' with pending return
  assert.equal(waitingForFromFacts({ ...baseFacts, ball: 'owner', hasPendingReturn: true }), 'ai');

  // Row 12: ball === 'owner' with unsettled failing owner run end
  assert.equal(waitingForFromFacts({ ...baseFacts, ball: 'owner', ownerEndPendingError: true }), 'ai');

  // Row 13: ball === 'owner' with nothing running, queued, pending, or pending error
  assert.equal(waitingForFromFacts({ ...baseFacts, ball: 'owner' }), null);
});

test('readWaitingForPoint computes waitingFor accurately across real task/run states', async t => {
  const flow = await taskFlow(t);
  const readWf = (taskId: string) =>
    readControl(flow.root, db => {
      const point = readWaitingForPoint(flow.root, db, [taskId]);
      return waitingForOf(point.source, taskId);
    });

  // Row 4: todo task -> null
  const todoId = await flow.plan('Todo task', { userRequested: true });
  assert.equal(readWf(todoId), null);

  // Rows 3, 2, 1: queued -> held beats queued -> running beats held
  const holdOwner = await flow.task('Hold priority task', { userRequested: true });
  const holdSeat = await flow.request(holdOwner);
  assert.equal(readWf(holdSeat.id), 'ai', 'Row 3: owner queued');
  await flow.person(holdSeat.id, 'held');
  assert.equal(readWf(holdSeat.id), null, 'Row 2: held beats owner queued');
  flow.store(runs => runs.write(tx => tx.update({
    ...tx.get(holdSeat.runId)!,
    state: 'running',
    started_at: new Date().toISOString(),
    pids: { manager: 1, agent: 2 },
  })));
  assert.equal(readWf(holdSeat.id), 'ai', 'Row 1: owner running beats held');

  // Row 12 (failed): owner run ends failed before reconcile settles base_state -> 'ai'
  const r12FailSeat = await flow.work(await flow.task('Row 12 failed', { userRequested: true }));
  flow.store(runs => runs.write(tx => tx.finish({
    ...tx.get(r12FailSeat.runId)!,
    state: 'failed',
    reason: 'exit',
    ended_at: new Date(Date.now() + 1_000).toISOString(),
  }, { state: 'missing', text: null })));
  assert.equal(readWf(r12FailSeat.id), 'ai', 'Row 12: unsettled failed owner run keeps waitingFor === "ai"');
  // After reconcile settles into error -> Row 8 ('failed_user') -> null
  flow.reconcile();
  assert.equal(await flow.state(r12FailSeat.id), 'error');
  assert.equal(readWf(r12FailSeat.id), null, 'Row 8: settled error task returns null');

  // Row 12 (succeeded without reporting): owner run ends succeeded without report before reconcile -> 'ai'
  const r12SilentSeat = await flow.work(await flow.task('Row 12 silent', { userRequested: true }));
  flow.store(runs => runs.write(tx => tx.finish({
    ...tx.get(r12SilentSeat.runId)!,
    state: 'succeeded',
    reason: null,
    ended_at: new Date(Date.now() + 1_000).toISOString(),
  }, { state: 'present', text: 'ended without reporting' })));
  assert.equal(readWf(r12SilentSeat.id), 'ai', 'Row 12: succeeded without reporting keeps waitingFor === "ai"');

  // Row 12 (cancelled after start): owner run stopped after starting before reconcile -> 'ai'
  const r12StopSeat = await flow.work(await flow.task('Row 12 stopped', { userRequested: true }));
  flow.store(runs => runs.write(tx => tx.finish({
    ...tx.get(r12StopSeat.runId)!,
    state: 'cancelled',
    reason: 'stopped',
    ended_at: new Date(Date.now() + 1_000).toISOString(),
  }, { state: 'missing', text: null })));
  assert.equal(readWf(r12StopSeat.id), 'ai', 'Row 12: cancelled after start keeps waitingFor === "ai"');

  // Row 13 (cancelled before start): owner run cancelled while still queued (started_at === null) -> null
  const r13PreStartSeat = await flow.request(await flow.task('Row 13 pre-start cancel', { userRequested: true }));
  flow.store(runs => runs.write(tx => tx.finish({
    ...tx.get(r13PreStartSeat.runId)!,
    state: 'cancelled',
    reason: 'stopped',
    started_at: null,
    ended_at: new Date(Date.now() + 1_000).toISOString(),
  }, { state: 'missing', text: null })));
  assert.equal(readWf(r13PreStartSeat.id), null, 'Row 13: cancelled before start returns null');

  // Row 4 (stopped task): base_state === 'stopped' -> null
  const r4StoppedSeat = await flow.work(await flow.task('Row 4 stopped', { userRequested: true }));
  await flow.report(r4StoppedSeat, 'stopped');
  flow.end(r4StoppedSeat, 'succeeded');
  assert.equal(await flow.state(r4StoppedSeat.id), 'stopped');
  assert.equal(readWf(r4StoppedSeat.id), null, 'Row 4: stopped task returns null');

  // Row 13 (needs_review): ambiguous end -> null
  const r13NeedsReviewSeat = await flow.work(await flow.task('Row 13 needs_review', { userRequested: true }));
  flow.store(runs => runs.write(tx => tx.update({
    ...tx.get(r13NeedsReviewSeat.runId)!,
    state: 'needs_review',
    reason: 'manager_lost',
    ended_at: new Date(Date.now() + 1_000).toISOString(),
  })));
  assert.equal(readWf(r13NeedsReviewSeat.id), null, 'Row 13: needs_review returns null');

  // Rows 10 & 11: member (worker) running -> 'ai'; member finished with pending return -> 'ai'
  const workerTaskOwner = await flow.task('Worker task', { userRequested: true });
  const workerOwnerSeat = await flow.work(workerTaskOwner);
  const ownerRevision = flow.store(runs => runs.getPlacement(workerOwnerSeat.placementId)!.revision);
  const ownerActor = { kind: 'placement', placementId: workerOwnerSeat.placementId } as const;
  const ownerCaller = {
    kind: 'run',
    runId: workerOwnerSeat.runId,
    placementId: workerOwnerSeat.placementId,
    taskId: workerOwnerSeat.id,
    role: 'owner',
    responsible: true,
  } as const;
  const memberReceipt = await new PlacementCommands(flow.root).placeMember({
    taskId: workerOwnerSeat.id,
    profileKey: 'fake',
    placedAs: 'default',
    expectedTaskHash: (await flow.get(workerOwnerSeat.id)).hash,
    expectedResponsibleRevision: ownerRevision,
  }, ownerActor);
  const workerReq = await new TaskRequestService(flow.root).request({
    task: workerOwnerSeat.id,
    agent: memberReceipt.placement.id,
    body: 'Do member work',
    opId: randomUUID(),
    expectedTaskHash: (await flow.get(workerOwnerSeat.id)).hash,
    expectedPlacementRevision: memberReceipt.placement.revision,
  }, ownerActor, ownerCaller);
  assert.equal(workerReq.outcome.kind, 'request_accepted');
  const workerRunId = workerReq.outcome.request.runId!;
  assert.equal(flow.store(s => s.get(workerRunId)!.role), 'worker', 'Worker request must create a worker run');

  const nowIso = new Date().toISOString();
  flow.store(runs => runs.write(tx => {
    tx.update({ ...tx.get(workerRunId)!, state: 'running', started_at: nowIso, pids: { manager: 3, agent: 4 } });
    tx.finish({
      ...tx.get(workerOwnerSeat.runId)!,
      state: 'succeeded',
      reason: null,
      ended_at: new Date(Date.now() + 1_000).toISOString(),
    }, { state: 'present', text: 'waiting on member' });
  }));
  flow.reconcile();
  assert.equal(readWf(workerOwnerSeat.id), 'ai', 'Row 10: active member run keeps task waitingFor === "ai"');

  flow.store(runs => runs.write(tx => {
    tx.finish({
      ...tx.get(workerRunId)!,
      state: 'succeeded',
      reason: null,
      ended_at: new Date(Date.now() + 2_000).toISOString(),
    }, { state: 'present', text: 'member done' });
  }));
  flow.reconcile();
  assert.equal(readWf(workerOwnerSeat.id), 'ai', 'Row 11: pending member return keeps task waitingFor === "ai"');

  // Row 7: open user question -> 'answer'
  const qSeat = await flow.work(await flow.task('Question task', { userRequested: true }));
  await flow.ask(qSeat, 'user');
  flow.end(qSeat, 'succeeded');
  assert.equal(readWf(qSeat.id), 'answer', 'Row 7: open user question returns "answer"');

  // Row 9: child asks parent -> parent_question -> 'ai'
  const parentSeat = await flow.work(await flow.task('Parent task', { userRequested: true }));
  const childSeat = await flow.work(await flow.task('Child task', { parentId: parentSeat.id, userRequested: false }), parentSeat);
  await flow.ask(childSeat, parentSeat.id);
  flow.end(childSeat, 'succeeded');
  assert.equal(readWf(childSeat.id), 'ai', 'Row 9: question to parent returns "ai"');

  // Row 5: user-requested task reported done -> 'review'
  const revSeat = await flow.work(await flow.task('Review task', { userRequested: true }));
  await flow.report(revSeat, 'done');
  assert.equal(readWf(revSeat.id), 'ai', 'Row 1: while owner run is still running, waitingFor === "ai"');
  flow.end(revSeat, 'succeeded');
  assert.equal(readWf(revSeat.id), 'review', 'Row 5: awaiting user review returns "review"');
});
