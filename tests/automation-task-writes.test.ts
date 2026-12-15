import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { stringify } from 'yaml';
import { automationInputNote, splitAutomationInputNote } from '@alpacawork/contract/automation';
import type { AutomationConfig, ProgramAutomationEvent } from '@alpacawork/contract/automation-program';
import { MAX_INSTRUCTION_BYTES } from '@alpacawork/raw/values';
import {
  CONTROL_VERSION, ControlStore, MIGRATIONS_TABLE, controlDatabasePath,
  packagedMigrationFiles, standardMigrationHistorySQL,
} from '@alpacawork/db';
import { automationTaskWriteConflict } from '@alpacawork/backend/test-dist/automations/automation-task.js';
import { bundleCommands } from '@alpacawork/backend/test-dist/automations/bundle-commands.js';
import { BundleFolder } from '@alpacawork/backend/test-dist/automations/bundle-folder.js';
import { createBundleOperator, type BundleOperationContext } from '@alpacawork/backend/test-dist/automations/bundle-operations.js';
import { bundleLimit, enqueueBundleRun, settleBundleRun } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import {
  bundleLifecycle, createBundleAutomation, prepareAutomationVersion, readBundleAutomation,
  type BundleAutomation,
} from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { AlpacaworkError } from '@alpacawork/backend/test-dist/automations/bundle-ipc.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { maintenance } from '@alpacawork/backend/test-dist/maintenance.js';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { taskFlow } from './task-flow.fixture.ts';

const human = { kind: 'human' } as const;
const signal = new AbortController().signal;

const scheduleEvent = (ref = 'run'): ProgramAutomationEvent => {
  const at = new Date().toISOString();
  return { kind: 'schedule', ref, at, manual: true, scheduledAt: at };
};

const taskEvent = (taskId: string): ProgramAutomationEvent => {
  const at = new Date().toISOString();
  return {
    kind: 'task.state_changed',
    ref: randomUUID(),
    at,
    manual: false,
    from: 'doing',
    to: 'done',
    task: { id: taskId, title: 'Trigger task', state: 'done', userRequested: false, origin: null },
    title: 'Done',
    description: 'Finished',
    descriptionTruncated: false,
  };
};

async function expectError(work: () => Promise<unknown>, code: string, reason?: string) {
  let caught: unknown;
  try {
    await work();
  } catch (error) {
    caught = error;
  }
  if (!(caught instanceof AlpacaworkError)) {
    throw new assert.AssertionError({ message: `Expected AlpacaworkError(${code}), got ${String(caught)}` });
  }
  const error = caught as { code: string; message: string; detail: unknown };
  assert.equal(error.code, code, `Expected code ${code}, got ${error.code}: ${error.message}`);
  if (reason !== undefined) {
    assert.deepEqual(error.detail, { reason });
  }
  return error;
}

async function setupWorkspace(t: TestContext) {
  const flow = await taskFlow(t);
  const writeConfig = (disabledAgentEnabled = true) => writeFileSync(join(flow.root, 'config.yaml'), stringify({
    agents: {
      claude: fixtureAgentSetting('claude'),
      codex: fixtureAgentSetting('codex'),
      'disabled-agent': { ...fixtureAgentSetting('claude'), enabled: disabledAgentEnabled },
    },
    aiStack: [{ agent: 'claude', values: { model: 'sonnet', effort: 'high' } }],
  }));
  writeConfig(true);

  const createProject = async (title: string) =>
    (await flow.commands.create({ kind: 'project', parentId: flow.project, userRequested: null, tasks: [{ title }] })).tasks[0]!;

  const projectUuid = (projectId: string) =>
    flow.store(store => String(store.connection.prepare('SELECT id FROM tasks WHERE external_id=?').get(projectId)!.id));

  const createAutomation = (projectId: string | null, name: string, config: AutomationConfig) => {
    const prepared = prepareAutomationVersion(flow.root, [{
      path: 'main.ts',
      source: `export const config = ${JSON.stringify(config)};\n/** Run handler. */\nexport function run() { return { summary: 'ok' }; }\n`,
    }], new Date(), false);
    return flow.store(store => store.write(() => {
      const db = store.connection;
      const now = new Date();
      const draft = createBundleAutomation(db, projectId, name, prepared, { kind: 'system' }, now.toISOString()).automation;
      return bundleLifecycle(db, flow.root, draft, { kind: 'enabled', acknowledge: true }, { kind: 'system' }, now);
    }));
  };

  const openRun = (
    automation: BundleAutomation,
    config: AutomationConfig,
    options: { event?: ProgramAutomationEvent; projectId?: string | null; trial?: boolean } = {},
  ) => {
    const event = options.event ?? scheduleEvent();
    const now = new Date();
    const run = flow.store(store => store.write(() => {
      const db = store.connection;
      const fresh = readBundleAutomation(db, automation.id);
      const admitted = enqueueBundleRun(db, fresh, fresh.latest, event, options.trial ? 'trial' : 'live', now);
      db.prepare('UPDATE automation_runs SET started_at=?, phase_started_at=?, run_started_at=?, phase=? WHERE automation_id=? AND number=?')
        .run(now.toISOString(), now.toISOString(), now.toISOString(), 'run', fresh.uuid, admitted.number);
      return admitted;
    }));
    const scopeProject = automation.project ? { id: automation.project, uuid: projectUuid(automation.project) } : null;
    const effectiveProjectId = options.projectId !== undefined ? options.projectId : automation.project;
    const project = effectiveProjectId ? { id: effectiveProjectId, uuid: projectUuid(effectiveProjectId) } : null;
    const freshAutomation = flow.store(store => readBundleAutomation(store.connection, automation.id));
    const ctx: BundleOperationContext = {
      project,
      scopeProject,
      automation: freshAutomation,
      config: { ...config, timezone: 'UTC' },
      event,
      target: { runNumber: run.number, revision: 1, digest: automation.latest, trial: Boolean(options.trial) },
      folder: new BundleFolder(flow.root, project, scopeProject, freshAutomation, false),
      permit: () => true,
    };
    const operate = createBundleOperator(flow.root, ctx);
    return { run, ctx, operate };
  };

  const openPreview = (
    automation: BundleAutomation | null,
    config: AutomationConfig,
    options: { event?: ProgramAutomationEvent; projectId?: string | null; scopeProjectId?: string | null } = {},
  ) => {
    const previewId = randomUUID();
    const projectId = options.projectId !== undefined ? options.projectId : (automation?.project ?? null);
    const scopeId = options.scopeProjectId !== undefined ? options.scopeProjectId : (automation?.project ?? null);
    const project = projectId ? { id: projectId, uuid: projectUuid(projectId) } : null;
    const scopeProject = scopeId ? { id: scopeId, uuid: projectUuid(scopeId) } : null;
    const ctx: BundleOperationContext = {
      project,
      scopeProject,
      automation,
      config: { ...config, timezone: 'UTC' },
      event: options.event ?? scheduleEvent('preview'),
      target: { previewId },
      folder: new BundleFolder(flow.root, project, scopeProject, automation, true),
      permit: () => true,
    };
    return { previewId, ctx, operate: createBundleOperator(flow.root, ctx) };
  };

  return { flow, writeConfig, createProject, projectUuid, createAutomation, openRun, openPreview };
}

