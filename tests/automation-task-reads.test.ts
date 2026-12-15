import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import type { AutomationConfig, ProgramAutomationEvent, SdkRunDetail, SdkTask, SdkTaskDetail } from '@alpacawork/contract/automation-program';
import type { Caller } from '@alpacawork/contract/command-access';
import { BundleFolder } from '@alpacawork/backend/test-dist/automations/bundle-folder.js';
import {
  createBundleOperator, operationRemainingMs, type BundleOperationContext, type OperatorDependencies,
} from '@alpacawork/backend/test-dist/automations/bundle-operations.js';
import {
  AlpacaworkError, BUNDLE_PHASE_MARGIN_MS, type OperationCallOptions, type PhaseClockHandle,
} from '@alpacawork/backend/test-dist/automations/bundle-ipc.js';
import { runAutomationBundle } from '@alpacawork/backend/test-dist/automations/bundle-process.js';
import { BundleRuntime } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { enqueueBundleRun } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import {
  bundleLifecycle, createBundleAutomation, prepareAutomationVersion, readBundleAutomation,
  type BundleAutomation,
} from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { restoreId } from '@alpacawork/backend/test-dist/release/journal.js';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { ReturnRouter } from '@alpacawork/backend/test-dist/control/return-router.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { TaskReportService } from '@alpacawork/backend/test-dist/control/report.js';
import { assignResponsible } from './helpers/control-fixture.ts';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { DECIDE, taskFlow } from './task-flow.fixture.ts';

const signal = new AbortController().signal;

const codexModel = fixtureAgentSetting('codex').params.model?.[0] ?? 'gpt-5.4';
const baseUses: NonNullable<AutomationConfig['uses']> = {
  ai: {
    claudeSonnet: { agent: 'claude', model: 'sonnet', effort: 'high' },
    codexFast: { agent: 'codex', model: codexModel, effort: 'medium' },
  },
};

const scheduleConfig = (overrides: Partial<AutomationConfig> = {}): AutomationConfig => ({
  on: { event: 'schedule', where: { cron: '0 0 * * *' } },
  timezone: 'UTC',
  limits: { perDay: 20, tasksPerRun: 5 },
  uses: baseUses,
  ...overrides,
});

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

async function expectError(work: () => Promise<unknown>, code: string) {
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
  return error;
}

async function setupWorkspace(t: TestContext) {
  const flow = await taskFlow(t);
  writeFileSync(join(flow.root, 'config.yaml'), stringify({
    agents: {
      fake: (() => {
        const s = fixtureAgentSetting('claude');
        s.params = Object.fromEntries(Object.keys(s.params).map(key => [key, []]));
        return s;
      })(),
      claude: fixtureAgentSetting('claude'),
      codex: fixtureAgentSetting('codex'),
    },
    aiStack: [{ agent: 'claude', values: { model: 'sonnet', effort: 'high' } }],
  }), { mode: 0o600 });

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
    options: {
      event?: ProgramAutomationEvent;
      projectId?: string | null;
      trial?: boolean;
      permit?: BundleOperationContext['permit'];
      deps?: OperatorDependencies;
    } = {},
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
      permit: options.permit ?? (() => true),
    };
    const rawOperate = createBundleOperator(flow.root, ctx, options.deps);
    const operate = (
      name: Parameters<typeof rawOperate>[1],
      input: unknown,
      opSignal: AbortSignal = signal,
      callOptions?: OperationCallOptions,
    ) => rawOperate('run', name, input, opSignal, 0, callOptions);
    return { run, ctx, operate, rawOperate };
  };

  const openPreview = (
    automation: BundleAutomation | null,
    config: AutomationConfig,
    options: {
      event?: ProgramAutomationEvent;
      projectId?: string | null;
      scopeProjectId?: string | null;
      previewCaller?: Caller;
      deps?: OperatorDependencies;
    } = {},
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
      target: { previewId, caller: options.previewCaller ?? { kind: 'human' } },
      folder: new BundleFolder(flow.root, project, scopeProject, automation, true),
      permit: () => true,
    };
    const rawOperate = createBundleOperator(flow.root, ctx, options.deps);
    const operate = (
      name: Parameters<typeof rawOperate>[1],
      input: unknown,
      opSignal: AbortSignal = signal,
      callOptions?: OperationCallOptions,
    ) => rawOperate('run', name, input, opSignal, 0, callOptions);
    return { previewId, ctx, operate, rawOperate };
  };

  return { flow, createProject, projectUuid, createAutomation, openRun, openPreview };
}

