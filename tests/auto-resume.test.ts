import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { stringify } from 'yaml';
import { RunStore, unclosedSent } from '@alpacawork/runs';
import { migrateDatabaseConnection, packagedMigrationFiles, standardMigrationHistorySQL } from '@alpacawork/db';
import { commandPath } from '@alpacawork/contract/command-path';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { RequestService } from '@alpacawork/backend/test-dist/control/requests.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { TaskRepository } from '@alpacawork/backend/test-dist/control/task-store.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { PlacementStore } from '@alpacawork/backend/test-dist/control/placements.js';
import { stopRunsIn } from '@alpacawork/backend/test-dist/runs/entry.js';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { RunEventImporter } from '@alpacawork/backend/test-dist/runs/event-importer.js';
import { executionFolder, names } from '@alpacawork/backend/test-dist/runs/execution-files.js';
import { reserveAttempt } from '@alpacawork/backend/test-dist/runs/execution-control.js';
import { readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { acceptDueResume, resumeStatus } from '@alpacawork/backend/test-dist/control/auto-resume.js';
import { isLive, processRows } from './helpers/process-groups.ts';
import { now, receipts, setup, until } from './runs-runtime.fixture.ts';

const human = { kind: 'human' } as const;
const model = 'claude-sonnet-4-6';
/** The fake agent reports a weekly limit that resets at 2100-01-01T00:00:00Z. */
const release = Date.parse('2100-01-01T00:00:00Z');
const minutes = (count: number) => new Date(release + count * 60_000).toISOString();

async function stopped(t: TestContext, beforeResult: unknown[] = []) {
  const h = await setup(t);
  const source = h.create('claude', { weeklyLimit: true, beforeResult }, { session: { provider: 'claude', id: randomUUID() } });
  await h.tick();
  await h.waitState(source, 'failed');
  await h.pass();
  const task = () => new TaskRepository(h.root, h.store.connection).get(h.taskId);
  await until(() => task().meta.baseState === 'error', 'failed owner recorded on Task');
  const status = () => resumeStatus(h.root, h.store.connection, h.taskId).autoResume;
  const target = () => {
    const failure = [...task().meta.log].reverse().find(entry => entry.toState === 'error')!;
    return { failureLogId: failure.id, runId: failure.runId!, placementRevision: 1 };
  };
  const manual = () => new RequestService(h.root).request({ taskId: h.taskId, requestId: randomUUID(),
    mode: 'continue', body: 'Continue this conversation', expectedTaskHash: task().hash,
    expectedPlacementRevision: 1, expectedHeadRunId: target().runId, resumeFrom: target() },
  { purpose: 'instruction', actor: human });
  /** A due pass of a receiver that started afresh at `at`. */
  const arrive = (at: string) => {
    const restarted = new RunStore(h.root, { busyTimeoutMs: 1000 });
    try { acceptDueResume(restarted, Date.parse(at)); } finally { restarted.close(); }
  };
  const report = (state: 'held' | 'error' | 'stopped') => new TaskReportService(h.root).report({ task: h.taskId, state,
    title: `Report ${state}`, opId: randomUUID(), expectedTaskHash: task().hash }, human, human);
  const latest = () => h.store.read().filter(run => run.task === h.taskId).at(-1)!;
  const counts = () => ({ requests: h.store.connection.prepare('SELECT count(*) AS n FROM requests WHERE task_id=?').get(h.taskId)!.n,
    runs: h.store.read().filter(run => run.task === h.taskId).length,
    launches: receipts(h.root).length, inputs: receipts(h.root).filter(r => r.prompt).length });
  return { ...h, task, status, target, source, manual, arrive, report, latest, counts };
}

test('a timed limit continues by itself once, after its release, across a receiver restart', { timeout: 30_000 }, async t => {
  const h = await stopped(t);
  const server = await startServer(h.root, 0);
  try {
    const url = new URL(commandPath('task/resume-status'), server.url); url.searchParams.set('task', h.taskId);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { autoResume: { kind: 'scheduled', at: minutes(1) } });
  } finally { await server.close(); }
  h.arrive(minutes(0.5));
  assert.deepEqual(h.counts(), { requests: 1, runs: 1, launches: 1, inputs: 1 }, 'nothing is admitted before its due time');
  h.release('check-resume');
  writeFileSync(h.gate('resume-model'), model);
  h.pauseProjection();
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(minutes(1)) });
  const restarted = await startServer(h.root, 0);
  try {
    const run = await until(() => h.latest().id !== h.source.id && h.latest(), 'restarted receiver continues the stop');
    await assert.rejects(h.manual(), { detail: { resumeReason: 'already_accepted', preserveDraft: true } });
    assert.deepEqual(run.session, h.source.session);
    assert.equal(run.resumes, h.source.id);
    const request = h.store.getRequest(run.requestId)!;
    assert.equal(request.purpose, 'resume_continuation', 'History tells the server’s continuation from one typed by hand');
    assert.deepEqual(request.author, { kind: 'placement', placementId: h.ownerPlacementId });
    await h.waitState(run, 'succeeded');
  } finally { await restarted.close(); t.mock.timers.reset(); }
  h.arrive(minutes(60));
  assert.deepEqual(h.counts(), { requests: 2, runs: 2, launches: 2, inputs: 2 });
});

