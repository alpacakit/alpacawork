import { runNumber } from '@alpacawork/contract/run';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { taskTurnsSchema } from '@alpacawork/contract';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { readTaskView } from '@alpacawork/backend/test-dist/control/task-views.js';
import { decideTask } from '@alpacawork/backend/test-dist/control/task-decide.js';
import { autoAdoptChildren, recordResultDecision } from '@alpacawork/backend/test-dist/control/result-decisions.js';
import { ReturnRouter } from '@alpacawork/backend/test-dist/control/return-router.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { RunTallyCache } from '@alpacawork/backend/test-dist/receiver/history-turn-tallies.js';
import { ProjectedHistory } from '@alpacawork/backend/test-dist/receiver/task-reads.js';
import { readWorkspaceProjection } from './helpers/workspace-projection.ts';
import { taskFlow, type Seat } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;
function asRun(seat: Seat) {
  return [{ kind: 'placement', placementId: seat.placementId } as const,
    { kind: 'run', runId: seat.runId, placementId: seat.placementId, taskId: seat.id, role: 'owner', responsible: true } as const] as const;
}

test('a parent adopts only unjudged completed direct results, and a released child can be set aside', async t => {
  const f = await taskFlow(t), parent = await f.work(await f.task('Parent'));
  const results = [];
  for (const title of ['Adopt', 'Drop', 'Stop', 'Review again', 'Failed', 'Continue'])
    results.push(await f.task(title, { parentId: parent.id }));
  const [use, drop, stopped, revised, failed, continued] = results;
  async function complete(task: (typeof results)[number]) {
    const seat = await f.work(task, parent);
    await f.report(seat, 'done');
    f.end(seat);
    return seat;
  }
  const used = await complete(use!);
  const offered = await f.get(used.id);
  const report = offered.meta.log.find(entry => entry.runId === used.runId && entry.kind === 'reported')!;
  await withControlWrite(f.root, tx => recordResultDecision(tx,
    { task: offered, source: randomUUID(), at: report.at, actor: asRun(parent)[0], actorRun: parent.runId },
    { origin: 'answer', asked: { ...report, id: randomUUID(), kind: 'asked', askedTo: parent.id,
      decide: [{ decide_kind: 'accept', decide_question: 'Use this result?' }] }, options: { decision: 'later' } }));
  const placements = new PlacementCommands(f.root);
  await placements.placeNewResponsible({ taskId: use!.id, replacePlacementId: used.placementId, profileKey: 'fake',
    expectedTaskHash: (await f.get(use!.id)).hash, expectedPlacementRevision: 1 }, human);
  const dropRun = await complete(drop!);
  const ran = await f.work(stopped!, parent);
  await f.report(ran, 'stopped');
  f.end(ran);
  f.end(await f.work(failed!, parent), 'failed');
  const failedResult = await f.get(failed!.id);
  assert.equal(failedResult.meta.baseState, 'error');
  await withControlWrite(f.root, (tx, db) => {
    const source = randomUUID();
    autoAdoptChildren(tx, [failedResult], parent.id, source, new Date().toISOString(), asRun(parent)[0], parent.runId);
    assert.equal(db.prepare('SELECT 1 FROM result_decisions WHERE source_id=?').get(source), undefined);
  });
  await f.person(failed!.id, 'stopped');
  const member = (await new PlacementCommands(f.root).placeMember({
    taskId: parent.id, profileKey: 'fake', expectedResponsibleRevision: 1, expectedTaskHash: (await f.get(parent.id)).hash,
  }, human)).placement;
  const memberRequest = await new TaskRequestService(f.root).request({
    task: parent.id, agent: member.id, body: 'Check the result', opId: randomUUID(),
    expectedTaskHash: (await f.get(parent.id)).hash, expectedPlacementRevision: member.revision,
  }, ...asRun(parent));
  assert.equal(memberRequest.outcome.kind, 'request_accepted');
  if (memberRequest.outcome.kind !== 'request_accepted') return;
  const memberRun = { id: parent.id, placementId: member.id, runId: memberRequest.outcome.request.runId };
  f.start(memberRun);
  f.end(memberRun);
  const followUp = async (task: (typeof results)[number], decision: 'fix' | 'continue') => {
    const first = await complete(task);
    const { outcome } = await new TaskRequestService(f.root).request({
      task: task.id, body: 'More work on this task', opId: randomUUID(), decision,
      ...(decision === 'fix' && { cause: 'shortfall' as const }),
      expectedTaskHash: (await f.get(task.id)).hash, expectedPlacementRevision: 1,
    }, ...asRun(parent));
    assert.equal(outcome.kind, 'request_accepted');
    const second = { ...first, runId: outcome.request.runId };
    f.start(second);
    await f.report(second, 'done');
    f.end(second);
    return [first, second] as const;
  };
  const [first, second] = await followUp(revised!, 'fix');
  const [beforeContinue, afterContinue] = await followUp(continued!, 'continue');
  await placements.release({
    taskId: drop!.id, placementId: drop!.placementId, expectedTaskHash: (await f.get(drop!.id)).hash, expectedPlacementRevision: 1,
  }, human);

  const carrier = await f.receive(parent), operation = randomUUID();
  await assert.rejects(decideTask(f.root, { task: revised!.id, result: first.runId, decision: 'adopted' },
    randomUUID(), ...asRun(carrier)), { code: 'conflict' });
  const input = { task: drop!.id, result: dropRun.runId, decision: 'dropped', cause: 'shortfall' } as const;
  const before = await f.get(drop!.id);
  await assert.rejects(decideTask(f.root, { ...input, result: 'R99999' }, randomUUID(), ...asRun(carrier)), { code: 'conflict' });
  const firstDrop = await decideTask(f.root, input, operation, ...asRun(carrier));
  assert.deepEqual(await decideTask(f.root, input, operation, ...asRun(carrier)), firstDrop);
  assert.equal((await f.get(drop!.id)).hash, before.hash);
  assert.equal(await f.state(drop!.id), 'done');

  const done = await f.report(carrier, 'done');
  const rows = f.store(runs => runs.connection.prepare(`SELECT task_id,source_id,actor_run_id,subject_run_id,code,origin
    FROM result_decisions ORDER BY rowid`).all().map(row => Object.values(row)));
  assert.deepEqual(rows.filter(row => row.at(-1) === 'own_done' && row[1] === done.outcome.opId).map(row => row.slice(0, 3)), [
    [use!.id, done.outcome.opId, runNumber(carrier.runId)], [revised!.id, done.outcome.opId, runNumber(carrier.runId)],
    [continued!.id, done.outcome.opId, runNumber(carrier.runId)],
  ]);
  assert.deepEqual(rows.filter(row => row[0] === use!.id).map(row => row.slice(3, 5)), [[runNumber(used.runId), 'later'], [runNumber(used.runId), 'adopted']]);
  assert.deepEqual(rows.filter(row => row[0] === revised!.id).map(row => row.slice(3, 5)), [[runNumber(first.runId), 'fix'], [runNumber(second.runId), 'adopted']]);
  assert.deepEqual(rows.filter(row => row[0] === continued!.id).map(row => row.slice(3, 5)), [[runNumber(beforeContinue.runId), 'continue'], [runNumber(afterContinue.runId), 'adopted']]);
  assert.equal(rows.filter(row => row[0] === drop!.id).length, 1);
  assert.equal(rows.find(row => row[0] === drop!.id)?.[4], 'dropped');
  const childView = await readTaskView(f.root, use!.id, { include: ['reasons'] }, null);
  assert.ok(childView.reasons?.some(reason => reason.on === 'own_done' && reason.log === done.outcome.opId));
  const parentView = await readTaskView(f.root, parent.id, {}, null);
  assert.ok(parentView.decisionsMade?.some(decision => decision.origin === 'own_done'));

  await readWorkspaceProjection(f.root, async ({ frame }) => {
    const history = new ProjectedHistory();
    const task = use!.id;
    const keys = Object.keys(history.read(frame, task).turns);
    const work = taskTurnsSchema.parse(await history.work(frame, task, keys, new RunTallyCache(f.root)));
    const adoption = Object.values(work.turns).flatMap(turn => turn.verdicts).find(verdict => verdict.origin === 'own_done');
    assert.deepEqual([adoption?.code, adoption?.actorTask, adoption?.source], ['adopted', parent.id, done.outcome.opId]);
    const continuedTurns = taskTurnsSchema.parse(await history.work(frame, continued!.id,
      Object.keys(history.read(frame, continued!.id).turns), new RunTallyCache(f.root)));
    assert.ok(Object.values(continuedTurns.turns).some(turn => turn.verdicts.some(verdict => verdict.code === 'continue')));
  });
});