test('tasks.get returns full TaskDetail: owner, lastRun, canRequest, full report, question, values, records, skills, timestamps, and preview overlay', async t => {
  const { flow, createProject, createAutomation, openRun, openPreview } = await setupWorkspace(t);
  const projectA = await createProject('Project A');
  const projectB = await createProject('Project B');
  const config = scheduleConfig();
  const auto = createAutomation(projectA.id, 'Reader', config);
  const { operate } = openRun(auto, config);

  // Create a task via this automation (direct creation -> canRequest === true)
  const created = await operate('tasks.create', { title: 'Auto task' }, signal) as { taskId: string };
  const taskId = created.taskId;

  // Populate task field values, and place an owner before the first Run
  await flow.commands.update({
    id: taskId,
    expectedTaskHash: (await flow.get(taskId)).hash,
    values: { goal: 'Verify reads', ...DECIDE },
  });
  await new PlacementCommands(flow.root).placeNewResponsible({
    taskId,
    profileKey: 'claude',
    selected: { model: 'sonnet', effort: 'high' },
    expectedTaskHash: (await flow.get(taskId)).hash,
  }, { kind: 'human' });

  // Before any run: owner comes from placement creation log, lastRun is null, canRequest is true, waitingFor is null
  const beforeRun = (await operate('tasks.get', { taskId }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(beforeRun.id, taskId);
  assert.equal(beforeRun.projectId, projectA.id);
  assert.equal(beforeRun.parentId, null);
  assert.equal(beforeRun.state, 'todo');
  assert.equal(beforeRun.waitingFor, null);
  assert.equal(beforeRun.lastRun, null);
  assert.deepEqual(beforeRun.owner, { agent: 'claude', model: 'sonnet', effort: 'high' });
  assert.equal(beforeRun.canRequest, true);
  assert.equal(beforeRun.report, null);
  assert.equal(beforeRun.question, null);
  assert.equal(beforeRun.values.goal, 'Verify reads');
  assert.equal(beforeRun.skills, null);
  assert.ok(beforeRun.createdAt.length > 0);
  assert.ok(beforeRun.updatedAt.length > 0);

  // Request work via this automation -> owner run queued -> waitingFor === 'ai'
  const requested = await operate('tasks.request', { taskId, instruction: 'Start working' }, signal) as { runId: string };
  const run1Id = requested.runId;
  const afterReq = (await operate('tasks.get', { taskId }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(afterReq.waitingFor, 'ai');
  assert.equal(afterReq.lastRun?.id, run1Id);
  assert.equal(afterReq.lastRun?.state, 'queued');
  assert.equal(afterReq.lastRun?.agent, 'claude');

  // Start owner run, place a member and start a member run (lastRun must ignore worker runs!)
  const ownerPlacementId = flow.store(s => s.get(run1Id)!.placementId);
  const startIso = new Date().toISOString();
  flow.store(s => s.write(tx => tx.update({ ...tx.get(run1Id)!, state: 'running', started_at: startIso, pids: { manager: 1, agent: 2 } })));
  flow.reconcile();

  const ownerRev = flow.store(s => s.getPlacement(ownerPlacementId)!.revision);
  const ownerActor = { kind: 'placement', placementId: ownerPlacementId } as const;
  const ownerCaller = { kind: 'run', runId: run1Id, placementId: ownerPlacementId, taskId, role: 'owner', responsible: true } as const;
  const member = await new PlacementCommands(flow.root).placeMember({
    taskId,
    profileKey: 'codex',
    placedAs: 'default',
    expectedTaskHash: (await flow.get(taskId)).hash,
    expectedResponsibleRevision: ownerRev,
  }, ownerActor);
  const memberReq = await new TaskRequestService(flow.root).request({
    task: taskId,
    agent: member.placement.id,
    body: 'Worker subjob',
    opId: randomUUID(),
    expectedTaskHash: (await flow.get(taskId)).hash,
    expectedPlacementRevision: member.placement.revision,
  }, ownerActor, ownerCaller);
  assert.equal(memberReq.outcome.kind, 'request_accepted');
  const memberRunId = memberReq.outcome.request.runId!;
  assert.equal(flow.store(s => s.get(memberRunId)!.role), 'worker');

  // Start and end member run cleanly so task can report done
  flow.store(s => s.write(tx => {
    tx.update({ ...tx.get(memberRunId)!, state: 'running', started_at: startIso, pids: { manager: 3, agent: 4 } });
    tx.finish({
      ...tx.get(memberRunId)!,
      state: 'succeeded',
      started_at: startIso,
      ended_at: new Date(Date.now() + 500).toISOString(),
    }, { state: 'present', text: 'member ok' });
  }));
  flow.reconcile();
  // Owner lastRun must still be run1Id, NOT memberRunId
  const duringWorker = (await operate('tasks.get', { taskId }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(duringWorker.lastRun?.id, run1Id);

  // Ask a user question -> question is populated, waitingFor === 'answer', canRequest === false (open_user_question)
  const askOpId = randomUUID();
  await new TaskReportService(flow.root).report({
    task: taskId,
    state: 'waiting',
    askTo: 'user',
    title: 'Need approval',
    description: 'Proceed with option A?',
    opId: askOpId,
    expectedTaskHash: (await flow.get(taskId)).hash,
  }, ownerActor, ownerCaller);
  flow.store(s => s.write(tx => tx.finish({
    ...tx.get(run1Id)!,
    state: 'succeeded',
    started_at: startIso,
    ended_at: new Date(Date.now() + 1_000).toISOString(),
  }, { state: 'present', text: 'asked user' })));
  flow.reconcile();

  const askedDetail = (await operate('tasks.get', { taskId }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(askedDetail.waitingFor, 'answer');
  assert.equal(askedDetail.canRequest, false);
  assert.ok(askedDetail.question);
  assert.equal(askedDetail.question.id, askOpId);
  assert.equal(askedDetail.question.title, 'Need approval');
  assert.ok(askedDetail.question.description.includes('Proceed with option A?'));
  assert.ok(askedDetail.question.description.includes('Which way?'));
  assert.ok(askedDetail.records.some(r => r.kind === 'question' && r.title === 'Need approval'));

  // Answer question -> question closes and canRequest becomes true again; deliver pending member return via ReturnRouter, then report done with > RESULT_LIMIT description
  const answerRes = await new TaskRequestService(flow.root).answer({
    task: taskId,
    question: askOpId,
    body: 'Yes, proceed',
    opId: randomUUID(),
  }, { kind: 'human' }, { kind: 'human' });
  assert.equal(answerRes.outcome.kind, 'answered');
  const dispatched = await new ReturnRouter(flow.root).pass(undefined, { project: projectA.id });
  const receivedReq = flow.store(s => dispatched.acceptedRequestIds.map(id => s.getRequest(id)!).find(r => r.taskId === taskId));
  assert.ok(receivedReq?.runId, 'ReturnRouter should wake owner with member return');
  const run2Id = receivedReq.runId;
  const run2Start = new Date(Date.now() + 2_000).toISOString();
  flow.store(s => s.write(tx => tx.update({ ...tx.get(run2Id)!, state: 'running', started_at: run2Start, pids: { manager: 5, agent: 6 } })));
  flow.reconcile();

  const fullReport = 'R'.repeat(1_000);
  const run2Caller = { kind: 'run', runId: run2Id, placementId: ownerPlacementId, taskId, role: 'owner', responsible: true } as const;
  await new TaskReportService(flow.root).report({
    task: taskId,
    state: 'done',
    title: 'All finished',
    description: fullReport,
    opId: randomUUID(),
    expectedTaskHash: (await flow.get(taskId)).hash,
  }, ownerActor, run2Caller);
  flow.store(s => s.write(tx => tx.finish({
    ...tx.get(run2Id)!,
    state: 'succeeded',
    started_at: run2Start,
    ended_at: new Date(Date.now() + 3_000).toISOString(),
  }, { state: 'present', text: 'done' })));
  flow.reconcile();

  const doneDetail = (await operate('tasks.get', { taskId }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(doneDetail.state, 'done');
  assert.equal(doneDetail.waitingFor, null);
  assert.equal(doneDetail.question, null);
  assert.equal(doneDetail.canRequest, true);
  assert.ok(doneDetail.report);
  assert.equal(doneDetail.report.title, 'All finished');
  assert.equal(doneDetail.report.description.length, fullReport.length);
  assert.equal(doneDetail.report.description, fullReport);

  // Handover to a new codex owner (no run yet on new owner) -> owner reflects new owner, NOT previous claude run
  const prevRev = flow.store(s => s.getPlacement(ownerPlacementId)!.revision);
  await new PlacementCommands(flow.root).placeNewResponsible({
    taskId,
    profileKey: 'codex',
    selected: { model: codexModel, effort: 'medium' },
    replacePlacementId: ownerPlacementId,
    expectedPlacementRevision: prevRev,
    expectedTaskHash: (await flow.get(taskId)).hash,
  }, { kind: 'human' });
  const afterHandover = (await operate('tasks.get', { taskId }, signal) as { task: SdkTaskDetail }).task;
  assert.deepEqual(afterHandover.owner, { agent: 'codex', model: codexModel, effort: 'medium' });

  // Child task under an open parent task: parentId is parent.id, canRequest is false (not directly created by automation)
  const parentTask = await flow.task('Open parent', { parentId: projectA.id });
  const childId = await flow.plan('Child task', { parentId: parentTask.id });
  const childDetail = (await operate('tasks.get', { taskId: childId }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(childDetail.parentId, parentTask.id);
  assert.equal(childDetail.projectId, projectA.id);
  assert.equal(childDetail.canRequest, false);

  // Missing task and other-project task both fail with not_found
  await expectError(() => operate('tasks.get', { taskId: 'T99999' }, signal), 'not_found');
  const otherTaskId = await flow.plan('Other project task', { parentId: projectB.id });
  await expectError(() => operate('tasks.get', { taskId: otherTaskId }, signal), 'not_found');

  // Preview created task & overlay
  const preview = openPreview(auto, config);
  const pCreated = await preview.operate('tasks.createAndRequest', {
    title: 'Preview task',
    instruction: 'Run preview',
    ai: 'codexFast',
  }, signal) as { taskId: string; runId: string };
  assert.equal(pCreated.taskId, 'preview-1');
  const pDetail = (await preview.operate('tasks.get', { taskId: pCreated.taskId }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(pDetail.id, 'preview-1');
  assert.equal(pDetail.projectId, projectA.id);
  assert.equal(pDetail.state, 'todo');
  assert.equal(pDetail.waitingFor, null);
  assert.deepEqual(pDetail.owner, { agent: 'codex', model: codexModel, effort: 'medium' });
  assert.equal(pDetail.lastRun?.id, pCreated.runId);
  assert.equal(pDetail.lastRun?.state, 'queued');
  assert.equal(pDetail.canRequest, true);
  assert.equal(pDetail.report, null);

  // Stopping a preview task marks it stopped in subsequent preview reads
  await preview.operate('tasks.stop', { taskId: pCreated.taskId }, signal);
  const pStopped = (await preview.operate('tasks.get', { taskId: pCreated.taskId }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(pStopped.state, 'stopped');
  assert.equal(pStopped.canRequest, false);
  assert.equal(pStopped.preview, true);

  // Preview stop on a real task does not mutate the real task state, while canRequest reflects the preview conflict
  await preview.operate('tasks.stop', { taskId }, signal);
  const overlaid = (await preview.operate('tasks.get', { taskId }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(overlaid.state, 'done');
  assert.equal(overlaid.preview, false);
  assert.equal(overlaid.canRequest, false);
});

test('tasks.list supports createdByThis (direct only), projectId scoping, filters, and cursor pagination', async t => {
  const { flow, createProject, createAutomation, openRun } = await setupWorkspace(t);
  const projectA = await createProject('List A');
  const projectB = await createProject('List B');
  const scheduleCfg = scheduleConfig();
  const eventCfg: AutomationConfig = {
    on: { event: 'task.state_changed', where: { to: 'done' } },
    timezone: 'UTC',
    limits: { perDay: 20, tasksPerRun: 5 },
    uses: baseUses,
  };

  const scopedAuto = createAutomation(projectA.id, 'Scoped list', scheduleCfg);
  const globalScheduleAuto = createAutomation(null, 'Global schedule list', scheduleCfg);
  const globalEventAuto = createAutomation(null, 'Global event list', eventCfg);

  const scoped = openRun(scopedAuto, scheduleCfg);
  const t1 = (await scoped.operate('tasks.create', { title: 'Alpha task' }, signal) as { taskId: string }).taskId;
  await delay(5);
  const t2 = (await scoped.operate('tasks.create', { title: 'Beta task' }, signal) as { taskId: string }).taskId;
  await delay(5);
  const t3 = (await scoped.operate('tasks.create', { title: 'Alpha task' }, signal) as { taskId: string }).taskId;
  // Child task under t1 (not directly created by the automation)
  await assignResponsible(flow.root, await flow.get(t1), 'fake');
  const childOfT1 = await flow.plan('Child of Alpha', { parentId: t1 });
  // Task in projectB
  const bTask = await flow.plan('Project B task', { parentId: projectB.id });

  // createdByThis returns only direct creations (t1, t2, t3), excluding childOfT1
  const byThis = await scoped.operate('tasks.list', { createdByThis: true }, signal) as { tasks: SdkTask[]; nextCursor: string | null };
  assert.deepEqual(byThis.tasks.map(x => x.id), [t3, t2, t1]);
  assert.equal(byThis.nextCursor, null);
  assert.ok(!byThis.tasks.some(x => x.id === childOfT1));

  // Project-scoped automation allows its own projectId and rejects another projectId with forbidden
  const sameProj = await scoped.operate('tasks.list', { projectId: projectA.id, createdByThis: true }, signal) as { tasks: SdkTask[] };
  assert.deepEqual(sameProj.tasks.map(x => x.id), [t3, t2, t1]);
  await expectError(() => scoped.operate('tasks.list', { projectId: projectB.id }, signal), 'forbidden');

  // Cursor pagination: limit 2 -> page 1 (2 items + nextCursor), page 2 (remaining items + null)
  const page1 = await scoped.operate('tasks.list', { createdByThis: true, limit: 2 }, signal) as { tasks: SdkTask[]; nextCursor: string | null };
  assert.deepEqual(page1.tasks.map(x => x.id), [t3, t2]);
  assert.ok(page1.nextCursor !== null);
  const page2 = await scoped.operate('tasks.list', { createdByThis: true, limit: 2, cursor: page1.nextCursor }, signal) as { tasks: SdkTask[]; nextCursor: string | null };
  assert.deepEqual(page2.tasks.map(x => x.id), [t1]);
  assert.equal(page2.nextCursor, null);

  // Invalid cursor fails with invalid
  await expectError(() => scoped.operate('tasks.list', { cursor: 'not-valid-base64-json' }, signal), 'invalid');

  // Exact title filter and state array filter
  const alphaOnly = await scoped.operate('tasks.list', { title: 'Alpha task', state: ['todo', 'doing'] }, signal) as { tasks: SdkTask[] };
  assert.deepEqual(new Set(alphaOnly.tasks.map(x => x.id)), new Set([t1, t3]));

  // Global schedule automation: no projectId returns across all projects; explicit projectId filters; missing projectId -> not_found
  const globalSched = openRun(globalScheduleAuto, scheduleCfg);
  const allProjects = await globalSched.operate('tasks.list', { limit: 50 }, signal) as { tasks: SdkTask[] };
  const allIds = new Set(allProjects.tasks.map(x => x.id));
  assert.ok(allIds.has(t1) && allIds.has(bTask));

  const onlyB = await globalSched.operate('tasks.list', { projectId: projectB.id }, signal) as { tasks: SdkTask[] };
  assert.deepEqual(onlyB.tasks.map(x => x.id), [bTask]);

  await expectError(() => globalSched.operate('tasks.list', { projectId: 'P99999' }, signal), 'not_found');

  // Global task-event automation defaults to the event's project when projectId is omitted
  const globalEvt = openRun(globalEventAuto, eventCfg, { event: taskEvent(bTask), projectId: projectB.id });
  const evtDefault = await globalEvt.operate('tasks.list', {}, signal) as { tasks: SdkTask[] };
  assert.deepEqual(evtDefault.tasks.map(x => x.id), [bTask]);
});

test('runs.get follows joined and supersededBy chains, normalizes states/replyStatus, enforces scope, and supports preview runs', async t => {
  const { flow, createProject, createAutomation, openRun, openPreview } = await setupWorkspace(t);
  const projectA = await createProject('Runs A');
  const projectB = await createProject('Runs B');
  const config = scheduleConfig();
  const auto = createAutomation(projectA.id, 'Run reader', config);
  const { operate } = openRun(auto, config);

  const created = await operate('tasks.create', { title: 'Chain task' }, signal) as { taskId: string };
  const req1 = await operate('tasks.request', { taskId: created.taskId, instruction: 'Initial' }, signal) as { runId: string };
  const run1Id = req1.runId;
  const run1 = flow.store(s => s.get(run1Id)!);

  // Create a joined -> supersededBy chain:
  //   runJoin (joined into runMid) -> runMid (supersededBy runFinal) -> runFinal (succeeded with reply)
  const now = new Date();
  const t1 = new Date(now.getTime() + 1_000).toISOString();
  const t2 = new Date(now.getTime() + 2_000).toISOString();
  const t3 = new Date(now.getTime() + 3_000).toISOString();

  const {
    runJoinId, runMidId, runFinalId, runCancelledId, runNeedsReviewId, runTooLargeId, coordRunId,
    autoRunId, autoSavedPreviewRunId, autoUnsavedPreviewRunId, autoOtherProjectRunId, autoReviewRunId,
  } = flow.store(s => s.write(tx => {
    const baseSpec = {
      task: created.taskId,
      placementId: run1.placementId,
      role: 'owner' as const,
      agent: run1.agent,
      launch: run1.launch,
      session: null,
      resumes: null,
      requestId: run1.requestId,
      continues: false as const,
      caller: run1.caller,
      cwd: flow.root,
    };
    const rMid = tx.create({ ...baseSpec, attempt: 1, firstRunId: run1.id }, 'prompt');
    const rFinal = tx.create({ ...baseSpec, attempt: 2, firstRunId: run1.id }, 'prompt');
    tx.update({ ...rFinal, state: 'running', started_at: t2, pids: { manager: 1, agent: 2 } });
    tx.finish({ ...tx.get(rFinal.id)!, state: 'succeeded', ended_at: t3, reason: null }, { state: 'present', text: 'Final answer' });

    tx.update({ ...rMid, state: 'running', started_at: t1, pids: { manager: 1, agent: 2 } });
    tx.finish({ ...tx.get(rMid.id)!, state: 'failed', ended_at: t2, reason: 'exit', supersededBy: rFinal.id }, { state: 'missing', text: null });

    const rJoin = tx.create({ ...baseSpec, attempt: 3, firstRunId: run1.id }, 'prompt');
    tx.update({ ...rJoin, state: 'joined', into: rMid.id, ended_at: t1 });

    const rCancelled = tx.create({ ...baseSpec, attempt: 4, firstRunId: run1.id }, 'prompt');
    tx.update({ ...rCancelled, state: 'running', started_at: t1, pids: { manager: 1, agent: 2 } });
    tx.finish({ ...tx.get(rCancelled.id)!, state: 'cancelled', ended_at: t2, reason: 'stopped' }, { state: 'missing', text: null });

    const rNeedsReview = tx.create({ ...baseSpec, attempt: 5, firstRunId: run1.id }, 'prompt');
    tx.update({ ...rNeedsReview, state: 'running', started_at: t1, pids: { manager: 1, agent: 2 } });
    tx.update({ ...tx.get(rNeedsReview.id)!, state: 'needs_review', reason: 'manager_lost', ended_at: t2 });

    const rTooLarge = tx.create({ ...baseSpec, attempt: 6, firstRunId: run1.id }, 'prompt');
    tx.update({ ...rTooLarge, state: 'running', started_at: t1, pids: { manager: 1, agent: 2 } });
    tx.finish({ ...tx.get(rTooLarge.id)!, state: 'failed', ended_at: t2, reason: 'output' }, { state: 'too_large', text: null });

    const convId = randomUUID();
    const convReqId = randomUUID();
    s.connection.prepare('INSERT INTO coordinator_conversations (id, started_at) VALUES (?, ?)').run(convId, t1);
    tx.insertConversationRequest({
      id: convReqId,
      conversationId: convId,
      headRunId: null,
      mode: 'new',
      body: 'hi',
      submittedAt: t1,
      deliveryState: 'queued',
    });
    const rCoord = tx.createCoordinatorRun({
      conversationId: convId,
      requestId: convReqId,
      agent: run1.agent,
      resumes: null,
      session: null,
      cwd: flow.root,
      launch: run1.launch,
      message: { context: projectA.id, attachments: [], intent: {} },
    }, 'prompt');

    const rAuto = tx.createAutomationRun({
      agent: run1.agent,
      session: null,
      launch: run1.launch,
      automation: {
        automationId: auto.id,
        runNumber: 1,
        previewId: null,
        operationId: randomUUID(),
        kind: 'agent',
        projectId: projectA.id,
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      },
    }, 'automation prompt');
    tx.update({ ...rAuto, state: 'running', started_at: t1, pids: { manager: 1, agent: 2 } });
    tx.finish({ ...tx.runtimeGet(rAuto.id)!, state: 'succeeded', ended_at: t2 }, { state: 'present', text: 'Automation reply' });

    const rAutoSavedPreview = tx.createAutomationRun({
      agent: run1.agent,
      session: null,
      launch: run1.launch,
      automation: {
        automationId: auto.id,
        runNumber: null,
        previewId: 'prev-saved-1',
        operationId: randomUUID(),
        kind: 'agent',
        projectId: projectA.id,
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      },
    }, 'saved preview prompt');

    const rAutoUnsavedPreview = tx.createAutomationRun({
      agent: run1.agent,
      session: null,
      launch: run1.launch,
      automation: {
        automationId: null,
        runNumber: null,
        previewId: 'prev-unsaved-1',
        operationId: randomUUID(),
        kind: 'agent',
        projectId: projectA.id,
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      },
    }, 'unsaved preview prompt');

    const rAutoOtherProject = tx.createAutomationRun({
      agent: run1.agent,
      session: null,
      launch: run1.launch,
      automation: {
        automationId: auto.id,
        runNumber: 2,
        previewId: null,
        operationId: randomUUID(),
        kind: 'agent',
        projectId: projectB.id,
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      },
    }, 'other project automation prompt');

    const rAutoReview = tx.createAutomationRun({
      agent: run1.agent,
      session: null,
      launch: run1.launch,
      automation: {
        automationId: auto.id,
        runNumber: null,
        previewId: null,
        operationId: null,
        kind: 'review',
        projectId: null,
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      },
    }, 'review prompt');

    return {
      runJoinId: rJoin.id,
      runMidId: rMid.id,
      runFinalId: rFinal.id,
      runCancelledId: rCancelled.id,
      runNeedsReviewId: rNeedsReview.id,
      runTooLargeId: rTooLarge.id,
      coordRunId: rCoord.id,
      autoRunId: rAuto.id,
      autoSavedPreviewRunId: rAutoSavedPreview.id,
      autoUnsavedPreviewRunId: rAutoUnsavedPreview.id,
      autoOtherProjectRunId: rAutoOtherProject.id,
      autoReviewRunId: rAutoReview.id,
    };
  }));

  // Direct queued run -> replyStatus: 'pending', reply: null, automation: null
  const pendingView = (await operate('runs.get', { runId: run1Id }, signal) as { run: SdkRunDetail }).run;
  assert.equal(pendingView.id, run1Id);
  assert.equal(pendingView.actualRunId, run1Id);
  assert.equal(pendingView.state, 'queued');
  assert.equal(pendingView.replyStatus, 'pending');
  assert.equal(pendingView.reply, null);
  assert.equal(pendingView.automation, null);

  // Following joined -> supersededBy preserves requested id and reports actualRunId === runFinalId
  const chainedFromJoin = (await operate('runs.get', { runId: runJoinId }, signal) as { run: SdkRunDetail }).run;
  assert.equal(chainedFromJoin.id, runJoinId);
  assert.equal(chainedFromJoin.actualRunId, runFinalId);
  assert.equal(chainedFromJoin.state, 'succeeded');
  assert.equal(chainedFromJoin.replyStatus, 'present');
  assert.equal(chainedFromJoin.reply, 'Final answer');
  assert.equal(chainedFromJoin.automation, null);

  // Following supersededBy alone
  const chainedFromMid = (await operate('runs.get', { runId: runMidId }, signal) as { run: SdkRunDetail }).run;
  assert.equal(chainedFromMid.id, runMidId);
  assert.equal(chainedFromMid.actualRunId, runFinalId);
  assert.equal(chainedFromMid.reply, 'Final answer');

  // cancelled -> 'stopped' with replyStatus: 'missing'
  const stoppedView = (await operate('runs.get', { runId: runCancelledId }, signal) as { run: SdkRunDetail }).run;
  assert.equal(stoppedView.state, 'stopped');
  assert.equal(stoppedView.replyStatus, 'missing');
  assert.equal(stoppedView.reply, null);

  // needs_review preserved
  const needsReviewView = (await operate('runs.get', { runId: runNeedsReviewId }, signal) as { run: SdkRunDetail }).run;
  assert.equal(needsReviewView.state, 'needs_review');

  // Reply exceeding RESULT_LIMIT -> replyStatus: 'too_large', reply: null
  const tooLargeView = (await operate('runs.get', { runId: runTooLargeId }, signal) as { run: SdkRunDetail }).run;
  assert.equal(tooLargeView.replyStatus, 'too_large');
  assert.equal(tooLargeView.reply, null);

  // Same-project agent.run Runs (live, saved preview, unsaved preview) are readable via runs.get with automation metadata.
  const autoView = (await operate('runs.get', { runId: autoRunId }, signal) as { run: SdkRunDetail }).run;
  assert.equal(autoView.id, autoRunId);
  assert.equal(autoView.actualRunId, autoRunId);
  assert.equal(autoView.taskId, null);
  assert.equal(autoView.state, 'succeeded');
  assert.equal(autoView.replyStatus, 'present');
  assert.equal(autoView.reply, 'Automation reply');
  assert.deepEqual(autoView.automation, { automationId: auto.id, runNumber: 1, kind: 'agent' });

  const autoSavedPreviewView = (await operate('runs.get', { runId: autoSavedPreviewRunId }, signal) as { run: SdkRunDetail }).run;
  assert.equal(autoSavedPreviewView.taskId, null);
  assert.deepEqual(autoSavedPreviewView.automation, { automationId: auto.id, runNumber: null, kind: 'agent' });

  const autoUnsavedPreviewView = (await operate('runs.get', { runId: autoUnsavedPreviewRunId }, signal) as { run: SdkRunDetail }).run;
  assert.equal(autoUnsavedPreviewView.taskId, null);
  assert.deepEqual(autoUnsavedPreviewView.automation, { automationId: null, runNumber: null, kind: 'agent' });

  // Coordinator run, other-project agent.run, pre-enable review run, nonexistent run, and other-project task run -> not_found.
  await expectError(() => operate('runs.get', { runId: coordRunId }, signal), 'not_found');
  await expectError(() => operate('runs.get', { runId: autoOtherProjectRunId }, signal), 'not_found');
  await expectError(() => operate('runs.get', { runId: autoReviewRunId }, signal), 'not_found');
  await expectError(() => operate('runs.get', { runId: 'R999999' }, signal), 'not_found');
  const bSeat = await flow.request(await flow.task('B task', { parentId: projectB.id }));
  await expectError(() => operate('runs.get', { runId: bSeat.runId }, signal), 'not_found');

  // Preview caller from another project cannot read project A's agent.run Run.
  const foreignPreview = openPreview(auto, config, {
    previewCaller: { kind: 'run', runId: bSeat.runId, placementId: bSeat.placementId, taskId: bSeat.id, role: 'owner', responsible: true },
  });
  await expectError(() => foreignPreview.operate('runs.get', { runId: autoRunId }, signal), 'forbidden');

  // Automation runs never leak into a same-project task's lastRun or waitingFor
  const taskAfterAutoRun = (await operate('tasks.get', { taskId: created.taskId }, signal) as { task: SdkTaskDetail }).task;
  assert.notEqual(taskAfterAutoRun.lastRun?.id, autoRunId);
  assert.notEqual(taskAfterAutoRun.lastRun?.actualRunId, autoRunId);
  const unrequestedInA = (await operate('tasks.create', { title: 'No run task in A' }, signal) as { taskId: string }).taskId;
  const unrequestedDetail = (await operate('tasks.get', { taskId: unrequestedInA }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(unrequestedDetail.lastRun, null);
  assert.equal(unrequestedDetail.waitingFor, null);

  // Preview run
  const preview = openPreview(auto, config);
  const pReq = await preview.operate('tasks.createAndRequest', { title: 'P', instruction: 'Go' }, signal) as { taskId: string; runId: string };
  const pRun = (await preview.operate('runs.get', { runId: pReq.runId }, signal) as { run: SdkRunDetail }).run;
  assert.equal(pRun.id, pReq.runId);
  assert.equal(pRun.actualRunId, pReq.runId);
  assert.equal(pRun.taskId, pReq.taskId);
  assert.equal(pRun.state, 'queued');
  assert.equal(pRun.replyStatus, 'pending');
  assert.equal(pRun.reply, null);
  assert.equal(pRun.automation, null);
});

test('tasks.wait returns immediately when not waiting on AI, resolves on transition, times out, and honors abortSignal & phase cap', async t => {
  const { flow, createProject, createAutomation, openRun, openPreview } = await setupWorkspace(t);
  const projectA = await createProject('Wait A');
  const config = scheduleConfig();
  const auto = createAutomation(projectA.id, 'Waiter', config);
  const { operate, ctx } = openRun(auto, config);

  // Immediate return when waitingFor !== 'ai' (todo task)
  const { taskId: todoTaskId } = await operate('tasks.create', { title: 'Todo wait' }, signal) as { taskId: string };
  const immediate = await operate('tasks.wait', { taskId: todoTaskId }, signal, { timeoutMs: 5_000 }) as { task: SdkTaskDetail };
  assert.equal(immediate.task.id, todoTaskId);
  assert.equal(immediate.task.waitingFor, null);

  // Preview task returns immediately
  const preview = openPreview(auto, config);
  const pCreated = await preview.operate('tasks.createAndRequest', { title: 'Preview wait', instruction: 'Go' }, signal) as { taskId: string };
  const pWait = await preview.operate('tasks.wait', { taskId: pCreated.taskId }, signal, { timeoutMs: 5_000 }) as { task: SdkTaskDetail };
  assert.equal(pWait.task.id, pCreated.taskId);

  // Missing timeoutMs at operator boundary -> invalid
  await expectError(() => operate('tasks.wait', { taskId: todoTaskId }, signal), 'invalid');

  // Active AI task: timeout via options.timeoutMs
  const { taskId: activeTaskId, runId: activeRunId } = await operate('tasks.createAndRequest', { title: 'Slow AI', instruction: 'Work' }, signal) as { taskId: string; runId: string };
  await expectError(() => operate('tasks.wait', { taskId: activeTaskId }, signal, { timeoutMs: 150 }), 'timeout');

  // Active AI task: aborted via caller signal
  const abortCtrl = new AbortController();
  const abortTimer = setTimeout(() => abortCtrl.abort(), 120);
  try {
    await expectError(() => operate('tasks.wait', { taskId: activeTaskId }, abortCtrl.signal, { timeoutMs: 30_000 }), 'aborted');
  } finally {
    clearTimeout(abortTimer);
  }

  // Active AI task: resolves as soon as task stops waiting on AI (e.g. put on hold -> Row 2: null)
  const waitStart = Date.now();
  const waitPromise = operate('tasks.wait', { taskId: activeTaskId }, signal, { timeoutMs: 30_000 }) as Promise<{ task: SdkTaskDetail }>;
  await delay(120);
  await flow.person(activeTaskId, 'held');
  const resolved = await waitPromise;
  assert.equal(resolved.task.id, activeTaskId);
  assert.equal(resolved.task.waitingFor, null);
  assert.ok(Date.now() - waitStart >= 100);

  // Bundle worker (real IPC): missing timeoutMs -> 'invalid', 5-second phase-remaining cap -> 'timeout', abortSignal -> 'aborted'
  // Release hold so activeTaskId is waiting on AI (queued run activeRunId) again
  await flow.person(activeTaskId, 'todo');
  assert.ok(activeRunId);

  const bundleDir = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-wait-bundle-')));
  t.after(() => rmSync(bundleDir, { recursive: true, force: true }));
  mkdirSync(bundleDir, { recursive: true });
  writeFileSync(join(bundleDir, 'main.mjs'), `
export const config = { on: { event: 'schedule', where: { cron: '0 0 * * *' } }, timezone: 'UTC', limits: { perDay: 20, tasksPerRun: 5 } };
export async function run(_event, context) {
  const results = {};
  try {
    await context.tasks.wait({ taskId: ${JSON.stringify(activeTaskId)} });
    results.missingTimeout = 'unexpected_ok';
  } catch (err) {
    results.missingTimeout = err.code;
  }

  const ac = new AbortController();
  setTimeout(() => ac.abort(), 120);
  try {
    await context.tasks.wait({ taskId: ${JSON.stringify(activeTaskId)} }, { timeoutMs: 30_000, abortSignal: ac.signal });
    results.aborted = 'unexpected_ok';
  } catch (err) {
    results.aborted = err.code;
  }

  const t0 = Date.now();
  try {
    // Phase has ~6.5s total; 5s safety margin caps this wait to ~1.5s even though timeoutMs is 30s
    await context.tasks.wait({ taskId: ${JSON.stringify(activeTaskId)} }, { timeoutMs: 30_000 });
    results.capped = 'unexpected_ok';
  } catch (err) {
    results.capped = err.code;
    results.cappedElapsedMs = Date.now() - t0;
  }
  return { summary: JSON.stringify(results) };
}
`);

  let runPhaseDeadlineAt = Date.now() + 60_000;
  const workerClock: PhaseClockHandle = {
    hold: () => () => {},
    remainingMs: () => Math.max(0, runPhaseDeadlineAt - Date.now()),
  };
  const workerOperate = createBundleOperator(flow.root, ctx, { clock: workerClock });
  const completion = await runAutomationBundle({
    entry: join(bundleDir, 'main.mjs'),
    cwd: bundleDir,
    event: scheduleEvent('wait-worker'),
    preview: false,
    timeoutMinutes: 6.5 / 60, // ~6.5 seconds total -> 5s margin leaves ~1.5s for capped wait
    token: 'test-token',
    server: 'http://127.0.0.1:0',
    restoreId: 'test-restore',
  }, {
    recordIdentity: () => {},
    beforeImport: () => true,
    beforeRun: () => {
      runPhaseDeadlineAt = Date.now() + 6_500;
      return { allowed: true };
    },
    operate: workerOperate,
  });

  assert.equal(completion.outcome?.state, 'done', JSON.stringify(completion.outcome));
  const workerSummary = JSON.parse(completion.outcome.result!.summary) as {
    missingTimeout: string;
    aborted: string;
    capped: string;
    cappedElapsedMs: number;
  };
  assert.equal(workerSummary.missingTimeout, 'invalid');
  assert.equal(workerSummary.aborted, 'aborted');
  assert.equal(workerSummary.capped, 'timeout');
  assert.ok(workerSummary.cappedElapsedMs < 3_500, `Expected 5s phase margin cap (<3.5s), got ${workerSummary.cappedElapsedMs}ms`);
});

test('Spec 3.3: preview read operations enforce previewCaller direct read authority via authorize()', async t => {
  const { flow, createProject, createAutomation, openPreview } = await setupWorkspace(t);
  const projectA = await createProject('Auth A');
  const projectB = await createProject('Auth B');
  const config = scheduleConfig();

  const globalAuto = createAutomation(null, 'Global preview auth', config);
  const scopedAAuto = createAutomation(projectA.id, 'Scoped A preview auth', config);

  const seatA = await flow.work(await flow.task('Task in A', { parentId: projectA.id }));
  const seatB = await flow.work(await flow.task('Task in B', { parentId: projectB.id }));

  const runInACaller: Caller = {
    kind: 'run',
    runId: seatA.runId,
    placementId: seatA.placementId,
    taskId: seatA.id,
    role: 'owner',
    responsible: true,
  };

  // Run caller in projectA previewing a global automation:
  // - projectA reads succeed
  // - projectB reads fail with forbidden (NOT not_found)
  // - nonexistent IDs still fail with not_found
  // - tasks.list() without projectId is narrowed to projectA
  const runPreview = openPreview(globalAuto, config, { previewCaller: runInACaller });
  const gotA = (await runPreview.operate('tasks.get', { taskId: seatA.id }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(gotA.id, seatA.id);

  await expectError(() => runPreview.operate('tasks.get', { taskId: seatB.id }, signal), 'forbidden');
  await expectError(() => runPreview.operate('runs.get', { runId: seatB.runId }, signal), 'forbidden');
  await expectError(() => runPreview.operate('tasks.wait', { taskId: seatB.id }, signal, { timeoutMs: 5_000 }), 'forbidden');
  await expectError(() => runPreview.operate('tasks.list', { projectId: projectB.id }, signal), 'forbidden');

  await expectError(() => runPreview.operate('tasks.get', { taskId: 'T99999' }, signal), 'not_found');
  await expectError(() => runPreview.operate('runs.get', { runId: 'R99999' }, signal), 'not_found');

  const narrowedList = await runPreview.operate('tasks.list', { limit: 50 }, signal) as { tasks: SdkTask[] };
  assert.ok(narrowedList.tasks.some(x => x.id === seatA.id));
  assert.ok(!narrowedList.tasks.some(x => x.id === seatB.id));

  // Human caller previewing the same global automation can read both projectA and projectB
  const humanGlobalPreview = openPreview(globalAuto, config, { previewCaller: { kind: 'human' } });
  const gotBAsHuman = (await humanGlobalPreview.operate('tasks.get', { taskId: seatB.id }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(gotBAsHuman.id, seatB.id);

  // Human caller previewing a projectA-scoped automation still gets not_found for projectB (Spec 2.6 scope rule)
  const humanScopedPreview = openPreview(scopedAAuto, config, { previewCaller: { kind: 'human' } });
  await expectError(() => humanScopedPreview.operate('tasks.get', { taskId: seatB.id }, signal), 'not_found');
});

test('Spec 3.3: previewing a global automation as a task Run scopes automation.get via bundleRunScope', async t => {
  const { flow, createProject, projectUuid, createAutomation, openRun, openPreview } = await setupWorkspace(t);
  const projectA = await createProject('Usage A');
  const projectB = await createProject('Usage B');
  const config = scheduleConfig();
  const globalAuto = createAutomation(null, 'Global usage scope', config);

  const seatA = await flow.work(await flow.task('Usage task A', { parentId: projectA.id }));
  const seatB = await flow.work(await flow.task('Usage task B', { parentId: projectB.id }));
  const runInACaller: Caller = {
    kind: 'run',
    runId: seatA.runId,
    placementId: seatA.placementId,
    taskId: seatA.id,
    role: 'owner',
    responsible: true,
  };

  const recordLiveAiCall = (runNumber: number, projectId: string | null) => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    flow.store(store => store.write(() => {
      const opId = randomUUID();
      const ordinal = Number(store.connection.prepare(
        'SELECT coalesce(max(ordinal),0)+1 AS next FROM automation_operations WHERE automation_id=? AND run_number=?',
      ).get(globalAuto.uuid, runNumber)!.next);
      store.connection.prepare(`INSERT INTO automation_operations(id,project_task_id,automation_id,run_number,preview_id,ordinal,name,
        at,local_day,workspace_day,target,outcome,call_id,trial) VALUES (?,?,?,?,NULL,?,'agent.run',?,?,?,NULL,'done',?,0)`)
        .run(opId, projectId ? projectUuid(projectId) : null, globalAuto.uuid, runNumber, ordinal, now.toISOString(), day, day, randomUUID());
    }));
  };

  // Live run #1 owned by projectB + live run #2 workspace-wide (schedule, project_task_id NULL)
  const liveB = openRun(globalAuto, config, { event: taskEvent(seatB.id), projectId: projectB.id });
  await liveB.operate('tasks.create', { title: 'Created in B' }, signal);
  recordLiveAiCall(liveB.run.number, projectB.id);

  const liveSched = openRun(globalAuto, config, { event: scheduleEvent('live-sched'), projectId: null });
  await liveSched.operate('tasks.create', { title: 'Created by schedule', projectId: projectB.id }, signal);
  recordLiveAiCall(liveSched.run.number, null);

  // Task Run in projectA previews the global automation before any projectA runs exist:
  // neither projectB nor workspace-wide (schedule) runs/operations may be counted.
  const previewAOnSchedBefore = openPreview(globalAuto, config, { previewCaller: runInACaller, projectId: null });
  const beforeSched = await previewAOnSchedBefore.operate('automation.get', {}, signal) as {
    today: { runs: number; tasksCreated: number; aiCalls: number };
  };
  assert.deepEqual(beforeSched.today, { runs: 0, tasksCreated: 0, aiCalls: 0 });

  const previewAOnTaskBefore = openPreview(globalAuto, config, {
    previewCaller: runInACaller, event: taskEvent(seatA.id), projectId: projectA.id,
  });
  const beforeTask = await previewAOnTaskBefore.operate('automation.get', {}, signal) as {
    today: { runs: number; tasksCreated: number; aiCalls: number };
  };
  assert.deepEqual(beforeTask.today, { runs: 0, tasksCreated: 0, aiCalls: 0 });

  // Add live run #3 owned by projectA
  const liveA = openRun(globalAuto, config, { event: taskEvent(seatA.id), projectId: projectA.id });
  await liveA.operate('tasks.create', { title: 'Created in A' }, signal);
  recordLiveAiCall(liveA.run.number, projectA.id);

  // Task Run in projectA sees only projectA's own run/aiCall/task, never projectB or schedule
  const previewAOnTaskAfter = openPreview(globalAuto, config, {
    previewCaller: runInACaller, event: taskEvent(seatA.id), projectId: projectA.id,
  });
  const afterTask = await previewAOnTaskAfter.operate('automation.get', {}, signal) as {
    today: { runs: number; tasksCreated: number; aiCalls: number };
  };
  assert.deepEqual(afterTask.today, { runs: 1, tasksCreated: 1, aiCalls: 1 });

  const previewAOnSchedAfter = openPreview(globalAuto, config, { previewCaller: runInACaller, projectId: null });
  const afterSched = await previewAOnSchedAfter.operate('automation.get', {}, signal) as {
    today: { runs: number; tasksCreated: number; aiCalls: number };
  };
  assert.deepEqual(afterSched.today, { runs: 1, tasksCreated: 0, aiCalls: 1 });

  // Human preview and live runs still observe workspace-wide totals
  const humanPreview = openPreview(globalAuto, config, { previewCaller: { kind: 'human' }, projectId: null });
  const asHuman = await humanPreview.operate('automation.get', {}, signal) as {
    today: { runs: number; tasksCreated: number; aiCalls: number };
  };
  assert.deepEqual(asHuman.today, { runs: 3, tasksCreated: 1, aiCalls: 3 });

  const liveCounts = await liveA.operate('automation.get', {}, signal) as {
    today: { runs: number; tasksCreated: number; aiCalls: number };
  };
  assert.deepEqual(liveCounts.today, { runs: 3, tasksCreated: 1, aiCalls: 3 });
});

test('operationRemainingMs and parent boundary own deadline, 5s margin after paused clock, <5s immediate read/timeout, automation stop -> aborted, and committed write on cancel', async t => {
  // Pure unit checks for single deadline owner across tasks.wait, agent.run, coordinator.run, and normal ops
  const fixedClock = (remainingMs: number): PhaseClockHandle => ({ hold: () => () => {}, remainingMs: () => remainingMs });
  assert.equal(BUNDLE_PHASE_MARGIN_MS, 5_000);
  assert.equal(operationRemainingMs('tasks.wait', 1_000, { timeoutMs: 30_000 }, fixedClock(12_000), 1_000), 7_000);
  assert.equal(operationRemainingMs('tasks.wait', 1_000, { timeoutMs: 3_000 }, fixedClock(12_000), 1_000), 3_000);
  assert.equal(operationRemainingMs('tasks.wait', 1_000, { timeoutMs: 30_000 }, fixedClock(3_000), 1_000), 0);
  assert.equal(operationRemainingMs('agent.run', 1_000, undefined, fixedClock(20_000), 1_000), 15_000);
  assert.equal(operationRemainingMs('agent.run', 1_000, { timeoutMs: 30_000 }, fixedClock(12_000), 1_000), 7_000);
  assert.equal(operationRemainingMs('coordinator.run', 1_000, undefined, fixedClock(20_000), 1_000), 15_000);
  assert.equal(operationRemainingMs('tasks.get', 1_000, undefined, fixedClock(20_000), 1_000), 20_000);
  assert.equal(operationRemainingMs('tasks.get', 1_000, { timeoutMs: 4_000 }, fixedClock(20_000), 1_000), 4_000);

  const { flow, createProject, createAutomation, openRun } = await setupWorkspace(t);
  const projectA = await createProject('Deadline A');
  const config = scheduleConfig();
  const auto = createAutomation(projectA.id, 'Deadline owner', config);
  let allowed = true;
  const { ctx, operate, rawOperate } = openRun(auto, config, { permit: () => allowed });

  const { taskId: todoTaskId } = await operate('tasks.create', { title: 'Settled task' }, signal) as { taskId: string };
  const { taskId: activeTaskId } = await operate('tasks.createAndRequest', { title: 'Active task', instruction: 'Work' }, signal) as { taskId: string };

  // Case 2: paused clock (simulating a prior slot wait) keeps the 5-second margin accurate without wall-clock drift
  let remaining = 5_350;
  let lastTick = Date.now();
  const pausedClock: PhaseClockHandle = {
    hold: () => () => {},
    remainingMs: () => {
      const now = Date.now();
      remaining = Math.max(0, remaining - (now - lastTick));
      lastTick = now;
      return remaining;
    },
  };
  const pausedOperate = createBundleOperator(flow.root, ctx, { clock: pausedClock });
  const pauseStart = Date.now();
  await expectError(() => pausedOperate('run', 'tasks.wait', { taskId: activeTaskId }, signal, 0, { timeoutMs: 30_000 }), 'timeout');
  const pauseElapsed = Date.now() - pauseStart;
  assert.ok(pauseElapsed >= 250 && pauseElapsed < 1_500, `Expected ~350ms timeout from clock remainingMs, got ${pauseElapsed}ms`);

  // Case 3: <5s remaining reads once and returns immediately when not waiting on AI, or times out immediately when waiting on AI
  const shortClock = fixedClock(3_000);
  const shortOperate = createBundleOperator(flow.root, ctx, { clock: shortClock });
  const immediate = await shortOperate('run', 'tasks.wait', { taskId: todoTaskId }, signal, 0, { timeoutMs: 30_000 }) as { task: SdkTaskDetail };
  assert.equal(immediate.task.id, todoTaskId);
  assert.equal(immediate.task.waitingFor, null);

  const shortStart = Date.now();
  await expectError(() => shortOperate('run', 'tasks.wait', { taskId: activeTaskId }, signal, 0, { timeoutMs: 30_000 }), 'timeout');
  const shortElapsed = Date.now() - shortStart;
  assert.ok(shortElapsed < 150, `Expected immediate timeout when <5s left and waitingFor==='ai', got ${shortElapsed}ms`);

  // Case 5: BundleRuntime.operate (used by automation/operate) rejects tasks.wait without timeoutMs as invalid
  // and enforces the same OperatorDependencies.clock 5-second margin
  const runtime = new BundleRuntime(flow.root, 'http://127.0.0.1:0', work => Promise.resolve(work()));
  const attemptId = randomUUID();
  const runtimeStop = new AbortController();
  (runtime as unknown as {
    openGrant(id: string, op: typeof shortOperate, stop: AbortSignal): void;
  }).openGrant(attemptId, shortOperate, runtimeStop.signal);
  const programCaller = { kind: 'program', attemptId, automationId: auto.id, runNumber: 1, stage: 'action' } as Parameters<BundleRuntime['operate']>[0];
  await expectError(
    () => runtime.operate(programCaller, randomUUID(), 'tasks.wait', { taskId: todoTaskId }),
    'invalid',
  );
  const httpShortStart = Date.now();
  await expectError(
    () => runtime.operate(programCaller, randomUUID(), 'tasks.wait', { taskId: activeTaskId }, 30_000),
    'timeout',
  );
  assert.ok(Date.now() - httpShortStart < 150, 'Expected automation/operate to honor OperatorDependencies.clock 5-second margin');

  // Case 6: stopping the automation (permit turns false during wait) aborts tasks.wait with 'aborted'
  const stopTimer = setTimeout(() => { allowed = false; }, 120);
  try {
    await expectError(() => operate('tasks.wait', { taskId: activeTaskId }, signal, { timeoutMs: 30_000 }), 'aborted');
  } finally {
    clearTimeout(stopTimer);
    allowed = true;
  }

  // Case 4: cancelling a write operation in-flight via abortSignal still returns success if the parent committed it
  const bundleDir = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-cancel-write-')));
  t.after(() => rmSync(bundleDir, { recursive: true, force: true }));
  mkdirSync(bundleDir, { recursive: true });
  writeFileSync(join(bundleDir, 'main.mjs'), `
export const config = { on: { event: 'schedule', where: { cron: '0 0 * * *' } }, timezone: 'UTC', limits: { perDay: 20, tasksPerRun: 5 } };
export async function run(_event, context) {
  const ac = new AbortController();
  const pending = context.tasks.create({ title: 'Committed before cancel' }, { abortSignal: ac.signal });
  setTimeout(() => ac.abort(), 30);
  const created = await pending;
  return { summary: created.taskId };
}
`);
  const completion = await runAutomationBundle({
    entry: join(bundleDir, 'main.mjs'),
    cwd: bundleDir,
    event: scheduleEvent('cancel-committed-write'),
    preview: false,
    timeoutMinutes: 1,
    token: 'test-token',
    server: 'http://127.0.0.1:0',
    restoreId: 'test-restore',
  }, {
    recordIdentity: () => {},
    beforeImport: () => true,
    beforeRun: () => ({ allowed: true }),
    operate: async (phase, name, input, opSignal, number, options) => {
      const committed = await rawOperate(phase, name, input, opSignal, number, options);
      // Delay reply so the worker's abortSignal fires and sends operate-cancel after commit
      await delay(120);
      return committed;
    },
  });
  assert.equal(completion.outcome?.state, 'done', JSON.stringify(completion.outcome));
  assert.match(completion.outcome.result!.summary, /^T\d+$/);
});

test('archived project with active task and open user question reports canRequest=false and rejects tasks.request with task_open_user_question', async t => {
  const { flow, createProject, createAutomation, openRun } = await setupWorkspace(t);
  const projectA = await createProject('Archived Parent');
  const config = scheduleConfig();
  const auto = createAutomation(projectA.id, 'Consistency check', config);
  const { operate } = openRun(auto, config);

  const { taskId, runId } = await operate('tasks.createAndRequest', { title: 'Open question task', instruction: 'Ask user' }, signal) as { taskId: string; runId: string };
  await flow.commands.update({
    id: taskId,
    expectedTaskHash: (await flow.get(taskId)).hash,
    values: DECIDE,
  });
  const startIso = new Date().toISOString();
  const placementId = flow.store(s => s.get(runId as never)!.placementId);
  flow.store(s => s.write(tx => tx.update({
    ...tx.get(runId as never)!,
    state: 'running',
    started_at: startIso,
    pids: { manager: 1, agent: 2 },
  })));
  flow.reconcile();
  await new TaskReportService(flow.root).report({
    task: taskId,
    state: 'waiting',
    askTo: 'user',
    title: 'Need clarification',
    description: 'Which option?',
    opId: randomUUID(),
    expectedTaskHash: (await flow.get(taskId)).hash,
  }, { kind: 'placement', placementId }, { kind: 'run', runId: runId as never, placementId, taskId, role: 'owner', responsible: true });
  flow.store(s => s.write(tx => tx.finish({
    ...tx.get(runId as never)!,
    state: 'succeeded',
    started_at: startIso,
    ended_at: new Date(Date.now() + 500).toISOString(),
  }, { state: 'present', text: 'asked user' })));
  flow.reconcile();
  // Archive only the project row so task.lifecycle remains 'active' while questionApplicable() becomes false.
  flow.store(store => store.write(() => {
    store.connection.prepare("UPDATE tasks SET lifecycle='archived' WHERE external_id=?").run(projectA.id);
  }));

  const detail = (await operate('tasks.get', { taskId }, signal) as { task: SdkTaskDetail }).task;
  assert.equal(detail.state, 'doing');
  assert.equal(detail.question, null, 'questionApplicable is false once containing project is archived');
  assert.equal(detail.canRequest, false, 'canRequest must match tasks.request eligibility even when containing project is archived');

  const conflict = await expectError(() => operate('tasks.request', { taskId, instruction: 'Follow up' }, signal), 'conflict');
  assert.deepEqual(conflict.detail, { reason: 'task_open_user_question' });
});

test('resolveOperationFault records matching DB codes on destination timeout/abort, preserves unknown_result, and does not turn post-commit folder failures into aborted', async t => {
  const { flow, createProject, projectUuid, createAutomation, openRun } = await setupWorkspace(t);
  const projectA = await createProject('Slow Destination');
  const pUuid = projectUuid(projectA.id);
  const generation = restoreId(flow.root);
  flow.store(store => store.write(() => {
    store.connection.prepare(
      'INSERT INTO automation_destinations(project_task_id,name,host,version) VALUES (?,?,?,1)',
    ).run(pUuid, 'slow', 'slow.example.test');
    store.connection.prepare(
      'INSERT INTO automation_destination_secrets(project_task_id,name,version,restore_id,url,header,signing_key) VALUES (?,?,1,?,?,NULL,?)',
    ).run(pUuid, 'slow', generation, 'https://slow.example.test/api', '');
  }));

  const config = scheduleConfig({ uses: { ...baseUses, destinations: ['slow'] } });
  const auto = createAutomation(projectA.id, 'Slow dest reader', config);

  let sendOutcomeOnAbort: 'unreachable' | 'unknown' = 'unreachable';
  const hangingPrepareHttp: NonNullable<OperatorDependencies['prepareHttp']> = async () => ({
    send: (_body, _headers, options) => new Promise(resolve => {
      if (options?.signal?.aborted) {
        resolve({ kind: sendOutcomeOnAbort });
        return;
      }
      options?.signal?.addEventListener('abort', () => resolve({ kind: sendOutcomeOnAbort }), { once: true });
    }),
  });

  const { run, operate } = openRun(auto, config, { deps: { prepareHttp: hangingPrepareHttp } });

  // timeoutMs expiration on unresponsive destination -> 'timeout' (both thrown and recorded in DB)
  const t0 = Date.now();
  await expectError(() => operate('destinations.get', { to: 'slow' }, signal, { timeoutMs: 100 }), 'timeout');
  assert.ok(Date.now() - t0 < 1_500, 'Expected destinations.get to time out promptly at 100ms');

  // abortSignal cancellation on unresponsive destination -> 'aborted' (both thrown and recorded in DB)
  const ac = new AbortController();
  const abortTimer = setTimeout(() => ac.abort(), 80);
  try {
    await expectError(() => operate('destinations.get', { to: 'slow' }, ac.signal), 'aborted');
  } finally {
    clearTimeout(abortTimer);
  }

  // destinations.send interrupted after dispatch ('unknown') preserves 'unknown_result' (both thrown and recorded in DB)
  sendOutcomeOnAbort = 'unknown';
  await expectError(
    () => operate('destinations.send', { to: 'slow', body: { ok: true } }, signal, { timeoutMs: 100 }),
    'unknown_result',
  );

  const recordedCodes = flow.store(store => (store.connection.prepare(
    'SELECT name, code FROM automation_operations WHERE automation_id=? AND run_number=? ORDER BY ordinal',
  ).all(auto.uuid, run.number) as Array<{ name: string; code: string | null }>).map(row => ({ name: row.name, code: row.code })));
  assert.deepEqual(recordedCodes, [
    { name: 'destinations.get', code: 'timeout' },
    { name: 'destinations.get', code: 'aborted' },
    { name: 'destinations.send', code: 'unknown_result' },
  ]);

  // Post-commit folder write: if deps.changed fails while callSignal is also aborted, keep the real fault (not 'aborted')
  const folderAbort = new AbortController();
  const { operate: folderOperate } = openRun(auto, config, {
    deps: {
      changed: () => {
        folderAbort.abort();
        throw new Error('notify listener crashed after commit');
      },
    },
  });
  await expectError(
    () => folderOperate('folder.put', { path: 'committed.txt', content: 'persisted', expectedDigest: null }, folderAbort.signal),
    'temporary',
  );
  const readBack = await operate('folder.get', { path: 'committed.txt' }, signal) as { content: string | null };
  assert.equal(readBack.content, 'persisted');
});