test('automationTaskWriteConflict enforces instruction vs stop conflict tables and strict input note parsing', () => {
  const instructionDisallowed: Array<[Parameters<typeof automationTaskWriteConflict>[0], string]> = [
    [{ lifecycle: 'archived', baseState: 'todo', hold: false, userRequested: false, openUserQuestion: false }, 'task_archived'],
    [{ lifecycle: 'deleted', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false }, 'task_archived'],
    [{ lifecycle: 'active', baseState: 'todo', hold: true, userRequested: false, openUserQuestion: false }, 'task_held'],
    [{ lifecycle: 'active', baseState: 'done', hold: true, userRequested: false, openUserQuestion: false }, 'task_held'],
    [{ lifecycle: 'active', baseState: 'stopped', hold: false, userRequested: false, openUserQuestion: false }, 'task_stopped'],
    [{ lifecycle: 'active', baseState: 'waiting', hold: false, userRequested: true, openUserQuestion: false }, 'task_awaiting_review'],
    [{ lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: true }, 'task_open_user_question'],
    [{ lifecycle: 'active', baseState: 'error', hold: false, userRequested: true, openUserQuestion: false }, 'task_user_requested_error'],
    [{ lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false, conversationRequiresReview: true }, 'conversation_requires_review'],
  ];
  for (const [facts, expected] of instructionDisallowed) {
    assert.equal(automationTaskWriteConflict(facts, 'instruction'), expected, JSON.stringify(facts));
  }

  const instructionAllowed: Parameters<typeof automationTaskWriteConflict>[0][] = [
    { lifecycle: 'active', baseState: 'todo', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'todo', hold: false, userRequested: true, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'done', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'done', hold: false, userRequested: true, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'error', hold: false, userRequested: false, openUserQuestion: false },
  ];
  for (const facts of instructionAllowed) {
    assert.equal(automationTaskWriteConflict(facts, 'instruction'), null, JSON.stringify(facts));
  }

  const stopDisallowed: Array<[Parameters<typeof automationTaskWriteConflict>[0], string]> = [
    [{ lifecycle: 'archived', baseState: 'todo', hold: false, userRequested: false, openUserQuestion: false }, 'task_archived'],
    [{ lifecycle: 'deleted', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false }, 'task_archived'],
    [{ lifecycle: 'active', baseState: 'waiting', hold: false, userRequested: true, openUserQuestion: false }, 'task_awaiting_review'],
    [{ lifecycle: 'active', baseState: 'waiting', hold: false, userRequested: false, openUserQuestion: false }, 'task_awaiting_review'],
    [{ lifecycle: 'active', baseState: 'error', hold: false, userRequested: true, openUserQuestion: false }, 'task_user_requested_error'],
  ];
  for (const [facts, expected] of stopDisallowed) {
    assert.equal(automationTaskWriteConflict(facts, 'stop'), expected, JSON.stringify(facts));
  }

  const stopAllowed: Parameters<typeof automationTaskWriteConflict>[0][] = [
    { lifecycle: 'active', baseState: 'todo', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'todo', hold: true, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: true },
    { lifecycle: 'active', baseState: 'done', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'done', hold: false, userRequested: true, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'done', hold: true, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'stopped', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'error', hold: false, userRequested: false, openUserQuestion: false },
    { lifecycle: 'active', baseState: 'doing', hold: false, userRequested: false, openUserQuestion: false, conversationRequiresReview: true },
  ];
  for (const facts of stopAllowed) {
    assert.equal(automationTaskWriteConflict(facts, 'stop'), null, JSON.stringify(facts));
  }

  const requestId = randomUUID();
  const note = automationInputNote('T42', requestId);
  const body = `Investigate failure.${note}`;
  assert.deepEqual(splitAutomationInputNote(body), { words: 'Investigate failure.', task: 'T42', request: requestId });
  // Legacy note (same text without ` --request <uuid>`) is no longer parsed.
  const legacyNote = note.replace(/ --request [0-9a-f-]{36}$/, '');
  assert.notEqual(legacyNote, note);
  const legacyBody = `Investigate failure.${legacyNote}`;
  assert.deepEqual(splitAutomationInputNote(legacyBody), { words: legacyBody, task: null, request: null });
});

