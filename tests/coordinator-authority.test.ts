import { tryLock } from '@alpacawork/core';
import { constants, closeSync } from 'node:fs';
import { RUN_FILES } from '@alpacawork/contract/run';
import { openRunFile } from '@alpacawork/backend/test-dist/runs/files.js';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { questionsOf } from '@alpacawork/raw';
import { resultsOf } from '@alpacawork/backend/test-dist/coordinator/messages.js';
import { ControlStore } from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { decideTask } from '@alpacawork/backend/test-dist/control/task-decide.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { ControlTaskStore } from '@alpacawork/backend/test-dist/control/task-store.js';
import { reconcileLinks } from './return-handling.fixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { setupReview } from './review.fixture.ts';
import { askUser, call, callerWorkspace, codexConversation, NO_AGENT_CONFIG, run } from './coordinator-caller.fixture.ts';

// The outside coordinator needs no hook registration. Optional quote text records the user's decision;
// the server separately retains question IDs, current review Run references, hashes and placement revisions.
const conversation = 'coordinator-authority';
const asCoordinator = codexConversation(conversation);
/** The quote on a Task's newest record, as stored; a write's receipt carries no History. */
const quoteOf = async (root: string, task: { id: string }) => (await new ControlTaskStore(root).get(task.id)).meta.log.at(-1)?.actor.quote;

const reviewActions = {
  stop: 'Stop it because it is no longer needed',
  revise: 'Add an explanation and revise it',
} as const;
for (const [action, words] of Object.entries(reviewActions)) {
  test(`the coordinator quoting the user can ${action} a review`, async t => {
    const h = await setupReview(t, { userRequested: true });
    // Never launch an installed agent in this authority check.
    writeFileSync(join(h.root, 'config.yaml'), NO_AGENT_CONFIG);
    const { url } = await h.start();

    const instruction = join(h.root, 'decision.md');
    writeFileSync(instruction, 'Coordinator decision');
    const versions = ['--expected-task-hash', h.expectedTaskHash,
      '--expected-placement-revision', String(h.expectedPlacementRevision)];
    const args = action === 'revise'
      ? ['task', 'request', '--task', h.task.id, '--instruction-file', instruction, '--new-conversation',
        ...versions]
      : ['task', 'report', '--task', h.task.id, '--state', 'stopped', '--expected-task-hash', h.expectedTaskHash];
    const result = await call(url, [...args, '--quote', words], asCoordinator);
    assert.deepEqual(await quoteOf(h.root, result.task), words);
    if (action === 'revise') assert.ok(result.outcome.request, JSON.stringify(result));
    else assert.equal((await call(url, ['task', 'get', '--task', h.task.id])).task.state, 'stopped');
  });
}

test('the coordinator quoting the user answers the user\'s question', async t => {
  const w = callerWorkspace(t);
  const asked = await askUser(w.root, w.project, 'codex');
  const url = await w.start();
  const words = 'I choose option A';

  const shown = await call(url, ['task', 'get', '--task', asked.task]);
  const owner = shown.agents.find((agent: { active: boolean; responsible: boolean }) => agent.active && agent.responsible);
  assert.ok(owner);
  const result = await call(url, ['task', 'answer', '--task', asked.task, '--question', asked.question,
    '--instruction-file', w.file('answer.md', 'Option A'), '--quote', words], asCoordinator);
  assert.equal(result.outcome.kind, 'answered');
  assert.deepEqual(await quoteOf(w.root, result.task), words);
  assert.deepEqual((await call(url, ['task', 'get', '--task', asked.task, '--include', 'closedQuestions'])).questions.map(q=>q.state), ['answered']);
});

test('relaying a screen answer records the user as its source without scanning all Runs', async t => {
  const w = callerWorkspace(t);
  const asked = await askUser(w.root, w.project, 'codex');
  const screen = w.screenRun({ words: 'I choose option A', session: 'answer-screen', agent: 'codex', answers: [asked] });
  // A connection keeps the prepare it was opened with, so watch before the server opens one.
  const plan: string[] = [], prepare = DatabaseSync.prototype.prepare;
  const hook = t.mock.method(DatabaseSync.prototype, 'prepare', function(this: DatabaseSync, sql: string) {
    if (sql.includes("'$.message.answers'") && sql.includes('JOIN runs')) {
      plan.push(...prepare.call(this, 'EXPLAIN QUERY PLAN ' + sql).all(screen.requestId).map(row => String(row.detail)));
    }
    return prepare.call(this, sql);
  });
  const url = await w.start();
  await w.startScreenRun(url, screen);

  try {
    const result = await call(url, ['task', 'answer', '--task', asked.task, '--question', asked.question,
      '--instruction-file', w.file('answer.md', 'Option A'), '--source-request', screen.requestId], screen.env);
    assert.equal(result.outcome.kind, 'answered');
    const answer = (await new ControlTaskStore(w.root).get(asked.task)).meta.log.find(entry => entry.id === result.outcome.opId);
    assert.equal(answer?.answerParts?.source, 'user');
  } finally { hook.mock.restore(); }
  t.diagnostic(plan.join('\n'));
  assert.ok(plan.some(detail => /\bSEARCH r\b/.test(detail)), 'the answer lookup must seek the matching Run');
});

