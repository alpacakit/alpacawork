import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { readTaskEventReference, readTaskEvents, recentTaskEvents } from '@alpacawork/backend/test-dist/automations/events.js';
import { bundleTaskMatch, programTaskEvent } from '@alpacawork/backend/test-dist/automations/bundle-events.js';
import type { AutomationConfig } from '@alpacawork/contract/automation-program';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { comment } from '@alpacawork/backend/test-dist/control/task-questions.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { assignResponsible } from './helpers/control-fixture.ts';
import { taskFlow } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;
const matches = (db: Parameters<typeof bundleTaskMatch>[0], on: AutomationConfig['on'],
  source: Parameters<typeof programTaskEvent>[1]) => {
  const event = programTaskEvent(on, source);
  return event !== null && bundleTaskMatch(db, { on, limits: { perDay: 1 } }, event, source, null, new Date()) === 'match';
};

test('one review acceptance supplies its words and immutable base-state transition', async t => {
  const flow = await taskFlow(t);
  const seat = await flow.work(await flow.task('Original title', { userRequested: true }));
  await flow.report(seat, 'done');
  flow.end(seat);
  await flow.person(seat.id, 'held');
  await flow.person(seat.id, 'waiting');
  await flow.confirm(seat.id, seat.runId);
  await flow.commands.update({ id: seat.id, title: 'Updated title', userRequested: false,
    expectedTaskHash: (await flow.get(seat.id)).hash });
  const history = (await flow.get(seat.id)).meta.log;
  const approval = history.find(entry => entry.kind === 'review_approved')!;
  flow.store(({ connection: db }) => {
    const events = readTaskEventReference(db, flow.project, approval.id);
    const state = events.find(event => event.event === 'state_changed')!;
    const words = events.find(event => event.event === 'message_received')!;
    assert.ok(state && words);
    assert.deepEqual(readTaskEvents(db, state.sequence), events);
    assert.deepEqual([state.from, state.to, state.userRequested], ['waiting', 'done', true]);
    assert.equal(state.fields['task.title'], 'Updated title');
    assert.equal(matches(db, { event: 'task.state_changed',
      where: { from: ['waiting', 'stopped'], to: ['done', 'error'], userRequestedOnly: true } }, state), true);
    assert.equal(matches(db, { event: 'task.state_changed',
      where: { from: 'doing', to: 'done' } }, state), false);
    assert.equal(matches(db, { event: 'task.message',
      where: { by: 'human', type: 'accept' } }, words), true);
    assert.deepEqual(readTaskEventReference(db, 'P999', approval.id), []);
    const holds = history.filter(entry => entry.stage?.action === 'hold' || entry.stage?.action === 'unhold');
    assert.deepEqual(holds.flatMap(hold => readTaskEventReference(db, flow.project, hold.id))
      .map(event => event.event === 'task_changed' ? event.type : event.event).sort(), ['held', 'released']);
  });
});

test('message filters see the fixed question, answer and send-back text', async t => {
  const flow = await taskFlow(t);
  const question = await flow.work(await flow.task('Question task', {
    values: { decide: [{ decide_kind: 'choose', decide_question: 'Full question marker' }] },
  }));
  const noteHash = (await flow.get(question.id)).hash;
  withControlWrite(flow.root, tx => comment(tx, { actor: { kind: 'placement', placementId: question.placementId },
    runId: question.runId, taskId: question.id, opId: randomUUID(), expectedTaskHash: noteHash, title: 'Ordinary note marker' }));
  const asked = await flow.ask(question);
  const answered = await flow.answer(question.id, asked);
  assert.equal(answered.outcome.kind, 'answered');

  const review = await flow.work(await flow.task('Review task', { userRequested: true }));
  await flow.report(review, 'done');
  flow.end(review);
  const ref = randomUUID();
  await new TaskRequestService(flow.root).request({ task: review.id, opId: ref,
    expectedTaskHash: (await flow.get(review.id)).hash,
    expectedPlacementRevision: flow.store(store => store.getPlacement(review.placementId)!.revision),
    newConversation: true, body: 'Request the change with a send-back marker.' }, human, human);

  flow.store(({ connection: db }) => {
    const messages = [...recentTaskEvents(db, flow.project, '1970-01-01T00:00:00Z', '2099-01-01T00:00:00Z')]
      .filter(event => event.event === 'message_received');
    assert.deepEqual(messages.filter(event => matches(db, { event: 'task.message',
      where: { by: 'ai', type: ['question', 'report'], contains: 'Full question marker' } }, event))
      .map(event => event.key), [asked]);
    assert.equal(messages.some(event => matches(db, { event: 'task.message',
      where: { by: 'ai', type: 'report', contains: 'Ordinary note marker' } }, event)), false);
    const replies = messages.filter(event => matches(db, { event: 'task.message',
      where: { by: 'human', type: ['answer', 'send_back'] } }, event));
    assert.deepEqual(replies.map(event => [event.type, event.fields['event.description']]), [
      ['send_back', 'Request the change with a send-back marker.'], ['answer', 'This way'],
    ]);
    assert.equal(replies[0]!.key, ref);
    assert.equal(matches(db, { event: 'task.message',
      where: { by: 'human', type: 'answer', contains: 'send-back marker' } }, replies[0]!), false);
  });
});