test('tasks.create, tasks.request, per-request data, and AI omission/fallback/stop rules', async t => {
  const env = await setupWorkspace(t);
  const config: AutomationConfig = {
    on: { event: 'schedule', where: { cron: '0 3 1 1 *' } },
    limits: { perDay: 10, tasksPerRun: 5 },
    uses: {
      ai: {
        missing: { agent: 'disabled-agent', model: 'sonnet', effort: 'high' },
        worker: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
      },
    },
  };
  const automation = env.createAutomation(env.flow.project, 'Task writes and AI rules', config);
  env.writeConfig(false);
  const { operate } = env.openRun(automation, config);

  // 1. tasks.create creates an ownerless, unrequested task with awaitReview defaulting to false.
  const created = await operate('run', 'tasks.create', { title: 'Ownerless task' }, signal) as { taskId: string; preview: boolean };
  assert.equal(created.preview, false);
  assert.match(created.taskId, /^T\d+$/);
  const createdTask = await env.flow.get(created.taskId);
  assert.equal(createdTask.meta.userRequested, false);
  assert.equal(createdTask.meta.baseState, 'todo');
  assert.equal(env.flow.store(s => s.connection.prepare('SELECT count(*) AS n FROM placements WHERE task_id=?').get(created.taskId)!.n), 0);

  // 2. First tasks.request omitting ai uses workspace default stack (no explicit ai_prefix).
  const firstReq = await operate('run', 'tasks.request', {
    taskId: created.taskId,
    instruction: 'First pass',
    data: { step: 1, label: 'initial' },
  }, signal) as { taskId: string; runId: string; preview: boolean };
  assert.equal(firstReq.taskId, created.taskId);
  assert.equal(firstReq.preview, false);
  assert.match(firstReq.runId, /^R\d+$/);
  const firstPlacement = env.flow.store(s => s.connection.prepare(
    'SELECT profile_key, ai_prefix FROM placements WHERE task_id=? AND responsible=1 AND ended_at IS NULL',
  ).get(created.taskId)!);
  assert.equal(firstPlacement.profile_key, 'claude');
  assert.equal(firstPlacement.ai_prefix, null);

  // 3. Second tasks.request on an owned task rejects explicit ai with invalid and leaves no data row.
  await expectError(() => operate('run', 'tasks.request', {
    taskId: created.taskId,
    instruction: 'Should reject explicit ai',
    ai: 'worker',
    data: { step: 99 },
  }, signal), 'invalid');

  // 4. Second tasks.request on an owned task without ai succeeds and stores its own data row.
  const secondReq = await operate('run', 'tasks.request', {
    taskId: created.taskId,
    instruction: 'Second pass',
    data: { step: 2, label: 'followup' },
  }, signal) as { taskId: string; runId: string; preview: boolean };
  assert.equal(secondReq.taskId, created.taskId);
  assert.notEqual(secondReq.runId, firstReq.runId);

  const reqIds = env.flow.store(s => s.connection.prepare(
    'SELECT id FROM requests WHERE task_id=? ORDER BY rowid ASC',
  ).all(created.taskId).map(r => String(r.id)));
  assert.equal(reqIds.length, 2);

  const inputCmd = bundleCommands['automation/input'];
  const actorCtx = { actor: human, caller: () => human };
  const read1 = inputCmd.run(env.flow.root, { task: created.taskId, request: reqIds[0] }, actorCtx);
  const read2 = inputCmd.run(env.flow.root, { task: created.taskId, request: reqIds[1] }, actorCtx);
  const readLatest = inputCmd.run(env.flow.root, { task: created.taskId }, actorCtx);
  assert.deepEqual(read1.data, { step: 1, label: 'initial' });
  assert.deepEqual(read2.data, { step: 2, label: 'followup' });
  assert.deepEqual(readLatest.data, { step: 2, label: 'followup' });
  assert.equal(read1.run, 1);
  assert.equal(read2.run, 1);

  // 5. Explicit ai array skips unavailable aliases and terminates with 'stop' (no workspace fallback).
  const explicit = await operate('run', 'tasks.createAndRequest', {
    title: 'Explicit stack task',
    instruction: 'Run with worker',
    ai: ['missing', 'worker'],
    awaitReview: true,
    urgent: true,
  }, signal) as { taskId: string; runId: string; preview: boolean };
  assert.equal(explicit.preview, false);
  assert.equal((await env.flow.get(explicit.taskId)).meta.userRequested, true);
  const explicitPlacement = env.flow.store(s => s.connection.prepare(
    'SELECT profile_key, ai_prefix FROM placements WHERE task_id=? AND responsible=1 AND ended_at IS NULL',
  ).get(explicit.taskId)!);
  assert.equal(explicitPlacement.profile_key, 'codex');
  assert.deepEqual(JSON.parse(String(explicitPlacement.ai_prefix)), [
    { agent: 'codex', values: { model: 'gpt-6.2-sol', effort: 'high', fast: null } },
    'stop',
  ]);
  const explicitRequest = env.flow.store(s => s.connection.prepare(
    'SELECT ai_stack FROM requests WHERE task_id=? ORDER BY rowid DESC LIMIT 1',
  ).get(explicit.taskId)!);
  // RequestService resolves the prefix up to 'stop' without appending workspace defaultAiStack (claude).
  assert.deepEqual(JSON.parse(String(explicitRequest.ai_stack)), [
    { agent: 'codex', values: { model: 'gpt-6.2-sol', effort: 'high', fast: null } },
  ]);

  // 6. Undeclared alias -> forbidden; all-unavailable alias -> temporary(no_ai).
  await expectError(() => operate('run', 'tasks.createAndRequest', {
    title: 'Undeclared AI',
    instruction: 'Nope',
    ai: 'undeclared',
  }, signal), 'forbidden');
  await expectError(() => operate('run', 'tasks.createAndRequest', {
    title: 'Unavailable AI',
    instruction: 'Nope',
    ai: ['missing'],
  }, signal), 'temporary', 'no_ai');

  // 7. Default AI stack falls through an unavailable first row to an available second row.
  writeFileSync(join(env.flow.root, 'config.yaml'), stringify({
    agents: {
      codex: fixtureAgentSetting('codex'),
      'disabled-agent': { ...fixtureAgentSetting('claude'), enabled: false },
    },
    aiStack: [
      { agent: 'disabled-agent', values: { model: 'sonnet', effort: 'high' } },
      { agent: 'codex', values: { model: 'gpt-6.2-sol', effort: 'high' } },
    ],
  }));
  const fallback = await operate('run', 'tasks.createAndRequest', {
    title: 'Default stack fallback',
    instruction: 'Use second row',
  }, signal) as { taskId: string; runId: string };
  const fallbackPlacement = env.flow.store(s => s.connection.prepare(
    'SELECT profile_key FROM placements WHERE task_id=? AND responsible=1 AND ended_at IS NULL',
  ).get(fallback.taskId)!);
  assert.equal(fallbackPlacement.profile_key, 'codex');

  // 8. Non-AI settings faults propagate instead of being masked as temporary(no_ai).
  writeFileSync(join(env.flow.root, 'config.yaml'), 'agents: [not: valid: yaml\n');
  const fault = await expectError(() => operate('run', 'tasks.createAndRequest', {
    title: 'Corrupt config fault',
    instruction: 'Should not mask settings corruption',
  }, signal), 'temporary');
  assert.equal(fault.detail, null);
});

