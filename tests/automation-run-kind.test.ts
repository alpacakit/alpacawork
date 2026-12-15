/**
 * Automation Run kind (`role: 'automation'`):
 * - DB migration from baseline (data preservation, FK/CHECK/indexes/triggers) & CHECK/immutability enforcement
 * - Fake-AI lifecycle (launch + reply, per-Run cwd, stop queued & running, independent concurrency slot = 2)
 * - Security: CLI call with Run credential stripped is refused both before and after session import
 * - Run list scoping & read-model exclusion
 */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  migrateExistingDatabase,
  packagedMigrationFiles,
  standardMigrationHistorySQL,
} from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import {
  automationRunCwd,
  isAutomationRun,
  type AutomationRunRecord,
} from '@alpacawork/contract/run';
import { launchSnapshot, readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { resolveCaller } from '@alpacawork/backend/test-dist/control/credentials.js';
import { readRunList } from '@alpacawork/backend/test-dist/control/run-list.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { stopAutomationRun } from '@alpacawork/backend/test-dist/runs/entry.js';
import { publishCommands } from '@alpacawork/backend/test-dist/runs/execution-control.js';
import { AUTOMATION_AI_PARALLEL } from '@alpacawork/backend/test-dist/runs/scheduler.js';
import { readControlTree } from './helpers/control-tree.ts';
import { alive, receipts, setup, until } from './runs-runtime.fixture.ts';

function tempRoot(t: TestContext, prefix: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function createAutomation(
  h: Awaited<ReturnType<typeof setup>>,
  plan: object,
  options: {
    agent?: string;
    automationId?: string;
    runNumber?: number;
    operationId?: string;
    kind?: 'agent' | 'coordinator';
    projectId?: string;
  } = {},
): AutomationRunRecord {
  const agent = options.agent ?? 'plain';
  const settings = readAgentsSettings(h.root);
  assert.equal(settings.ok, true);
  if (!settings.ok) throw settings.error;
  const snapshot = launchSnapshot(settings.config, agent, 'start', h.path);
  assert.equal(snapshot.ok, true);
  if (!snapshot.ok) throw new Error(snapshot.code);
  const run = h.store.write(tx =>
    tx.createAutomationRun(
      {
        agent,
        session: null,
        launch: snapshot.launch,
        automation: {
          automationId: options.automationId ?? 'A1',
          runNumber: options.runNumber ?? 1,
          operationId: options.operationId ?? randomUUID(),
          kind: options.kind ?? 'agent',
          projectId: options.projectId ?? 'P2',
        },
      },
      JSON.stringify(plan),
    ),
  );
  h.store.prepareFolder(run.id);
  return run;
}

test('control migration preserves existing Runs and relations, restores indexes and triggers, and enforces 3-way Run ownership', t => {
  const root = tempRoot(t, 'alpacawork-auto-mig-');
  const dbDir = join(root, '.alpacawork');
  mkdirSync(dbDir, { recursive: true });
  const dbPath = join(dbDir, 'alpacawork.sqlite');

  const migrations = packagedMigrationFiles('control');
  const baseline = migrations[0]!;
  assert.equal(baseline.name, '20261212000000_control_baseline');

  // 1. Seed a database at the baseline schema with existing Task and Coordinator Runs + FK-referencing rows.
  const raw = new DatabaseSync(dbPath);
  try {
    raw.exec('PRAGMA foreign_keys = ON');
    raw.exec(standardMigrationHistorySQL('control'));
    for (const statement of baseline.sql) raw.exec(statement);
    raw.prepare('INSERT INTO __drizzle_migrations(id, hash, created_at, name) VALUES (1, ?, ?, ?)')
      .run(baseline.hash, baseline.folderMillis, baseline.name);

    const now = '2026-12-15T00:00:00.000Z';
    raw.prepare(`INSERT INTO tasks(id, kind, number, parent_id, project_task_id, title, lifecycle, base_state, hold, user_requested, revision, created_at, updated_at)
      VALUES ('p1-id', 'project', 1, NULL, NULL, 'Root', 'active', 'todo', 0, 0, 1, ?, ?)`).run(now, now);
    raw.prepare(`INSERT INTO tasks(id, kind, number, parent_id, project_task_id, title, lifecycle, base_state, hold, user_requested, revision, created_at, updated_at)
      VALUES ('p2-id', 'project', 2, 'p1-id', NULL, 'Project', 'active', 'todo', 0, 0, 1, ?, ?)`).run(now, now);
    raw.prepare(`INSERT INTO tasks(id, kind, number, parent_id, project_task_id, title, lifecycle, base_state, hold, user_requested, revision, created_at, updated_at)
      VALUES ('t3-id', 'task', 3, 'p2-id', 'p2-id', 'Task', 'active', 'todo', 0, 0, 1, ?, ?)`).run(now, now);
    raw.prepare(`INSERT INTO agents(id, created_at) VALUES ('A-agent-1', ?)`).run(now);
    raw.prepare(`INSERT INTO placements(id, task_id, agent_id, profile_key, responsible, started_at, revision)
      VALUES ('P-seat-1', 'T3', 'A-agent-1', 'codex', 1, ?, 1)`).run(now);
    raw.prepare(`INSERT INTO requests(id, task_id, placement_id, placement_revision, task_hash, mode, body, purpose, author, submitted_at, delivery_state)
      VALUES ('req-task-1', 'T3', 'P-seat-1', 1, ?, 'new', 'do work', 'instruction', '{"kind":"human"}', ?, 'queued')`)
      .run('0'.repeat(64), now);
    raw.prepare(`INSERT INTO coordinator_conversations(id, started_at) VALUES ('conv-1', ?)`).run(now);
    raw.prepare(`INSERT INTO requests(id, conversation_id, coordinator_turn_no, mode, body, purpose, author, submitted_at, delivery_state)
      VALUES ('req-coord-1', 'conv-1', 1, 'new', 'hello', 'instruction', '{"kind":"human"}', ?, 'queued')`).run(now);

    const launch = { adapter: 'codex', argv: ['codex'], env: [], path: '/bin', values: {} };
    const taskRunRecord = {
      id: 'R1', task: 'T3', placementId: 'P-seat-1', requestId: 'req-task-1', agent: 'codex', role: 'owner',
      resumes: null, continues: false, session: null, caller: null, cwd: root, launch,
      state: 'succeeded', reason: null, into: null, stop_requested: false, exit: { code: 0, signal: null },
      usage: null, created_at: now, started_at: now, ended_at: now, pids: { manager: null, agent: null },
    };
    const coordRunRecord = {
      id: 'R2', task: null, placementId: null, requestId: 'req-coord-1', agent: 'codex', role: 'coordinator',
      resumes: null, continues: false, session: null, caller: null, cwd: root, launch,
      state: 'succeeded', reason: null, into: null, stop_requested: false, exit: { code: 0, signal: null },
      usage: null, created_at: now, started_at: now, ended_at: now, pids: { manager: null, agent: null },
      conversationId: 'conv-1', message: { context: null, attachments: [], intent: null },
    };
    raw.prepare(`INSERT INTO runs(id, record, prompt, result, result_state) VALUES (1, ?, 'task prompt', 'ok', 'present')`)
      .run(JSON.stringify(taskRunRecord));
    raw.prepare(`INSERT INTO runs(id, record, prompt, result, result_state) VALUES (2, ?, 'coord prompt', 'hi', 'present')`)
      .run(JSON.stringify(coordRunRecord));
    raw.prepare(`UPDATE run_sequence SET next_number = 3 WHERE singleton = 1`).run();
    raw.prepare(`INSERT INTO run_attempts(run_no, attempt_id, launch_json, dirty) VALUES (1, 'att-1', '{}', 0)`).run();
    raw.prepare(`INSERT INTO run_inputs(input_id, attempt_id, instruction_run_no, content_digest, state, initial)
      VALUES ('inp-1', 'att-1', 1, 'dig-1', 'taken', 1)`).run();
    raw.prepare(`INSERT INTO run_events(id, event_sequence, run_id, "to", at) VALUES ('R1.succeeded', 1, 1, 'succeeded', ?)`).run(now);
    raw.prepare(`INSERT INTO run_usage_observations(run_no, evidence) VALUES (1, '{}')`).run();
  } finally {
    raw.close();
  }

  // 2. Run real migration path.
  migrateExistingDatabase(dbPath, 'control', { busyTimeoutMs: 1000 });

  // 3. Verify integrity, FK, preserved rows, restored indexes & triggers, CHECK & immutability.
  const verify = new DatabaseSync(dbPath);
  try {
    verify.exec('PRAGMA foreign_keys = ON');
    assert.deepEqual(
      verify.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check),
      ['ok'],
    );
    assert.deepEqual(verify.prepare('PRAGMA foreign_key_check').all(), []);

    assert.equal(Number(verify.prepare('SELECT count(*) AS n FROM runs').get()!.n), 2);
    assert.equal(Number(verify.prepare('SELECT count(*) AS n FROM run_attempts').get()!.n), 1);
    assert.equal(Number(verify.prepare('SELECT count(*) AS n FROM run_inputs').get()!.n), 1);
    assert.equal(Number(verify.prepare('SELECT count(*) AS n FROM run_events').get()!.n), 1);
    assert.equal(Number(verify.prepare('SELECT count(*) AS n FROM run_usage_observations').get()!.n), 1);

    const runIndexes = verify.prepare("SELECT name FROM sqlite_schema WHERE type='index' AND tbl_name='runs' AND sql IS NOT NULL ORDER BY name")
      .all().map(row => String(row.name));
    assert.deepEqual(runIndexes, [
      'coordinator_active_runs',
      'coordinator_rate_limit_runs',
      'coordinator_retry_runs',
      'coordinator_successful_runs',
      'runs_automation_operation',
      'runs_caller',
      'runs_conversation',
      'runs_placement',
      'runs_session',
      'runs_state',
      'runs_task',
    ]);

    const restoredTriggers = verify.prepare(`SELECT name FROM sqlite_schema WHERE type='trigger'
      AND name IN ('runs_witness_insert','runs_witness_update','run_event_state_change','task_log_references','requests_head_insert','returns_insert')
      ORDER BY name`).all().map(row => String(row.name));
    assert.deepEqual(restoredTriggers, [
      'requests_head_insert',
      'returns_insert',
      'run_event_state_change',
      'runs_witness_insert',
      'runs_witness_update',
      'task_log_references',
    ]);

    const now = '2026-12-15T00:01:00.000Z';
    const launch = { adapter: 'codex', argv: ['codex'], env: [], path: '/bin', values: {} };
    const validAutomation = {
      id: 'R3', task: null, placementId: null, requestId: null, agent: 'codex', role: 'automation',
      resumes: null, continues: false, session: null, caller: null, cwd: automationRunCwd(root, 'R3'), launch,
      state: 'queued', reason: null, into: null, stop_requested: false, exit: null, usage: null,
      created_at: now, started_at: null, ended_at: null, pids: { manager: null, agent: null },
      automation: { automationId: 'A1', runNumber: 1, operationId: 'op-1', kind: 'agent', projectId: 'P2' },
    };

    // Valid automation Run succeeds.
    verify.prepare('INSERT INTO runs(id, record, prompt) VALUES (3, ?, ?)').run(JSON.stringify(validAutomation), 'auto prompt');

    // Forbidden shapes rejected by CHECK constraint.
    const invalidVariants = [
      { ...validAutomation, id: 'R4', task: 'T3' },
      { ...validAutomation, id: 'R5', requestId: 'req-task-1' },
      { ...validAutomation, id: 'R6', conversationId: 'conv-1' },
      { ...validAutomation, id: 'R7', resumes: 'R1' },
      { ...validAutomation, id: 'R8', attempt: 1 },
      { ...validAutomation, id: 'R9', automation: { ...validAutomation.automation, kind: 'unknown' } },
      { ...validAutomation, id: 'R10', automation: { ...validAutomation.automation, runNumber: 0 } },
      { ...validAutomation, id: 'R11', automation: { ...validAutomation.automation, operationId: '' } },
    ];
    for (const [index, bad] of invalidVariants.entries()) {
      assert.throws(
        () => verify.prepare('INSERT INTO runs(id, record, prompt) VALUES (?, ?, ?)').run(4 + index, JSON.stringify(bad), 'bad'),
        /CHECK constraint failed|run (request|resume|conversation) witness mismatch/,
        `invalid variant #${index} must be rejected by DB constraints/triggers`,
      );
    }

    // Immutability trigger rejects changing role or automation ownership fields.
    assert.throws(
      () => verify.prepare("UPDATE runs SET record = json_set(record, '$.automation.operationId', 'op-2') WHERE id = 3").run(),
      /run ownership is immutable/,
    );
    assert.throws(
      () => verify.prepare("UPDATE runs SET record = json_set(record, '$.automation.kind', 'coordinator') WHERE id = 3").run(),
      /run ownership is immutable/,
    );
    assert.throws(
      () => verify.prepare("UPDATE runs SET record = json_set(record, '$.automation.projectId', 'P1') WHERE id = 3").run(),
      /run ownership is immutable/,
    );

    // Restored task_log_references trigger refuses referencing an automation Run as a Task Run.
    assert.throws(
      () => verify.prepare(`INSERT INTO task_log(id, task_id, ordinal, entry, event_sequence)
        VALUES ('L-bad', 't3-id', 1, ?, 2)`).run(JSON.stringify({ id: 'L-bad', kind: 'commented', at: now, runIds: ['R3'] })),
      /log run must be a Task Run/,
    );
  } finally {
    verify.close();
  }
});

test('automation Run launches with fake AI, returns its reply in its own cwd, ignores read-model, and stops both queued and running', async t => {
  const h = await setup(t);

  // 1. Launch agent & coordinator kind automation Runs and verify replies + per-Run cwd + no dirty attempt + read-model exclusion.
  const agentRun = createAutomation(h, { output: 'automation agent reply' }, { automationId: 'A1', runNumber: 7, kind: 'agent' });
  const coordRun = createAutomation(h, { output: 'automation coordinator reply' }, { automationId: 'A2', runNumber: 3, kind: 'coordinator' });
  assert.equal(agentRun.cwd, automationRunCwd(h.root, agentRun.id));
  assert.notEqual(agentRun.cwd, coordRun.cwd);

  const launched = await h.tick();
  assert.deepEqual(launched.launched.sort(), [agentRun.id, coordRun.id].sort());
  const endedAgent = await h.waitState(agentRun, 'succeeded');
  const endedCoord = await h.waitState(coordRun, 'succeeded');
  assert.equal(isAutomationRun(endedAgent), true);
  assert.equal(isAutomationRun(endedCoord), true);
  assert.equal(h.store.getText(agentRun.id)?.resultState, 'present');
  assert.equal(h.store.getText(agentRun.id)?.result, 'automation agent reply');
  assert.equal(h.store.getText(coordRun.id)?.resultState, 'present');
  assert.equal(h.store.getText(coordRun.id)?.result, 'automation coordinator reply');

  // Each automation Run worked in its own private empty cwd (0700).
  assert.equal(existsSync(agentRun.cwd), true);
  assert.equal(statSync(agentRun.cwd).mode & 0o777, 0o700);
  const agentReceipt = receipts(h.root).find(item => item.cwd === agentRun.cwd);
  const coordReceipt = receipts(h.root).find(item => item.cwd === coordRun.cwd);
  assert.ok(agentReceipt, 'fake agent ran inside per-Run cwd');
  assert.ok(coordReceipt, 'second automation Run ran inside its own per-Run cwd');

  // Automation Runs never set run_attempts.dirty or emit task run_events.
  const dirtyRows = h.store.connection.prepare('SELECT dirty FROM run_attempts WHERE run_no IN (?, ?)').all(
    Number(agentRun.id.slice(1)),
    Number(coordRun.id.slice(1)),
  );
  assert.deepEqual(dirtyRows.map(row => Number(row.dirty)), [0, 0]);
  const eventsCount = Number(h.store.connection.prepare('SELECT count(*) AS n FROM run_events WHERE run_id IN (?, ?)').get(
    Number(agentRun.id.slice(1)),
    Number(coordRun.id.slice(1)),
  )!.n);
  assert.equal(eventsCount, 0);

  // Screen control tree excludes automation Runs cleanly without errors.
  const tree = await readControlTree(h.root);
  assert.deepEqual(tree.errors, []);
  assert.equal(tree.runs.some(r => r.id === agentRun.id || r.id === coordRun.id), false);

  // 2. Stop queued automation Run, and confirm stopAutomationRun refuses non-automation Runs.
  const taskRun = h.create('plain', { output: 'task run' });
  assert.throws(() => stopAutomationRun(h.store, taskRun.id), { code: 'not_found' });

  const queued = createAutomation(h, { output: 'never runs' }, { operationId: 'op-stop-queued' });
  const stoppedQueued = stopAutomationRun(h.store, queued.id, 'stop-op-1');
  assert.deepEqual(stoppedQueued, { result: { cancelled: [queued.id], stop_requested: [] }, lost: [] });
  assert.equal(h.store.runtimeGet(queued.id)?.state, 'cancelled');
  assert.equal(h.store.runtimeGet(queued.id)?.reason, 'stopped');

  // 3. Stop running automation Run.
  const running = createAutomation(h, { gate: h.gate('stop-running-auto') }, { operationId: 'op-stop-running' });
  await h.tick();
  const agent = await h.ready(running);
  const stoppedRunning = stopAutomationRun(h.store, running.id, 'stop-op-2');
  assert.deepEqual(stoppedRunning, { result: { cancelled: [], stop_requested: [running.id] }, lost: [] });
  publishCommands(h.store, true);
  const cancelled = await h.waitState(running, 'cancelled');
  assert.equal(cancelled.reason, 'stopped');
  await until(() => !alive(agent.pid, true), 'stopped automation agent exited');
  await h.waitState(taskRun, 'succeeded');
});

test('automation Runs share a workspace-wide concurrency pool of 2, independent of Task limits.parallel, and respect run list scopes', async t => {
  assert.equal(AUTOMATION_AI_PARALLEL, 2);
  const h = await setup(t, { parallel: 1 });

  // Fill Task parallel slot (1/1) first.
  const taskRun = h.create('plain', { gate: h.gate('task-slot-1') });
  assert.deepEqual((await h.tick()).launched, [taskRun.id]);
  await h.ready(taskRun);

  // Queue 3 automation Runs: 2 start immediately even though Task parallel slot is full; 3rd waits.
  const a1 = createAutomation(h, { gate: h.gate('auto-slot-1') }, { automationId: 'A1', runNumber: 1, projectId: 'P2' });
  const a2 = createAutomation(h, { gate: h.gate('auto-slot-2') }, { automationId: 'A2', runNumber: 1, projectId: 'P2' });
  const a3 = createAutomation(h, { output: 'third automation done' }, { automationId: 'A3', runNumber: 1, projectId: 'P2' });
  const firstBatch = await h.tick();
  assert.deepEqual(firstBatch.launched.sort(), [a1.id, a2.id].sort());
  await Promise.all([h.ready(a1), h.ready(a2)]);
  assert.equal(h.store.runtimeGet(a3.id)?.state, 'queued', '3rd automation Run waits for the 2-slot pool');

  // Verify run list visibility while running:
  // - human sees all unfinished runs (Task + 3 automation Runs)
  // - project P2 scope sees Task + P2 automation Runs
  // - another project scope sees none of P2's automation Runs
  // - --under <taskId> excludes automation Runs
  const otherProject = (await new ControlTaskCommands(h.root, { kind: 'human' })
    .create({ parentId: 'P1', userRequested: false, kind: 'project', color: '#39659b', tasks: [{ title: 'Other' }] } as never)).tasks[0]!.id;
  const allList = readRunList(h.root, {}, null);
  assert.ok(allList.runs.some(r => r.id === a1.id && r.task === null && r.project === 'P2'));
  assert.ok(readRunList(h.root, {}, 'P2').runs.some(r => r.id === a1.id));
  assert.equal(readRunList(h.root, {}, otherProject).runs.some(r => r.id === a1.id), false);
  assert.equal(readRunList(h.root, { under: h.taskId }, null).runs.some(r => r.id === a1.id), false);

  // Free Task slot while both automation slots are occupied: a new Task Run starts immediately.
  h.release('task-slot-1');
  await h.waitState(taskRun, 'succeeded');
  const taskRun2 = h.create('plain', { gate: h.gate('task-slot-2') });
  assert.deepEqual((await h.tick()).launched, [taskRun2.id], 'Task Run starts while automation pool (2/2) is full');
  await h.ready(taskRun2);
  assert.equal(h.store.runtimeGet(a3.id)?.state, 'queued');

  // Finish one automation Run -> 3rd automation Run starts and finishes.
  h.release('auto-slot-1');
  await h.waitState(a1, 'succeeded');
  await h.waitState(a3, 'succeeded');
  assert.equal(h.store.getText(a3.id)?.result, 'third automation done');

  h.release('auto-slot-2');
  h.release('task-slot-2');
  await Promise.all([h.waitState(a2, 'succeeded'), h.waitState(taskRun2, 'succeeded')]);
});

test('a CLI call from an automation Run conversation with the Run mark stripped is refused both before and after session import', async t => {
  const h = await setup(t);
  h.pauseProjection();

  const sessionId = 'automation-unimported-thread';
  const autoRun = createAutomation(h, { gate: h.gate('security-hold'), session: sessionId }, { agent: 'plain' });
  await h.tick();
  const receipt = await until(
    () => receipts(h.root).find(item => item.cwd === autoRun.cwd),
    'fake automation agent ready before projection import',
  );

  // Confirm the fake agent process received a Run credential, and that DB has NOT yet imported the session.
  assert.equal(receipt.env.ALPACAWORK_RUN, autoRun.id);
  assert.ok(receipt.env.ALPACAWORK_RUN_TOKEN);
  assert.equal(h.store.runtimeGet(autoRun.id)?.session, null, 'session is not imported before resolveCaller runs');

  // Wait until fake agent has written thread.started (session event) into stdout/journal.
  await until(() => {
    try {
      resolveCaller(h.root, { direct: { provider: 'codex', conversationId: sessionId } }, h.store, true);
      return false;
    } catch (error) {
      return (error as { code?: string; reason?: { kind?: string } }).code === 'forbidden'
        && (error as { reason?: { kind?: string } }).reason?.kind === 'conversation_belongs_alpacawork_run'
        ? error
        : false;
    }
  }, 'resolveCaller imports session and refuses stripped automation conversation before projection pass');

  // Verify the session was imported on demand during the refusal above.
  assert.equal(h.store.runtimeGet(autoRun.id)?.session?.id, sessionId);

  // After session import, a direct call from the same conversation is still refused with the same reason.
  assert.throws(
    () => resolveCaller(h.root, { direct: { provider: 'codex', conversationId: sessionId } }, h.store, true),
    { code: 'forbidden', reason: { kind: 'conversation_belongs_alpacawork_run' } },
  );

  // Presenting the running agent automation Run credential resolves to a read-only project-scoped caller.
  assert.deepEqual(
    resolveCaller(h.root, { run: { runId: autoRun.id, token: receipt.env.ALPACAWORK_RUN_TOKEN! } }, h.store, true),
    { kind: 'automation_agent_run', runId: autoRun.id, projectId: 'P2' },
  );

  // Coordinator automation Runs do NOT receive the agent-only read caller (fail-closed until coordinator auth lands).
  const coordRun = createAutomation(h, { gate: h.gate('coord-security-hold') }, { agent: 'plain', kind: 'coordinator' });
  await h.tick();
  const coordReceipt = await until(
    () => receipts(h.root).find(item => item.cwd === coordRun.cwd),
    'fake coordinator automation agent ready',
  );
  assert.throws(
    () => resolveCaller(h.root, { run: { runId: coordRun.id, token: coordReceipt.env.ALPACAWORK_RUN_TOKEN! } }, h.store, true),
    { code: 'forbidden', reason: { kind: 'run_not_current_placement' } },
  );

  // Clean shutdown.
  h.release('security-hold');
  h.release('coord-security-hold');
  await until(() => {
    // Projection is paused, so drive a manual import + wait until the Runs exit cleanly.
    return !alive(receipt.pid) && !alive(coordReceipt.pid);
  }, 'fake automation agents exit after gate release');
});
