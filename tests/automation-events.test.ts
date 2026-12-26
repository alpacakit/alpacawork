import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { BundleEngine } from '@alpacawork/backend/test-dist/automations/bundle-engine.js';
import { bundleEventCandidates, bundleEventChoice, bundleRecordMatch, bundleTrialCandidates } from '@alpacawork/backend/test-dist/automations/bundle-events.js';
import { bundleRunsPage } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { bundleNowRead, bundleNowWrite } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { taskRecords } from '@alpacawork/backend/test-dist/automations/bundle-task-reads.js';
import { bundleLifecycle, createBundleAutomation, prepareAutomationVersion } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { readTaskEventReference, readTaskEvents, recentTaskEvents, type TaskEvent } from '@alpacawork/backend/test-dist/automations/events.js';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { taskEventTail } from '@alpacawork/backend/test-dist/control/task-history.js';
import { comment } from '@alpacawork/backend/test-dist/control/task-questions.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { automationTaskEvents, type ProgramAutomationOn, type ProgramTrigger } from '@alpacawork/contract/automation-program';
import { assignResponsible } from './helpers/control-fixture.ts';
import { taskFlow } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;
const coordinator = { kind: 'main', provider: 'codex', conversationId: 'synthetic' } as const;
type Flow = Awaited<ReturnType<typeof taskFlow>>;

/** Every record so far, oldest first, each with the events it is read as. */
const recordsOf = (db: DatabaseSync): TaskEvent[][] =>
  Array.from({ length: taskEventTail(db) }, (_, index) => readTaskEvents(db, index + 1));
/** The events that start `on`, in the order they happened: at most one a record. */
const started = (db: DatabaseSync, on: ProgramAutomationOn, records = recordsOf(db)) => records.flatMap(events => {
  const found = bundleRecordMatch(db, on, events, null, new Date());
  return found.match === 'match' ? [found.event] : [];
});
const says = (flow: Flow, taskId: string, hash: string, actor: Parameters<typeof comment>[1]['actor'], runId: string | null = null, title = 'A note') =>
  withControlWrite(flow.root, tx => comment(tx, { actor, runId: runId as never, taskId, opId: randomUUID(), expectedTaskHash: hash, title }));