test('tasks.createAndRequest is atomic: refusal leaves no task, placement, request, or input data', async t => {
  const env = await setupWorkspace(t);
  const config: AutomationConfig = {
    on: { event: 'schedule', where: { cron: '0 3 1 1 *' } },
    limits: { perDay: 10, tasksPerRun: 5 },
    uses: { ai: { missing: { agent: 'disabled-agent', model: 'sonnet', effort: 'high' } } },
  };
  const automation = env.createAutomation(env.flow.project, 'Atomicity check', config);
  env.writeConfig(false);
  const { operate } = env.openRun(automation, config);

  const counts = () => env.flow.store(s => ({
    tasks: Number(s.connection.prepare("SELECT count(*) AS n FROM tasks WHERE kind='task'").get()!.n),
    placements: Number(s.connection.prepare('SELECT count(*) AS n FROM placements').get()!.n),
    requests: Number(s.connection.prepare('SELECT count(*) AS n FROM requests').get()!.n),
    inputs: Number(s.connection.prepare('SELECT count(*) AS n FROM automation_task_inputs').get()!.n),
  }));

  const before = counts();

  // Case A: instruction + reference data note exceeds MAX_INSTRUCTION_BYTES during request phase.
  await expectError(() => operate('run', 'tasks.createAndRequest', {
    title: 'Oversized instruction',
    instruction: 'a'.repeat(MAX_INSTRUCTION_BYTES - 5),
    data: { note: 'causes overflow' },
  }, signal), 'invalid');
  assert.deepEqual(counts(), before);

  // Case B: AI unavailable.
  await expectError(() => operate('run', 'tasks.createAndRequest', {
    title: 'Unavailable AI task',
    instruction: 'Work',
    ai: 'missing',
    data: { x: 1 },
  }, signal), 'temporary', 'no_ai');
  assert.deepEqual(counts(), before);
});