test('the parent can decline the result of a child that must retain a responsible', async t => {
  const f = await taskFlow(t);
  const parent = await f.work(await f.task('Parent'));
  const branch = await f.work(await f.task('Branch', { parentId: parent.id }), parent);
  const grandchild = await f.work(await f.task('Grandchild', { parentId: branch.id }), branch);
  await f.report(grandchild, 'done');
  f.end(grandchild);
  const branchCarrier = await f.receive(branch);
  await f.report(branchCarrier, 'done');
  f.end(branchCarrier);
  const placement = { taskId: branch.id, placementId: branch.placementId, expectedPlacementRevision: 1,
    expectedTaskHash: (await f.get(branch.id)).hash };
  await assert.rejects(new PlacementCommands(f.root).release(placement, human), { code: 'handover_required' });
  const operation = randomUUID();
  await decideTask(f.root, { task: branch.id, decision: 'dropped', cause: 'shortfall' }, operation, ...asRun(parent));
  const row = f.store(runs => runs.connection.prepare('SELECT code,subject_run_id FROM result_decisions WHERE source_id=?').get(operation));
  assert.deepEqual(row && Object.values(row), ['dropped', runNumber(branchCarrier.runId)]);
  assert.equal(await f.state(branch.id), 'done');
});

test('a person accepts a submitted snapshot without a Run and no child decision is created', async t => {
  const f = await taskFlow(t), parent = await f.work(await f.task('Review', { userRequested: true }));
  const ready = parent;
  await f.report(ready, 'done');
  f.end(ready);
  const submitted = await readTaskView(f.root, ready.id, {}, null);
  assert.ok(submitted.result);
  const approval = { task: ready.id, decision: 'adopted', result: submitted.result } as const;
  await assert.rejects(decideTask(f.root, approval, randomUUID(), human, human), { code: 'invalid_input',
    reason: { kind: 'review_requires_expected_task_hash' } });
  const expectedTaskHash = (await f.get(ready.id)).hash;
  await assert.rejects(decideTask(f.root, { ...approval, expectedTaskHash }, randomUUID(), human, human), { code: 'invalid_input',
    reason: { kind: 'reviewed_result_and_placement_must_still_be_current' } });
  await decideTask(f.root, { ...approval, expectedTaskHash, expectedPlacementRevision: 1 }, randomUUID(), human, human);
  await f.person(ready.id, 'waiting');
  const snapshot = (await f.get(ready.id)).meta.log.at(-1)!;
  assert.equal(snapshot.runId, undefined);
  const result = await decideTask(f.root, { task: ready.id, result: snapshot.id, decision: 'adopted',
    expectedTaskHash: (await f.get(ready.id)).hash }, randomUUID(), human, human);
  assert.equal(result.outcome.kind, 'accepted');
  assert.equal(await f.state(ready.id), 'done');
  const rows = f.store(runs => runs.connection.prepare('SELECT origin,actor_kind,subject_run_id,subject_log_id FROM result_decisions ORDER BY rowid').all());
  assert.deepEqual(rows.map(row => [row.origin, row.actor_kind]), [['review', 'user'], ['review', 'user']]);
  assert.deepEqual([rows[1]?.subject_run_id, rows[1]?.subject_log_id], [null, snapshot.id]);

  const asking = await f.work(await f.task('Complete through a question', { userRequested: true }));
  const child = await f.work(await f.task('Unjudged child', { parentId: asking.id }), asking);
  await f.report(child, 'done');
  f.end(child);
  const continued = await f.receive(asking);
  await f.ask(continued, 'user');
  f.end(continued);
  await new ReturnRouter(f.root).pass(undefined, { project: f.project });
  await assert.rejects(decideTask(f.root, { task: asking.id, decision: 'adopted' }, randomUUID(), human, human),
    { code: 'conflict', message: /task report --state done/ });
  assert.equal(await f.state(asking.id), 'doing');
  await f.person(asking.id, 'done');
  assert.equal(await f.state(asking.id), 'done');
  assert.equal(f.store(runs => runs.connection.prepare('SELECT 1 FROM result_decisions WHERE task_id=?').get(child.id)), undefined);
});