test('an automation descendant cannot trigger AI from its words even after a move', async t => {
  const flow = await taskFlow(t);
  const automated = withControlWrite(flow.root, tx => ControlTaskCommands.createAutomationTask(tx, {
    project: flow.project, title: 'Automation task', awaitReview: false,
    origin: { automationId: 'A1', revision: 1, runNumber: 1, name: 'Example automation' },
  }));
  await assignResponsible(flow.root, await flow.get(automated.id), 'fake');
  const child = await flow.task('Descendant', { parentId: automated.id });
  await flow.commands.move({ id: child.id, parentId: flow.project, expectedTaskHash: (await flow.get(child.id)).hash });
  const seat = await flow.work(child);
  const asked = await flow.ask(seat);
  flow.store(({ connection: db }) => {
    const [event] = readTaskEventReference(db, flow.project, asked);
    assert.ok(event && event.event === 'message_received');
    assert.equal(matches(db, { event: 'task.message',
      where: { by: 'ai', type: 'question' } }, event), false);
  });
});

test('Run lifecycle and instructions enter the same ordered stream and can be tried by reference', async t => {
  const flow = await taskFlow(t);
  const task = await flow.task('Run through the lifecycle', { userRequested: true });
  const first = await flow.work(task);
  const joined = await flow.request(task);
  flow.store(store => store.write(tx => tx.finish({ ...tx.get(joined.runId)!, state: 'joined',
    into: first.runId, ended_at: new Date().toISOString() }, { state: 'missing', text: null })));
  const replacement = flow.store(store => store.write(tx => {
    const run = tx.get(first.runId)!;
    const next = tx.create({ task: run.task, placementId: run.placementId, requestId: run.requestId, role: run.role,
      agent: run.agent, caller: run.caller, continues: false, resumes: null, cwd: run.cwd, launch: run.launch,
      session: run.session, attempt: 1, firstRunId: run.id }, '');
    tx.finish({ ...run, state: 'failed', reason: 'exit', supersededBy: next.id, ended_at: new Date().toISOString() },
      { state: 'missing', text: null });
    tx.update({ ...next, state: 'running', started_at: new Date().toISOString() });
    return { ...task, runId: next.id };
  }));
  flow.end(replacement);
  const child = await flow.task('Child task', { parentId: task.id });
  const parent = await flow.work(task);
  const failed = await flow.work(child, parent);
  flow.end(failed, 'failed');
  flow.end(parent, 'cancelled');

  const now = new Date();
  const { bundleEventCandidates, bundleEventChoice } = await import('@alpacawork/backend/test-dist/automations/bundle-events.js');
  const { taskEventTail } = await import('@alpacawork/backend/test-dist/control/task-history.js');
  flow.store(({ connection: db }) => {
    const events = Array.from({ length: taskEventTail(db) }, (_, index) => readTaskEvents(db, index + 1)).flat();
    const changes = events.filter(event => event.event === 'run_state_changed');
    assert.deepEqual(changes.map(event => event.key), [
      first.runId + '.running', first.runId + '.succeeded', parent.runId + '.running',
      failed.runId + '.running', failed.runId + '.failed', parent.runId + '.stopped',
    ]);
    assert.equal(changes[0]!.description, 'Do the work');
    assert.equal(changes[0]!.run.endedAt, null);
    assert.equal(changes[1]!.description, 'done');
    assert.equal(changes[1]!.run.id, first.runId);
    assert.equal(changes[4]!.run.reason, 'exit');
    assert.equal(changes[4]!.description, '');
    const instructions = events.filter(event => event.event === 'message_received' && event.type === 'instruction');
    assert.deepEqual([...new Set(instructions.map(event => event.role))], ['user', 'owner']);
    assert.ok(instructions[0]!.sequence < changes[0]!.sequence);
    assert.ok(changes[0]!.sequence < instructions[1]!.sequence);

    const config: AutomationConfig = { on: { event: 'run.state_changed', where: { to: ['failed', 'stopped'], role: 'owner' } },
      limits: { perDay: 5 } };
    const candidates = bundleEventCandidates(db, flow.root, config, flow.project, null, now);
    assert.deepEqual(candidates.map(event => event.ref), [parent.runId + '.stopped', failed.runId + '.failed']);
    assert.deepEqual(bundleEventChoice(db, flow.root, config, flow.project, null, { event: candidates[1]!.ref }, now), candidates[1]);
    assert.deepEqual(readTaskEventReference(db, 'P999', candidates[1]!.ref), []);
  });
});