test('tasks.request and tasks.stop enforce scope, direct-creation ownership, state conflicts, done/error re-request, and stop', async t => {
  const env = await setupWorkspace(t);
  const otherProject = await env.createProject('Other project');
  const foreignTask = (await env.flow.commands.create({
    parentId: otherProject.id, userRequested: false, tasks: [{ title: 'Foreign task' }],
  })).tasks[0]!;
  const humanTask = (await env.flow.commands.create({
    parentId: env.flow.project, userRequested: false, tasks: [{ title: 'Human task' }],
  })).tasks[0]!;

  const config: AutomationConfig = {
    on: { event: 'task.state_changed', where: { to: 'done' } },
    limits: { perDay: 10, tasksPerRun: 5 },
  };
  const automation = env.createAutomation(env.flow.project, 'Authorization and state matrix', config);
  const { operate } = env.openRun(automation, config, { event: taskEvent(humanTask.id) });

  // Missing task and out-of-project task -> not_found.
  await expectError(() => operate('run', 'tasks.request', { taskId: 'T99999', instruction: 'hi' }, signal), 'not_found');
  await expectError(() => operate('run', 'tasks.request', { taskId: foreignTask.id, instruction: 'hi' }, signal), 'not_found');
  await expectError(() => operate('run', 'tasks.stop', { taskId: foreignTask.id }, signal), 'not_found');

  // Trigger task (not created by this automation) -> forbidden.
  await expectError(() => operate('run', 'tasks.request', { taskId: humanTask.id, instruction: 'hi' }, signal), 'forbidden');
  await expectError(() => operate('run', 'tasks.stop', { taskId: humanTask.id }, signal), 'forbidden');

  // Directly created task (with owner) and a child task under it.
  const own = await operate('run', 'tasks.createAndRequest', { title: 'Directly created', instruction: 'Initial work' }, signal) as { taskId: string };
  const child = (await env.flow.commands.create({
    parentId: own.taskId, userRequested: false, tasks: [{ title: 'Child of own' }],
  })).tasks[0]!;
  // Even if child inherits or sits under own task, parent_id !== project_task_id -> forbidden.
  await expectError(() => operate('run', 'tasks.request', { taskId: child.id, instruction: 'hi' }, signal), 'forbidden');
  await expectError(() => operate('run', 'tasks.stop', { taskId: child.id }, signal), 'forbidden');

  // Helper to force task state for conflict matrix testing.
  const setTaskFlags = (taskId: string, patch: { baseState?: string; hold?: number }) => {
    env.flow.store(s => s.write(() => {
      if (patch.baseState !== undefined) s.connection.prepare('UPDATE tasks SET base_state=? WHERE external_id=?').run(patch.baseState, taskId);
      if (patch.hold !== undefined) s.connection.prepare('UPDATE tasks SET hold=? WHERE external_id=?').run(patch.hold, taskId);
    }));
  };

  // Held -> conflict(task_held) for request, while stop is allowed (spec 2.6).
  setTaskFlags(own.taskId, { hold: 1 });
  await expectError(() => operate('run', 'tasks.request', { taskId: own.taskId, instruction: 'hi' }, signal), 'conflict', 'task_held');
  setTaskFlags(own.taskId, { hold: 0 });
  const heldToStop = await operate('run', 'tasks.create', { title: 'Held task to stop' }, signal) as { taskId: string };
  setTaskFlags(heldToStop.taskId, { hold: 1 });
  assert.deepEqual(await operate('run', 'tasks.stop', { taskId: heldToStop.taskId }, signal), { taskId: heldToStop.taskId, preview: false });
  assert.equal((await env.flow.get(heldToStop.taskId)).meta.baseState, 'stopped');

  // Done task -> allowed to re-request, and stop succeeds as a no-op keeping done!
  setTaskFlags(own.taskId, { baseState: 'done' });
  assert.deepEqual(await operate('run', 'tasks.stop', { taskId: own.taskId }, signal), { taskId: own.taskId, preview: false });
  assert.equal((await env.flow.get(own.taskId)).meta.baseState, 'done');
  const rereqDone = await operate('run', 'tasks.request', { taskId: own.taskId, instruction: 'Follow up after done' }, signal) as { taskId: string; runId: string };
  assert.equal(rereqDone.taskId, own.taskId);
  assert.match(rereqDone.runId, /^R\d+$/);

  // awaitReview: false + error -> allowed to re-request!
  setTaskFlags(own.taskId, { baseState: 'error' });
  const rereqError = await operate('run', 'tasks.request', { taskId: own.taskId, instruction: 'Retry after error' }, signal) as { taskId: string; runId: string };
  assert.equal(rereqError.taskId, own.taskId);

  // awaitReview: true + waiting / error -> conflict for both request and stop.
  const reviewTask = await operate('run', 'tasks.create', { title: 'Awaiting review task', awaitReview: true }, signal) as { taskId: string };
  setTaskFlags(reviewTask.taskId, { baseState: 'waiting' });
  await expectError(() => operate('run', 'tasks.request', { taskId: reviewTask.taskId, instruction: 'hi' }, signal), 'conflict', 'task_awaiting_review');
  await expectError(() => operate('run', 'tasks.stop', { taskId: reviewTask.taskId }, signal), 'conflict', 'task_awaiting_review');
  setTaskFlags(reviewTask.taskId, { baseState: 'error' });
  await expectError(() => operate('run', 'tasks.request', { taskId: reviewTask.taskId, instruction: 'hi' }, signal), 'conflict', 'task_user_requested_error');
  await expectError(() => operate('run', 'tasks.stop', { taskId: reviewTask.taskId }, signal), 'conflict', 'task_user_requested_error');

  // Open user question -> conflict(task_open_user_question) for request, while stop is allowed.
  const questionTask = await operate('run', 'tasks.createAndRequest', { title: 'Question task', instruction: 'Ask user' }, signal) as { taskId: string; runId: string };
  const seat = env.flow.store(s => s.connection.prepare('SELECT id FROM placements WHERE task_id=? AND responsible=1').get(questionTask.taskId)!);
  const beforeAsk = await env.flow.get(questionTask.taskId);
  const updatedQ = await env.flow.commands.update({
    id: questionTask.taskId,
    expectedTaskHash: beforeAsk.hash,
    values: { decide: [{ decide_kind: 'choose', decide_question: 'Should I proceed?' }] },
  });
  await new TaskReportService(env.flow.root).report({
    task: questionTask.taskId,
    opId: randomUUID(),
    expectedTaskHash: updatedQ.task.hash,
    state: 'waiting',
    askTo: 'user',
    title: 'Need confirmation',
    description: 'Should I proceed?',
  }, { kind: 'placement', placementId: String(seat.id) }, {
    kind: 'run',
    runId: questionTask.runId as `R${number}`,
    taskId: questionTask.taskId,
    placementId: String(seat.id),
    role: 'owner',
    responsible: true,
    projectId: env.flow.project,
    projectUuid: env.projectUuid(env.flow.project),
  });
  await expectError(() => operate('run', 'tasks.request', { taskId: questionTask.taskId, instruction: 'hi' }, signal), 'conflict', 'task_open_user_question');
  assert.deepEqual(await operate('run', 'tasks.stop', { taskId: questionTask.taskId }, signal), { taskId: questionTask.taskId, preview: false });
  assert.equal((await env.flow.get(questionTask.taskId)).meta.baseState, 'stopped');

  // tasks.stop stops a directly created task and its child; subsequent request returns conflict(task_stopped) while stop is a no-op.
  setTaskFlags(own.taskId, { baseState: 'doing' });
  const stopped = await operate('run', 'tasks.stop', { taskId: own.taskId }, signal) as { taskId: string; preview: boolean };
  assert.deepEqual(stopped, { taskId: own.taskId, preview: false });
  assert.equal((await env.flow.get(own.taskId)).meta.baseState, 'stopped');
  assert.equal((await env.flow.get(child.id)).meta.baseState, 'stopped');
  await expectError(() => operate('run', 'tasks.request', { taskId: own.taskId, instruction: 'after stop' }, signal), 'conflict', 'task_stopped');
  assert.deepEqual(await operate('run', 'tasks.stop', { taskId: own.taskId }, signal), { taskId: own.taskId, preview: false });
  assert.equal((await env.flow.get(own.taskId)).meta.baseState, 'stopped');
});

