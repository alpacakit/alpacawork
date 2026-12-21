/**
 * Automation Run kind (`role: 'automation'`):
 * - DB migration from baseline (data preservation, FK/CHECK/indexes/triggers) & CHECK/immutability enforcement
 * - Fake-AI lifecycle (launch + reply, per-Run cwd, stop queued & running, independent concurrency slot = 4)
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
import { drizzle } from 'drizzle-orm/node-sqlite';
import {
  migrateDatabase,
  migrateExistingDatabase,
  packagedMigrationFiles,
  standardMigrationHistorySQL,
} from '@alpacawork/db';
import {
  AUTOMATION_QUEUE_WAIT_MAX_MS,
  RunStore,
  computeAutomationDeadline,
  isUnfinished,
} from '@alpacawork/runs';
import {
  automationRunCwd,
  coordinatorRunRecordSchema,
  isAutomationRun,
  type AutomationRunRecord,
} from '@alpacawork/contract/run';
import { launchSnapshot, readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { authorize } from '@alpacawork/backend/test-dist/control/authorize.js';
import { resolveCaller } from '@alpacawork/backend/test-dist/control/credentials.js';
import { readRunList } from '@alpacawork/backend/test-dist/control/run-list.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { taskCommands } from '@alpacawork/backend/test-dist/entries.js';
import { abortOrphanedAutomationRuns, hasDueAutomationRun } from '@alpacawork/backend/test-dist/runs/automation-lifetime.js';
import { stopAutomationRun } from '@alpacawork/backend/test-dist/runs/entry.js';
import { StopDeliveryOwner, publishCommands, reserveAttempt } from '@alpacawork/backend/test-dist/runs/execution-control.js';
import { AUTOMATION_AI_PARALLEL, managerScript } from '@alpacawork/backend/test-dist/runs/scheduler.js';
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
    automationId?: string | null;
    runNumber?: number | null;
    previewId?: string | null;
    operationId?: string;
    kind?: 'agent' | 'coordinator';
    projectId?: string | null;
    timeoutMs?: number;
    deadlineAt?: string;
  } = {},
): AutomationRunRecord {
  const agent = options.agent ?? 'plain';
  const settings = readAgentsSettings(h.root);
  assert.equal(settings.ok, true);
  if (!settings.ok) throw settings.error;
  const snapshot = launchSnapshot(settings.config, agent, 'start', h.path);
  assert.equal(snapshot.ok, true);
  if (!snapshot.ok) throw new Error(snapshot.code);
  const deadlineAt = options.deadlineAt ?? computeAutomationDeadline(
    Date.now(),
    options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {},
  );
  const common = {
    operationId: options.operationId ?? randomUUID(),
    kind: options.kind ?? 'agent' as const,
    projectId: options.projectId !== undefined ? options.projectId : (options.previewId ? null : 'P2'),
    deadlineAt,
  };
  const automation = options.previewId
    ? {
      automationId: options.automationId === undefined ? null : options.automationId,
      runNumber: null,
      previewId: options.previewId,
      ...common,
    }
    : {
      automationId: options.automationId ?? 'A1',
      runNumber: options.runNumber ?? 1,
      previewId: null,
      ...common,
    };
  const run = h.store.write(tx =>
    tx.createAutomationRun(
      {
        agent,
        session: null,
        launch: snapshot.launch,
        automation,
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
    const deadlineAt = '2026-12-15T00:06:00.000Z';
    const launch = { adapter: 'codex', argv: ['codex'], env: [], path: '/bin', values: {} };
    const validAutomation = {
      id: 'R3', task: null, placementId: null, requestId: null, agent: 'codex', role: 'automation',
      resumes: null, continues: false, session: null, caller: null, cwd: automationRunCwd(root, 'R3'), launch,
      state: 'queued', reason: null, into: null, stop_requested: false, exit: null, usage: null,
      created_at: now, started_at: null, ended_at: null, pids: { manager: null, agent: null },
      automation: { automationId: 'A1', runNumber: 1, previewId: null, operationId: 'op-1', kind: 'agent' as const, projectId: 'P2', deadlineAt },
    };
    const validSavedPreview = {
      ...validAutomation,
      id: 'R30',
      cwd: automationRunCwd(root, 'R30'),
      automation: { automationId: 'A1', runNumber: null, previewId: 'prev-saved', operationId: 'op-prev-saved', kind: 'agent' as const, projectId: 'P2', deadlineAt },
    };
    const validUnsavedPreview = {
      ...validAutomation,
      id: 'R31',
      cwd: automationRunCwd(root, 'R31'),
      automation: { automationId: null, runNumber: null, previewId: 'prev-unsaved', operationId: 'op-prev-unsaved', kind: 'agent' as const, projectId: null, deadlineAt },
    };
    const validReview = {
      ...validAutomation,
      id: 'R32',
      cwd: automationRunCwd(root, 'R32'),
      automation: { automationId: 'A1', runNumber: null, previewId: null, operationId: null, kind: 'review' as const, projectId: null, deadlineAt },
    };

    const validCoordinator = {
      ...validAutomation,
      id: 'R38',
      cwd: automationRunCwd(root, 'R38'),
      automation: {
        ...validAutomation.automation,
        operationId: 'op-coord-1',
        kind: 'coordinator' as const,
        awaitReview: false,
        triggerTaskId: 'T3',
      },
    };

    // Valid saved automation Run, saved/unsaved preview Runs, pre-enable review Run, and coordinator Run all succeed.
    verify.prepare('INSERT INTO runs(id, record, prompt) VALUES (3, ?, ?)').run(JSON.stringify(validAutomation), 'auto prompt');
    verify.prepare('INSERT INTO runs(id, record, prompt) VALUES (30, ?, ?)').run(JSON.stringify(validSavedPreview), 'saved preview prompt');
    verify.prepare('INSERT INTO runs(id, record, prompt) VALUES (31, ?, ?)').run(JSON.stringify(validUnsavedPreview), 'unsaved preview prompt');
    verify.prepare('INSERT INTO runs(id, record, prompt) VALUES (32, ?, ?)').run(JSON.stringify(validReview), 'review prompt');
    verify.prepare('INSERT INTO runs(id, record, prompt) VALUES (38, ?, ?)').run(JSON.stringify(validCoordinator), 'coord prompt');

    // Forbidden shapes rejected by CHECK constraint (including neither/both runNumber & previewId, missing role/kind/deadlineAt, and malformed review Runs).
    const { role: _missingRole, ...noRole } = validAutomation;
    const { automation: _missingAutomation, ...noAutomation } = validAutomation;
    const { kind: _missingKind, ...noKindAutomation } = validAutomation.automation;
    const { deadlineAt: _missingDeadline, ...noDeadlineAutomation } = validAutomation.automation;
    const { operationId: _missingOperation, ...noOperationAutomation } = validAutomation.automation;
    const invalidVariants = [
      { ...validAutomation, id: 'R4', task: 'T3' },
      { ...validAutomation, id: 'R5', requestId: 'req-task-1' },
      { ...validAutomation, id: 'R6', conversationId: 'conv-1' },
      { ...validAutomation, id: 'R7', resumes: 'R1' },
      { ...validAutomation, id: 'R8', attempt: 1 },
      { ...validAutomation, id: 'R9', automation: { ...validAutomation.automation, kind: 'unknown' } },
      { ...validAutomation, id: 'R10', automation: { ...validAutomation.automation, runNumber: 0 } },
      { ...validAutomation, id: 'R11', automation: { ...validAutomation.automation, operationId: '' } },
      { ...noRole, id: 'R12' },
      { ...noAutomation, id: 'R13' },
      { ...validAutomation, id: 'R14', automation: noKindAutomation },
      { ...validAutomation, id: 'R15', automation: noDeadlineAutomation },
      { ...validAutomation, id: 'R16', automation: { ...validAutomation.automation, deadlineAt: '' } },
      { ...validAutomation, automation: { ...validAutomation.automation, kind: null } },
      { ...validAutomation, automation: { ...validAutomation.automation, kind: 1 } },
      { ...validAutomation, automation: { ...validAutomation.automation, deadlineAt: 1 } },
      { ...validAutomation, automation: { ...validAutomation.automation, operationId: 1 } },
      { ...validAutomation, automation: noOperationAutomation },
      // Neither runNumber nor previewId (both with automationId null and non-null).
      { ...validAutomation, id: 'R23', automation: { ...validAutomation.automation, automationId: null, runNumber: null, previewId: null } },
      { ...validAutomation, id: 'R24', automation: { ...validAutomation.automation, automationId: 'A1', runNumber: null, previewId: null } },
      // Both runNumber and previewId present simultaneously.
      { ...validAutomation, id: 'R25', automation: { ...validAutomation.automation, automationId: 'A1', runNumber: 1, previewId: 'prev-both' } },
      // Saved run without automationId.
      { ...validAutomation, id: 'R26', automation: { ...validAutomation.automation, automationId: null, runNumber: 1, previewId: null } },
      // Empty / non-string previewId or empty automationId on preview.
      { ...validAutomation, id: 'R27', automation: { ...validAutomation.automation, automationId: null, runNumber: null, previewId: '' } },
      { ...validAutomation, id: 'R28', automation: { ...validAutomation.automation, automationId: null, runNumber: null, previewId: 123 } },
      { ...validAutomation, id: 'R29', automation: { ...validAutomation.automation, automationId: '', runNumber: null, previewId: 'prev-bad-id' } },
      // Invalid pre-enable review shapes (must have automationId and null runNumber/previewId/operationId/projectId).
      { ...validReview, id: 'R33', automation: { ...validReview.automation, automationId: null } },
      { ...validReview, id: 'R34', automation: { ...validReview.automation, runNumber: 1 } },
      { ...validReview, id: 'R35', automation: { ...validReview.automation, previewId: 'prev-1' } },
      { ...validReview, id: 'R36', automation: { ...validReview.automation, operationId: 'op-1' } },
      { ...validReview, id: 'R37', automation: { ...validReview.automation, projectId: 'P2' } },
      {
        id: 'R22', task: 'T3', placementId: 'P-seat-1', requestId: 'req-task-1', agent: 'codex', role: 'owner',
        resumes: null, continues: false, session: null, caller: null, cwd: root, launch,
        state: 'queued', reason: null, into: null, stop_requested: false, exit: null, usage: null,
        created_at: now, started_at: null, ended_at: null, pids: { manager: null, agent: null },
        automation: { kind: 'agent', previewId: 'prev-leaked' },
      },
    ];
    for (const [index, bad] of invalidVariants.entries()) {
      assert.throws(
        () => verify.prepare('INSERT INTO runs(id, record, prompt) VALUES (?, ?, ?)').run(40 + index, JSON.stringify({ ...bad, id: `R${40 + index}` }), 'bad'),
        /CHECK constraint failed|run (request|resume) witness mismatch/,
        `invalid variant #${index} must be rejected by DB constraints/triggers`,
      );
    }

    // Immutability trigger rejects changing role or automation ownership fields (including previewId and deadlineAt).
    assert.throws(
      () => verify.prepare("UPDATE runs SET record = json_set(record, '$.automation.operationId', 'op-2') WHERE id = 3").run(),
      /run ownership is immutable/,
    );
    assert.throws(
      () => verify.prepare("UPDATE runs SET record = json_set(record, '$.automation.previewId', 'prev-other') WHERE id = 31").run(),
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
    assert.throws(
      () => verify.prepare("UPDATE runs SET record = json_set(record, '$.automation.deadlineAt', '2026-12-15T01:00:00.000Z') WHERE id = 3").run(),
      /run ownership is immutable/,
    );
    assert.throws(
      () => verify.prepare("UPDATE runs SET record = json_set(record, '$.created_at', '2026-12-14T00:00:00.000Z') WHERE id = 3").run(),
      /run ownership is immutable/,
    );
    // Whole-object $.automation immutability (20261216000000_runs_automation_immutable) blocks mutating or adding coordinator fields and new keys.
    for (const [path, value] of [['$.automation.awaitReview', 1], ['$.automation.triggerTaskId', 'T3']] as const) {
      assert.throws(
        () => verify.prepare('UPDATE runs SET record=json_set(record, ?, ?) WHERE id=3').run(path, value),
        /run ownership is immutable/,
      );
    }
    assert.throws(
      () => verify.prepare("UPDATE runs SET record = json_set(record, '$.automation.awaitReview', json('true')) WHERE id = 38").run(),
      /run ownership is immutable/,
    );
    assert.throws(
      () => verify.prepare("UPDATE runs SET record = json_set(record, '$.automation.triggerTaskId', 'T9') WHERE id = 38").run(),
      /run ownership is immutable/,
    );
    assert.throws(
      () => verify.prepare("UPDATE runs SET record = json_set(record, '$.automation.extra', 'tampered') WHERE id = 38").run(),
      /run ownership is immutable/,
    );
    // Ordinary non-ownership updates (e.g. state transition) continue to succeed when $.automation is untouched.
    verify.prepare("UPDATE runs SET record = json_set(record, '$.state', 'running', '$.started_at', ?) WHERE id = 38").run(now);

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

test('migration 20261216000000_runs_automation_immutable locks the entire $.automation object on existing DBs while allowing RunStore state transitions', t => {
  const root = tempRoot(t, 'alpacawork-auto-imm-');
  const dbDir = join(root, '.alpacawork');
  mkdirSync(dbDir, { recursive: true });
  const dbPath = join(dbDir, 'alpacawork.sqlite');

  const migrations = packagedMigrationFiles('control');
  const prior = migrations.filter(m => m.name < '20261216000000_runs_automation_immutable');
  assert.ok(prior.length < migrations.length, 'expected 20261216000000_runs_automation_immutable migration to exist');

  const now = '2026-12-16T00:00:00.000Z';
  const deadlineAt = '2026-12-16T00:05:00.000Z';
  const launch = { adapter: 'codex', argv: ['codex'], env: [], path: '/bin', values: {} };
  const coordRun = {
    id: 'R1', task: null, placementId: null, requestId: null, agent: 'codex', role: 'automation' as const,
    resumes: null, continues: false, session: null, caller: null, cwd: automationRunCwd(root, 'R1'), launch,
    state: 'queued' as const, reason: null, into: null, stop_requested: false, exit: null, usage: null,
    created_at: now, started_at: null, ended_at: null, pids: { manager: null, agent: null },
    automation: {
      automationId: 'A1', runNumber: 1, previewId: null, operationId: 'op-1',
      kind: 'coordinator' as const, projectId: 'P2', deadlineAt, awaitReview: false, triggerTaskId: 'T3',
    },
  };

  const seed = new DatabaseSync(dbPath);
  try {
    seed.exec('PRAGMA foreign_keys = ON');
    seed.exec(standardMigrationHistorySQL('control'));
    for (const [index, m] of prior.entries()) {
      for (const statement of m.sql) seed.exec(statement);
      seed.prepare('INSERT INTO __drizzle_migrations(id, hash, created_at, name) VALUES (?, ?, ?, ?)')
        .run(index + 1, m.hash, m.folderMillis, m.name);
    }
    seed.prepare('INSERT INTO runs(id, record, prompt) VALUES (1, ?, ?)').run(JSON.stringify(coordRun), 'coord');
    seed.prepare('UPDATE run_sequence SET next_number = 2 WHERE singleton = 1').run();
  } finally { seed.close(); }

  migrateExistingDatabase(dbPath, 'control', { busyTimeoutMs: 1_000 });

  const store = new RunStore(root, { busyTimeoutMs: 1_000 });
  try {
    assert.throws(
      () => store.connection.prepare("UPDATE runs SET record = json_set(record, '$.automation.awaitReview', json('true')) WHERE id = 1").run(),
      /run ownership is immutable/,
    );
    assert.throws(
      () => store.connection.prepare("UPDATE runs SET record = json_set(record, '$.automation.triggerTaskId', NULL) WHERE id = 1").run(),
      /run ownership is immutable/,
    );
    assert.throws(
      () => store.connection.prepare("UPDATE runs SET record = json_remove(record, '$.automation.awaitReview') WHERE id = 1").run(),
      /run ownership is immutable/,
    );
    assert.throws(
      () => store.connection.prepare("UPDATE runs SET record = json_set(record, '$.automation.awaitReview', 0) WHERE id = 1").run(),
      /run ownership is immutable/,
    );
    // Reordering JSON keys inside $.automation without changing any key/type/value must remain allowed.
    const reorderedRecord = {
      ...coordRun,
      state: 'running',
      started_at: now,
      automation: {
        triggerTaskId: coordRun.automation.triggerTaskId,
        awaitReview: coordRun.automation.awaitReview,
        deadlineAt: coordRun.automation.deadlineAt,
        projectId: coordRun.automation.projectId,
        kind: coordRun.automation.kind,
        operationId: coordRun.automation.operationId,
        previewId: coordRun.automation.previewId,
        runNumber: coordRun.automation.runNumber,
        automationId: coordRun.automation.automationId,
      },
    };
    store.connection.prepare('UPDATE runs SET record = ? WHERE id = 1').run(JSON.stringify(reorderedRecord));
    const current = store.runtimeGet('R1');
    assert.ok(current);
    store.write(tx => tx.update({ ...current, state: 'failed', reason: 'timeout', ended_at: now }));
    const transitioned = store.runtimeGet('R1');
    assert.equal(transitioned?.state, 'failed');
    assert.equal(transitioned?.reason, 'timeout');
  } finally { store.close(); }
});

test('migration 20261216120000_drop_new_automation_badge removes legacy new automation badge targets while keeping real IDs', t => {
  const root = tempRoot(t, 'alpacawork-drop-new-badge-');
  const dbDir = join(root, '.alpacawork');
  mkdirSync(dbDir, { recursive: true });
  const dbPath = join(dbDir, 'alpacawork.sqlite');

  const migrations = packagedMigrationFiles('control');
  const prior = migrations.filter(m => m.name < '20261216120000_drop_new_automation_badge');
  assert.ok(prior.length < migrations.length, 'expected 20261216120000_drop_new_automation_badge migration to exist');

  const now = '2026-12-16T00:00:00.000Z';
  const conversationId = randomUUID();
  const launch = { adapter: 'codex', argv: ['codex'], env: [], path: '/bin', values: {} };
  const baseCoord = {
    task: null, placementId: null, agent: 'codex', role: 'coordinator' as const,
    resumes: null, continues: false, session: null, caller: null, cwd: root, launch,
    state: 'succeeded' as const, reason: null, into: null, stop_requested: false, exit: { code: 0, signal: null },
    usage: null, created_at: now, started_at: now, ended_at: now, pids: { manager: null, agent: null },
    conversationId,
  };
  const legacyNewBadge = { ...baseCoord, id: 'R1', requestId: 'req-1', message: { context: null, attachments: [], intent: null, automation: 'new' } };
  const realBadge = { ...baseCoord, id: 'R2', requestId: 'req-2', message: { context: null, attachments: [], intent: null, automation: 'A1' } };

  const seed = new DatabaseSync(dbPath);
  try {
    seed.exec('PRAGMA foreign_keys = ON');
    seed.exec(standardMigrationHistorySQL('control'));
    for (const [index, m] of prior.entries()) {
      for (const statement of m.sql) seed.exec(statement);
      seed.prepare('INSERT INTO __drizzle_migrations(id, hash, created_at, name) VALUES (?, ?, ?, ?)')
        .run(index + 1, m.hash, m.folderMillis, m.name);
    }
    seed.prepare(`INSERT INTO coordinator_conversations(id, started_at) VALUES (?, ?)`).run(conversationId, now);
    seed.prepare(`INSERT INTO requests(id, conversation_id, coordinator_turn_no, mode, body, purpose, author, submitted_at, delivery_state)
      VALUES ('req-1', ?, 1, 'new', 'create one', 'instruction', '{"kind":"human"}', ?, 'queued')`).run(conversationId, now);
    seed.prepare(`INSERT INTO requests(id, conversation_id, coordinator_turn_no, mode, body, purpose, author, submitted_at, delivery_state)
      VALUES ('req-2', ?, 2, 'continue', 'edit A1', 'instruction', '{"kind":"human"}', ?, 'queued')`).run(conversationId, now);
    seed.prepare(`INSERT INTO runs(id, record, prompt, result, result_state) VALUES (1, ?, 'p1', 'ok', 'present')`).run(JSON.stringify(legacyNewBadge));
    seed.prepare(`INSERT INTO runs(id, record, prompt, result, result_state) VALUES (2, ?, 'p2', 'ok', 'present')`).run(JSON.stringify(realBadge));
    seed.prepare(`UPDATE run_sequence SET next_number = 3 WHERE singleton = 1`).run();
  } finally { seed.close(); }

  // Before migration, the narrowed schema rejects the legacy 'new' target.
  assert.throws(() => coordinatorRunRecordSchema.parse(legacyNewBadge));

  migrateExistingDatabase(dbPath, 'control', { busyTimeoutMs: 1_000 });

  const store = new RunStore(root, { busyTimeoutMs: 1_000 });
  try {
    const r1 = store.runtimeGet('R1');
    const r2 = store.runtimeGet('R2');
    assert.ok(r1 && r1.role === 'coordinator');
    assert.ok(r2 && r2.role === 'coordinator');
    assert.equal(r1.message.automation, undefined);
    assert.equal(r2.message.automation, 'A1');
  } finally { store.close(); }
});

test('automation Run launches with fake AI, returns its reply in its own cwd, ignores read-model, and stops both queued and running', async t => {
  const h = await setup(t);

  // 1. Launch saved agent/coordinator Runs and an unsaved preview Run; verify replies, per-Run cwd, and read-model exclusion.
  const agentRun = createAutomation(h, { output: 'automation agent reply' }, { automationId: 'A1', runNumber: 7, kind: 'agent' });
  const coordRun = createAutomation(h, { output: 'automation coordinator reply' }, { automationId: 'A2', runNumber: 3, kind: 'coordinator' });
  const previewRun = createAutomation(h, { output: 'unsaved preview reply' }, { previewId: 'prev-live-1', kind: 'agent' });
  assert.equal(agentRun.cwd, automationRunCwd(h.root, agentRun.id));
  assert.equal(previewRun.cwd, automationRunCwd(h.root, previewRun.id));
  assert.notEqual(agentRun.cwd, coordRun.cwd);
  assert.equal(previewRun.automation.automationId, null);
  assert.equal(previewRun.automation.runNumber, null);
  assert.equal(previewRun.automation.previewId, 'prev-live-1');

  const launched = await h.tick();
  assert.deepEqual(launched.launched.sort(), [agentRun.id, coordRun.id, previewRun.id].sort());
  const endedAgent = await h.waitState(agentRun, 'succeeded');
  const endedCoord = await h.waitState(coordRun, 'succeeded');
  const endedPreview = await h.waitState(previewRun, 'succeeded');
  assert.equal(isAutomationRun(endedAgent), true);
  assert.equal(isAutomationRun(endedCoord), true);
  assert.equal(isAutomationRun(endedPreview), true);
  assert.equal(h.store.getText(agentRun.id)?.resultState, 'present');
  assert.equal(h.store.getText(agentRun.id)?.result, 'automation agent reply');
  assert.equal(h.store.getText(coordRun.id)?.resultState, 'present');
  assert.equal(h.store.getText(coordRun.id)?.result, 'automation coordinator reply');
  assert.equal(h.store.getText(previewRun.id)?.resultState, 'present');
  assert.equal(h.store.getText(previewRun.id)?.result, 'unsaved preview reply');

  // Each automation Run worked in its own private empty cwd (0700).
  assert.equal(existsSync(agentRun.cwd), true);
  assert.equal(statSync(agentRun.cwd).mode & 0o777, 0o700);
  assert.equal(existsSync(previewRun.cwd), true);
  assert.equal(statSync(previewRun.cwd).mode & 0o777, 0o700);
  const agentReceipt = receipts(h.root).find(item => item.cwd === agentRun.cwd);
  const coordReceipt = receipts(h.root).find(item => item.cwd === coordRun.cwd);
  const previewReceipt = receipts(h.root).find(item => item.cwd === previewRun.cwd);
  assert.ok(agentReceipt, 'fake agent ran inside per-Run cwd');
  assert.ok(coordReceipt, 'second automation Run ran inside its own per-Run cwd');
  assert.ok(previewReceipt, 'unsaved preview automation Run ran inside its own per-Run cwd');

  // Automation Runs never set run_attempts.dirty or emit task run_events.
  const dirtyRows = h.store.connection.prepare('SELECT dirty FROM run_attempts WHERE run_no IN (?, ?, ?)').all(
    Number(agentRun.id.slice(1)),
    Number(coordRun.id.slice(1)),
    Number(previewRun.id.slice(1)),
  );
  assert.deepEqual(dirtyRows.map(row => Number(row.dirty)), [0, 0, 0]);
  const eventsCount = Number(h.store.connection.prepare('SELECT count(*) AS n FROM run_events WHERE run_id IN (?, ?, ?)').get(
    Number(agentRun.id.slice(1)),
    Number(coordRun.id.slice(1)),
    Number(previewRun.id.slice(1)),
  )!.n);
  assert.equal(eventsCount, 0);

  // Screen control tree excludes automation Runs cleanly without errors.
  const tree = await readControlTree(h.root);
  assert.deepEqual(tree.errors, []);
  assert.equal(tree.runs.some(r => r.id === agentRun.id || r.id === coordRun.id || r.id === previewRun.id), false);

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

test('automation Runs share a workspace-wide concurrency pool of 4, independent of Task limits.parallel, and respect run list scopes', async t => {
  assert.equal(AUTOMATION_AI_PARALLEL, 4);
  const h = await setup(t, { parallel: 1 });

  // Fill Task parallel slot (1/1) first.
  const taskRun = h.create('plain', { gate: h.gate('task-slot-1') });
  assert.deepEqual((await h.tick()).launched, [taskRun.id]);
  await h.ready(taskRun);

  // Queue 5 automation Runs (including an unsaved preview in slot 4): 4 start immediately even though Task parallel slot is full; 5th waits.
  const a1 = createAutomation(h, { gate: h.gate('auto-slot-1') }, { automationId: 'A1', runNumber: 1, projectId: 'P2' });
  const a2 = createAutomation(h, { gate: h.gate('auto-slot-2') }, { automationId: 'A2', runNumber: 1, projectId: 'P2' });
  const a3 = createAutomation(h, { gate: h.gate('auto-slot-3') }, { automationId: 'A3', runNumber: 1, projectId: 'P2' });
  const a4 = createAutomation(h, { gate: h.gate('auto-slot-4') }, { previewId: 'prev-pool-4' });
  const a5 = createAutomation(h, { output: 'fifth automation done' }, { automationId: 'A5', runNumber: 1, projectId: 'P2' });
  const firstBatch = await h.tick();
  assert.deepEqual(firstBatch.launched.sort(), [a1.id, a2.id, a3.id, a4.id].sort());
  await Promise.all([h.ready(a1), h.ready(a2), h.ready(a3), h.ready(a4)]);
  assert.equal(h.store.runtimeGet(a5.id)?.state, 'queued', '5th automation Run waits for the 4-slot pool (preview Run counts toward pool)');

  // Verify run list visibility while running:
  // - human sees all unfinished runs (Task + saved automation Runs + unsaved preview Run)
  // - project P2 scope sees Task + P2 automation Runs (excludes unsaved preview with projectId: null)
  // - another project scope sees none of P2's automation Runs
  // - --under <taskId> excludes automation Runs
  const otherProject = (await new ControlTaskCommands(h.root, { kind: 'human' }, { kind: 'human' })
    .create({ parentId: 'P1', userRequested: false, kind: 'project', color: '#39659b', tasks: [{ title: 'Other' }] } as never)).tasks[0]!.id;
  const allList = readRunList(h.root, {}, null);
  const a1Row = allList.runs.find(r => r.id === a1.id);
  const a4Row = allList.runs.find(r => r.id === a4.id);
  const taskRow = allList.runs.find(r => r.id === taskRun.id);
  assert.ok(a1Row && a1Row.task === null && a1Row.project === 'P2');
  assert.deepEqual(a1Row.automation, { automationId: 'A1', runNumber: 1, previewId: null, kind: 'agent' });
  assert.ok(a4Row && a4Row.task === null && a4Row.project === null);
  assert.deepEqual(a4Row.automation, { automationId: null, runNumber: null, previewId: 'prev-pool-4', kind: 'agent' });
  assert.equal(taskRow?.automation, null);
  assert.ok(readRunList(h.root, {}, 'P2').runs.some(r => r.id === a1.id));
  assert.equal(readRunList(h.root, {}, 'P2').runs.some(r => r.id === a4.id), false);
  assert.equal(readRunList(h.root, {}, otherProject).runs.some(r => r.id === a1.id), false);
  assert.equal(readRunList(h.root, { under: h.taskId }, null).runs.some(r => r.id === a1.id), false);

  // Free Task slot while all 4 automation slots are occupied: a new Task Run starts immediately.
  h.release('task-slot-1');
  await h.waitState(taskRun, 'succeeded');
  const taskRun2 = h.create('plain', { gate: h.gate('task-slot-2') });
  assert.deepEqual((await h.tick()).launched, [taskRun2.id], 'Task Run starts while automation pool (4/4) is full');
  await h.ready(taskRun2);
  assert.equal(h.store.runtimeGet(a5.id)?.state, 'queued');

  // Finish one automation Run -> 5th automation Run starts and finishes.
  h.release('auto-slot-1');
  await h.waitState(a1, 'succeeded');
  await h.waitState(a5, 'succeeded');
  assert.equal(h.store.getText(a5.id)?.result, 'fifth automation done');

  h.release('auto-slot-2');
  h.release('auto-slot-3');
  h.release('auto-slot-4');
  h.release('task-slot-2');
  await Promise.all([
    h.waitState(a2, 'succeeded'),
    h.waitState(a3, 'succeeded'),
    h.waitState(a4, 'succeeded'),
    h.waitState(taskRun2, 'succeeded'),
  ]);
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

  // Verify the session was imported on demand during the refusal above and owned specifically as an automation Run.
  assert.equal(h.store.runtimeGet(autoRun.id)?.session?.id, sessionId);
  assert.equal(h.store.sessionOwner([sessionId]), 'automation_run');

  // After session import, a direct call from the same conversation is still refused with automation_run detail.
  assert.throws(
    () => resolveCaller(h.root, { direct: { provider: 'codex', conversationId: sessionId } }, h.store, true),
    (error: unknown) => {
      const problem = error as { code?: string; detail?: unknown; reason?: { kind?: string } };
      return problem.code === 'forbidden'
        && problem.reason?.kind === 'conversation_belongs_alpacawork_run'
        && JSON.stringify(problem.detail) === JSON.stringify({ conversation: 'automation_run' });
    },
  );

  // Presenting an agent-kind automation Run credential yields a project-scoped read-only automation_agent_run caller,
  // while a coordinator-kind automation Run remains refused by runCaller.
  assert.deepEqual(
    resolveCaller(h.root, { run: { runId: autoRun.id, token: receipt.env.ALPACAWORK_RUN_TOKEN! } }, h.store, true),
    { kind: 'automation_agent_run', runId: autoRun.id, projectId: autoRun.automation.projectId },
  );
  const coordRun = createAutomation(h, { gate: h.gate('coord-hold') }, { agent: 'plain', kind: 'coordinator' });
  await h.tick();
  const coordReceipt = await until(
    () => receipts(h.root).find(item => item.cwd === coordRun.cwd),
    'fake coordinator automation agent ready',
  );
  assert.throws(
    () => resolveCaller(h.root, { run: { runId: coordRun.id, token: coordReceipt.env.ALPACAWORK_RUN_TOKEN! } }, h.store, true),
    { code: 'forbidden', reason: { kind: 'run_not_current_placement' } },
  );
  h.release('coord-hold');
  await until(() => !alive(coordReceipt.pid), 'fake coordinator automation agent exits after gate release');

  // Clean shutdown.
  h.release('security-hold');
  await until(() => {
    // Projection is paused, so drive a manual import + wait until the Run ends cleanly.
    return !alive(receipt.pid);
  }, 'fake automation agent exits after gate release');
});

test('migration rolls back schema, data, reader marker and history if its foreign key check fails', t => {
  const root = tempRoot(t, 'aw-atomic-migration-');
  const filename = join(root, 'control.sqlite');
  const baseline = packagedMigrationFiles('control')[0]!;
  const snapshot = (db: DatabaseSync) => ({
    schema: db.prepare('SELECT name, sql FROM sqlite_schema ORDER BY name').all(),
    operations: db.prepare('SELECT * FROM automation_operations').all(),
    placements: db.prepare('SELECT * FROM placements').all(),
    history: db.prepare('SELECT * FROM __drizzle_migrations ORDER BY id').all(),
    version: db.prepare('PRAGMA user_version').get(),
  });
  const db = new DatabaseSync(filename);
  let before: ReturnType<typeof snapshot>;
  try {
    for (const statement of baseline.sql) db.exec(statement);
    db.exec(standardMigrationHistorySQL('control'));
    db.prepare('INSERT INTO __drizzle_migrations(hash, created_at, name) VALUES (?, ?, ?)')
      .run(baseline.hash, baseline.folderMillis, baseline.name);
    db.exec(`
      INSERT INTO agents(id, created_at) VALUES ('agent', '2026-12-15T00:00:00.000Z');
      INSERT INTO automation_operations(id,ordinal,name,at,local_day,workspace_day,outcome)
        VALUES ('old-op',1,'ai.ask','2026-12-15T00:00:00.000Z','2026-12-15','2026-12-15','done');
      CREATE TRIGGER break_fk_during_migration AFTER UPDATE OF name ON automation_operations
      BEGIN
        INSERT INTO placements(id, task_id, agent_id, profile_key, responsible, started_at, revision)
          VALUES ('seat', 'T999', 'agent', 'codex', 1, '2026-12-15T00:00:00.000Z', 1);
        UPDATE automation_operations SET ordinal=2 WHERE id=NEW.id;
      END;
    `);
    before = snapshot(db);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    db.exec('BEGIN');
    try {
      assert.throws(() => migrateDatabase(drizzle({ client: db }), 'control'), /active transaction/);
      assert.equal(db.isTransaction, true);
    } finally {
      db.exec('ROLLBACK');
    }
    assert.throws(
      () => migrateDatabase(drizzle({ client: db }), 'control'),
      { message: /foreign key check.*existing database is preserved/, reason: { kind: 'database_migration_failed_existing_database_preserved' } },
    );
    assert.equal(db.prepare('PRAGMA foreign_keys').get()!.foreign_keys, 1);
  } finally {
    db.close();
  }

  const reopened = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.deepEqual(snapshot(reopened), before);
    assert.deepEqual(reopened.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    reopened.close();
  }
});

test('automation Run lifetime releases its concurrency slot on human run stop, call deadline (with limits.run_minutes=0), and server restart recovery', async t => {
  // Explicitly confirm limits.run_minutes = 0 (unlimited for Task Runs) does NOT disable automation deadlines.
  const h = await setup(t, { parallel: 1, run_minutes: 0 });
  const human = { kind: 'human' } as const;

  // --- 1. Human `run stop` frees a slot (4/4 -> 3/4); Task Runs are refused from stopping automation Runs. ---
  const stopA = createAutomation(h, { gate: h.gate('life-stop-a') }, { automationId: 'A1', runNumber: 1 });
  const hold1 = createAutomation(h, { gate: h.gate('life-hold-1') }, { automationId: 'A1', runNumber: 2 });
  const hold2 = createAutomation(h, { gate: h.gate('life-hold-2') }, { automationId: 'A1', runNumber: 3 });
  const hold3 = createAutomation(h, { gate: h.gate('life-hold-3') }, { automationId: 'A1', runNumber: 4 });
  const afterStop = createAutomation(h, { output: 'ran after human stop' }, { automationId: 'A1', runNumber: 5 });
  assert.deepEqual((await h.tick()).launched.sort(), [stopA.id, hold1.id, hold2.id, hold3.id].sort());
  const [agentA] = await Promise.all([h.ready(stopA), h.ready(hold1), h.ready(hold2), h.ready(hold3)]);
  assert.equal(h.store.runtimeGet(afterStop.id)?.state, 'queued');

  // Verify `run/stop` authorization boundary: Task Run caller is forbidden, human caller is authorized.
  const taskCaller = { kind: 'run' as const, runId: 'R999', placementId: h.ownerPlacementId, taskId: h.taskId, role: 'owner' as const, responsible: true };
  const stopAct = taskCommands['run/stop'].act!({ run: stopA.id }, { root: h.root, db: h.store.connection, caller: human, cwd: h.root });
  assert.equal(stopAct.task, null);
  assert.throws(() => authorize(h.store.connection, taskCaller, stopAct.action, { task: stopAct.task, quote: null }), { code: 'forbidden' });
  authorize(h.store.connection, human, stopAct.action, { task: stopAct.task, quote: null });

  const stopRes = await taskCommands['run/stop'].run(h.root, { run: stopA.id }, { actor: human, opId: randomUUID() } as never);
  assert.deepEqual(stopRes, { cancelled: [], stop_requested: [stopA.id] });
  publishCommands(h.store, true);
  assert.equal((await h.waitState(stopA, 'cancelled')).reason, 'stopped');
  await until(() => !alive(agentA.pid, true), 'human-stopped automation agent exited');
  await h.waitState(afterStop, 'succeeded');
  assert.equal(h.store.getText(afterStop.id)?.result, 'ran after human stop');

  // --- 2. Run-layer deadlines (`created_at + 60 s` queue wait ceiling and overall `deadlineAt`):
  //   - A `queued` Run with omitted `timeoutMs` (61 min overall ceiling) expires to `failed(timeout)` once it crosses the 60 s queue wait ceiling.
  //   - An explicit `timeoutMs` counts queue wait (both when expiring in the queue and when starting after waiting, even with `limits.run_minutes = 0`).
  //   - Expiring releases its concurrency slot for subsequent automation Runs. ---
  const slotBlocker = createAutomation(
    h,
    { gate: h.gate('life-deadline-blocker') },
    { automationId: 'A2', runNumber: 1, timeoutMs: 1_000 },
  );
  // Omitted `timeoutMs` (deadlineAt is 61 min away) + unsaved preview (`automationId: null`) inserted with an aged
  // `created_at` (never via UPDATE, which `runs_witness_update` forbids) to prove `hasDueAutomationRun` picks up
  // preview Runs and the 60 s queue wait ceiling terminates queued Runs without a caller-side timer.
  const queueWaitExpired = (() => {
    const settings = readAgentsSettings(h.root);
    assert.equal(settings.ok, true);
    if (!settings.ok) throw settings.error;
    const snap = launchSnapshot(settings.config, 'plain', 'start', h.path);
    assert.equal(snap.ok, true);
    if (!snap.ok) throw new Error(snap.code);
    const agedMs = Date.now() - AUTOMATION_QUEUE_WAIT_MAX_MS - 1_000;
    const agedCreatedAt = new Date(agedMs).toISOString();
    const db = new DatabaseSync(join(h.root, '.alpacawork', 'alpacawork.sqlite'));
    try {
      const nextNum = Number((db.prepare('SELECT next_number FROM run_sequence WHERE singleton = 1').get() as { next_number: number }).next_number);
      const id = `R${nextNum}` as const;
      const record: AutomationRunRecord = {
        id,
        task: null,
        placementId: null,
        requestId: null,
        agent: 'plain',
        role: 'automation',
        resumes: null,
        continues: false,
        session: null,
        caller: null,
        cwd: automationRunCwd(h.root, id),
        launch: snap.launch,
        state: 'queued',
        reason: null,
        into: null,
        stop_requested: false,
        exit: null,
        usage: null,
        created_at: agedCreatedAt,
        started_at: null,
        ended_at: null,
        pids: { manager: null, agent: null },
        automation: {
          automationId: null,
          runNumber: null,
          previewId: 'prev-queue-wait-60s',
          operationId: randomUUID(),
          kind: 'agent',
          projectId: null,
          deadlineAt: computeAutomationDeadline(agedMs),
        },
      };
      db.prepare('UPDATE run_sequence SET next_number = ? WHERE singleton = 1').run(nextNum + 1);
      db.prepare('INSERT INTO runs(id, record, prompt) VALUES (?, ?, ?)').run(
        nextNum, JSON.stringify(record), JSON.stringify({ output: 'must expire at 60s queue wait ceiling' }),
      );
      return record;
    } finally {
      db.close();
    }
  })();
  h.store.prepareFolder(queueWaitExpired.id);
  const shortTimeoutQueued = createAutomation(
    h,
    { output: 'must expire at explicit timeoutMs in queue' },
    { automationId: 'A2', runNumber: 2, timeoutMs: 150 },
  );
  // Explicit `timeoutMs: 1_800`: waits ~1 s behind `slotBlocker`, then runs only the remaining ~800 ms before expiring.
  const countedWaitRun = createAutomation(
    h,
    { gate: h.gate('life-counted-wait-run') },
    { automationId: 'A2', runNumber: 3, timeoutMs: 1_800 },
  );
  const afterTimeout = createAutomation(
    h,
    { output: 'ran after timeout freed slot' },
    { automationId: 'A2', runNumber: 4 },
  );

  // First tick launches `slotBlocker` (filling 4/4) and immediately expires `queueWaitExpired` at the 60 s queue wait ceiling.
  assert.equal(hasDueAutomationRun(h.store), true, 'aged queued preview Run past 60 s wait ceiling is detected as due');
  assert.deepEqual((await h.tick()).launched, [slotBlocker.id]);
  const blockerAgent = await h.ready(slotBlocker);
  const expiredWait = h.store.runtimeGet(queueWaitExpired.id);
  assert.equal(expiredWait?.state, 'failed');
  assert.equal(expiredWait?.reason, 'timeout');

  // Wait until `shortTimeoutQueued` (150 ms) passes its explicit `deadlineAt` while queued -> fails(timeout).
  await until(() => hasDueAutomationRun(h.store), 'explicit short timeoutMs queued Run is detected as due');
  await h.tick();
  const expiredShort = h.store.runtimeGet(shortTimeoutQueued.id);
  assert.equal(expiredShort?.state, 'failed');
  assert.equal(expiredShort?.reason, 'timeout');

  // `slotBlocker` expires on its 1_000 ms `deadlineAt` despite `limits.run_minutes = 0`.
  const blockerEnded = await h.waitState(slotBlocker, 'failed');
  assert.equal(blockerEnded.reason, 'timeout');
  await until(() => !alive(blockerAgent.pid, true), 'timed-out blocker automation agent exited');

  // `countedWaitRun` now launches after ~1 s in the queue and expires on `created_at + 1_800 ms` (well under 1_800 ms of execution time).
  const countedAgent = await h.ready(countedWaitRun);
  const countedStartedMs = Date.now();
  const countedEnded = await h.waitState(countedWaitRun, 'failed');
  assert.equal(countedEnded.reason, 'timeout');
  assert.ok(Date.now() - countedStartedMs < 1_500, 'explicit timeoutMs counted queue wait instead of restarting from started_at');
  await until(() => !alive(countedAgent.pid, true), 'timed-out counted-wait automation agent exited');

  // Freeing the slot lets `afterTimeout` run and succeed immediately.
  await h.waitState(afterTimeout, 'succeeded');
  assert.equal(h.store.getText(afterTimeout.id)?.result, 'ran after timeout freed slot');

  // Release the 3 held slots to start section 3 cleanly.
  h.release('life-hold-1');
  h.release('life-hold-2');
  h.release('life-hold-3');
  await Promise.all([h.waitState(hold1, 'succeeded'), h.waitState(hold2, 'succeeded'), h.waitState(hold3, 'succeeded')]);
  assert.equal(hasDueAutomationRun(h.store), false, 'SQL fast-path returns false when no automation Run is open');

  // --- 3. Server restart recovery ends all orphaned automation Runs (queued, running, and needs_review with diagnostic) and frees all 4 slots. ---
  const orphan1 = createAutomation(h, { gate: h.gate('life-orphan-1') }, { automationId: 'A3', runNumber: 1 });
  const orphan2 = createAutomation(h, { gate: h.gate('life-orphan-2') }, { automationId: 'A3', runNumber: 2 });
  const orphan3 = createAutomation(h, { gate: h.gate('life-orphan-3') }, { automationId: 'A3', runNumber: 3 });
  const orphan4 = createAutomation(h, { gate: h.gate('life-orphan-4') }, { automationId: 'A3', runNumber: 4 });
  const orphanQueued = createAutomation(h, { output: 'never starts after restart' }, { automationId: 'A3', runNumber: 5 });
  assert.deepEqual((await h.tick()).launched.sort(), [orphan1.id, orphan2.id, orphan3.id, orphan4.id].sort());
  const orphanAgents = await Promise.all([h.ready(orphan1), h.ready(orphan2), h.ready(orphan3), h.ready(orphan4)]);

  // Also simulate a faulted automation Run left in needs_review with a blocking diagnostic (e.g. execution_fault).
  const faulted = createAutomation(h, { output: 'faulted' }, { automationId: 'A3', runNumber: 6 });
  h.store.write(tx => {
    const nowIso = new Date().toISOString();
    tx.update({ ...faulted, state: 'running', started_at: nowIso });
    const reserved = reserveAttempt(h.store, tx, tx.runtimeGet(faulted.id)!, managerScript, {
      run_minutes: 0,
      coordinator_run_minutes: 10,
      coordinator_command_seconds: 10,
    });
    h.store.connection.prepare('UPDATE run_attempts SET diagnostic = ? WHERE attempt_id = ?')
      .run(JSON.stringify({ kind: 'execution_fault', message: 'corrupt event' }), reserved.attemptId);
    tx.update({ ...tx.runtimeGet(faulted.id)!, state: 'needs_review', reason: null });
  });

  // Run the exact startup recovery sequence from server.ts: abortOrphanedAutomationRuns -> stopDelivery.gate() -> settle().
  const aborted = abortOrphanedAutomationRuns(h.store);
  assert.deepEqual(aborted.sort(), [orphan1.id, orphan2.id, orphan3.id, orphan4.id, orphanQueued.id, faulted.id].sort());
  new StopDeliveryOwner(h.store).gate();
  await h.tick();

  assert.equal(h.store.runtimeGet(orphanQueued.id)?.state, 'cancelled');
  assert.equal(h.store.runtimeGet(orphanQueued.id)?.reason, 'stopped');
  for (const orphan of [orphan1, orphan2, orphan3, orphan4]) {
    assert.equal((await h.waitState(orphan, 'cancelled')).reason, 'stopped');
  }
  await until(() => orphanAgents.every(agent => !alive(agent.pid, true)), 'orphaned automation agents exited');
  assert.equal(h.store.runtimeGet(faulted.id)?.state, 'cancelled');
  assert.equal(h.store.runtimeGet(faulted.id)?.reason, 'stopped');
  assert.equal(h.store.readUnfinished().filter(isAutomationRun).length, 0, 'no unfinished or needs_review automation Runs remain');

  // All 4 concurrency slots (4/4) are now free: 4 fresh automation Runs launch and succeed immediately.
  const fresh = [1, 2, 3, 4].map(n => createAutomation(h, { output: `fresh slot ${n}` }, { automationId: 'A4', runNumber: n }));
  assert.deepEqual((await h.tick()).launched.sort(), fresh.map(r => r.id).sort());
  await Promise.all(fresh.map(r => h.waitState(r, 'succeeded')));
  for (const [idx, run] of fresh.entries()) {
    assert.equal(h.store.getText(run.id)?.result, `fresh slot ${idx + 1}`);
  }
  assert.equal(h.store.readUnfinished().some(r => isAutomationRun(r) && isUnfinished(r)), false);
});