// A coordinator stops the Task for a stop, and may send an answer on as a new instruction: either closes the question.
test('a question closed by carrying out its screen answer keeps what the person chose', async t => {
  const w = callerWorkspace(t);
  const stopped = await askUser(w.root, w.project, 'codex'), resumed = await askUser(w.root, w.project, 'codex');
  const unasked = await askUser(w.root, w.project, 'codex');
  const screen = w.screenRun({ words: `${stopped.task}（Old plan） 1-stop ${resumed.task}（Next plan） 1-other Use the third plan`,
    session: 'closing-screen', agent: 'codex', answers: [stopped, resumed] });
  const url = await w.start();
  await w.startScreenRun(url, screen);
  const task = async (id: string) => (await call(url, ['task', 'get', '--task', id], screen.env));
  const stop = async (id: string) => call(url, ['task', 'report', '--task', id, '--state', 'stopped',
    '--expected-task-hash', (await task(id)).task.hash], screen.env);
  await stop(stopped.task);
  await stop(unasked.task);
  const { task: { hash }, agents } = await task(resumed.task);
  await call(url, ['task', 'request', '--task', resumed.task, '--instruction-file', w.file('request.md', 'Follow the third plan'),
    '--expected-task-hash', hash, '--expected-placement-revision', String(agents.find((agent: { responsible: boolean }) => agent.responsible).revision)], screen.env);

  const closing = async (asked: { task: string; question: string }) => {
    const { closing } = questionsOf((await new ControlTaskStore(w.root).get(asked.task)).meta.log).find(each => each.asked.id === asked.question)!;
    return { kind: closing?.kind, question: closing?.questionId, parts: closing?.answerParts };
  };
  const chose = (kind: string, words: boolean) => ({ source: 'user', items: [{ n: 1, kind, words }], words });
  assert.deepEqual(await closing(stopped), { kind: 'reported', question: stopped.question, parts: chose('stop', false) });
  assert.deepEqual(await closing(resumed), { kind: 'question_withdrawn', question: resumed.question, parts: chose('other', true) });
  assert.deepEqual(await closing(unasked), { kind: 'reported', question: undefined, parts: undefined }, 'a stop the message did not choose keeps no answer');

  const writes = (() => {
    const store = new ControlStore(w.root);
    try { return store.write(db => resultsOf(db, [screen.requestId])); } finally { store.close(); }
  })().get(screen.requestId)!.writes;
  assert.deepEqual(writes.filter(write => write.parts).map(write => [write.question, write.parts![0]!.kind]),
    [[stopped.question, 'stop'], [resumed.question, 'other']]);
  const views = await Promise.all([stopped, resumed].map(async asked => await (await fetch(new URL('/api/task/view?task=' + asked.task, url))).json() as
    { questions: { state: string; answer?: { kind: string }[] }[] }));
  assert.deepEqual(views.map(view => view.questions.map(question => [question.state, question.answer?.[0]?.kind])),
    [[['expired', 'stop']], [['withdrawn', 'other']]]);
});