async function placedChild(h: Awaited<ReturnType<typeof setup>>) {
  const { tasks: [child] } = await new ControlTaskCommands(h.root, human, human)
    .create({ parentId: h.taskId, userRequested: false, tasks: [{ title: 'Child work' }] });
  assert.ok(child);
  const placements = new PlacementStore(h.root);
  try {
    const { placement } = placements.createAndPlace({ taskId: child.id, profileKey: 'claude', responsible: true });
    return { task: child.id, placementId: placement.id, role: 'owner' as const };
  } finally { placements.close(); }
}

test('a child continues under its original caller and can still be stopped by the parent Run', { timeout: 30_000 }, async t => {
  const h = await setup(t, { depth: 2 });
  const child = await placedChild(h);
  const parent = h.create('claude', { gate: h.gate('parent') });
  const source = h.create('claude', { weeklyLimit: true }, {
    ...child, caller: { run: parent.id }, session: { provider: 'claude', id: randomUUID() },
  });
  await h.tick(); await h.waitState(source, 'failed'); await h.pass();
  const db = h.store.connection;
  const failure = h.store.readReturns().find(row => row.requestId === source.requestId);
  assert.equal(failure?.outcome, 'failed');
  assert.equal(failure.toTaskId, h.taskId);
  acceptDueResume(h.store, Date.parse(minutes(1)));
  const continued = h.store.read().filter(run => run.task === child.task).at(-1)!;
  assert.notEqual(continued.id, source.id);
  assert.deepEqual(continued.caller, { run: source.id });
  assert.deepEqual(unclosedSent(db, h.root, [child.task]).get(child.task), []);
  const settings = readAgentsSettings(h.root);
  assert.ok(settings.ok);
  h.store.prepareFolder(continued.id);
  h.store.write(tx => {
    const running = { ...continued, state: 'running' as const, started_at: now() };
    tx.update(running);
    reserveAttempt(h.store, tx, running, new URL('../apps/backend/dist/backend.js', import.meta.url).pathname, settings.config.limits);
  });

  const task = () => new TaskRepository(h.root, db).get(child.task);
  const result = await new TaskReportService(h.root).report({
    task: child.task, state: 'done', title: 'Finished after continuing', description: 'The child result is ready.',
    opId: randomUUID(), expectedTaskHash: task().hash,
  }, { kind: 'placement', placementId: child.placementId }, {
    kind: 'run', runId: continued.id, placementId: child.placementId, taskId: child.task, role: 'owner', responsible: true,
  });
  assert.equal(result.task.state, 'done');
  await assert.rejects(new RequestService(h.root).request({
    taskId: child.task, body: 'Revise this result', requestId: randomUUID(), expectedTaskHash: task().hash,
    expectedPlacementRevision: 1,
  }, { purpose: 'instruction', actor: { kind: 'placement', placementId: parent.placementId }, actorRunId: parent.id }),
  { message: /Choose --decision/ });
  const stopped = h.store.write(tx => stopRunsIn(h.store, tx, [parent.id]));
  assert.ok(stopped.result.stop_requested.includes(continued.id));
});

test('the scheduled message is hidden while automatic requests are disabled', { timeout: 30_000 }, async t => {
  const h = await stopped(t);
  writeFileSync(join(h.root, 'config.yaml'), stringify({ ...h.config, limits: { ...h.config.limits, automatic_per_placement: 0 } }));
  assert.equal(h.status(), null);
  h.arrive(minutes(1));
  assert.equal(h.counts().requests, 1);
});

