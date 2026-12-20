import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { RunStore } from '@alpacawork/runs';
import { commandPath } from '@alpacawork/contract/command-path';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { RequestService } from '@alpacawork/backend/test-dist/control/requests.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { TaskRepository } from '@alpacawork/backend/test-dist/control/task-store.js';
import { RunEventImporter } from '@alpacawork/backend/test-dist/runs/event-importer.js';
import { executionFolder, names } from '@alpacawork/backend/test-dist/runs/execution-files.js';
import { reserveAttempt } from '@alpacawork/backend/test-dist/runs/execution-control.js';
import { readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { acceptDueResume, resumeStatus, scheduleResume } from '@alpacawork/backend/test-dist/control/resume-reservations.js';
import { commandFetch } from './helpers/command-fetch.ts';
import { isLive, processRows } from './helpers/process-groups.ts';
import { now, receipts, setup, until } from './runs-runtime.fixture.ts';

const human = { kind: 'human' } as const;
const model = 'claude-sonnet-4-6';

async function stopped(t: TestContext, beforeResult: unknown[] = []) {
  const h = await setup(t);
  const source = h.create('claude', { weeklyLimit: true, beforeResult }, { session: { provider: 'claude', id: randomUUID() } });
  await h.tick();
  await h.waitState(source, 'failed');
  await h.pass();
  const status = () => resumeStatus(h.root, h.store.connection, h.taskId);
  await until(() => status().target, 'failed owner recorded on Task');
  const task = () => new TaskRepository(h.root, h.store.connection).get(h.taskId);
  const at = new Date(Date.now() + 60_000).toISOString();
  const input = { task: h.taskId, resumeFrom: status().target!, time: { kind: 'custom', at } as const };
  const manual = () => new RequestService(h.root).request({ taskId: h.taskId, requestId: randomUUID(),
    mode: 'continue', body: 'Continue this conversation', expectedTaskHash: task().hash,
    expectedPlacementRevision: input.resumeFrom.placementRevision, expectedHeadRunId: source.id, resumeFrom: input.resumeFrom },
  { purpose: 'instruction', actor: human });
  const schedule = () => scheduleResume(h.root, input, randomUUID(), human);
  const arrive = () => {
    const restarted = new RunStore(h.root, { busyTimeoutMs: 1000 });
    try { acceptDueResume(restarted, Date.parse(at)); } finally { restarted.close(); }
  };
  const hold = () => new TaskReportService(h.root).report({ task: h.taskId, state: 'held', title: 'Pause work',
    opId: randomUUID(), expectedTaskHash: task().hash }, human, human);
  const counts = () => ({ requests: h.store.connection.prepare('SELECT count(*) AS n FROM requests WHERE task_id=?').get(h.taskId)!.n,
    runs: h.store.read().filter(run => run.task === h.taskId).length,
    launches: receipts(h.root).length, inputs: receipts(h.root).filter(r => r.prompt).length });
  return { ...h, status, input, source, manual, schedule, arrive, hold, counts };
}

test('HTTP reservation survives a receiver restart and admits the stopped conversation only once', { timeout: 30_000 }, async t => {
  const h = await stopped(t);
  const server = await startServer(h.root, 0);
  try {
    const route = (name: string) => new URL(commandPath(`task/${name}`), server.url);
    const read = async () => {
      const url = route('resume-status'); url.searchParams.set('task', h.taskId);
      const response = await fetch(url);
      assert.equal(response.status, 200);
      return response.json();
    };
    const post = (name: string, input: object) => commandFetch(route(name), { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
    assert.deepEqual((await read()).eligibility, { eligible: true, releaseAt: '2100-01-01T00:00:00.000Z' });
    const first = await post('resume-schedule', h.input);
    const saved = await first.json();
    assert.equal(first.status, 200, JSON.stringify(saved));
    const id = (await read()).reservation.id;
    const cancel = await post('resume-cancel', { task: h.taskId, reservationId: id });
    assert.equal(cancel.status, 200, JSON.stringify(await cancel.json()));
    assert.equal((await read()).reservation.state, 'cancelled');
    const second = await post('resume-schedule', h.input);
    assert.equal(second.status, 200, JSON.stringify(await second.json()));
  } finally { await server.close(); }
  assert.deepEqual(h.counts(), { requests: 1, runs: 1, launches: 1, inputs: 1 });
  h.release('check-resume');
  writeFileSync(h.gate('resume-model'), model);
  h.pauseProjection();
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(h.input.time.at) });
  const restarted = await startServer(h.root, 0);
  try {
    const accepted = await until(() => {
      const reservation = h.status().reservation;
      return reservation?.state === 'accepted' && reservation;
    }, 'restarted receiver accepts the elapsed reservation');
    await assert.rejects(h.manual(), { detail: { resumeReason: 'already_accepted', preserveDraft: true } });
    const run = h.store.get(accepted.runId!)!;
    assert.deepEqual(run.session, h.source.session);
    assert.equal(run.resumes, h.source.id);
    assert.equal(h.store.getRequest(accepted.requestId!)?.reserved, true, 'History tells a reserved Request from one typed by hand');
    await h.waitState(run, 'succeeded');
  } finally { await restarted.close(); t.mock.timers.reset(); }
  h.arrive();
  assert.deepEqual(h.counts(), { requests: 2, runs: 2, launches: 2, inputs: 2 });
});

test('manual continuation consumes the same stop and invalidates its reservation', { timeout: 30_000 }, async t => {
  const h = await stopped(t);
  h.schedule(); h.release('check-resume'); writeFileSync(h.gate('resume-model'), model);
  const manual = await h.manual();
  h.arrive();
  await h.tick(); await h.waitState(h.store.get(manual.runId)!, 'succeeded');
  const reservation = h.status().reservation;
  assert.equal(reservation?.reason, 'already_accepted');
  assert.deepEqual([reservation?.skippedBy, reservation?.skippedAt], ['continued', h.store.getRequest(manual.requestId)?.submittedAt]);
  assert.equal(h.store.getRequest(manual.requestId)?.reserved, undefined);
  assert.deepEqual(h.counts(), { requests: 2, runs: 2, launches: 2, inputs: 2 });
});

test('a reservation lapses when its Task was held and resumed after it was saved', { timeout: 30_000 }, async t => {
  const h = await stopped(t);
  h.schedule();
  await h.hold();
  await new TaskReportService(h.root).report({ task: h.taskId, state: 'error', title: 'Resume work',
    opId: randomUUID(), expectedTaskHash: new TaskRepository(h.root, h.store.connection).get(h.taskId).hash }, human, human);
  assert.deepEqual(h.status().eligibility, { eligible: true, releaseAt: '2100-01-01T00:00:00.000Z' });
  h.arrive();
  assert.deepEqual({ ...h.store.connection.prepare('SELECT state,reason FROM resume_reservations WHERE task_id=?').get(h.taskId) },
    { state: 'skipped', reason: 'scope_changed' });
  assert.equal(h.status().reservation?.skippedBy, 'held', 'the skip names the hold, not only a changed scope');
  assert.deepEqual(h.counts(), { requests: 1, runs: 1, launches: 1, inputs: 1 });
});

test('a failed turn with streamed text keeps its answer and cannot be reserved', { timeout: 30_000 }, async t => {
  const h = await stopped(t, [{ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Partial reply' } } }]);
  assert.equal(h.store.getText(h.source.id)?.result, 'Partial reply');
  assert.deepEqual(h.status().eligibility, { eligible: false, reason: 'unsafe_end' });
  assert.throws(h.schedule, { detail: { resumeReason: 'unsafe_end', preserveDraft: true } });
});

for (const boundary of ['reserved', 'manager claimed', 'provider opened', 'model changed'] as const) {
  test(`resume rechecks scope and identity at ${boundary}`, { timeout: 30_000 }, async t => {
    const h = await stopped(t);
    h.schedule(); h.arrive(); h.release('check-resume');
    const run = h.store.get(h.status().reservation!.runId!)!;
    assert.equal(run.state, 'queued');
    if (boundary === 'reserved') {
      const settings = readAgentsSettings(h.root);
      assert.ok(settings.ok);
      h.store.prepareFolder(run.id);
      h.store.write(tx => {
        const running = { ...run, state: 'running' as const, started_at: now() };
        tx.update(running);
        reserveAttempt(h.store, tx, running, new URL('../apps/backend/dist/backend.js', import.meta.url).pathname, settings.config.limits);
      });
      await h.hold();
      await h.tick();
    } else if (boundary === 'manager claimed') {
      h.pauseProjection();
      await h.tick();
      const attempt = h.store.connection.prepare('SELECT attempt_id FROM run_attempts WHERE run_no=?').get(Number(run.id.slice(1)))!;
      const events = join(executionFolder(h.root, run.id, String(attempt.attempt_id)), 'events');
      await until(() => names(events).length >= 2, 'claimed manager waits for spawn permission');
      await h.hold();
      const restarted = new RunStore(h.root, { busyTimeoutMs: 1000 });
      try {
        const importer = new RunEventImporter(restarted);
        await until(() => { importer.pass(); return restarted.get(run.id)?.ended_at; }, 'manager exits after spawn was refused');
      } finally { restarted.close(); }
    } else {
      await h.tick();
      await until(() => receipts(h.root).length === 2, 'provider is waiting for an identity response');
      assert.ok(!existsSync(h.gate('resume-model')));
      if (boundary === 'provider opened') await h.hold();
      writeFileSync(h.gate('resume-model'), boundary === 'model changed' ? 'claude-opus-4-8' : model);
    }
    await until(() => h.store.get(run.id)?.ended_at, 'invalidated Run settles');
    h.arrive();
    assert.equal(h.status().reservation?.state, 'skipped');
    assert.deepEqual(h.counts(), { requests: 2, runs: 2,
      launches: boundary === 'provider opened' || boundary === 'model changed' ? 2 : 1, inputs: 1 });
  });
}

test('a resumed provider exiting without an input receipt leaves the Run for review', { timeout: 30_000 }, async t => {
  const h = await stopped(t);
  h.schedule(); h.arrive(); h.release('check-resume'); h.release('lose-resume-receipt');
  writeFileSync(h.gate('resume-model'), model);
  const run = h.store.get(h.status().reservation!.runId!)!;
  await h.tick(); await h.waitState(run, 'needs_review');
  h.arrive(); await h.tick();
  assert.equal(h.status().reservation?.reason, 'start_unconfirmed');
  assert.deepEqual(h.counts(), { requests: 2, runs: 2, launches: 2, inputs: 2 });
});

test('a restarted receiver recovers a crashed manager without sending the first resumed input', { timeout: 30_000 }, async t => {
  const h = await stopped(t);
  h.schedule(); h.arrive(); h.release('check-resume');
  const run = h.store.get(h.status().reservation!.runId!)!;
  await h.tick();
  const agent = await h.ready(run);
  const manager = h.store.get(run.id)!.pids.manager!;
  assert.ok(manager > 1);
  assert.deepEqual(h.counts(), { requests: 2, runs: 2, launches: 2, inputs: 1 });
  h.pauseProjection();
  process.kill(manager, 'SIGKILL');
  const exited = (pid: number) => !processRows().some(row => row.pid === pid && isLive(row));
  await until(() => exited(manager), 'the Run manager exits before sending input');
  const restarted = await startServer(h.root, 0);
  try {
    await until(() => h.status().reservation?.state === 'skipped', 'recovery skips the uncertain start');
    await until(() => exited(agent.pid), 'recovery stops the original provider process');
    assert.equal(h.status().reservation?.reason, 'start_unconfirmed');
    await assert.rejects(h.manual(), { detail: { resumeReason: 'already_accepted', preserveDraft: true } });
  } finally { await restarted.close(); }
  h.arrive();
  assert.deepEqual(h.counts(), { requests: 2, runs: 2, launches: 2, inputs: 1 });
});