test('what people, AIs and automations do to a task is read as every event of the table, with who did it', async t => {
  const flow = await taskFlow(t);
  const hash = async (id: string) => (await flow.get(id)).hash;
  const values = { decide: [{ decide_kind: 'choose', decide_question: 'Which color?', decide_choices: [
    { decide_choice: 'Red', decide_choice_detail: 'Warm' }, { decide_choice: 'Blue', decide_choice_recommended: 'Calm' }] }] };
  const parent = await flow.work(await flow.task('Parent', { values, userRequested: true }));
  const child = await flow.work(await flow.task('Child', { parentId: parent.id, values }), parent);
  await flow.report(child, 'doing');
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
    await flow.commands.lifecycle({ id: child.id, action, expectedTaskHash: await hash(child.id) });

  await says(flow, parent.id, await hash(parent.id), human);
  await says(flow, parent.id, await hash(parent.id), coordinator);
  await says(flow, parent.id, await hash(parent.id), { kind: 'placement', placementId: parent.placementId }, parent.runId);
  await says(flow, parent.id, await hash(parent.id), { kind: 'automation', automationId: 'A1', revision: 1, runNumber: 1 });
  const reviewed = await flow.work(await flow.task('Reviewed', { userRequested: true }));
  await flow.report(reviewed, 'done');
  flow.end(reviewed);
  const back = randomUUID();
  await new TaskRequestService(flow.root).request({ task: reviewed.id, opId: back, expectedTaskHash: await hash(reviewed.id),
    expectedPlacementRevision: flow.store(store => store.getPlacement(reviewed.placementId)!.revision), body: 'Change the color.' }, human, human);
  const again = { ...reviewed, runId: flow.store(store => store.getRequest(back)!.runId!) };
  flow.start(again);
  await flow.person(reviewed.id, 'held');
  await flow.person(reviewed.id, 'doing');
  await flow.report(again, 'done');
  flow.end(again);
  await flow.confirm(reviewed.id, again.runId);
  const failing = await flow.work(await flow.task('Failing'));
  flow.end(failing, 'failed');

  flow.store(({ connection: db }) => {
    const records = recordsOf(db), events = records.flat().map(({ event }) => event);
    const seen = new Set(events.map(event => `${event.kind}.${event.action}`));
    assert.deepEqual([...seen].sort(), Object.entries(automationTaskEvents)
      .flatMap(([kind, actions]) => Object.keys(actions).map(action => `${kind}.${action}`)).sort());
    for (const event of events)
      assert.ok((automationTaskEvents as unknown as Record<string, Record<string, { by: string[] }>>)[event.kind]![event.action]!.by.includes(event.by.kind),
        `${event.kind}.${event.action} by ${event.by.kind}`);
    for (const of of records) assert.equal(new Set(of.map(({ event }) => event.kind)).size, of.length);

    const owner = { kind: 'ai', role: 'owner', taskId: parent.id }, childOwner = { ...owner, taskId: child.id }, maker = { ...owner, taskId: reviewed.id };
    assert.deepEqual(started(db, { event: 'request', where: { by: ['user', 'ai'], to: 'owner' } }, records)
      .map(event => [event.task.id, event.by, event.description]), [
      [parent.id, { kind: 'user' }, 'Do the work'], [child.id, owner, 'Do the work'],
      [reviewed.id, { kind: 'user' }, 'Do the work'], [failing.id, { kind: 'user' }, 'Do the work']]);
    assert.deepEqual(started(db, { event: 'comment', where: { includeAutomated: true } }, records).map(event => event.by),
      [{ kind: 'user' }, { kind: 'coordinator' }, owner, { kind: 'automation', automationId: 'A1' }]);
    assert.equal(started(db, { event: 'comment' }, records).length, 3);
    assert.deepEqual(started(db, { event: 'comment', where: { role: 'owner' } }, records).map(event => event.by), [owner]);
    assert.deepEqual(started(db, { event: 'report', where: { action: ['progress', 'done', 'accepted', 'sent_back'] } }, records)
      .map(event => [event.action, event.by, event.description]), [
      ['progress', childOwner, 'The work is doing.'], ['done', maker, 'The work is done.'], ['sent_back', { kind: 'user' }, 'Change the color.'],
      ['done', maker, 'The work is done.'], ['accepted', { kind: 'user' }, '']]);
    assert.deepEqual(started(db, { event: 'task', where: { action: 'doing', from: ['waiting', 'stopped'], userRequestedOnly: true } }, records)
      .map(event => event.kind === 'task' && event.change), [{ from: 'waiting', to: 'doing' }]);
    assert.deepEqual(started(db, { event: 'task', where: { action: ['created', 'held', 'unheld', 'archived', 'restored'] } }, records)
      .filter(event => event.task.id === child.id).map(event => event.kind === 'task' && [event.action, event.change]),
    [['created', null], ['held', null], ['archived', null], ['restored', null]]);

    const items = (answer: object | null) => [{ kind: 'choose', text: 'Which color?', note: null, stop: null, choices: [
      { name: 'Red', description: 'Warm', recommended: null }, { name: 'Blue', description: null, recommended: 'Calm' }], answer }];
    const asked = started(db, { event: 'question', where: { action: 'asked', askedTo: 'user', contains: 'Which color?' } }, records)[0]!;
    assert.ok(asked.kind === 'question');
    assert.deepEqual(asked.question, { id: toUser, title: 'Which way?', askedTo: { kind: 'user' }, state: 'open', decision: null, items: items(null) });
    assert.deepEqual(started(db, { event: 'question', where: { action: ['answered', 'closed'] } }, records).map(event => event.kind === 'question'
      && [event.action, event.by, event.question.id, event.question.askedTo.kind, event.question.state, event.question.items[0]!.answer]), [
      ['answered', { kind: 'user' }, toUser, 'user', 'answered', { kind: 'choice', choice: 'Blue' }],
      ['answered', owner, toParent, 'task', 'answered', { kind: 'unmatched', choice: null }],
      ['closed', childOwner, withdrawn, 'task', 'withdrawn', null],
      ['closed', { kind: 'user' }, stopped, 'task', 'expired', null]]);
  });
});