test('recentTaskEvents without words validates asked entries and omits their text', async t => {
  const flow = await taskFlow(t);
  const seat = await flow.work(await flow.task('Question task', {
    values: { decide: [{ decide_kind: 'choose', decide_question: 'Question option text' }] },
  }));
  const asked = await flow.ask(seat);
  const answered = await flow.answer(seat.id, asked);
  assert.equal(answered.outcome.kind, 'answered');

  const now = new Date();
  const { bundleTrialCandidates } = await import('@alpacawork/backend/test-dist/automations/bundle-events.js');
  flow.store(({ connection: db }) => {
    const events = [...recentTaskEvents(db, flow.project, '1970-01-01T00:00:00Z', '2099-01-01T00:00:00Z',
      { event: 'message_received', matchWords: false })];
    const question = events.find(event => event.key === asked);
    assert.ok(question && question.event === 'message_received' && question.type === 'question');
    assert.equal(question.description, '');
    assert.equal(question.fields['event.description'], '');
    assert.equal(events.some(event => event.description !== ''), false);

    const trial = bundleTrialCandidates(db, flow.root, { on: { event: 'task.message', where: { by: 'human', type: 'answer' } } },
      flow.project, null as unknown as Parameters<typeof bundleTrialCandidates>[4], now);
    assert.equal(trial.candidates.length, 1);
    assert.equal(trial.example && 'description' in trial.example ? trial.example.description : '', 'This way');
  });
});

test('every task milestone reaches its trigger, with the question and the picked choice', async t => {
  const flow = await taskFlow(t);
  const values = { decide: [{ decide_kind: 'choose', decide_question: 'Which color?', decide_choices: [
    { decide_choice: 'Red', decide_choice_detail: 'Warm' }, { decide_choice: 'Blue', decide_choice_recommended: 'Calm' }] }] };
  const items = (answer: object | null) => [{ kind: 'choose', text: 'Which color?', note: null, stop: null, choices: [
    { name: 'Red', description: 'Warm', recommended: null }, { name: 'Blue', description: null, recommended: 'Calm' }], answer }];
  const parent = await flow.work(await flow.task('Parent', { values }));
  const child = await flow.work(await flow.task('Child', { parentId: parent.id, values }), parent);
  const toUser = await flow.ask(child, 'user');
  await new TaskRequestService(flow.root).answer({ task: child.id, body: '1-Blue', question: toUser, opId: randomUUID() }, human, human);
  const toParent = await flow.ask(child);
  await flow.answer(child.id, toParent, parent);
  const withdrawn = await flow.ask(child);
  await flow.withdraw(child, withdrawn);
  const stopped = await flow.ask(child);
  await flow.person(child.id, 'held');
  await flow.person(child.id, 'stopped');
  flow.end(child, 'cancelled');
  for (const action of ['archive', 'restore'] as const)
    await flow.commands.lifecycle({ id: child.id, action, expectedTaskHash: (await flow.get(child.id)).hash });

  flow.store(({ connection: db }) => {
    const events = [...recentTaskEvents(db, flow.project, '1970-01-01T00:00:00Z', '2099-01-01T00:00:00Z')].reverse();
    const received = (on: AutomationConfig['on']) => events.filter(event => event.fields['task.id'] === child.id && matches(db, on, event))
      .map(event => programTaskEvent(on, event)!);
    const changed = received({ event: 'task.changed',
      where: { type: ['created', 'held', 'released', 'archived', 'restored', 'question_closed'] } });
    assert.deepEqual(changed.map(event => event.kind === 'task.changed' && [event.type, event.question?.id, event.question?.state]), [
      ['created', undefined, undefined], ['question_closed', withdrawn, 'withdrawn'],
      ['held', undefined, undefined], ['question_closed', stopped, 'expired'],
      ['archived', undefined, undefined], ['restored', undefined, undefined]]);
    assert.equal(new Set(changed.map(event => event.ref)).size, changed.length);
    const messages = (where: Extract<AutomationConfig['on'], { event: 'task.message' }>['where']) =>
      received({ event: 'task.message', where }).map(event => event.kind === 'task.message' && event.question);
    const question = { title: 'Which way?', askedTo: null };
    assert.deepEqual(messages({ by: 'ai', type: 'question', askedTo: 'user' }),
      [{ ...question, id: toUser, state: 'open', items: items(null) }]);
    assert.deepEqual(messages({ by: 'human', type: 'answer' }),
      [{ ...question, id: toUser, state: 'answered', items: items({ kind: 'choice', choice: 'Blue' }) }]);
    assert.deepEqual(messages({ by: 'ai', type: 'answer', askedTo: 'task' }),
      [{ ...question, id: toParent, askedTo: parent.id, state: 'answered', items: items({ kind: 'unmatched', choice: null }) }]);
  });
});