test('accepting a review enforces the same decision already recorded for the user seat', async t => {
  const f = await taskFlow(t), owner = await f.work(await f.task('Review', { userRequested: true }));
  await f.report(owner, 'done');
  f.end(owner);
  const task = await f.get(owner.id);
  const coordinator = { kind: 'main', provider: 'codex', conversationId: 'synthetic-coordinator' } as const;
  const legacy = randomUUID();
  await withControlWrite(f.root, tx => recordResultDecision(tx,
    { task, source: legacy, at: new Date().toISOString(), actor: coordinator },
    { origin: 'standalone', options: { decision: 'fix', cause: 'shortfall' } }));
  await assert.rejects(decideTask(f.root, { task: task.id, decision: 'adopted', result: owner.runId,
    expectedTaskHash: task.hash, expectedPlacementRevision: 1 }, randomUUID(), human, human), { code: 'conflict' });
  assert.deepEqual([(await f.get(task.id)).hash, await f.state(task.id)], [task.hash, 'waiting']);
  assert.deepEqual(f.store(store => store.connection.prepare('SELECT source_id FROM result_decisions').all().map(row => row.source_id)), [legacy]);
});

test('a user can stop and set aside an available result, and a retry keeps the original decision', async t => {
  const f = await taskFlow(t), reports = new TaskReportService(f.root);
  const owner = await f.work(await f.task('Review', { userRequested: true }));
  await f.report(owner, 'done');
  f.end(owner);
  const input = { task: owner.id, state: 'stopped', decision: 'dropped', cause: 'other', note: 'The work no longer applies.',
    expectedTaskHash: (await f.get(owner.id)).hash, opId: randomUUID() } as const;
  const stopped = await reports.report(input, human, human);
  assert.deepEqual([stopped.task.state, stopped.ignoredDecision], ['stopped', undefined]);
  assert.deepEqual(await reports.report(input, human, human), stopped);
  await assert.rejects(reports.report({ ...input, note: 'Different reason.' }, human, human), { code: 'idempotency_conflict' });
  const view = await readTaskView(f.root, owner.id, { include: ['reasons'] }, null);
  assert.deepEqual(view.reasons?.map(reason => [reason.log, reason.on, reason.taken?.code, reason.taken?.of?.run]),
    [[input.opId, 'stop', 'dropped', owner.runId]]);
});

test('a parent that adopted its child on completion asks the child again without judging that result twice', async t => {
  const f = await taskFlow(t), parentTask = await f.task('Parent'), childTask = await f.task('Child', { parentId: parentTask.id });
  const parent = await f.work(parentTask), child = await f.work(childTask, parent);
  await f.report(child, 'done');
  f.end(child);
  const carrier = await f.receive(parent);
  await f.report(carrier, 'done');
  f.end(carrier);
  const resumed = await f.work(parentTask);
  await assert.rejects(decideTask(f.root, { task: childTask.id, result: child.runId, decision: 'dropped', cause: 'shortfall' },
    randomUUID(), ...asRun(resumed)), { code: 'conflict' });
  assert.ok((await f.request(childTask, resumed)).runId);
});