// The same explicit confirmation must reach ReviewService before and after a newer Run starts.
test('a coordinator confirms the shown Run or receives a target conflict, never an owner-only done error', async t => {
  const h = await setupReview(t, { userRequested: true });
  writeFileSync(join(h.root, 'config.yaml'), NO_AGENT_CONFIG);
  let url: string;
  const words = 'Approve the result I saw';
  const confirm = (hash = h.expectedTaskHash, extra: string[] = []) => run(url, ['task', 'decide', '--task', h.task.id,
    '--decision', 'adopted', '--result', h.reviewRun, '--expected-task-hash', hash,
    '--expected-placement-revision', String(h.expectedPlacementRevision), ...extra], asCoordinator);
  const refused = async (hash: string, code: string, reason: string) => {
    const before = await call(url, ['task', 'get', '--task', h.task.id, '--log', '100']);
    const result = await confirm(hash, ['--quote', words]);
    assert.notEqual(result.code, 0);
    const error = JSON.parse(result.stderr).error;
    assert.deepEqual([error.code, error.reason.kind], [code, reason]);
    assert.deepEqual(await call(url, ['task', 'get', '--task', h.task.id, '--log', '100']), before);
  };
  // Accepted ordinary instruction, not started: the original submission is superseded already.
  const { outcome: { request } } = await new TaskRequestService(h.root).request({ task: h.task.id,
    body: 'Additional correction', opId: randomUUID(), newConversation: true,
    expectedTaskHash: h.expectedTaskHash, expectedPlacementRevision: h.expectedPlacementRevision },
  { kind: 'human' }, { kind: 'human' });
  const tasks = new ControlTaskStore(h.root);
  const direct = (hash: string) => decideTask(h.root, { task: h.task.id, decision: 'adopted',
    result: h.reviewRun, expectedTaskHash: hash,
    expectedPlacementRevision: h.expectedPlacementRevision }, randomUUID(), { kind: 'human' }, { kind: 'human' });
  await assert.rejects(direct(h.expectedTaskHash), { code: 'conflict' });
  await assert.rejects(direct((await tasks.get(h.task.id)).hash), { code: 'conflict' });
  const store = new RunStore(h.root, { busyTimeoutMs: 1000 });
  store.prepareFolder(request.runId);
  const lock = openRunFile(store.folder(request.runId), RUN_FILES.managerLock, constants.O_RDWR | constants.O_CREAT);
  assert.equal(tryLock(lock), true);
  try {
    store.write(tx => tx.update({ ...tx.get(request.runId)!, state: 'running', started_at: new Date().toISOString() }));
    reconcileLinks(h.root, h.project);
    assert.equal((await tasks.get(h.task.id)).meta.state, 'doing');
    url = (await h.start()).url;

    await refused(h.expectedTaskHash, 'conflict', 'task_changed_reload_before_review');
    await refused((await tasks.get(h.task.id)).hash, 'conflict', 'task_not_waiting_for_review');
    const unquoted = await confirm();
    assert.equal(JSON.parse(unquoted.stderr).error.code, 'conflict', 'quote does not affect review version checks');
    const caller = { kind: 'run', runId: request.runId, placementId: h.placement.id,
      taskId: h.task.id, role: 'owner', responsible: true } as const;
    await new TaskReportService(h.root).report({ task: h.task.id, state: 'done', title: 'Corrected result', description: 'The correction is complete.', opId: randomUUID(),
      expectedTaskHash: (await tasks.get(h.task.id)).hash }, { kind: 'placement', placementId: h.placement.id }, caller);
    store.write(tx => tx.finish({ ...tx.get(request.runId)!, state: 'succeeded', ended_at: new Date().toISOString() },
      { state: 'present', text: 'Corrected result' }));
    reconcileLinks(h.root, h.project);
    await refused((await tasks.get(h.task.id)).hash, 'conflict', 'review_run_not_current_completed_head');
  } finally { closeSync(lock); store.close(); }
});

test('a confirmation stays idempotent over the real CLI after approval, while a fresh stale decision conflicts', async t => {
  const h = await setupReview(t, { userRequested: true });
  writeFileSync(join(h.root, 'config.yaml'), NO_AGENT_CONFIG);
  const { url } = await h.start();
  const words = 'Confirm this result';

  const args = ['task', 'decide', '--task', h.task.id, '--decision', 'adopted', '--result', h.reviewRun,
    '--expected-task-hash', h.expectedTaskHash, '--expected-placement-revision', String(h.expectedPlacementRevision),
    '--quote', words];
  const opId = randomUUID();
  const first = await call(url, [...args, '--op-id', opId], asCoordinator);
  assert.equal(first.task.state, 'done');
  assert.deepEqual(await quoteOf(h.root, first.task), words);
  assert.deepEqual(await call(url, [...args, '--op-id', opId], asCoordinator), first);
  const stale = await run(url, args, asCoordinator);
  assert.equal(JSON.parse(stale.stderr).error.code, 'conflict');
  // Holding a finished task cannot reinterpret an explicit old confirmation as restoring done.
  const held = await call(url, ['task', 'report', '--task', h.task.id, '--state', 'held',
    '--expected-task-hash', first.task.hash]);
  const result = await run(url, args.map(value => value === h.expectedTaskHash ? held.task.hash : value), asCoordinator);
  assert.equal(JSON.parse(result.stderr).error.reason.kind, 'task_not_waiting_for_review');
  assert.equal((await call(url, ['task', 'get', '--task', h.task.id])).task.state, 'held');
});