test('projectId resolution rules for project-scoped and global automations', async t => {
  const env = await setupWorkspace(t);
  const secondProject = await env.createProject('Second project');
  const secondTask = (await env.flow.commands.create({
    parentId: secondProject.id, userRequested: false, tasks: [{ title: 'Second project task' }],
  })).tasks[0]!;

  // Project-scoped automation: omit or own project succeeds; other project -> forbidden.
  const scopedConfig: AutomationConfig = {
    on: { event: 'schedule', where: { cron: '0 3 1 1 *' } },
    limits: { perDay: 10, tasksPerRun: 5 },
  };
  const scopedAuto = env.createAutomation(env.flow.project, 'Scoped project rules', scopedConfig);
  const scopedRun = env.openRun(scopedAuto, scopedConfig);
  const t1 = await scopedRun.operate('run', 'tasks.create', { title: 'Default scoped' }, signal) as { taskId: string };
  assert.equal((await env.flow.get(t1.taskId)).meta.parentId, env.flow.project);
  const t2 = await scopedRun.operate('run', 'tasks.create', { title: 'Explicit own scoped', projectId: env.flow.project }, signal) as { taskId: string };
  assert.equal((await env.flow.get(t2.taskId)).meta.parentId, env.flow.project);
  await expectError(() => scopedRun.operate('run', 'tasks.create', { title: 'Cross project', projectId: secondProject.id }, signal), 'forbidden');

  // Global automation on task event: omit uses event task's project; explicit active project allowed; missing -> not_found.
  const globalTaskConfig: AutomationConfig = {
    on: { event: 'task.state_changed', where: { to: 'done' } },
    limits: { perDay: 10, tasksPerRun: 5 },
  };
  const globalTaskAuto = env.createAutomation(null, 'Global task event rules', globalTaskConfig);
  const globalTaskRun = env.openRun(globalTaskAuto, globalTaskConfig, {
    event: taskEvent(secondTask.id),
    projectId: secondProject.id,
  });
  const gt1 = await globalTaskRun.operate('run', 'tasks.create', { title: 'Inherited from event' }, signal) as { taskId: string };
  assert.equal((await env.flow.get(gt1.taskId)).meta.parentId, secondProject.id);
  const gt2 = await globalTaskRun.operate('run', 'tasks.create', { title: 'Explicit P1', projectId: env.flow.project }, signal) as { taskId: string };
  assert.equal((await env.flow.get(gt2.taskId)).meta.parentId, env.flow.project);
  await expectError(() => globalTaskRun.operate('run', 'tasks.create', { title: 'Missing project', projectId: 'P99999' }, signal), 'not_found');

  // Global automation on schedule event: omitting projectId -> invalid; explicit active project succeeds.
  const globalScheduleConfig: AutomationConfig = {
    on: { event: 'schedule', where: { cron: '0 3 1 1 *' } },
    limits: { perDay: 10, tasksPerRun: 5 },
  };
  const globalScheduleAuto = env.createAutomation(null, 'Global schedule rules', globalScheduleConfig);
  const globalScheduleRun = env.openRun(globalScheduleAuto, globalScheduleConfig, { projectId: null });
  await expectError(() => globalScheduleRun.operate('run', 'tasks.create', { title: 'Missing projectId' }, signal), 'invalid');
  const gs1 = await globalScheduleRun.operate('run', 'tasks.create', { title: 'Explicit project', projectId: secondProject.id }, signal) as { taskId: string };
  assert.equal((await env.flow.get(gs1.taskId)).meta.parentId, secondProject.id);
});

test('limits.tasksPerRun counts distinct tasks across create/request and limits.waitForPrevious waits on tasks.request', async t => {
  const env = await setupWorkspace(t);

  // 1. tasksPerRun: 1 allows create + request on the same task (= 1), blocks a second distinct task.
  const limit1Config: AutomationConfig = {
    on: { event: 'schedule', where: { cron: '0 3 1 1 *' } },
    limits: { perDay: 10, tasksPerRun: 1, waitForPrevious: true },
  };
  const auto = env.createAutomation(env.flow.project, 'Limit and waitForPrevious check', limit1Config);
  const run1 = env.openRun(auto, limit1Config);
  const created = await run1.operate('run', 'tasks.create', { title: 'Rolling task' }, signal) as { taskId: string };
  const requested = await run1.operate('run', 'tasks.request', { taskId: created.taskId, instruction: 'Run 1 work' }, signal) as { taskId: string };
  assert.equal(requested.taskId, created.taskId);
  await expectError(() => run1.operate('run', 'tasks.create', { title: 'Second distinct task' }, signal), 'limit');

  // Mark run1 done and created task done so waitForPrevious clears for run2.
  env.flow.store(s => s.write(() => {
    settleBundleRun(s.connection, readBundleAutomation(s.connection, auto.id), run1.run.number, new Date(), { state: 'done', summary: 'r1' });
    s.connection.prepare("UPDATE tasks SET base_state='done' WHERE external_id=?").run(created.taskId);
  }));

  // 2. Run 2 only calls tasks.request on the existing task (= 1 task), then a second task is blocked by tasksPerRun: 1.
  const run2 = env.openRun(auto, limit1Config);
  await run2.operate('run', 'tasks.request', { taskId: created.taskId, instruction: 'Run 2 follow-up' }, signal);
  await expectError(() => run2.operate('run', 'tasks.create', { title: 'Blocked after existing request' }, signal), 'limit');
  env.flow.store(s => s.write(() => {
    settleBundleRun(s.connection, readBundleAutomation(s.connection, auto.id), run2.run.number, new Date(), { state: 'done', summary: 'r2' });
    s.connection.prepare("UPDATE tasks SET base_state='doing' WHERE external_id=?").run(created.taskId);
  }));

  // 3. waitForPrevious checks tasks requested via tasks.request in the previous live run.
  const checkWait = () => env.flow.store(s =>
    bundleLimit(s.connection, readBundleAutomation(s.connection, auto.id), { ...limit1Config, timezone: 'UTC' }, new Date()),
  );
  assert.equal(checkWait()?.kind, 'previous_task_active');
  env.flow.store(s => s.write(() => s.connection.prepare("UPDATE tasks SET base_state='error' WHERE external_id=?").run(created.taskId)));
  assert.equal(checkWait()?.kind, 'previous_task_failed');
  env.flow.store(s => s.write(() => s.connection.prepare("UPDATE tasks SET base_state='done' WHERE external_id=?").run(created.taskId)));
  assert.equal(checkWait(), null);

  // 4. Bare tasks.create (no request) in the previous live run does NOT block waitForPrevious.
  const run3 = env.openRun(auto, limit1Config);
  await run3.operate('run', 'tasks.create', { title: 'Unrequested task' }, signal);
  env.flow.store(s => s.write(() => {
    settleBundleRun(s.connection, readBundleAutomation(s.connection, auto.id), run3.run.number, new Date(), { state: 'done', summary: 'r3' });
  }));
  assert.equal(checkWait(), null);

  // 5. tasksPerRun: 0 (default) blocks even tasks.request on an existing task.
  const zeroConfig: AutomationConfig = {
    on: { event: 'schedule', where: { cron: '0 3 1 1 *' } },
    limits: { perDay: 10 },
  };
  const zeroRun = env.openRun(auto, zeroConfig);
  await expectError(() => zeroRun.operate('run', 'tasks.request', { taskId: created.taskId, instruction: 'Blocked by 0' }, signal), 'limit');
});