test('the records a program reads are the events they were, and a record that changed nothing is neither', async t => {
  const flow = await taskFlow(t);
  const parent = await flow.work(await flow.task('Parent'));
  const child = await flow.work(await flow.task('Child', { parentId: parent.id }), parent);
  await flow.report(child, 'doing');
  await flow.report(child, 'done');
  flow.end(child);
  // Stopping a finished child leaves it done.
  await new TaskReportService(flow.root).report({ task: child.id, state: 'stopped', title: 'No longer needed', description: 'Stop.', opId: randomUUID(),
    expectedTaskHash: (await flow.get(child.id)).hash }, { kind: 'placement', placementId: parent.placementId },
  { kind: 'run', runId: parent.runId as never, placementId: parent.placementId, taskId: parent.id, role: 'owner', responsible: true });
  flow.store(({ connection: db }) => {
    const id = String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(child.id)!.id);
    const events = recordsOf(db).flat().map(({ event }) => event).filter(event => event.task.id === child.id);
    const read = taskRecords(db, id).reverse();
    assert.deepEqual(read.map(({ event, action, by }) => [event, action, by.kind]),
      [['request', 'sent', 'ai'], ['report', 'progress', 'ai'], ['report', 'done', 'ai']]);
    for (const { at, event, action } of read) assert.ok(events.some(each => each.at === at && each.kind === event && each.action === action));
  });
});

test('an event keeps the task and the words as the record left them, and its references stay in the project', async t => {
  const flow = await taskFlow(t);
  const seat = await flow.work(await flow.task('Original title', { userRequested: true }));
  await flow.report(seat, 'done');
  flow.end(seat);
  await flow.person(seat.id, 'held');
  await flow.person(seat.id, 'waiting');
  await flow.confirm(seat.id, seat.runId);
  await flow.commands.update({ id: seat.id, title: 'Updated title', userRequested: false,
    expectedTaskHash: (await flow.get(seat.id)).hash });
  const accepted = (await flow.get(seat.id)).meta.log.find(entry => entry.kind === 'review_approved')!;
  flow.store(({ connection: db }) => {
    const events = readTaskEventReference(db, flow.project, accepted.id);
    assert.deepEqual(events.map(({ event }) => [event.kind, event.action]), [['task', 'done'], ['report', 'accepted']]);
    const { event } = events[0]!;
    assert.deepEqual(event.task, { id: seat.id, title: 'Updated title', state: 'done', userRequested: true, origin: null,
      projectId: flow.project, parentId: null });
    assert.deepEqual(event.kind === 'task' && event.change, { from: 'waiting', to: 'done' });
    assert.deepEqual(readTaskEventReference(db, 'P999', accepted.id), []);
  });
});

