import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { requestStop } from '@alpacawork/backend/test-dist/runs/entry.js';
import { decide } from '@alpacawork/backend/test-dist/runs/scheduler.js';
import { readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { ReturnRouter } from '@alpacawork/backend/test-dist/control/return-router.js';
import { authorize, type Action } from '@alpacawork/backend/test-dist/control/authorize.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { controlTaskHead } from '@alpacawork/backend/test-dist/control/task-dto.js';
import { readTaskView } from '@alpacawork/backend/test-dist/control/task-views.js';
import { taskFlow, type Seat } from './task-flow.fixture.ts';
import { assignResponsible } from './helpers/control-fixture.ts';
import { readWorkspaceProjection } from './helpers/workspace-projection.ts';

type Flow = Awaited<ReturnType<typeof taskFlow>>;
const owner = (seat: Seat) => ({ kind: 'run', role: 'owner', responsible: true,
  taskId: seat.id, runId: seat.runId, placementId: seat.placementId } as const);
async function projectSeat(flow: Flow) {
  return { id: flow.project, placementId: (await assignResponsible(flow.root, await flow.get(flow.project), 'fake')).id };
}

test('an independent task stays active while the project finishes, and the next instruction resumes the project', async t => {
  const flow = await taskFlow(t), seat = await projectSeat(flow);
  const independent = await flow.work(await flow.task('Independent assignment', { userRequested: true }));
  const first = await flow.work(seat);

  assert.equal((await flow.get(seat.id)).meta.baseState, 'doing');
  assert.equal((await flow.report(first, 'done')).task.baseState, 'done');
  assert.equal(await flow.state(independent.id), 'doing');
  flow.end(first);
  const next = await flow.work(seat);
  assert.equal(await flow.state(seat.id), 'doing');
  // An instruction that has not started keeps the project open, as it keeps a task.
  const queued = await flow.request(seat);
  await assert.rejects(flow.report(next, 'done'), { code: 'handoff_pending' });
  flow.end(next);
  flow.start(queued);
  assert.equal((await flow.report(queued, 'done')).task.baseState, 'done');
  flow.end(queued);
  assert.equal(await flow.state(seat.id), 'done');
});

test('a project\'s done report judges no result of the tasks under it and submits no checklist', async t => {
  const flow = await taskFlow(t), seat = await projectSeat(flow);
  const independent = await flow.work(await flow.task('Independent assignment'));
  await flow.report(independent, 'done');
  flow.end(independent);
  await flow.report(await flow.work(seat), 'done');
  const count = (sql: string) => flow.store(store => Number(store.connection.prepare(sql).get(seat.id)!.n));
  assert.equal(count('SELECT count(*) AS n FROM result_decisions WHERE actor_task_id=?'), 0);
  assert.equal(count(`SELECT count(*) AS n FROM checklist_submissions s JOIN task_log l ON l.id=s.log_id
    JOIN tasks t ON t.id=l.task_id WHERE t.external_id=?`), 0);
});

test('project work waits for its own request and receives the answer and result through the ordinary routes', async t => {
  const flow = await taskFlow(t), seat = await projectSeat(flow);
  const project = await flow.work(seat);
  const child = await flow.work(await flow.task('Count returned items'), project);
  await assert.rejects(flow.report(project, 'done'), { code: 'conflict' });
  const question = await flow.ask(child, project.id);
  await flow.answer(child.id, question, project);
  const resumedChild = await flow.receive(child);
  await flow.report(resumedChild, 'done');
  flow.end(resumedChild);

  const resumed = await flow.receive(project);
  const returns = flow.store(store => store.readReturns());
  assert.ok(returns.some(row => row.toTaskId === seat.id && row.outcome === 'succeeded' &&
    row.requestId === flow.run(child).requestId));
  assert.equal((await flow.report(resumed, 'done')).task.baseState, 'done');
  flow.end(resumed);
});

test('a question to a completed project reopens it and survives a hold until it can wake', async t => {
  const flow = await taskFlow(t);
  await assert.rejects(flow.person(flow.project, 'held'), { code: 'responsible_missing' });
  const seat = await projectSeat(flow);
  const project = await flow.work(seat);
  await flow.report(project, 'done');
  flow.end(project);
  const child = await flow.work(await flow.task('Question after handoff', { userRequested: true }));
  const question = await flow.ask(child, project.id);
  assert.equal(await flow.state(project.id), 'doing');
  assert.deepEqual((await readTaskView(flow.root, project.id, {}, null)).incomingQuestions.map(each => each.id), [question]);
  await flow.person(project.id, 'held');
  assert.equal(await flow.state(project.id), 'held');
  const router = new ReturnRouter(flow.root);
  const paused = await router.pass(undefined, { project: project.id });
  assert.deepEqual(paused.acceptedRequestIds, []);
  assert.equal(await flow.state(child.id), 'doing');
  await flow.person(project.id, 'doing');

  const config = join(flow.root, 'config.yaml'), saved = readFileSync(config);
  writeFileSync(config, 'agents: {}\n');
  const gated = await router.pass(undefined, { project: project.id });
  assert.deepEqual(gated.held, [{ taskId: project.id, reason: 'no_profile' }]);
  assert.equal(await readWorkspaceProjection(flow.root, read => read.view(project.id).row.ball?.holder), 'user');
  writeFileSync(config, saved);
  const revision = flow.store(store => store.getPlacement(seat.placementId)!.revision);
  const { placement } = await new PlacementCommands(flow.root).placeNewResponsible({
    taskId: seat.id, profileKey: 'fake', replacePlacementId: seat.placementId,
    expectedPlacementRevision: revision, expectedTaskHash: (await flow.get(seat.id)).hash,
  }, { kind: 'human' });

  const dispatched = await router.pass(undefined, { project: project.id });
  const request = flow.store(store => dispatched.acceptedRequestIds.map(id => store.getRequest(id)!)
    .find(each => each.taskId === project.id));
  assert.ok(request?.runId);
  const resumed = { ...project, placementId: placement.id, runId: request.runId };
  flow.start(resumed);
  await flow.answer(child.id, question, resumed);
  assert.equal((await readTaskView(flow.root, project.id, {}, null)).incomingQuestions.length, 0);
});

test('a moved child failure reaches the current project responsible after its old request closes', async t => {
  const flow = await taskFlow(t);
  const project = await flow.work(await projectSeat(flow));
  const formerParent = await flow.work(await flow.task('Former parent'));
  const child = await flow.work(await flow.task('Moved assignment', { parentId: formerParent.id }), formerParent);
  await flow.commands.move({ id: child.id, parentId: project.id, expectedTaskHash: (await flow.get(child.id)).hash });
  flow.end(child, 'failed');
  const failure = (await flow.get(child.id)).meta.log.findLast(entry => entry.toState === 'error');
  assert.equal(await readWorkspaceProjection(flow.root, read => read.view(child.id).row.ball?.holder), 'parent');
  assert.ok(flow.store(store => store.readReturns()).some(row => row.causeLogId === failure?.id && row.toTaskId === project.id));
  await flow.request(child, project);

  // A child that had already failed tells the project's responsible by its move: no failure follows to tell it.
  const failed = await flow.work(await flow.task('Failed assignment', { parentId: formerParent.id }), formerParent);
  flow.end(failed, 'failed');
  await flow.commands.move({ id: failed.id, parentId: project.id, expectedTaskHash: (await flow.get(failed.id)).hash });
  const moved = (await flow.get(failed.id)).meta.log.findLast(entry => entry.kind === 'moved');
  assert.equal(await readWorkspaceProjection(flow.root, read => read.view(failed.id).row.ball?.holder), 'parent');
  assert.ok(flow.store(store => store.readReturns()).some(row => row.causeLogId === moved?.id && row.toTaskId === project.id));

  // A failure of work the user asked for directly is the user's: its move tells the project's responsible nothing.
  const users = await flow.work(await flow.task('User assignment', { parentId: formerParent.id }), formerParent);
  await flow.request(users);
  flow.end(users, 'failed');
  await flow.commands.move({ id: users.id, parentId: project.id, expectedTaskHash: (await flow.get(users.id)).hash });
  const usersMove = (await flow.get(users.id)).meta.log.findLast(entry => entry.kind === 'moved');
  assert.equal(await readWorkspaceProjection(flow.root, read => read.view(users.id).row.ball?.holder), 'user');
  assert.ok(!flow.store(store => store.readReturns()).some(row => row.causeLogId === usersMove?.id));
});

test('a failure moved under a project whose responsible finished is the user\'s to decide', async t => {
  const flow = await taskFlow(t);
  const project = await flow.work(await projectSeat(flow));
  await flow.report(project, 'done');
  flow.end(project);
  const formerParent = await flow.work(await flow.task('Former parent'));
  const late = await flow.work(await flow.task('Late assignment', { parentId: formerParent.id }), formerParent);
  await flow.commands.move({ id: late.id, parentId: project.id, expectedTaskHash: (await flow.get(late.id)).hash });
  flow.end(late, 'failed');
  assert.equal(await readWorkspaceProjection(flow.root, read => read.view(late.id).row.ball?.holder), 'user');
});

test('a project seat can manage its own top-level tasks without gaining rights in a nested project', async t => {
  const flow = await taskFlow(t), seat = await projectSeat(flow), active = await flow.work(seat);
  const nested = (await flow.commands.create({ kind: 'project', color: '#39659b', parentId: seat.id,
    userRequested: null, tasks: [{ title: 'Nested project' }] })).tasks[0]!;
  const child = await flow.task('Internal task');
  const decide = (id: string, action: Action) => flow.store(store => authorize(store.connection, owner(active), action, { task: id, quote: null }));
  assert.doesNotThrow(() => decide(seat.id, { name: 'task.new', kind: 'task', userRequested: false }));
  for (const action of [{ name: 'run.stop' }, { name: 'agent.handover' }, { name: 'task.request', worker: false }] as const) {
    assert.doesNotThrow(() => decide(child.id, action));
    assert.throws(() => decide(nested.id, action), { code: 'forbidden' });
  }

  const marked = await flow.work(await flow.task('User task', { userRequested: true }));
  const directlyRequested = await flow.work(await flow.task('Direct instruction'));
  for (const id of [marked.id, directlyRequested.id]) {
    for (const action of [{ name: 'task.report', state: 'stopped' }, { name: 'run.stop' }, { name: 'agent.handover' },
      { name: 'task.request', worker: false }] as const)
      assert.throws(() => decide(id, action), { code: 'forbidden' });
  }
  const actor = { kind: 'placement', placementId: seat.placementId } as const;
  const policy = await flow.get(seat.id);
  await assert.rejects(new ControlTaskCommands(flow.root, actor).update({ id: seat.id, values: { project_policy: 'Replace policy' },
    expectedTaskHash: policy.hash }), { code: 'forbidden' });
  await assert.rejects(new TaskReportService(flow.root).report({ task: seat.id, state: 'doing', values: { project_summary: 'Replace summary' },
    expectedTaskHash: policy.hash, opId: randomUUID() }, actor, owner(active)), { code: 'forbidden' });
  assert.equal((await flow.get(seat.id)).hash, policy.hash);

  const nestedPlacement = await assignResponsible(flow.root, await flow.get(nested.id), 'fake');
  const nestedOwner = await flow.work({ id: nested.id, placementId: nestedPlacement.id });
  const readAbove = (action: Action) => flow.store(store =>
    authorize(store.connection, owner(nestedOwner), action, { task: seat.id, quote: null }));
  assert.doesNotThrow(() => readAbove({ name: 'task.read' }));
  assert.throws(() => readAbove({ name: 'task.read.work' }), { code: 'forbidden' });
  // A read of the project above shows its summary and policy; naming one of its questions adds nothing.
  const question = randomUUID();
  await new TaskReportService(flow.root).report({ task: seat.id, state: 'waiting', askTo: 'user', title: 'Publish the catalog',
    description: 'Choose the publication time', values: { decide: [{ decide_kind: 'choose', decide_question: 'Which date?' }] },
    expectedTaskHash: (await flow.get(seat.id)).hash, opId: question }, actor, owner(active));
  const above = await readTaskView(flow.root, seat.id, { question }, nested.id);
  assert.deepEqual(['question', 'checklist', 'checklistSubmissions'].filter(key => key in above), []);
  assert.ok('question' in await readTaskView(flow.root, seat.id, { question }, seat.id));
});

test('the project owner answers an independent task once, and neither instructs it nor lends to it', async t => {
  const flow = await taskFlow(t);
  const project = await flow.work(await projectSeat(flow));
  const parent = await flow.work(await flow.task('Project assignment'), project);
  const top = await flow.work(await flow.task('Direct instruction'));
  const child = await flow.work(await flow.task('Direct instruction to a child', { parentId: parent.id }));
  const service = new TaskRequestService(flow.root), actor = { kind: 'placement', placementId: project.placementId } as const;
  for (const independent of [top, child]) {
    const question = await flow.ask(independent, project.id);
    if (independent === top) {
      await assert.rejects(service.request({ task: top.id, body: 'Please proceed', opId: randomUUID(), lendTask: parent.id,
        expectedTaskHash: (await flow.get(top.id)).hash,
        expectedPlacementRevision: flow.store(store => store.getPlacement(top.placementId)!.revision) }, actor, owner(project)), { code: 'forbidden' });
      assert.equal((await flow.get(top.id)).meta.log.some(entry => entry.questionId === question), false);
    }
    assert.equal((await flow.answer(independent.id, question, project)).outcome.kind, 'answered');
    // A second reply to the closed question would be an instruction, which the project owner cannot send here.
    await assert.rejects(flow.answer(independent.id, question, project), { code: 'forbidden' });
  }
});

test('a stopped report is refused and run stop follows the ordinary caller scope', async t => {
  const flow = await taskFlow(t);
  const project = await flow.work(await projectSeat(flow));
  const called = await flow.work(await flow.task('Delegated assignment'), project);
  const independent = await flow.work(await flow.task('Independent assignment', { userRequested: true }));
  const before = await flow.get(project.id);
  await assert.rejects(flow.person(project.id, 'stopped'), {
    code: 'invalid_input', reason: { kind: 'project_cannot_be_stopped', task: project.id },
  });
  assert.equal((await flow.get(project.id)).hash, before.hash);
  assert.equal(flow.run(project).stop_requested, false);
  assert.equal(controlTaskHead(before).allowedActions.includes('stop'), false);

  requestStop(flow.root, { run: project.runId }, randomUUID());
  assert.equal(flow.run(project).stop_requested, true);
  assert.equal(flow.run(called).stop_requested, true);
  assert.equal(flow.run(independent).stop_requested, false);
  assert.equal(await flow.state(project.id), 'doing');
});

test('a project uses the ordinary rows and question detail when the user needs to act', async t => {
  const flow = await taskFlow(t), seat = await projectSeat(flow);
  const run = await flow.work(seat);
  const question = randomUUID();
  await new TaskReportService(flow.root).report({ task: seat.id, state: 'waiting', askTo: 'user', title: 'Publish the catalog',
    description: 'Choose the publication time', values: { decide: [{ decide_kind: 'choose', decide_question: 'Which date?' }] },
    expectedTaskHash: (await flow.get(seat.id)).hash, opId: question }, { kind: 'placement', placementId: seat.placementId }, owner(run));
  const view = await readWorkspaceProjection(flow.root, read => read.view(seat.id));
  assert.equal(view.row.state, 'doing');
  assert.deepEqual(view.userQuestions?.map(each => each.id), [question]);
  await flow.answer(seat.id, question);
  assert.equal((await readTaskView(flow.root, seat.id, {}, null)).questions.length, 0);
});

test('a failed user request stays the user\'s when the retry has not started before a move', async t => {
  const flow = await taskFlow(t), project = await flow.work(await projectSeat(flow));
  const formerParent = await flow.work(await flow.task('Former parent'));
  const users = await flow.task('User assignment', { parentId: formerParent.id });
  flow.end(await flow.work(users), 'failed');
  const retry = await flow.request(users);
  assert.equal(flow.run(retry).state, 'queued');
  await flow.commands.move({ id: users.id, parentId: project.id, expectedTaskHash: (await flow.get(users.id)).hash });
  const moved = (await flow.get(users.id)).meta.log.findLast(entry => entry.kind === 'moved');
  assert.equal(await readWorkspaceProjection(flow.root, read => read.view(users.id).row.ball?.holder), 'user');
  assert.ok(!flow.store(store => store.readReturns()).some(row => row.causeLogId === moved?.id));
  await assert.rejects(flow.request(users, project), { code: 'forbidden' });
});

test('a failed user request stays the user\'s after a later one was cancelled by an ancestor move', async t => {
  const flow = await taskFlow(t), project = await flow.work(await projectSeat(flow));
  const formerParent = await flow.task('Former parent'), other = await flow.task('Other parent');
  const users = await flow.task('User assignment', { parentId: formerParent.id });
  const first = await flow.work(users);
  const retry = await flow.request(users);
  await flow.commands.move({ id: formerParent.id, parentId: other.id, expectedTaskHash: (await flow.get(formerParent.id)).hash });
  flow.store(store => store.write(tx => decide(tx, { store, settings: readAgentsSettings(flow.root), releaseLocks: new Map(), launches: [],
    prepared: new Set(), folderFailures: new Map(), unmanaged: new Map() })));
  assert.equal(flow.run(retry).reason, 'scope_invalidated');
  flow.end(first, 'failed');
  await flow.commands.move({ id: users.id, parentId: project.id, expectedTaskHash: (await flow.get(users.id)).hash });
  const moved = (await flow.get(users.id)).meta.log.findLast(entry => entry.kind === 'moved');
  assert.equal(await readWorkspaceProjection(flow.root, read => read.view(users.id).row.ball?.holder), 'user');
  assert.ok(!flow.store(store => store.readReturns()).some(row => row.causeLogId === moved?.id));
  await assert.rejects(flow.request(users, project), { code: 'forbidden' });
});

test('a shared failure returns to the project while the user decides how to retry', async t => {
  const flow = await taskFlow(t), project = await flow.work(await projectSeat(flow));
  const child = await flow.task('Reconcile shipment');
  const failed = await flow.work(child, project);
  await flow.request(child);
  flow.end(failed, 'failed');

  assert.equal(await readWorkspaceProjection(flow.root, read => read.view(child.id).row.ball?.holder), 'user');
  await assert.rejects(flow.request(child, project), { code: 'forbidden' });
  const resumed = await flow.receive(project);
  assert.ok(flow.store(store => store.readReturns()).some(row => row.requestId === flow.run(failed).requestId &&
    row.outcome === 'failed' && row.toTaskId === resumed.id));
  const retry = await flow.request(child);
  assert.equal(flow.run(retry).state, 'queued');
});