test('preview mode substitutes preview IDs, enforces preview owner/stop state, and performs zero DB task writes', async t => {
  const env = await setupWorkspace(t);
  const config: AutomationConfig = {
    on: { event: 'schedule', where: { cron: '0 3 1 1 *' } },
    limits: { perDay: 10, tasksPerRun: 2 },
    uses: { ai: { worker: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' } } },
  };
  const automation = env.createAutomation(env.flow.project, 'Preview task writes', config);
  const before = env.flow.store(s => Number(s.connection.prepare("SELECT count(*) AS n FROM tasks WHERE kind='task'").get()!.n));

  const { operate } = env.openPreview(automation, config);
  const created = await operate('run', 'tasks.create', { title: 'Preview task' }, signal) as { taskId: string; preview: boolean };
  assert.deepEqual(created, { taskId: 'preview-1', preview: true });

  const requested = await operate('run', 'tasks.request', {
    taskId: 'preview-1',
    instruction: 'Start preview task',
    ai: 'worker',
    data: { a: 1 },
  }, signal) as { taskId: string; runId: string; preview: boolean };
  assert.deepEqual(requested, { taskId: 'preview-1', runId: 'preview-run-1', preview: true });

  // Second request with explicit ai on already-requested preview task -> invalid.
  await expectError(() => operate('run', 'tasks.request', {
    taskId: 'preview-1',
    instruction: 'Second with ai',
    ai: 'worker',
  }, signal), 'invalid');

  // Stopping preview task succeeds; requesting after stop returns conflict(task_stopped) while stopping again is a no-op.
  const stopped = await operate('run', 'tasks.stop', { taskId: 'preview-1' }, signal) as { taskId: string; preview: boolean };
  assert.deepEqual(stopped, { taskId: 'preview-1', preview: true });
  await expectError(() => operate('run', 'tasks.request', { taskId: 'preview-1', instruction: 'After stop' }, signal), 'conflict', 'task_stopped');
  assert.deepEqual(await operate('run', 'tasks.stop', { taskId: 'preview-1' }, signal), { taskId: 'preview-1', preview: true });

  const after = env.flow.store(s => Number(s.connection.prepare("SELECT count(*) AS n FROM tasks WHERE kind='task'").get()!.n));
  assert.equal(after, before);
});

test('control migration 20261215000000_automation_request_inputs migrates per-task inputs to earliest request_id and drops orphans', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-migrate-inputs-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.alpacawork'), { recursive: true });

  const migrations = packagedMigrationFiles('control');
  const baseline = migrations[0]!;
  assert.equal(baseline.name, '20261212000000_control_baseline');
  assert.ok(migrations.some(m => m.name === '20261215000000_automation_request_inputs'));

  const dbPath = controlDatabasePath(root);
  const reqEarlier = randomUUID();
  const reqLater = randomUUID();
  const raw = new DatabaseSync(dbPath);
  try {
    raw.exec('PRAGMA foreign_keys = ON');
    for (const stmt of baseline.sql) raw.exec(stmt);
    raw.exec(standardMigrationHistorySQL('control'));
    raw.prepare(`INSERT INTO ${MIGRATIONS_TABLE}(name, hash, created_at) VALUES (?, ?, ?)`)
      .run(baseline.name, baseline.hash, baseline.folderMillis);
    raw.exec(`PRAGMA user_version = ${CONTROL_VERSION}`);

    // Seed P1, T2 (with two requests), and T3 (with no requests), plus legacy automation_task_inputs rows.
    const now = '2026-12-14T00:00:00.000Z';
    raw.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,revision,created_at,updated_at)
      VALUES ('proj-uuid','project',1,NULL,NULL,'Project','active','todo',0,0,1,?,?)`).run(now, now);
    raw.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,revision,created_at,updated_at)
      VALUES ('t2-uuid','task',2,'proj-uuid','proj-uuid','Task with requests','active','doing',0,0,1,?,?)`).run(now, now);
    raw.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,revision,created_at,updated_at)
      VALUES ('t3-uuid','task',3,'proj-uuid','proj-uuid','Task without requests','active','todo',0,0,1,?,?)`).run(now, now);
    raw.prepare(`INSERT INTO agents(id,created_at) VALUES ('ag-1',?)`).run(now);
    raw.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at)
      VALUES ('pl-1','T2','ag-1','claude',1,1,?)`).run(now);
    const legacyT2Body = `First${automationInputNote('T2', reqEarlier).replace(/ --request [0-9a-f-]{36}$/, '')}`;
    raw.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
      VALUES (?,'T2','pl-1',1,'hash-1','continue',?,'instruction','{"kind":"human"}','2026-12-14T01:00:00.000Z','queued')`).run(reqEarlier, legacyT2Body);
    raw.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
      VALUES (?,'T2','pl-1',1,'hash-1','continue','Second','instruction','{"kind":"human"}','2026-12-14T02:00:00.000Z','queued')`).run(reqLater);
    raw.prepare(`INSERT INTO automation_task_inputs(task_id,data,saved_at) VALUES ('T2','{"migrated":true}','2026-12-14T01:00:00.000Z')`).run();
    raw.prepare(`INSERT INTO automation_task_inputs(task_id,data,saved_at) VALUES ('T3','{"orphan":true}','2026-12-14T01:00:00.000Z')`).run();
    // Seed legacy automation_operations and automation_operation_data rows (with and without request_id).
    const bundleDigest = 'a'.repeat(64);
    raw.exec('BEGIN');
    raw.prepare(`INSERT INTO automation_bundles(digest,contract_version,files) VALUES (?,1,'[]')`).run(bundleDigest);
    raw.prepare(`INSERT INTO automations(id,number,project_task_id,name,latest_digest,revision)
      VALUES ('auto-uuid',1,'proj-uuid','Legacy',?,1)`).run(bundleDigest);
    raw.prepare(`INSERT INTO automation_versions(automation_id,digest,saved_at,saved_by,config,docs,parts,review)
      VALUES ('auto-uuid',?,?,'{"kind":"system"}','{}','{}','[]','{}')`).run(bundleDigest, now);
    raw.exec('COMMIT');
    raw.prepare(`INSERT INTO automation_runs(automation_id,number,digest,mode,trigger_kind,trigger_ref,state,at,last_at,finished_at)
      VALUES ('auto-uuid',1,?,'live','schedule','r1','done',?,?,?)`).run(bundleDigest, now, now, now);
    raw.prepare(`INSERT INTO automation_operations(id,project_task_id,automation_id,run_number,ordinal,name,at,local_day,workspace_day,outcome,requested_task_id,request_id)
      VALUES ('op-with-req','proj-uuid','auto-uuid',1,1,'tasks.create',?,'2026-12-14','2026-12-14','done','T2',?)`).run(now, reqEarlier);
    raw.prepare(`INSERT INTO automation_operation_data(operation_id,data)
      VALUES ('op-with-req','{"input":{"title":"Legacy requested","request":true,"ai":"worker"},"result":{"id":"T2","preview":false}}')`).run();
    raw.prepare(`INSERT INTO automation_operations(id,project_task_id,automation_id,run_number,ordinal,name,at,local_day,workspace_day,outcome,requested_task_id,request_id)
      VALUES ('op-no-req','proj-uuid','auto-uuid',1,2,'tasks.create',?,'2026-12-14','2026-12-14','done',NULL,NULL)`).run(now);
    raw.prepare(`INSERT INTO automation_operation_data(operation_id,data)
      VALUES ('op-no-req','{"input":{"title":"Legacy bare","request":false},"result":{"id":"T3","preview":false}}')`).run();
  } finally {
    raw.close();
  }

  await maintenance(root, 'migrate');

  const store = new ControlStore(root);
  try {
    const columns = store.connection.prepare('PRAGMA table_info(automation_task_inputs)').all() as Array<{ name: string; pk: number }>;
    assert.deepEqual(columns.filter(c => c.pk > 0).map(c => c.name), ['request_id']);
    const indexes = store.connection.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='automation_task_inputs' AND name NOT LIKE 'sqlite_autoindex%'").all()
      .map(r => String(r.name));
    assert.deepEqual(indexes, ['automation_task_inputs_task']);
    const rows = store.connection.prepare('SELECT request_id, task_id, data, saved_at FROM automation_task_inputs').all()
      .map(row => ({ ...row }));
    assert.deepEqual(rows, [{
      request_id: reqEarlier,
      task_id: 'T2',
      data: '{"migrated":true}',
      saved_at: '2026-12-14T01:00:00.000Z',
    }]);
    const migratedBody = String(store.connection.prepare('SELECT body FROM requests WHERE id=?').get(reqEarlier)!.body);
    assert.deepEqual(splitAutomationInputNote(migratedBody), { words: 'First', task: 'T2', request: reqEarlier });
    const laterBody = String(store.connection.prepare('SELECT body FROM requests WHERE id=?').get(reqLater)!.body);
    assert.equal(laterBody, 'Second');
    assert.throws(
      () => store.connection.prepare('UPDATE requests SET body=? WHERE id=?').run('tampered', reqEarlier),
      /request ownership is immutable/,
    );
    const ops = store.connection.prepare(`SELECT o.id, o.name, d.data FROM automation_operations o
      JOIN automation_operation_data d ON d.operation_id=o.id ORDER BY o.ordinal`).all()
      .map(r => ({ id: String(r.id), name: String(r.name), data: JSON.parse(String(r.data)) }));
    assert.deepEqual(ops, [
      { id: 'op-with-req', name: 'tasks.createAndRequest', data: { input: { title: 'Legacy requested', ai: 'worker' }, result: { taskId: 'T2', preview: false } } },
      { id: 'op-no-req', name: 'tasks.create', data: { input: { title: 'Legacy bare' }, result: { taskId: 'T3', preview: false } } },
    ]);
    assert.equal(store.connection.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
    assert.deepEqual(store.connection.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    store.close();
  }
});