test('an AI keeps the role it had on its own task when the event happened', async t => {
  const flow = await taskFlow(t);
  const task = await flow.task('Shared work');
  const owner = await flow.work(task);
  const placements = new PlacementCommands(flow.root);
  const { placement: member } = await placements.placeMember({ taskId: task.id, profileKey: 'fake',
    expectedTaskHash: (await flow.get(task.id)).hash, expectedResponsibleRevision: flow.store(store => store.getPlacement(task.placementId)!.revision) }, human);
  const ask = async () => new TaskRequestService(flow.root).request({ task: task.id, agent: member.id, body: 'Look into it', opId: randomUUID(),
    expectedTaskHash: (await flow.get(task.id)).hash, expectedPlacementRevision: flow.store(store => store.getPlacement(member.id)!.revision) },
  { kind: 'placement', placementId: owner.placementId },
  { kind: 'run', runId: owner.runId, placementId: owner.placementId, taskId: task.id, role: 'owner', responsible: true });
  await ask();
  await says(flow, task.id, (await flow.get(task.id)).hash, { kind: 'placement', placementId: member.id });
  const read = () => flow.store(({ connection: db }) => [
    started(db, { event: 'request', where: { by: 'ai', to: 'member' } }).map(event => event.kind === 'request' && [event.by, event.request.to]),
    started(db, { event: 'comment', where: { role: 'member' } }).map(event => event.by),
  ]);
  const before = read();
  assert.deepEqual(before, [[[{ kind: 'ai', role: 'owner', taskId: task.id }, 'member']], [{ kind: 'ai', role: 'member', taskId: task.id }]]);

  flow.end(owner);
  await placements.setResponsible({ taskId: task.id, placementId: member.id, expectedTaskHash: (await flow.get(task.id)).hash,
    expectedPlacementRevision: flow.store(store => store.getPlacement(member.id)!.revision) }, human);
  await says(flow, task.id, (await flow.get(task.id)).hash, { kind: 'placement', placementId: member.id });
  assert.deepEqual(read(), before);
  flow.store(({ connection: db }) => assert.deepEqual(started(db, { event: 'comment', where: { role: 'owner' } }).map(event => event.by),
    [{ kind: 'ai', role: 'owner', taskId: task.id }]));
});

test('what an automation made starts nothing unless it is included, even after a move', async t => {
  const flow = await taskFlow(t);
  const automated = withControlWrite(flow.root, tx => ControlTaskCommands.createAutomationTask(tx, {
    project: flow.project, title: 'Automation task', awaitReview: false,
    origin: { automationId: 'A1', revision: 1, runNumber: 1, name: 'Example automation' },
  }));
  await assignResponsible(flow.root, await flow.get(automated.id), 'fake');
  const child = await flow.task('Descendant', { parentId: automated.id });
  await flow.commands.move({ id: child.id, parentId: flow.project, expectedTaskHash: (await flow.get(child.id)).hash });
  const asked = await flow.ask(await flow.work(child));
  flow.store(({ connection: db }) => {
    const record = [readTaskEventReference(db, flow.project, asked)];
    assert.equal(started(db, { event: 'question', where: { action: 'asked' } }, record).length, 0);
    assert.equal(started(db, { event: 'question', where: { action: 'asked', includeAutomated: true } }, record).length, 1);
    assert.deepEqual(started(db, { event: 'task', where: { action: 'created', by: 'automation', includeAutomated: true } })
      .map(event => [event.task.id, event.by]), [[automated.id, { kind: 'automation', automationId: 'A1' }]]);
  });
});

test('Run lifecycle and requests enter the same ordered stream and can be tried by reference', async t => {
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
  flow.store(({ connection: db }) => {
    const events = recordsOf(db).flat();
    const changes = events.filter(({ event }) => event.kind === 'run');
    assert.deepEqual(changes.map(({ event }) => event.ref), [
      first.runId + '.running', first.runId + '.succeeded', parent.runId + '.running',
      failed.runId + '.running', failed.runId + '.failed', parent.runId + '.stopped',
    ]);
    const run = (index: number) => { const { event } = changes[index]!; assert.ok(event.kind === 'run'); return event; };
    assert.deepEqual([run(0).action, run(0).description, run(0).run.endedAt], ['started', 'Do the work', null]);
    assert.deepEqual([run(1).description, run(1).run.id], ['done', first.runId]);
    assert.deepEqual([run(4).run.reason, run(4).description], ['exit', '']);
    const requests = events.filter(({ event }) => event.kind === 'request');
    assert.ok(requests[0]!.sequence < changes[0]!.sequence);
    assert.ok(changes[0]!.sequence < requests[1]!.sequence);

    const config = { on: { event: 'run', where: { action: ['failed', 'stopped'], role: 'owner' } } } as const;
    const candidates = bundleEventCandidates(db, flow.root, config as never, flow.project, null, now);
    assert.deepEqual(candidates.map(event => event.ref), [parent.runId + '.stopped', failed.runId + '.failed']);
    assert.deepEqual(bundleEventChoice(db, flow.root, config as never, flow.project, null, { event: candidates[1]!.ref }, now), candidates[1]);
    assert.deepEqual(readTaskEventReference(db, 'P999', candidates[1]!.ref), []);
  });
});

