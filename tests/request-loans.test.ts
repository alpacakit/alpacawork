import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taskHistoryWindowSchema } from '@alpacawork/contract/control';
import { commandFetch } from './helpers/command-fetch.ts';
import { ReturnRouter } from '@alpacawork/backend/test-dist/control/return-router.js';
import { managerScript } from '@alpacawork/backend/test-dist/runs/scheduler.js';
import { readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { reserveAttempt } from '@alpacawork/backend/test-dist/runs/execution-control.js';
import { assignResponsible } from './helpers/control-fixture.ts';
import { asRun, call, cli, fixture, userBall } from './return-repro.fixture.ts';

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Seat = { id: string; revision: number };

async function sibling(h: Fixture, title: string): Promise<Seat> {
  const [task] = (await h.commands.create({
    parentId: h.T.id, userRequested: false, tasks: [{ title }],
  })).tasks;
  const placement = await assignResponsible(h.root, task!, 'fake');
  return { id: task!.id, revision: placement.revision };
}

async function request(h: Fixture, target: Seat, from?: string, lent?: string, decision?: string) {
  const result = await call(h.root, ['task', 'request', '--task', target.id, '--instruction-file', '-',
    '--expected-task-hash', (await h.current(target.id)).hash,
    '--expected-placement-revision', String(target.revision),
    ...(lent ? ['--lend-task', lent] : []), ...(decision ? ['--decision', decision] : [])],
  from ? asRun(h.root, from) : {}, 'Please work on this task.');
  assert.equal(result.outcome.kind, 'request_accepted');
  return result.outcome.request as { requestId: string; runId: string };
}

async function setup(t: Parameters<typeof fixture>[0]) {
  const h = await fixture(t);
  const a = { id: h.C.id, revision: h.OC.revision };
  const b = await sibling(h, 'Verification');
  const parent = await h.human(h.T.id, h.OT.revision);
  h.start(parent.runId);
  const pass = () => new ReturnRouter(h.root).pass(undefined, { project: h.project });
  const wakes = async (task: string) => {
    const { acceptedRequestIds } = await pass();
    const requests = acceptedRequestIds.map(id => h.store.getRequest(id)!);
    assert.deepEqual(requests.map(r => r.taskId), [task]);
    return requests[0]!.runId!;
  };
  return { h, a, b, parent, pass, wakes };
}

test('three sibling verification rounds wake the borrower and wake the parent only after its report', async t => {
  const { h, a, b, parent, wakes } = await setup(t);
  const loan = await request(h, a, parent.runId, b.id);
  h.end(parent.runId);
  let aRun = loan.runId;
  for (let index = 0; index < 3; index++) {
    h.start(aRun);
    // The borrower judges the previous check as the one who asked for it, as a parent judges a child's result.
    const verification = await request(h, b, aRun, undefined, index === 2 ? 'adopted' : undefined);
    assert.equal(h.store.getRequest(verification.requestId)?.loanRequestId, loan.requestId);
    await assert.rejects(h.report(aRun, a.id, 'done'), { code: 'conflict' });
    h.end(aRun);
    h.start(verification.runId);
    if (index === 0) {
      h.end(verification.runId, 'failed');
    } else {
      await h.report(verification.runId, b.id, 'done');
      h.end(verification.runId);
    }
    // A failure of borrowed work is the borrower's to decide: wakes asserts that the parent is not told.
    aRun = await wakes(a.id);
    if (index === 0) assert.equal(await userBall(h.root, b.id), null);
    const returned = h.store.readReturns().find(row => row.requestId === verification.requestId);
    assert.equal(returned?.toTaskId, a.id);
    assert.equal(returned?.outcome, index === 0 ? 'failed' : 'succeeded');
    assert.equal(h.store.getRequest(loan.requestId)?.loanEndedAt, undefined);
    assert.equal(h.store.readRequests().filter(row => row.taskId === h.T.id).length, 1);
  }
  h.start(aRun);
  await h.report(aRun, a.id, 'done');
  h.end(aRun);
  await wakes(h.T.id);
  assert.ok(h.store.getRequest(loan.requestId)?.loanEndedAt);
  assert.equal(h.store.readRequests().filter(row => row.taskId === h.T.id).length, 2);
  assert.equal(h.store.readReturns().filter(row => row.toTaskId === a.id && row.requestId).length, 3);
  // The loan is read where its request is: on the borrower's History.
  const history = taskHistoryWindowSchema.parse(await (await commandFetch(
    new URL(`/api/task/history?task=${a.id}&mode=latest`, h.app.url))).json());
  assert.deepEqual(history.events.flatMap(event => event.loan ? [event.loan] : []), [
    { task: b.id, phase: 'ended' }, { task: b.id, phase: 'granted' },
  ]);
});

test('a loan sent to a child that asked the parent withdraws its question and lets it instruct the sibling', async t => {
  const { h, a, b, parent } = await setup(t);
  const initial = await request(h, a, parent.runId);
  h.start(initial.runId);
  const question = await h.ask(initial.runId, a.id, h.T.id);
  h.end(initial.runId);
  const loan = await request(h, a, parent.runId, b.id);
  const closed = (await h.current(a.id)).meta.log.find(row => row.questionId === question && row.kind !== 'asked');
  assert.equal(closed?.kind, 'question_withdrawn');
  h.start(loan.runId);
  const verification = await request(h, b, loan.runId);
  assert.equal(h.store.getRequest(verification.requestId)?.loanRequestId, loan.requestId);
});

for (const ending of ['stop', 'failure', 'move', 'stop the parent'] as const)
  test(`${ending} returns unprocessed borrowed work to the lender`, async t => {
    const { h, a, b, parent, pass, wakes } = await setup(t);
    const loan = await request(h, a, parent.runId, b.id);
    h.end(parent.runId);
    h.start(loan.runId);
    const verification = await request(h, b, loan.runId);
    h.start(verification.runId);
    if (ending !== 'stop') {
      await h.report(verification.runId, b.id, 'done');
      h.end(verification.runId);
    }
    if (ending === 'stop') {
      await h.personReport(a.id, 'stopped', 'Stop repair');
      assert.equal(h.store.get(verification.runId)?.stop_requested, false);
      assert.equal(h.store.getRequest(verification.requestId)?.returnTaskId, h.T.id);
      await h.report(verification.runId, b.id, 'done');
      h.end(verification.runId);
    } else if (ending === 'failure') {
      h.end(loan.runId, 'failed');
      await h.current(a.id);
    } else if (ending === 'move') {
      h.end(loan.runId);
      const queued = await wakes(a.id);
      await cli(h.root, 'task', 'move', '--task', a.id, '--parent', h.U.id,
        '--expected-task-hash', (await h.current(a.id)).hash);
      assert.equal(h.store.get(queued)?.state, 'cancelled');
    } else {
      h.end(loan.runId);
      await h.personReport(h.T.id, 'stopped', 'Stop the whole branch');
    }
    const before = h.store.readReturns().find(row => row.requestId === verification.requestId);
    assert.equal(before?.toTaskId, h.T.id);
    assert.equal(before?.outcome, 'succeeded');
    if (ending === 'stop the parent') {
      assert.deepEqual((await pass()).acceptedRequestIds, []);
      assert.equal(await h.current(b.id).then(task => task.meta.baseState), 'done');
      assert.ok((await h.current(b.id)).meta.log.find(row => row.id === before.causeLogId && row.description));
    } else {
      const dispatch = await pass();
      assert.ok(dispatch.acceptedRequestIds.some(id => h.store.getRequest(id)?.taskId === h.T.id));
      assert.ok(!dispatch.acceptedRequestIds.some(id => h.store.getRequest(id)?.taskId === a.id));
    }
  });

test('the holder of a borrowed request judges its result: the borrower while the loan is open, then the lender', async t => {
  const { h, a, b, parent, pass, wakes } = await setup(t);
  const loan = await request(h, a, parent.runId, b.id);
  h.end(parent.runId);
  h.start(loan.runId);
  const first = await request(h, b, loan.runId);
  h.end(loan.runId);
  h.start(first.runId);
  await h.report(first.runId, b.id, 'done');
  h.end(first.runId);
  const borrower = await wakes(a.id);
  h.start(borrower);
  await call(h.root, ['task', 'decide', '--task', b.id, '--decision', 'adopted',
    '--expected-task-hash', (await h.current(b.id)).hash], asRun(h.root, borrower));
  const second = await request(h, b, borrower);
  h.start(second.runId);
  await h.personReport(a.id, 'stopped', 'Stop repair');
  await h.report(second.runId, b.id, 'done');
  h.end(second.runId);
  const lender = (await pass()).acceptedRequestIds.map(id => h.store.getRequest(id)!).find(row => row.taskId === h.T.id)!.runId!;
  h.start(lender);
  await assert.rejects(request(h, b, lender), { code: 'invalid_input' });
  await request(h, b, lender, undefined, 'adopted');
});

test('a verdict the borrower gave goes with the borrowed request to the lender', async t => {
  const { h, a, b, parent, pass, wakes } = await setup(t);
  const loan = await request(h, a, parent.runId, b.id);
  h.end(parent.runId);
  h.start(loan.runId);
  const asked = await request(h, b, loan.runId);
  h.end(loan.runId);
  h.start(asked.runId);
  await h.report(asked.runId, b.id, 'done');
  h.end(asked.runId);
  const borrower = await wakes(a.id);
  h.start(borrower);
  const decide = async (run: string) => call(h.root, ['task', 'decide', '--task', b.id, '--decision', 'adopted',
    '--expected-task-hash', (await h.current(b.id)).hash], asRun(h.root, run));
  await decide(borrower);
  // The loan ends while the Run that judged the result is still at work: the result goes back, its verdict with it.
  await cli(h.root, 'task', 'move', '--task', a.id, '--parent', h.U.id, '--expected-task-hash', (await h.current(a.id)).hash);
  const lender = (await pass()).acceptedRequestIds.map(id => h.store.getRequest(id)!).find(row => row.taskId === h.T.id)!.runId!;
  h.start(lender);
  await assert.rejects(decide(lender), { code: 'conflict' });
  await request(h, b, lender);
});

test('a verdict the lender gave before holding a borrowed request does not judge that request', async t => {
  const { h, a, b, parent, pass, wakes } = await setup(t);
  const loan = await request(h, a, parent.runId, b.id);
  h.start(loan.runId);
  const asked = await request(h, b, loan.runId);
  h.end(loan.runId);
  h.start(asked.runId);
  await h.report(asked.runId, b.id, 'done');
  h.end(asked.runId);
  await wakes(a.id);
  // The parent judges its child's result on its own while the borrower holds the request.
  await call(h.root, ['task', 'decide', '--task', b.id, '--decision', 'adopted',
    '--expected-task-hash', (await h.current(b.id)).hash], asRun(h.root, parent.runId));
  h.end(parent.runId);
  await cli(h.root, 'task', 'move', '--task', a.id, '--parent', h.U.id, '--expected-task-hash', (await h.current(a.id)).hash);
  const lender = (await pass()).acceptedRequestIds.map(id => h.store.getRequest(id)!).find(row => row.taskId === h.T.id)!.runId!;
  h.start(lender);
  await assert.rejects(request(h, b, lender), { code: 'invalid_input' });
  await request(h, b, lender, undefined, 'adopted');
});

test('a result that closed requests of two loans is judged by each holder', async t => {
  const { h, a, b, parent, pass } = await setup(t);
  const first = await request(h, a, parent.runId, b.id);
  h.end(parent.runId);
  h.start(first.runId);
  const old = await request(h, b, first.runId);
  h.start(old.runId);
  // The first loan ends while its request is still at work, and the parent lends the sibling again.
  h.end(first.runId);
  await cli(h.root, 'task', 'move', '--task', a.id, '--parent', h.U.id, '--expected-task-hash', (await h.current(a.id)).hash);
  const lender = (await pass()).acceptedRequestIds.map(id => h.store.getRequest(id)!).find(row => row.taskId === h.T.id)!.runId!;
  h.start(lender);
  await cli(h.root, 'task', 'move', '--task', a.id, '--parent', h.T.id, '--expected-task-hash', (await h.current(a.id)).hash);
  const second = await request(h, a, lender, b.id);
  h.start(second.runId);
  const added = await request(h, b, second.runId);
  h.store.write(tx => tx.finish({ ...tx.get(added.runId)!, state: 'joined', into: old.runId,
    ended_at: new Date().toISOString() }, { state: 'missing', text: null }));
  await h.report(old.runId, b.id, 'done');
  h.end(old.runId);
  const decide = async (run: string) => call(h.root, ['task', 'decide', '--task', b.id, '--decision', 'adopted',
    '--expected-task-hash', (await h.current(b.id)).hash], asRun(h.root, run));
  await decide(second.runId);
  await assert.rejects(request(h, b, lender), { code: 'invalid_input' });
  await decide(lender);
});

test('a borrowed result reaches the lender when the Run that took it reports done and then fails', async t => {
  const { h, a, b, parent, pass, wakes } = await setup(t);
  const loan = await request(h, a, parent.runId, b.id);
  h.end(parent.runId);
  h.start(loan.runId);
  const verification = await request(h, b, loan.runId);
  h.end(loan.runId);
  h.start(verification.runId);
  await h.report(verification.runId, b.id, 'done');
  h.end(verification.runId);
  const borrower = await wakes(a.id);
  h.start(borrower);
  await h.report(borrower, a.id, 'done');
  const result = () => h.store.readReturns().find(row => row.requestId === verification.requestId)!;
  assert.equal(result().toTaskId, a.id, 'the Run that took the result can still finish with it');
  h.end(borrower, 'failed');
  const woken = (await pass()).acceptedRequestIds;
  assert.equal(result().toTaskId, h.T.id);
  assert.deepEqual(woken.map(id => h.store.getRequest(id)!.taskId), [h.T.id]);
  assert.ok(result().deliveries.some(delivery => woken.includes(delivery.wakeRequestId) && delivery.releasedAt === null));
});

test('a borrowed result whose receipt is unknown when the loan ends reaches the lender once a person sends it again', async t => {
  const { h, a, b, parent, pass, wakes } = await setup(t);
  const loan = await request(h, a, parent.runId, b.id);
  h.end(parent.runId);
  h.start(loan.runId);
  const verification = await request(h, b, loan.runId);
  h.end(loan.runId);
  h.start(verification.runId);
  await h.report(verification.runId, b.id, 'done');
  h.end(verification.runId);
  const borrower = await wakes(a.id);
  // A manager lost while handing the input over leaves its receipt unknown.
  h.store.write(tx => {
    const settings = readAgentsSettings(h.root);
    assert.equal(settings.ok, true);
    const attempt = reserveAttempt(h.store, tx, tx.get(borrower)!, managerScript, settings.config.limits);
    h.store.connection.prepare("UPDATE run_inputs SET state='uncertain' WHERE attempt_id=?").run(attempt.attemptId);
  });
  await h.personReport(a.id, 'stopped', 'Stop repair');
  const result = () => h.store.readReturns().find(row => row.requestId === verification.requestId)!;
  assert.equal(result().toTaskId, a.id, 'the borrower\'s agent may have taken it');
  await request(h, a);
  assert.equal(result().toTaskId, h.T.id);
  assert.ok((await pass()).acceptedRequestIds.some(id => h.store.getRequest(id)?.taskId === h.T.id));
});

test('a result that closed the parent\'s Request and the borrower\'s is the parent\'s to judge as well', async t => {
  const { h, a, b, parent } = await setup(t);
  const loan = await request(h, a, parent.runId, b.id);
  h.start(loan.runId);
  const asked = await request(h, b, loan.runId);
  h.start(asked.runId);
  // The parent's Request joins the work the borrower's Request started.
  const own = await request(h, b, parent.runId);
  h.store.write(tx => tx.finish({ ...tx.get(own.runId)!, state: 'joined', into: asked.runId,
    ended_at: new Date().toISOString() }, { state: 'missing', text: null }));
  await h.report(asked.runId, b.id, 'done');
  h.end(asked.runId);
  await assert.rejects(request(h, b, parent.runId), { code: 'invalid_input' });
  await request(h, b, parent.runId, undefined, 'adopted');
});

test('a result that closed the parent\'s request and a borrowed one is judged for each request by its holder at the time', async t => {
  const { h, a, b, parent, pass } = await setup(t);
  const loan = await request(h, a, parent.runId, b.id);
  h.start(loan.runId);
  const asked = await request(h, b, loan.runId);
  h.end(loan.runId);
  h.start(asked.runId);
  const own = await request(h, b, parent.runId);
  h.store.write(tx => tx.finish({ ...tx.get(own.runId)!, state: 'joined', into: asked.runId,
    ended_at: new Date().toISOString() }, { state: 'missing', text: null }));
  await h.report(asked.runId, b.id, 'done');
  h.end(asked.runId);
  // The parent judges its own request while the borrower still holds the other.
  await call(h.root, ['task', 'decide', '--task', b.id, '--decision', 'adopted',
    '--expected-task-hash', (await h.current(b.id)).hash], asRun(h.root, parent.runId));
  h.end(parent.runId);
  await cli(h.root, 'task', 'move', '--task', a.id, '--parent', h.U.id, '--expected-task-hash', (await h.current(a.id)).hash);
  const lender = (await pass()).acceptedRequestIds.map(id => h.store.getRequest(id)!).find(row => row.taskId === h.T.id)!.runId!;
  h.start(lender);
  await assert.rejects(request(h, b, lender), { code: 'invalid_input' });
  await request(h, b, lender, undefined, 'adopted');
  const judged = h.store.connection.prepare('SELECT request_id,decision_id FROM result_decision_requests').all();
  assert.deepEqual(judged.map(row => row.request_id).sort(), [asked.requestId, own.requestId].sort());
  assert.equal(new Set(judged.map(row => row.decision_id)).size, 2);
});

test('a borrower judges only a result that closed its own Request, and the start order stays with the parent', async t => {
  const { h, a, b, parent } = await setup(t);
  // The parent's own Request to the lent task finished before the loan: that result is the parent's to judge.
  const own = await request(h, b, parent.runId);
  h.start(own.runId);
  await h.report(own.runId, b.id, 'done');
  h.end(own.runId);
  const loan = await request(h, a, parent.runId, b.id);
  h.end(parent.runId);
  h.start(loan.runId);
  const decide = async (run: string) => call(h.root, ['task', 'decide', '--task', b.id, '--decision', 'adopted',
    '--expected-task-hash', (await h.current(b.id)).hash], asRun(h.root, run));
  await assert.rejects(decide(loan.runId), { code: 'forbidden' });
  await assert.rejects(request(h, b, loan.runId, undefined, 'adopted'), { code: 'forbidden' });
  await assert.rejects(call(h.root, ['dependency', 'clear', '--task', b.id,
    '--expected-task-hash', (await h.current(b.id)).hash], asRun(h.root, loan.runId)), { code: 'forbidden' });
  // Without a verdict the borrower may ask.
  await request(h, b, loan.runId);
});

test('refuses user-owned grants, unrelated callers, and a waiting cycle at either entry', async t => {
  const { h, a, b, parent } = await setup(t);
  await assert.rejects(request(h, a, undefined, b.id), { code: 'forbidden' });
  const personWork = await request(h, b);
  h.start(personWork.runId);
  await assert.rejects(request(h, a, parent.runId, b.id), { code: 'forbidden' });
  await h.report(personWork.runId, b.id, 'done');
  h.end(personWork.runId);

  const loan = await request(h, a, parent.runId, b.id);
  h.start(loan.runId);
  const reverse = await request(h, b, parent.runId, a.id);
  await request(h, b, loan.runId);
  h.start(reverse.runId);
  await assert.rejects(request(h, a, reverse.runId), /wait for each other/);

  // A dependency on an unfinished task can create the same cycle before the target's first owner Run starts.
  const c = await sibling(h, 'Second verification');
  const newLoan = await request(h, a, parent.runId, c.id);
  assert.ok(newLoan.requestId);
  const cWork = await request(h, c, loan.runId);
  await assert.rejects(cli(h.root, 'dependency', 'set', '--task', c.id, '--after', a.id,
    '--expected-task-hash', (await h.current(c.id)).hash), /deadlock/);
  assert.equal(h.store.get(cWork.runId)?.state, 'queued');
  assert.equal(await userBall(h.root, a.id), null);
});

test('when a borrowed task moves and then fails, its current parent receives the failure', async t => {
  const { h, a, b, parent, pass } = await setup(t);
  const loan = await request(h, a, parent.runId, b.id);
  h.start(loan.runId);
  const work = await request(h, b, loan.runId);
  h.start(work.runId);
  await cli(h.root, 'task', 'move', '--task', b.id, '--parent', h.U.id,
    '--expected-task-hash', (await h.current(b.id)).hash);
  assert.equal(h.store.readReturns().find(row => row.requestId === work.requestId)?.outcome, 'moved');
  assert.ok(h.store.getRequest(loan.requestId)?.loanEndedAt, 'a lent task that leaves its parent ends the loan');
  await assert.rejects(request(h, b, loan.runId), { code: 'forbidden' });
  h.end(work.runId, 'failed');
  const cause = [...(await h.current(b.id)).meta.log].reverse().find(row => row.toState === 'error');
  assert.ok(h.store.readReturns().some(row => row.causeLogId === cause?.id && row.toTaskId === h.U.id));
  assert.ok((await pass()).acceptedRequestIds.some(id => h.store.getRequest(id)?.taskId === h.U.id));
});

test('direct user work added after borrowing still leaves the failure with the user', async t => {
  const { h, a, b, parent, wakes } = await setup(t);
  const loan = await request(h, a, parent.runId, b.id);
  h.end(parent.runId);
  h.start(loan.runId);
  const work = await request(h, b, loan.runId);
  h.start(work.runId);
  h.end(loan.runId);
  await request(h, b);
  h.end(work.runId, 'failed');
  const next = await wakes(a.id);
  assert.equal(h.store.readReturns().find(row => row.requestId === work.requestId)?.outcome, 'failed');
  assert.ok(await userBall(h.root, b.id), 'the user keeps the decision on their failed work');
  h.start(next);
  await assert.rejects(request(h, b, next), { code: 'forbidden' });
});

test('holding and unholding a lent task notifies both the borrower and the parent', async t => {
  const { h, a, b, parent } = await setup(t);
  const loan = await request(h, a, parent.runId, b.id);
  const direct = await request(h, b, parent.runId);
  h.start(loan.runId);
  h.start(direct.runId);
  const borrowed = await request(h, b, loan.runId);
  for (const state of ['held', 'doing'] as const) {
    await h.personReport(b.id, state, 'Change verification hold');
    const change = (await h.current(b.id)).meta.log.at(-1)!;
    const rows = h.store.readReturns();
    assert.deepEqual(new Set(rows.filter(row => row.outcome === 'work_changed' && row.causeLogId === change.id)
      .map(row => row.toTaskId)), new Set([a.id, h.T.id]));
    assert.ok(!rows.some(row => row.requestId === borrowed.requestId || row.requestId === direct.requestId));
  }
});