test('a failed automatic admission leaves other queued work able to start', { timeout: 30_000 }, async t => {
  const h = await stopped(t);
  h.pauseProjection();
  const other = h.create('claude', {}, await placedChild(h));
  const db = h.store.connection;
  const due = db.prepare('SELECT attempt_id FROM run_attempts WHERE resume_due_at IS NOT NULL').get()!;
  db.prepare('UPDATE run_attempts SET resume_due_at=? WHERE attempt_id=?').run(new Date(0).toISOString(), due.attempt_id!);
  db.exec(`CREATE TRIGGER fail_auto_resume BEFORE INSERT ON resume_acceptances
    BEGIN SELECT RAISE(ABORT, 'fixture admission fault'); END`);
  const log = t.mock.method(console, 'error', () => {});
  const settled = await h.tick();
  assert.equal(h.counts().requests, 1, 'the partial admission is rolled back');
  assert.equal(h.status(), null, 'the failed deadline is cleared');
  assert.ok(log.mock.calls.some(call => String(call.arguments[0]).includes(String(due.attempt_id))));
  assert.ok(settled.launched.includes(other.id));
});

test('a continuation that stops on the limit again is retried with longer waits, then left for a person', { timeout: 60_000 }, async t => {
  const h = await stopped(t);
  h.release('check-resume'); h.release('limit-again');
  writeFileSync(h.gate('resume-model'), model);
  for (const [round, delay] of [1, 5, 15, 30].entries()) {
    assert.deepEqual(h.status(), { kind: 'scheduled', at: minutes(delay) }, `round ${round + 1} waits ${delay} minutes`);
    h.arrive(minutes(delay));
    const run = h.latest();
    assert.equal(h.store.getRequest(run.requestId)?.purpose, 'resume_continuation');
    await h.tick(); await h.waitState(run, 'failed'); await h.pass();
    await until(() => h.task().meta.log.at(-1)?.runId === run.id, `round ${round + 1} stop is recorded`);
  }
  assert.deepEqual(h.status(), { kind: 'exhausted', tries: 4 });
  h.arrive(minutes(24 * 60));
  assert.deepEqual(h.counts(), { requests: 5, runs: 5, launches: 5, inputs: 5 });
  const manual = await h.manual();
  assert.equal(h.store.getRequest(manual.requestId)?.purpose, 'instruction', 'a person can still continue by hand');
});

test('continuing by hand first leaves nothing for the due time', { timeout: 30_000 }, async t => {
  const h = await stopped(t);
  h.release('check-resume'); writeFileSync(h.gate('resume-model'), model);
  const manual = await h.manual();
  h.arrive(minutes(1));
  await h.tick(); await h.waitState(h.store.get(manual.runId)!, 'succeeded');
  assert.equal(h.store.getRequest(manual.requestId)?.purpose, 'instruction');
  assert.equal(h.store.connection.prepare('SELECT count(*) AS n FROM run_attempts WHERE resume_due_at IS NOT NULL').get()!.n, 0);
  assert.deepEqual(h.counts(), { requests: 2, runs: 2, launches: 2, inputs: 2 });
});

for (const change of ['held and resumed', 'stopped', 'another AI', 'another request'] as const) {
  test(`a stop is not continued by itself after the person's change: ${change}`, { timeout: 30_000 }, async t => {
    const h = await stopped(t);
    if (change === 'held and resumed') { await h.report('held'); await h.report('error'); }
    else if (change === 'stopped') await h.report('stopped');
    else if (change === 'another AI') await new PlacementCommands(h.root).placeNewResponsible({ taskId: h.taskId, profileKey: 'codex',
      expectedTaskHash: h.task().hash, replacePlacementId: h.ownerPlacementId, expectedPlacementRevision: 1 }, human);
    else await new RequestService(h.root).request({ taskId: h.taskId, requestId: randomUUID(), body: 'Do this instead',
      expectedTaskHash: h.task().hash, expectedPlacementRevision: 1, expectedHeadRunId: h.source.id }, { purpose: 'instruction', actor: human });
    assert.equal(h.status(), null, 'the stopped Task no longer says it continues by itself');
    const requests = Number(h.counts().requests);
    h.arrive(minutes(1));
    assert.equal(h.counts().requests, requests);
    assert.equal(h.store.connection.prepare('SELECT count(*) AS n FROM run_attempts WHERE resume_due_at IS NOT NULL').get()!.n, 0,
      'the refused due time is spent');
  });
}