test('one record starts an automation once, with the first event in the order written', async t => {
  const flow = await taskFlow(t);
  const version = prepareAutomationVersion(flow.root, [{ path: 'main.ts', source: `
    export const config = { on: [
      { event: 'report', where: { action: 'accepted' } },
      { event: 'task', where: { action: 'done' } },
      { event: 'report', where: { action: 'done' } },
    ], limits: { perDay: 5 } };
    /** Report the completion. */
    export function run() { return { summary: 'Completed' }; }
  ` }]);
  const active = bundleNowWrite(flow.root, db => {
    const now = new Date();
    const { automation } = createBundleAutomation(db, flow.project, 'Read completions', version, human, now.toISOString(), 'Synthetic setup');
    return bundleLifecycle(db, flow.root, automation, { kind: 'enabled' }, 'Synthetic setup', human, now);
  });
  const seat = await flow.work(await flow.task('Finish this task'));
  await flow.report(seat, 'done');
  flow.end(seat);
  const engine = new BundleEngine(flow.root, async work => work(), () => {});
  t.after(() => engine.close());
  await engine.scan();
  bundleNowRead(flow.root, db => {
    const { runs } = bundleRunsPage(db, { automation: active, task: seat.id, scope: null, limit: 5 });
    // The report made the task done: one record with both, and the state is written first.
    assert.deepEqual(runs.map(run => [run.event.kind, run.event.action]), [['task', 'done']]);
    const [candidate, ...more] = bundleEventCandidates(db, flow.root, version.config, flow.project, active, new Date());
    assert.deepEqual([candidate!.ref, candidate!.kind, more.length], [runs[0]!.event.ref, 'task', 0]);
  });
});

test('an event whose skills may still arrive holds the ones written after it, then gives way to them', async t => {
  const flow = await taskFlow(t);
  const seat = await flow.work(await flow.task('Uses a skill'));
  await flow.report(seat, 'done');
  const at = Date.now();
  const skilled: ProgramTrigger = { event: 'task', where: { action: 'done', skills: ['checks'] } };
  flow.store(({ connection: db }) => {
    const record = recordsOf(db).find(events => events.some(({ event }) => event.kind === 'report'))!;
    const match = (on: ProgramAutomationOn, after: number) => bundleRecordMatch(db, on, record, 0, new Date(at + after));
    const both: ProgramAutomationOn = [skilled, { event: 'report', where: { action: 'done' } }];
    assert.deepEqual(match(both, 0), { match: 'pending' });
    const later = match(both, 61_000);
    assert.deepEqual([later.match, 'event' in later && later.event.kind], ['match', 'report']);
    assert.equal(match(skilled, 61_000).match, 'unavailable');
  });
});

test('trial choices leave out words nothing matches on', async t => {
  const flow = await taskFlow(t);
  const seat = await flow.work(await flow.task('Question task', {
    values: { decide: [{ decide_kind: 'choose', decide_question: 'Question option text' }] },
  }));
  const asked = await flow.ask(seat);
  await flow.answer(seat.id, asked);
  const now = new Date();
  flow.store(({ connection: db }) => {
    const events = [...recentTaskEvents(db, flow.project, '1970-01-01T00:00:00Z', '2099-01-01T00:00:00Z',
      { kinds: ['question'], matchWords: false })].flat();
    assert.deepEqual(events.map(({ event, description }) => [event.kind, event.description, description]),
      [['question', '', ''], ['question', '', '']]);
    const trial = bundleTrialCandidates(db, flow.root, { on: { event: 'question', where: { action: 'answered', by: 'user' } } },
      flow.project, null as unknown as Parameters<typeof bundleTrialCandidates>[4], now);
    assert.equal(trial.candidates.length, 1);
    assert.equal(trial.example && 'description' in trial.example ? trial.example.description : '', 'This way');
  });
});
