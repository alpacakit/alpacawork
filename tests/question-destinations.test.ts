/** Real CLI/API questions keep their original identity while the human reads them at the project-direct Task. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { taskFlow, type Seat } from './task-flow.fixture.ts';
import { call, run, textFile } from './helpers/cli-session.ts';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { ReturnRouter } from '@alpacawork/backend/test-dist/control/return-router.js';
import { laterInstructionsFrom, summarizeTaskLog } from '@alpacawork/backend/test-dist/analysis/rules.js';
import { returnsAt, TaskTransition, withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { returnIdOf } from '@alpacawork/backend/test-dist/control/return-rules.js';
import { returnLines, returnLinesOf } from '@alpacawork/backend/test-dist/control/return-lines.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { readControlTree } from './helpers/control-tree.ts';
import { readWorkspaceProjection } from './helpers/workspace-projection.ts';
import { deriveEvents, pushSettings } from './helpers/push-events.ts';
import { taskProjectedViewSchema } from '@alpacawork/contract/control';
import { taskTurnsSchema } from '@alpacawork/contract';
import { analysisFindingsViewSchema, analysisTraceViewSchema, analysisTurnsListSchema, analysisTurnDetailSchema, analysisUnitValuesSchema } from '@alpacawork/contract/analysis';
import { AnalysisTurnReader } from '@alpacawork/backend/test-dist/analysis/turn-reads.js';
import { POLL_INTERVAL_MS } from '@alpacawork/backend/test-dist/poll-interval.js';
import { withFrozenReads } from '@alpacawork/backend/test-dist/receiver/frozen-records.js';

async function fixture(t: Parameters<typeof taskFlow>[0]) {
  let cleanup!: () => void;
  let close: (() => Promise<void>) | undefined;
  const f = await taskFlow({ after: fn => { cleanup = fn; } });
  t.after(async () => { try { await close?.(); } finally { cleanup(); } });
  const top = await f.task('Top'), parent = await f.work(top);
  const child = await f.task('Child', { parentId: top.id });
  const owner = await f.work(child, parent);
  const leaf = await f.task('AI-created leaf', { parentId: child.id });
  const worker = await f.work(leaf, owner);
  const interval = globalThis.setInterval;
  globalThis.setInterval = ((callback: Parameters<typeof setInterval>[0], ms?: number, ...args: unknown[]) =>
    interval(callback, ms === POLL_INTERVAL_MS ? 3_600_000 : ms, ...args)) as typeof setInterval;
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer(f.root, 0); } finally { globalThis.setInterval = interval; }
  close = () => server.close();
  const env = (seat: Seat) => ({ ALPACAWORK_RUN: seat.runId, ALPACAWORK_RUN_TOKEN: issueRunCredential(f.root, seat.runId) });
  const current = (id: string, ...options: string[]) => call(server.url, ['task', 'get', '--task', id, ...options]);
  const ask = async (seat: Seat, to?: string) => {
    const id = randomUUID();
    await call(server.url, ['task', 'report', '--task', seat.id, '--state', 'waiting',
      ...(to === undefined ? [] : ['--ask-to', to]), '--title', 'Choose', '--description-file', textFile('Please decide'), '--op-id', id,
      '--expected-task-hash', (await f.get(seat.id)).hash], env(seat));
    return id;
  };
  const requestArgs = async (task: string) =>
    ['task', 'request', '--task', task, '--instruction-file', textFile('Please revise the result.'),
      '--expected-task-hash', (await f.get(task)).hash, '--expected-placement-revision',
      String(f.store(store => store.readPlacements(reader => reader.responsiblePlacement(task)))!.revision)];
  const answerInputs = new Map<string, string[]>();
  const answer = async (task: string, question: string, seat?: Seat, op = randomUUID()) => {
    const args = answerInputs.get(op) ?? ['task', 'answer', '--task', task, '--question', question,
      '--instruction-file', textFile('Approved scope'), '--op-id', op];
    answerInputs.set(op, args);
    return call(server.url, args, seat ? env(seat) : {});
  };
  const receive = async (seat: Seat, cause: Parameters<typeof returnIdOf>[0]) => {
    f.end(seat);
    await new ReturnRouter(f.root).pass(undefined, { project: f.project });
    const runId = f.store(store => {
      const delivery = store.getReturn(returnIdOf(cause))?.deliveries.find(item => item.releasedAt === null);
      const id = delivery && store.getRequest(delivery.wakeRequestId)?.runId;
      assert.ok(id, 'The router admits a continuation carrying the return');
      store.write(tx => tx.update({ ...tx.get(id)!, pids: { manager: 1, agent: 2 } }));
      return id;
    });
    const next = { ...seat, runId };
    f.start(next);
    return next;
  };
  const view = async (task: string) => {
    const response = await fetch(new URL(`/api/task/view?task=${task}`, server.url));
    assert.equal(response.status, 200);
    return taskProjectedViewSchema.parse(await response.json());
  };
  const turns = async (task: string, ...keys: string[]) => {
    const url = new URL('/api/task/turns', server.url);
    url.search = new URLSearchParams({ task, turns: keys.join(',') }).toString();
    const response = await fetch(url);
    assert.equal(response.status, 200);
    return taskTurnsSchema.parse(await response.json()).turns;
  };
  const history = (id: string) => readWorkspaceProjection(f.root, projection => withFrozenReads(() => projection.history(id)));
  const refresh = () => readControlTree(f.root, { project: f.project });
  return { f, top, parent, child, owner, leaf, worker, server, env, current, ask, answer, requestArgs, receive, view, turns, history, refresh };
}

test('CLI requires a chosen recipient; Q1 to parent and Q2 to user retain separate answer authority and W3', async t => {
  const h = await fixture(t);
  await assert.rejects(h.ask(h.owner), { code: 'invalid_input' });
  assert.equal((await h.current(h.child.id)).questions.length, 0);
  const q1 = await h.ask(h.owner, h.top.id);
  const parent = await h.receive(h.parent, { causeLogId: q1, outcome: 'question' });
  const q2 = await h.ask(parent, 'user');
  assert.equal((await h.current(h.child.id)).questions[0].destination.taskId, h.top.id, 'userRequested does not choose the recipient');
  await assert.rejects(h.answer(h.child.id, q1), { code: 'forbidden' });
  const top = await h.view(h.top.id);
  assert.deepEqual(top.userQuestions?.map(q => [q.taskId, q.id]), [[h.top.id, q2]], 'Q1 is not a human question');
  await h.answer(h.top.id, q2);
  assert.equal((await h.current(h.child.id)).questions[0].id, q1, 'Q2 answer cannot close Q1');
  const answered = await h.answer(h.child.id, q1, parent);
  const parentView = await h.current(h.top.id);
  assert.deepEqual(parentView.answersGiven.map(({ answerId }: { answerId: string }) => answerId), [answered.outcome.opId]);
  assert.deepEqual(parentView.decisionsMade, []);
  const records = (await h.current(h.child.id, '--include', 'closedQuestions')).questions;
  assert.deepEqual(records.map(q=>q.state), ['answered']);
  const returns = h.f.store(store => store.readReturns());
  for (const [id, question] of [[h.top.id, q2], [h.child.id, q1]]) {
    const task = await h.f.get(id);
    const answer = task.meta.log.find(log => log.kind === 'answered' && log.questionId === question)!;
    assert.ok(returns.some(item => item.toTaskId === id && item.outcome === 'answer' && item.causeLogId === answer.id),
      'W3 notice is addressed to the original asking Task');
  }
});

test('a coordinator’s CLI answer records a send-back in History, follows its next Run and counts its cause once', async t => {
  const h = await fixture(t);
  const task = await h.f.task('Ready for feedback', { userRequested: true, values: {
    decide: [{ decide_kind: 'choose', decide_question: 'Choose a name' },
      { decide_kind: 'accept', decide_question: 'Use this layout?' }],
  } });
  const owner = await h.f.work(task), initial = h.f.run(owner).requestId;
  const otherQuestion = await h.f.ask(owner, 'user');
  const question = await h.ask(owner, 'user'), answerId = randomUUID();
  assert.deepEqual((await h.current(task.id, '--question', question)).question.items.map((item: { kind: string }) => item.kind), ['choose', 'accept']);
  const before = (await h.turns(task.id, initial))[initial]!;
  assert.deepEqual(before.verdicts, []);
  const body = textFile('Keep working on the layout.');
  const args = ['task', 'answer', '--question', question, '--instruction-file', body, '--op-id', answerId];
  const coordinator = { CODEX_THREAD_ID: 'synthetic-coordinator' };
  const missing = await run(h.server.url, [...args.slice(0, -1), randomUUID()], coordinator);
  assert.equal(missing.code, 2);
  assert.match(JSON.parse(missing.stderr).error.message, /still deciding.*also give --cause/);
  assert.deepEqual(JSON.parse(missing.stderr).error.reason,
    { kind: 'answer_decision_required', choices: 'adopted|fix|redo|dropped|later' });
  const note = 'The toolbar covers the title.';
  const flags = ['--decision', 'fix', '--cause', 'shortfall', '--aspects', 'look_feel', '--note'];
  const saved = await call(h.server.url, [...args, ...flags, note], coordinator);
  assert.equal(saved.outcome.kind, 'answered');
  assert.deepEqual((await call(h.server.url, [...args, ...flags, note], coordinator)).outcome, saved.outcome);
  await assert.rejects(call(h.server.url, [...args, ...flags, 'A different problem.'], coordinator), { code: 'idempotency_conflict' });
  const resumed = await h.receive(owner, { causeLogId: answerId, outcome: 'answer' });
  await h.f.report(resumed, 'done');
  h.f.end(resumed);
  const read = await h.current(task.id, '--include', 'reasons', '--log', '100');
  assert.equal(read.task.log.find((entry: { id: string }) => entry.id === answerId)?.actor.kind, 'main');
  assert.deepEqual(read.reasons.find((entry: { log: string }) => entry.log === answerId)?.taken,
    { code: 'fix', cause: 'shortfall', aspects: ['look_feel'], note, of: { request: initial, run: owner.runId, result: owner.runId } });
  assert.equal(read.reasons.find((entry: { log: string }) => entry.log === answerId)?.on, 'answer');
  const previous = (await h.turns(task.id, initial))[initial]!;
  assert.notEqual(previous.version, before.version);
  const [{ next: after, question: answeredQuestion, ...verdict }] = previous.verdicts;
  assert.deepEqual(verdict, { code: 'fix', cause: 'shortfall', aspects: ['look_feel'], note,
    at: read.task.log.find((entry: { id: string }) => entry.id === answerId).at, by: 'coordinator', origin: 'answer' });
  assert.deepEqual(answeredQuestion, { id: question, title: (await h.current(task.id, '--question', question)).question.title, askedTo: null });
  // The send-back was answered by the work its answer started: that work is the answer's own turn.
  assert.deepEqual([after?.later, after?.last.end, previous.verdicts.length], [true, 'reported', 1]);
  const followUp = read.task.log.find((entry: { runId?: string; title?: string }) => entry.runId === resumed.runId && entry.title === 'done report');
  assert.equal(after?.at, followUp.at);
  const grouped = analysisTurnsListSchema.parse(await call(h.server.url, ['analysis', 'turns', '--task', task.id, '--by', 'decision']));
  assert.equal(grouped.breakdown?.rows.find(row => row.key === 'fix')?.turns, 1);
  const unit = analysisUnitValuesSchema.parse(await call(h.server.url, ['analysis', 'task', '--task', task.id]));
  assert.equal(unit.decisions.total, 1);
  assert.deepEqual(unit.decisions.by.user.causes, [{ kind: 'shortfall', count: 1 }]);
  const trace = analysisTraceViewSchema.parse(await call(h.server.url, ['analysis', 'trace', '--task', task.id]));
  const judged = trace.marks.find(mark => mark.kind === 'answer' && mark.question === question);
  assert.ok(judged?.kind === 'answer');
  assert.equal(judged.taken?.note, note);
  const findings = analysisFindingsViewSchema.parse(await call(h.server.url, ['analysis', 'findings', '--task', task.id, '--rules', 'rework']));
  assert.equal(findings.total, 1);
  assert.equal(findings.findings[0]?.taken?.note, note);
  assert.ok(findings.findings[0]!.durationMs > 0, 'the finding follows the continuation that carried the answer');
  assert.deepEqual(findings.findings[0]?.evidence.at(-1), { run: owner.runId });
  const adoption = ['--instruction-file', body, '--decision', 'adopted'];
  await call(h.server.url, ['task', 'answer', '--task', task.id, '--question', otherQuestion, ...adoption], coordinator);
  const withBoth = analysisTurnsListSchema.parse(await call(h.server.url, ['analysis', 'turns', '--task', task.id, '--by', 'decision']));
  assert.deepEqual(withBoth.breakdown?.rows.filter(row => row.key !== 'none').map(({ key, turns }) => [key, turns]),
    [['adopted', 1], ['fix', 1]]);
  const allDecisions = analysisUnitValuesSchema.parse(await call(h.server.url, ['analysis', 'task', '--task', task.id]));
  assert.equal(allDecisions.decisions.total, 2);
  await call(h.server.url, ['task', 'answer', '--task', task.id, '--question', question, ...adoption], coordinator);
  const updated = (await h.turns(task.id, initial))[initial]!.verdicts;
  assert.deepEqual(updated.map(verdict => [verdict.code, verdict.note, verdict.next?.at]),
    [['fix', note, followUp.at], ['adopted', null, undefined], ['adopted', null, undefined]]);
  const replayedFindings = analysisFindingsViewSchema.parse(await call(h.server.url, ['analysis', 'findings', '--task', task.id, '--rules', 'rework']));
  assert.deepEqual(replayedFindings.findings, findings.findings);

});

test('late answers use the same acceptance rules and check the verdict when replayed', async t => {
  const h = await fixture(t);
  const consult = await h.ask(h.owner, h.top.id);
  const answerArgs = (task: string, question: string) =>
    ['task', 'answer', '--task', task, '--question', question, '--instruction-file', textFile('Keep the layout.'), '--op-id', randomUUID()];
  const invalid = await run(h.server.url, [...answerArgs(h.child.id, consult), '--decision', 'later'], h.env(h.parent));
  assert.equal(JSON.parse(invalid.stderr).error.reason.kind, 'answer_decision_needs_accept_question');
  const task = await h.f.task('Accept a result', { parentId: h.top.id, values: {
    decide: [{ decide_kind: 'accept', decide_question: 'Keep the layout?' }],
  } });
  const owner = await h.f.work(task, h.parent);
  const withdrawn = await h.f.ask(owner, h.top.id);
  await h.f.withdraw(owner, withdrawn);
  await h.f.report(owner, 'done');
  h.f.end(owner);
  const late = answerArgs(task.id, withdrawn), env = h.env(h.parent);
  await assert.rejects(call(h.server.url, [...late.slice(0, -1), randomUUID()], env), { code: 'invalid_input' });
  const fix = ['--decision', 'fix', '--cause', 'shortfall'];
  const accepted = await call(h.server.url, [...late, ...fix], env);
  assert.equal(accepted.outcome.answers, withdrawn);
  assert.deepEqual((await call(h.server.url, [...late, ...fix], env)).outcome, accepted.outcome);
  await assert.rejects(call(h.server.url, [...late, '--decision', 'later'], env), { code: 'idempotency_conflict' });
  await assert.rejects(new TaskRequestService(h.f.root).answer({ task: task.id, body: 'Keep the layout.', opId: accepted.outcome.opId,
    question: withdrawn, decision: 'later' }, { kind: 'placement', placementId: h.parent.placementId },
  { kind: 'run', runId: h.parent.runId, placementId: h.parent.placementId, taskId: h.top.id, role: 'owner', responsible: true }),
  { code: 'idempotency_conflict', reason: { kind: 'request_reasons_differ' } });
  const follow = { ...owner, runId: accepted.outcome.request.runId };
  h.f.start(follow);
  await h.f.report(follow, 'done');
  h.f.end(follow);
  const request = h.f.run(follow).requestId;
  const ordinary = await h.requestArgs(task.id);
  const required = await run(h.server.url, ordinary, env);
  assert.equal(required.code, 2);
  assert.ok(JSON.parse(required.stderr).error.message.includes(`for request ${request} (Run ${follow.runId})`));
  const adopted = await call(h.server.url, [...ordinary, '--decision', 'adopted'], env);
  const parent = await h.current(h.top.id);
  assert.deepEqual(parent.decisionsMade.map(({ source, origin }: { source: string; origin: string }) => [source, origin]),
    [[accepted.outcome.opId, 'answer'], [adopted.outcome.opId, 'request']]);
  const initial = h.f.run(owner).requestId;
  const reasons = (await h.current(task.id, '--include', 'reasons')).reasons;
  assert.deepEqual(reasons.map(({ on, taken }: { on: string; taken: { code: string; of: unknown } }) => [on, taken.code, taken.of]),
    [['answer', 'fix', { run: owner.runId, request: initial, result: owner.runId }], ['request', 'adopted', { run: follow.runId, request, result: (await h.f.get(task.id)).meta.log.find(entry => entry.runId === follow.runId && entry.kind === 'reported')?.id }]]);
  // The late answer opens a turn of its own, and the result it led to is taken there.
  const turns = await h.turns(task.id, initial, accepted.outcome.opId);
  assert.deepEqual([initial, accepted.outcome.opId].map(key => turns[key]?.verdicts.map(verdict => [verdict.code, verdict.question?.askedTo])),
    [[['fix', h.top.id]], [['adopted', undefined]]]);
  const parentTurn = h.f.run(h.parent).requestId;
  const parentWork = (await h.turns(h.top.id, parentTurn))[parentTurn]!;
  const childJobs = parentWork.jobs.filter(job => [initial, request].includes(job.id));
  assert.deepEqual(childJobs.flatMap(job => job.verdicts.map(verdict => [verdict.code, verdict.question?.askedTo])),
    [['fix', h.top.id], ['adopted', undefined]]);

});

test('a human answer without a verdict and an AI discussion reply record no decision', async t => {
  const h = await fixture(t);
  const ask = async (title: string) => {
    const task = await h.f.task(title, { values: { decide: [{ decide_kind: 'accept', decide_question: 'Use this layout?' }] } });
    return { task, question: await h.f.ask(await h.f.work(task), 'user') };
  };
  const human = await ask('Accept the layout');
  assert.equal((await h.answer(human.task.id, human.question)).outcome.kind, 'answered');
  const { task, question } = await ask('Discuss the layout');
  const discussion = await call(h.server.url, ['task', 'answer', '--task', task.id, '--question', question,
    '--instruction-file', textFile('What is the layout based on?'), '--decision', 'later'], { CODEX_THREAD_ID: 'synthetic-coordinator' });
  assert.equal(discussion.outcome.kind, 'answered');
  assert.equal((await h.f.get(task.id)).meta.log.find(entry => entry.id === discussion.outcome.opId)?.decisions?.[0]?.taken.code, 'later');
});

test('a late reply without a verdict supplies the next result', async t => {
  const h = await fixture(t);
  const task = await h.f.task('Review a result', { values: {
    decide: [{ decide_kind: 'accept', decide_question: 'Use this result?' }],
  } });
  const owner = await h.f.work(task);
  const question = await h.f.ask(owner, 'user');
  await h.f.withdraw(owner, question);
  await h.f.report(owner, 'done');
  h.f.end(owner);
  const args = ['task', 'answer', '--task', task.id, '--question', question,
    '--instruction-file', textFile('What is this result based on?')];
  const late = await call(h.server.url, args);
  assert.equal((await h.f.get(task.id)).meta.log.find(entry => entry.id === late.outcome.opId)?.reason, undefined);

  const follow = { ...owner, runId: late.outcome.request.runId };
  h.f.start(follow);
  await h.f.report(follow, 'done');
  h.f.end(follow);
  await call(h.server.url, [...await h.requestArgs(task.id), '--decision', 'adopted']);
  const reasons = (await h.current(task.id, '--include', 'reasons')).reasons;
  assert.deepEqual(reasons.map((reason: { taken: { of: { request: string; run: string } } }) => ({ request: reason.taken.of.request, run: reason.taken.of.run })),
    [{ request: h.f.run(follow).requestId, run: follow.runId }]);
});

test('ordinary send-back has no target while the latest instruction is asking for acceptance', async t => {
  const h = await fixture(t);
  const task = await h.f.task('Review a new result', { values: {
    decide: [{ decide_kind: 'accept', decide_question: 'Use the new result?' }],
  } });
  const first = await h.f.work(task);
  await h.f.report(first, 'done');
  h.f.end(first);
  const latest = await h.f.work(task);
  const question = await h.f.ask(latest, 'user');
  assert.equal((await h.current(task.id, '--question', question)).question.state, 'open');

  const sent = await call(h.server.url, [...await h.requestArgs(task.id), '--decision', 'fix', '--cause', 'shortfall'],
    { CODEX_THREAD_ID: 'synthetic-coordinator' });
  assert.equal(sent.outcome.kind, 'request_accepted');
  assert.equal(sent.ignoredDecision, true);
  assert.deepEqual((await h.current(task.id, '--include', 'reasons')).reasons, []);
});

test('a result reported in a continuation is judged in the turn its answer opened', async t => {
  const h = await fixture(t), task = await h.f.task('Decide how to proceed');
  const owner = await h.f.work(task);
  const question = await h.f.ask(owner, 'user');
  const answer = await h.answer(task.id, question);
  const resumed = await h.receive(owner, { causeLogId: answer.outcome.opId, outcome: 'answer' });
  const child = await h.f.work(await h.f.task('Collect a result', { parentId: task.id }), resumed);
  await h.f.report(child, 'done');
  h.f.end(child);
  const follow = await h.receive(resumed, { requestId: h.f.run(child).requestId });
  await h.f.report(follow, 'done');
  h.f.end(follow);
  // Analysis follows stored delivery receipts, which the router reconciles after the Run ends.
  await new ReturnRouter(h.f.root).pass(undefined, { project: h.f.project });
  const { meta: { log } } = await h.f.get(task.id);
  const report = log.find(entry => entry.runId === follow.runId && entry.toState === 'done')!;
  const sent = await call(h.server.url, [...await h.requestArgs(task.id), '--decision', 'fix', '--cause', 'shortfall']);
  const original = h.f.run(owner).requestId, reporterRequest = h.f.run(follow).requestId;
  const revised = await h.f.get(task.id);
  const verdict = revised.meta.log.find(entry => entry.id === sent.outcome.opId)?.decisions?.[0];
  assert.equal(verdict?.subjectRequest, reporterRequest);
  const turns = await h.turns(task.id, original, answer.outcome.opId);
  assert.deepEqual([original, answer.outcome.opId].map(key => turns[key]?.verdicts.map(item => item.code)), [[], ['fix']]);

  const reason = (await h.current(task.id, '--include', 'reasons')).reasons.find((entry: { log: string }) => entry.log === sent.outcome.opId);
  assert.deepEqual(reason?.taken.of, { request: reporterRequest, run: follow.runId, result: revised.meta.log.find(entry => entry.runId === follow.runId && entry.kind === 'reported')?.id });
  const previous = analysisTurnDetailSchema.parse(await readWorkspaceProjection(h.f.root, ({ frame }) =>
    withFrozenReads(() => new AnalysisTurnReader().read(frame, { task: task.id, turn: answer.outcome.opId }, null, 'UTC', new Map(), new Map()))));
  assert.ok(previous.records.some(record => record.type === 'decision' && record.taken.code === 'fix' && record.run === follow.runId));
  assert.equal(previous.resultAt, report.at);
  const findings = analysisFindingsViewSchema.parse(await call(h.server.url, ['analysis', 'findings', '--task', task.id, '--rules', 'rework']));
  const rework = findings.findings.find(finding => finding.id === `rework:${sent.outcome.opId}`);
  assert.deepEqual(rework?.evidence.at(-1), { run: follow.runId });
  const later = summarizeTaskLog(revised.meta.log).later;
  assert.deepEqual(laterInstructionsFrom(later, [later]).decisions, [{ by: 'user', taken: verdict?.taken }]);
});

test('a second result one Run reports is judged apart from the first', async t => {
  const h = await fixture(t), task = await h.f.task('Refine twice', { userRequested: true });
  const owner = await h.f.work(task);
  await h.f.report(owner, 'done');
  const second = await call(h.server.url, [...await h.requestArgs(task.id), '--decision', 'adopted']);
  h.f.store(store => store.write(tx => tx.finish({ ...tx.get(second.outcome.request.runId)!, state: 'joined', into: owner.runId,
    ended_at: new Date().toISOString() }, { state: 'missing', text: null })));
  h.f.reconcile();
  await h.f.report(owner, 'done');
  h.f.end(owner);
  const sent = await call(h.server.url, [...await h.requestArgs(task.id), '--decision', 'fix', '--cause', 'shortfall']);
  const verdict = (await h.f.get(task.id)).meta.log.find(entry => entry.id === sent.outcome.opId)?.decisions?.[0];
  assert.deepEqual([verdict?.taken.code, verdict?.subjectRequest], ['fix', h.f.run(owner).requestId]);
});

test('a late send-back taken into a running conversation follows the receiving Run', async t => {
  const h = await fixture(t);
  const task = await h.f.task('Refine a result', { userRequested: true, values: {
    decide: [{ decide_kind: 'accept', decide_question: 'Use this result?' }],
  } });
  const owner = await h.f.work(task), initial = h.f.run(owner).requestId;
  const question = await h.f.ask(owner, 'user');
  await h.f.withdraw(owner, question);
  await h.f.report(owner, 'done');
  h.f.end(owner);
  const carrier = await h.f.work(task);
  const answer = await call(h.server.url, ['task', 'answer', '--task', task.id, '--question', question,
    '--instruction-file', textFile('Correct the result.'), '--decision', 'fix', '--cause', 'shortfall']);
  h.f.store(store => store.write(tx => {
    const joined = tx.get(answer.outcome.request.runId)!;
    tx.finish({ ...joined, state: 'joined', into: carrier.runId, ended_at: new Date().toISOString() }, { state: 'missing', text: null });
  }));
  h.f.reconcile();
  await h.f.report(carrier, 'done');
  h.f.end(carrier);
  const got = await h.current(task.id, '--include', 'reasons', '--log', '100');
  const reason = got.reasons.find((reason: { log: string }) => reason.log === answer.outcome.opId);
  assert.equal(reason.receivedRun, carrier.runId);
  const corrected = got.task.log.find((entry: { runId?: string; title?: string }) => entry.runId === carrier.runId && entry.title === 'done report');
  const verdict = (await h.turns(task.id, initial))[initial]?.verdicts[0];
  assert.deepEqual([verdict?.code, verdict?.next?.last], ['fix', { end: 'reported', at: corrected.at }]);
  const findings = analysisFindingsViewSchema.parse(await call(h.server.url, ['analysis', 'findings', '--task', task.id, '--rules', 'rework']));
  const finished = Date.parse(h.f.run(carrier).ended_at!);
  const finding = findings.findings.find(finding => finding.id === `rework:${answer.outcome.opId}`);
  assert.equal(finding?.durationMs, finished - Date.parse(reason.at));
  assert.ok(finding!.durationMs > 0);
});

test('an acceptance question without a Run can receive a plain AI answer and refuses a verdict', async t => {
  const h = await fixture(t), id = randomUUID();
  const prompt = withControlWrite(h.f.root, tx => {
    new TaskTransition().appendRecord(tx, h.child.id, {
      id, kind: 'asked', at: new Date().toISOString(), askedTo: h.top.id, fromState: null, toState: null,
      actor: { kind: 'placement', placementId: h.owner.placementId }, title: 'Accept?', description: 'Review the result.',
      decide: [{ decide_kind: 'accept', decide_question: 'Accept?' }],
    });
    const lifecycle = returnsAt(tx, h.child.id);
    lifecycle.notice('question', h.top.id, id);
    const row = tx.runs.getReturn(returnIdOf({ causeLogId: id, outcome: 'question' }))!;
    return returnLines(returnLinesOf(lifecycle, [row], 'UTC'), 4096).body;
  });
  assert.match(prompt, /How to answer:.+--question/);
  assert.doesNotMatch(prompt, /--decision/);
  const args = ['task', 'answer', '--task', h.child.id, '--question', id, '--instruction-file', textFile('Please revise.')];
  const env = h.env(h.parent);
  const refused = await run(h.server.url, [...args, '--decision', 'fix', '--cause', 'shortfall'], env);
  assert.equal(JSON.parse(refused.stderr).error.reason.kind, 'answer_decision_needs_run');
  assert.equal((await call(h.server.url, args, env)).outcome.kind, 'answered');
});

test('open human questions and reviews stay local; a direct parent sees the question with its answer', async t => {
  const h=await fixture(t);
  const q=await h.ask(h.worker,'user');
  assert.deepEqual((await h.view(h.top.id)).userQuestions,[]);
  assert.deepEqual((await h.view(h.leaf.id)).userQuestions?.map(q=>q.id),[q]);
  const tree=await h.refresh();
  assert.ok(deriveEvents(new Set(),tree.tasks,tree.balls,pushSettings())
    .some(e=>e.payload.url===`/?task=${h.leaf.id}`));
  const history = async (id: string) => (await h.history(id)).events;
  assert.ok(!(await history(h.child.id)).some(e=>e.id===q));
  const answer=await h.answer(h.leaf.id,q);
  const parentHistory=await history(h.child.id);
  const asked=parentHistory.find(event=>event.id===q);
  const answered=parentHistory.find(event=>event.id===answer.outcome.opId);
  assert.equal(asked?.closure,'answered');
  assert.equal(answered?.answers,q);
  assert.ok(asked?.turn && asked.turn.key===answered?.turn?.key);
  assert.ok(!(await history(h.top.id)).some(event=>event.id===q));
  // The fixture's server routes the answer too, so take the continuation that carries it, whoever admitted it.
  const resumed=await h.receive(h.worker,{causeLogId:answer.outcome.opId,outcome:'answer'});
  await h.f.report(resumed,'done');h.f.end(resumed);
  assert.equal((await h.current(h.leaf.id)).task.state,'done');
  assert.deepEqual((await h.view(h.leaf.id)).userReviews,[]);
  const review=await h.f.task('User review',{userRequested:true}), owner=await h.f.work(review);
  await h.f.report(owner,'done');h.f.end(owner);
  const mark=(await h.view(review.id)).userReviews![0]!;
  assert.deepEqual((await h.view(h.top.id)).userReviews,[]);
  assert.ok(!(await history(h.child.id)).some(e=>e.id===mark.id));
  await h.f.confirm(review.id,owner.runId);
  assert.ok(!(await history(h.child.id)).some(e=>e.id===mark.id));
});
test('ancestor consultations remain in parent History while a newer human question withdraws the consultation', async t => {
  const h=await fixture(t), q=await h.ask(h.worker,h.child.id);
  assert.ok((await h.history(h.child.id)).events.some(e=>e.id===q));
  const current=await h.ask(h.worker,'user');
  assert.equal((await h.current(h.leaf.id)).questions.find(q=>q.id===current)?.state,'open');
  const accepted=await h.answer(h.leaf.id,q,h.owner);
  assert.deepEqual([accepted.outcome.kind,accepted.outcome.answers],['request_accepted',q]);
  assert.ok((await h.history(h.child.id)).events.some(e=>e.id===q));
});

test('Core: a leaf asks a distant ancestor, rejects invalid seats and supplies all open incoming questions independently of carried notices', async t => {
  const h = await fixture(t);
  const other = await h.f.task('Sibling branch');
  const before = (await h.current(h.leaf.id)).task.hash;
  for (const to of ['parent', h.leaf.id, h.f.project, other.id]) await assert.rejects(h.ask(h.worker, to), { code: 'invalid_input' });
  assert.equal((await h.current(h.leaf.id)).task.hash, before, 'invalid destination has no log or state effect');
  const q1 = await h.ask(h.worker, h.top.id), q2 = await h.ask(h.owner, h.top.id);
  const top = await h.current(h.top.id);
  assert.deepEqual(top.incomingQuestions.map((q: { id: string }) => q.id), [q1, q2]);
  assert.equal((await h.current(h.child.id)).incomingQuestions.length, 0, 'intermediate parent is not the answering seat');
  await assert.rejects(h.answer(h.leaf.id, q1, h.owner), { code: 'forbidden' });
  const { readControlSource } = await import('./helpers/control-source.ts');
  const { startText } = await import('@alpacawork/backend/test-dist/control/start-text.js');
  const { readTaskContexts } = await import('@alpacawork/backend/test-dist/control/task-context.js');
  const { readControl } = await import('@alpacawork/backend/test-dist/control/task-store.js');
  const { readPolicies } = await import('@alpacawork/backend/test-dist/control/policies.js');
  const read = await readControlSource(h.f.root);
  const source = { ...read, contexts: readControl(h.f.root, db => readTaskContexts(db, read.tree)),
    policies: readControl(h.f.root, db => readPolicies(db, [])) };
  const prompt = startText({ source, taskId: h.top.id, responsible: true, mode: 'new', at: new Date().toISOString(), timeZone: 'UTC', body: 'Handover', since: null, carried: [] });
  assert.ok(prompt.includes(q1) && prompt.includes(q2), 'open incoming questions are supplied independently of carried notifications');
  await h.answer(h.leaf.id, q1, h.parent);
  assert.equal((await h.current(h.top.id)).incomingQuestions.length, 1);
  const question = await call(h.server.url, ['task', 'get', '--task', h.leaf.id, '--question', q1]);
  assert.deepEqual(question.question.destination, { kind: 'task', taskId: h.top.id });
  assert.equal(question.question.state, 'answered');
  assert.equal(question.question.applicable, false);
  assert.equal(question.question.answer, 'Approved scope');
  assert.ok(typeof question.question.text === 'string' && question.question.text.length > 0);
  assert.ok((await h.current(h.child.id)).relevantAnswers.some((item: {id:string}) => item.id === q1));
  await h.f.commands.move({ id: h.leaf.id, parentId: other.id, expectedTaskHash: (await h.current(h.leaf.id)).task.hash });
  assert.equal((await h.current(h.child.id)).relevantAnswers.length, 0);
  assert.equal((await h.current(other.id)).relevantAnswers.length, 0, 'an answer outside the current fixed-seat path is only historical context');
  const afterMove = await call(h.server.url, ['task', 'get', '--task', h.leaf.id, '--question', q1]);
  assert.deepEqual([afterMove.question.destination, afterMove.question.state, afterMove.question.applicable, afterMove.question.answer, afterMove.question.text],
    [{ kind: 'task', taskId: h.top.id }, 'answered', false, 'Approved scope', question.question.text]);
  const leafA = await h.f.task('Leaf A', { parentId: h.child.id });
  const leafB = await h.f.task('Leaf B', { parentId: h.child.id });
  const workerA = await h.f.work(leafA, h.owner), workerB = await h.f.work(leafB, h.owner);
  const qA = await h.ask(workerA, h.top.id), qB = await h.ask(workerB, h.top.id);
  // Answer higher-numbered leafB before lower-numbered leafA to verify answersGiven stays in task-number order.
  await h.answer(leafB.id, qB, h.parent);
  await h.answer(leafA.id, qA, h.parent);
  assert.deepEqual((await h.current(h.top.id)).answersGiven.map((item: { id: string }) => item.id), [q1, qA, qB]);
});

test('answer identity ignores unrelated changes; moving an open ancestor question expires its fixed seat', async t => {
  const h=await fixture(t), q=await h.ask(h.worker,h.top.id);
  await h.f.commands.update({id:h.leaf.id,title:'New version',expectedTaskHash:(await h.f.get(h.leaf.id)).hash});
  const op=randomUUID();
  await h.answer(h.leaf.id,q,h.parent,op);await h.answer(h.leaf.id,q,h.parent,op);
  const leaf = await h.receive(h.worker, { causeLogId: op, outcome: 'answer' });
  const q2=await h.ask(leaf,h.top.id), destination=await h.f.task('Destination');
  await h.f.commands.move({id:h.leaf.id,parentId:destination.id,expectedTaskHash:(await h.f.get(h.leaf.id)).hash});
  const detail=await call(h.server.url,['task','get','--task',h.leaf.id,'--question',q2]);
  assert.equal(detail.question.state,'expired');assert.equal(detail.question.closureReason,'destination_invalid');
  assert.equal((await h.history(h.leaf.id)).events.find(event=>event.id===q2)?.closure,'expired');
  await assert.rejects(h.answer(h.leaf.id,q2,h.parent),{code:'question_expired'});
});

test('History says a stop closed the question, not that its recipient changed', async t => {
  const h = await fixture(t), q = await h.ask(h.worker, 'user');
  h.f.end(h.worker);
  await call(h.server.url, ['task', 'report', '--task', h.leaf.id, '--state', 'stopped', '--title', 'Stopped',
    '--description-file', textFile('No longer needed'), '--expected-task-hash', (await h.f.get(h.leaf.id)).hash]);
  assert.equal((await h.history(h.leaf.id)).events.find(event => event.id === q)?.closure, 'stopped');
});

test('Core: archive suspends an open question without rewriting history; restore and past Run boundaries use the same applicability', async t => {
  const h = await fixture(t);
  const q = await h.ask(h.worker, h.top.id);
  h.f.end(h.worker);
  const beforeArchive = (await h.current(h.leaf.id)).questions.find((item: {id:string}) => item.id === q).askedAt;
  await h.f.commands.lifecycle({ id: h.leaf.id, action: 'archive', expectedTaskHash: (await h.f.get(h.leaf.id)).hash });
  assert.equal((await h.current(h.top.id)).incomingQuestions.length, 0);
  const detail = await call(h.server.url, ['task', 'get', '--task', h.leaf.id, '--question', q]);
  assert.equal(detail.question.state, 'open');
  assert.equal(detail.question.applicable, false);
  const { questionSnapshot, questionApplicable } = await import('@alpacawork/backend/test-dist/control/question-rules.js');
  const { ControlTaskStore } = await import('@alpacawork/backend/test-dist/control/task-store.js');
  const snapshot = questionSnapshot((await new ControlTaskStore(h.f.root).snapshot()).tasks);
  const asked = (await h.f.get(h.leaf.id)).meta.log.find(l => l.id === q)!;
  assert.equal(questionApplicable(h.leaf.id, asked, snapshot), false);
  assert.equal(questionApplicable(h.leaf.id, asked, snapshot, beforeArchive), true, 'later archive cannot erase a past wait');
  await h.f.commands.lifecycle({ id: h.leaf.id, action: 'restore', expectedTaskHash: (await h.f.get(h.leaf.id)).hash });
  assert.equal((await h.current(h.top.id)).incomingQuestions[0].id, q);
  assert.equal(h.f.store(s => s.readReturns()).filter(r => r.outcome === 'question' && r.causeLogId === q).length, 1, 'restoration does not reissue notices');
});

test('Core: a replacement owner receives an unanswered ancestor question after its notice was consumed, and the old owner loses answer authority', async t => {
  const h = await fixture(t);
  const q = await h.ask(h.worker, h.top.id);
  const received = await h.receive(h.parent, { causeLogId: q, outcome: 'question' });
  h.f.end(received);
  await new ReturnRouter(h.f.root).pass(undefined, { project: h.f.project });
  const notice = h.f.store(s => s.readReturns()).find(r => r.outcome === 'question' && r.causeLogId === q)!;
  assert.ok(notice.deliveries.some(d => d.consumedAt), 'the first owner already consumed the notification');
  const { PlacementCommands } = await import('@alpacawork/backend/test-dist/control/placement-commands.js');
  const replacement = await new PlacementCommands(h.f.root).placeNewResponsible({ taskId: h.top.id,
    expectedTaskHash: (await h.f.get(h.top.id)).hash, profileKey: 'fake', replacePlacementId: h.parent.placementId,
    expectedPlacementRevision: h.f.store(s => s.getPlacement(h.parent.placementId)!.revision) }, { kind: 'human' });
  const next = await h.f.work({ id: h.top.id, placementId: replacement.placement.id });
  const prompt = h.f.store(s => s.getText(next.runId)!.prompt);
  assert.ok(prompt.includes(q), 'new owner gets all canonical incoming questions independently of disposed notices');
  assert.equal((await h.current(h.top.id)).incomingQuestions[0].id, q);
  await assert.rejects(h.answer(h.leaf.id, q, received), { code: 'forbidden' });
  await h.answer(h.leaf.id, q, next);
  assert.equal((await h.current(h.top.id)).incomingQuestions.length, 0);
});