test('a failed turn with streamed text keeps its answer and is not continued by itself', { timeout: 30_000 }, async t => {
  const h = await stopped(t, [{ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Partial reply' } } }]);
  assert.equal(h.store.getText(h.source.id)?.result, 'Partial reply');
  assert.equal(h.status(), null);
  h.arrive(minutes(1));
  assert.deepEqual(h.counts(), { requests: 1, runs: 1, launches: 1, inputs: 1 });
});

for (const boundary of ['reserved', 'manager claimed', 'provider opened', 'model changed'] as const) {
  test(`an automatic continuation rechecks scope and identity at ${boundary}`, { timeout: 30_000 }, async t => {
    const h = await stopped(t);
    h.arrive(minutes(1)); h.release('check-resume');
    const run = h.latest();
    assert.equal(run.state, 'queued');
    const hold = () => h.report('held');
    if (boundary === 'reserved') {
      const settings = readAgentsSettings(h.root);
      assert.ok(settings.ok);
      h.store.prepareFolder(run.id);
      h.store.write(tx => {
        const running = { ...run, state: 'running' as const, started_at: now() };
        tx.update(running);
        reserveAttempt(h.store, tx, running, new URL('../apps/backend/dist/backend.js', import.meta.url).pathname, settings.config.limits);
      });
      await hold();
      await h.tick();
    } else if (boundary === 'manager claimed') {
      h.pauseProjection();
      await h.tick();
      const attempt = h.store.connection.prepare('SELECT attempt_id FROM run_attempts WHERE run_no=?').get(Number(run.id.slice(1)))!;
      const events = join(executionFolder(h.root, run.id, String(attempt.attempt_id)), 'events');
      await until(() => names(events).length >= 2, 'claimed manager waits for spawn permission');
      await hold();
      const restarted = new RunStore(h.root, { busyTimeoutMs: 1000 });
      try {
        const importer = new RunEventImporter(restarted);
        await until(() => { importer.pass(); return restarted.get(run.id)?.ended_at; }, 'manager exits after spawn was refused');
      } finally { restarted.close(); }
    } else {
      await h.tick();
      await until(() => receipts(h.root).length === 2, 'provider is waiting for an identity response');
      assert.ok(!existsSync(h.gate('resume-model')));
      if (boundary === 'provider opened') await hold();
      writeFileSync(h.gate('resume-model'), boundary === 'model changed' ? 'claude-opus-4-8' : model);
    }
    await until(() => h.store.get(run.id)?.ended_at, 'invalidated Run settles');
    assert.notEqual(h.store.get(run.id)?.state, 'succeeded');
    h.arrive(minutes(60));
    assert.deepEqual(h.counts(), { requests: 2, runs: 2,
      launches: boundary === 'provider opened' || boundary === 'model changed' ? 2 : 1, inputs: 1 });
  });
}

test('a resumed provider exiting without an input receipt leaves the Run for review', { timeout: 30_000 }, async t => {
  const h = await stopped(t);
  h.arrive(minutes(1)); h.release('check-resume'); h.release('lose-resume-receipt');
  writeFileSync(h.gate('resume-model'), model);
  const run = h.latest();
  await h.tick(); await h.waitState(run, 'needs_review');
  h.arrive(minutes(60)); await h.tick();
  assert.equal(h.status(), null);
  assert.deepEqual(h.counts(), { requests: 2, runs: 2, launches: 2, inputs: 2 });
});

test('a restarted receiver recovers a crashed manager without sending the first resumed input', { timeout: 30_000 }, async t => {
  const h = await stopped(t);
  h.arrive(minutes(1)); h.release('check-resume');
  const run = h.latest();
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
    await until(() => h.store.get(run.id)?.ended_at, 'recovery settles the uncertain start');
    await until(() => exited(agent.pid), 'recovery stops the original provider process');
    await assert.rejects(h.manual(), { detail: { resumeReason: 'already_accepted', preserveDraft: true } });
  } finally { await restarted.close(); }
  h.arrive(minutes(60));
  assert.deepEqual(h.counts(), { requests: 2, runs: 2, launches: 2, inputs: 1 });
});

/** A control database with the migrations before `until`. */
function migratedTo(file: string, until: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec(standardMigrationHistorySQL('control'));
  const record = db.prepare('INSERT INTO __drizzle_migrations(hash,created_at,name,applied_at) VALUES (?,?,?,?)');
  for (const migration of packagedMigrationFiles('control')) {
    if (migration.name === until) break;
    for (const sql of migration.sql) db.exec(sql);
    record.run(migration.hash, migration.folderMillis, migration.name, new Date(0).toISOString());
  }
  return db;
}

test('an existing database keeps its Requests and Runs, and starts with nothing due', { timeout: 30_000 }, async t => {
  const h = await stopped(t), dir = mkdtempSync(join(tmpdir(), 'alpacawork-auto-resume-migration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const current = join(dir, 'current.db');
  h.store.connection.prepare('VACUUM INTO ?').run(current);
  // The same records written before this migration: the earlier schema, filled with the columns it has.
  const before = migratedTo(join(dir, 'before.db'), '20261220143000_auto_resume');
  try {
    before.exec('PRAGMA foreign_keys=OFF');
    before.exec(`ATTACH '${current}' AS cur`);
    const triggers = before.prepare("SELECT sql FROM main.sqlite_schema WHERE type='trigger'").all().map(row => String(row.sql));
    for (const row of before.prepare("SELECT name FROM main.sqlite_schema WHERE type='trigger'").all()) before.exec(`DROP TRIGGER "${row.name}"`);
    const tables = before.prepare("SELECT name,wr FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%' AND name<>'__drizzle_migrations'").all();
    for (const { name, wr } of tables) {
      const columns = (schema: string) => before.prepare(`SELECT name FROM pragma_table_info(?,?)`).all(String(name), schema).map(row => String(row.name));
      const shared = columns('main').filter(column => columns('cur').includes(column)).map(column => `"${column}"`);
      const keep = wr ? shared : ['rowid', ...shared];
      before.exec(`DELETE FROM main."${name}"`);
      before.exec(`INSERT INTO main."${name}"(${keep}) SELECT ${keep} FROM cur."${name}"`);
    }
    for (const sql of triggers) before.exec(sql);
    before.exec('DETACH cur');
  } finally { before.close(); }

  const db = new DatabaseSync(join(dir, 'before.db'));
  t.after(() => db.close());
  const requests = () => db.prepare('SELECT rowid,* FROM requests ORDER BY rowid').all();
  const schema = () => new Map(db.prepare("SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name<>'__drizzle_migrations'").all()
    .map(row => [String(row.name), String(row.sql)]));
  const kept = requests(), runs = db.prepare('SELECT * FROM runs ORDER BY id').all(), earlier = schema();
  assert.ok(kept.length && runs.length, 'the earlier database has the stopped Task\'s Request and Run');
  const target = packagedMigrationFiles('control').find(migration => migration.name === '20261220143000_auto_resume');
  assert.ok(target, 'auto_resume migration is packaged');
  db.exec('PRAGMA foreign_keys=OFF; BEGIN');
  for (const sql of target.sql) db.exec(sql);
  db.prepare('INSERT INTO __drizzle_migrations(hash,created_at,name,applied_at) VALUES (?,?,?,?)')
    .run(target.hash, target.folderMillis, target.name, new Date(0).toISOString());
  db.exec('COMMIT; PRAGMA foreign_keys=ON');
  const afterAutoResume = schema(), changed = new Set(['requests', 'run_attempts', 'task_request_reference']);
  assert.deepEqual([...earlier].filter(([name, sql]) => !changed.has(name) && afterAutoResume.get(name) !== sql).map(([name]) => name), [],
    'the rebuild preserves every other index and trigger');
  migrateDatabaseConnection(db, 'control');
  assert.deepEqual(requests(), kept);
  assert.deepEqual(db.prepare('SELECT * FROM runs ORDER BY id').all(), runs);
  assert.equal(db.prepare(`SELECT count(*) AS n FROM run_attempts WHERE resume_evidence IS NOT NULL OR resume_due_at IS NOT NULL
    OR resume_spawn IS NOT NULL OR resume_input IS NOT NULL`).get()!.n, 0, 'nothing recorded earlier becomes due');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
