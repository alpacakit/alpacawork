import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import { accessHelp } from '@alpacawork/contract/access-help';
import {
  automationProgramPreviewSchema, automationProgramRunReceiptSchema,
  automationProgramRunViewSchema, automationProgramSaveResultSchema,
  automationProgramViewResultSchema, automationTrialPreviewSchema, type AutomationConfig,
} from '@alpacawork/contract/automation-program';
import { decide, type Caller, type TaskFacts } from '@alpacawork/contract/command-access';
import { isAutomationRun, type RuntimeRunRecord } from '@alpacawork/contract/run';
import { Problem } from '@alpacawork/core';
import { ControlStore } from '@alpacawork/db';
import { AUTOMATION_QUEUE_WAIT_MAX_MS, RunStore } from '@alpacawork/runs';
import {
  automationRunListTasks, coordinatorCallTaskIds,
} from '@alpacawork/backend/test-dist/automations/automation-task-records.js';
import {
  AiWaitTracker, executeAutomationAiCandidates, RunSlotGate,
} from '@alpacawork/backend/test-dist/automations/bundle-operations.js';
import { pruneBundleHistory } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { installAutomationAiStub, type AutomationAiStubOptions } from './helpers/automation-ai-stub.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { taskFlow } from './task-flow.fixture.ts';

const scheduled = { event: 'schedule', where: { cron: '0 3 1 1 *' } } as const;

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>, description: string, timeoutMs = 15_000): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (performance.now() >= deadline) assert.fail(`Timed out waiting for ${description}`);
    await delay(30);
  }
}

async function coordinatorRunFixture(t: TestContext, stubOptions: AutomationAiStubOptions = {}) {
  const savedEnv = new Map(['PATH', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'CLAUDE_CONFIG_DIR', 'ALPACAWORK_MANAGED_RELEASES']
    .map(key => [key, process.env[key]]));
  const cleanups: (() => void)[] = [];
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  const flow = await taskFlow({ after: fn => cleanups.push(fn) });
  t.after(async () => {
    try { await server?.close(); }
    finally {
      try {
        const cache = join(flow.root, '.automations');
        if (existsSync(cache)) {
          for (const entry of readdirSync(cache, { recursive: true, withFileTypes: true })) {
            if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o700);
          }
        }
        for (const clean of cleanups.reverse()) clean();
      } finally {
        for (const [key, value] of savedEnv) {
          if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
      }
    }
  });
  process.env.XDG_CONFIG_HOME = join(flow.root, 'config');
  process.env.XDG_STATE_HOME = join(flow.root, 'state');
  process.env.CLAUDE_CONFIG_DIR = join(flow.root, 'claude-settings');
  delete process.env.ALPACAWORK_MANAGED_RELEASES;
  const stub = installAutomationAiStub(flow.root, {
    reply: 'Default coordinator reply', logPrompts: true, includeCodex: true, ...stubOptions,
  });
  process.env.PATH = stub.path;
  writeFileSync(join(flow.root, 'config.yaml'), stringify({
    agents: {
      claude: fixtureAgentSetting('claude'),
      codex: fixtureAgentSetting('codex'),
    },
    aiStack: [{ agent: 'claude', values: { model: 'haiku', effort: 'low' } }],
  }));
  server = await startServer(flow.root, 0, {
    hostSource: { supported: false, platform: 'test' },
  });

  const apiUrl = (path: string, query: Record<string, string> = {}) => {
    const target = new URL(`/api/commands/${path}`, server!.url);
    target.search = new URLSearchParams(query).toString();
    return target;
  };
  const post = async (path: string, body: Record<string, unknown>) => {
    const res = await commandFetch(apiUrl(path), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const text = await res.text();
    assert.equal(res.status, 200, `${path} failed (${res.status}): ${text}`);
    return JSON.parse(text);
  };
  const get = async (path: string, query: Record<string, string> = {}) => {
    const res = await commandFetch(apiUrl(path, query));
    const text = await res.text();
    assert.equal(res.status, 200, `${path} failed (${res.status}): ${text}`);
    return JSON.parse(text);
  };
  const enable = async (name: string, config: AutomationConfig, body: string, under: string | null = flow.project) => {
    const created = automationProgramSaveResultSchema.parse(await post('automation/new', {
      ...(under === null ? {} : { under }),
      name,
      files: [{ path: 'main.ts', source: `export const config = ${JSON.stringify(config)};\n${body}` }],
    }));
    const enabled = automationProgramViewResultSchema.parse(await post('automation/enable', {
      automation: created.automation.id, expectedHash: created.automation.hash, acknowledgeReview: true,
    }));
    assert.equal(enabled.automation.enabled, true);
    return created.automation.id;
  };
  const runNow = async (automation: string, syntheticEvent: Record<string, unknown>) => {
    const receipt = automationProgramRunReceiptSchema.parse(await post('automation/run/now', {
      automation, syntheticEvent,
    }));
    return receipt.run.number;
  };
  const scheduleEvent = (ref: string) => {
    const at = new Date().toISOString();
    return { kind: 'schedule', ref, at, manual: true, scheduledAt: at };
  };
  const finished = (automation: string, number: number) => waitFor(async () => {
    const parsed = automationProgramRunViewSchema.parse(await get('automation/run/get', { automation, number: String(number) }));
    return parsed.run.finishedAt ? parsed : undefined;
  }, `automation ${automation} run ${number} to settle`);

  return { ...flow, server, stub, apiUrl, get, post, enable, runNow, scheduleEvent, finished };
}

test('coordinator.run runs with coordinator prompt/policy, allows the 4 writes & reads, tracks taskIds/origin/awaitReview, and runs.get reads automation Runs', { timeout: 30_000 }, async t => {
  const f = await coordinatorRunFixture(t);
  // Add project policy so we can verify it reaches the coordinator Run's system instructions.
  const projectGet = await f.get('task/get', { task: f.project }) as { task: { hash: string } };
  await f.post('task/update', {
    task: f.project,
    expectedTaskHash: projectGet.task.hash,
    values: { project_policy: 'Always follow project policy Z99.' },
  });
  // Create a human-authored task to serve as the trigger event's task (commentable by coordinator.run).
  const triggerTaskRes = await f.post('task/new', { parent: f.project, title: 'Trigger task from human' }) as { task: { id: string; hash: string } };
  const triggerTaskId = triggerTaskRes.task.id;
  const triggerTaskHash = triggerTaskRes.task.hash;

  // Create a second project + automation Run for out-of-scope runs.get checks.
  const otherProject = (await f.post('task/new', { parent: 'none', kind: 'project', color: '#39659b', title: 'Other project' }) as { task: { id: string } }).task.id;
  const metaLogFile = join(f.root, 'coord-meta.jsonl');
  const resultFile = join(f.root, 'coord-happy.json');
  const priorTaskFile = join(f.root, 'coord-prior-task.json');

  // Seed one automation-authored task in a prior run so run #2 creates a newer task first and then requests the
  // older-ID task afterwards, proving chronological order beats ID order in both taskIds and automation/run/list.
  const automationId = await f.enable('Coordinator flow', {
    on: { event: 'task.state_changed', where: { to: ['done'] } },
    limits: { perDay: 10, tasksPerRun: 5, aiCallsPerDay: 20 },
    uses: { coordinator: true },
  }, `
    import { readFileSync, writeFileSync } from 'node:fs';
    /** Exercise coordinator.run happy path, awaitReview, origin, taskIds, and runs.get. */
    export async function run(event, context) {
      if (event.ref === 'seed-prior-task') {
        const seeded = await context.tasks.create({ title: 'Pre-existing automation task' });
        writeFileSync(${JSON.stringify(priorTaskFile)}, JSON.stringify(seeded));
        return { summary: 'Seeded prior task' };
      }
      const preExisting = JSON.parse(readFileSync(${JSON.stringify(priorTaskFile)}, 'utf8'));
      const agentRes = await context.agent.run({
        prompt: 'STUB_PLAN:' + JSON.stringify({ reply: 'agent-check-reply' }),
      });
      const existingTaskDetail = await context.tasks.get({ taskId: preExisting.taskId });
      // Note: tasks.create does not return hash, so read hash via CLI inside coordinator.run!
      const coord1 = await context.coordinator.run({
        prompt: 'STUB_PLAN:' + JSON.stringify({
          logMetaFile: ${JSON.stringify(metaLogFile)},
          returnSteps: true,
          steps: [
            { name: 'readTrigger', method: 'GET', path: '/api/commands/task/get?task=' + ${JSON.stringify(triggerTaskId)} },
            { name: 'listTasks', method: 'GET', path: '/api/commands/task/list' },
            { name: 'readFields', method: 'GET', path: '/api/commands/field/get' },
            { name: 'readConfig', method: 'GET', path: '/api/commands/config/get' },
            { name: 'createTask', method: 'POST', path: '/api/commands/task/new', body: { title: 'Coordinator created task' } },
            // Assign codex (an enabled workspace agent NOT listed in uses.ai).
            { name: 'assignNew', method: 'POST', path: '/api/commands/agent/assign', body: {
              task: '{{createTask.body.task.id}}', profile: 'codex', role: 'responsible',
              expectedTaskHash: '{{createTask.body.task.hash}}',
            } },
            { name: 'requestNew', method: 'POST', path: '/api/commands/task/request', body: {
              task: '{{createTask.body.task.id}}',
              instruction: 'STUB_PLAN:' + JSON.stringify({ reply: 'worker-done' }),
              expectedTaskHash: '{{assignNew.body.task.hash}}',
              expectedPlacementRevision: '{{assignNew.body.agent.placement.revision}}',
            } },
            { name: 'commentNew', method: 'POST', path: '/api/commands/task/comment', body: {
              task: '{{createTask.body.task.id}}',
              expectedTaskHash: '{{requestNew.body.task.hash}}',
              title: 'Coordinator note',
              description: 'Logged on newly created task',
            } },
            { name: 'commentTrigger', method: 'POST', path: '/api/commands/task/comment', body: {
              task: ${JSON.stringify(triggerTaskId)},
              expectedTaskHash: ${JSON.stringify(triggerTaskHash)},
              title: 'Trigger note',
              description: 'Logged on trigger task',
            } },
            { name: 'readPreExisting', method: 'GET', path: '/api/commands/task/get?task=' + preExisting.taskId },
            { name: 'assignPreExisting', method: 'POST', path: '/api/commands/agent/assign', body: {
              task: preExisting.taskId, profile: 'codex', role: 'responsible',
              expectedTaskHash: '{{readPreExisting.body.task.hash}}',
            } },
            { name: 'requestPreExisting', method: 'POST', path: '/api/commands/task/request', body: {
              task: preExisting.taskId,
              instruction: 'STUB_PLAN:' + JSON.stringify({ reply: 'existing-worker-done' }),
              expectedTaskHash: '{{assignPreExisting.body.task.hash}}',
              expectedPlacementRevision: '{{assignPreExisting.body.agent.placement.revision}}',
            } },
          ],
        }),
        data: { sourceEvent: event.kind, tag: 'happy-data-42' },
      });

      const coord2 = await context.coordinator.run({
        awaitReview: true,
        prompt: 'STUB_PLAN:' + JSON.stringify({
          returnSteps: true,
          steps: [
            { name: 'createReviewed', method: 'POST', path: '/api/commands/task/new', body: { title: 'Await review task' } },
          ],
        }),
      });

      const afterCoord = await context.tasks.create({ title: 'After coordinator code task' });
      const createdByThis = await context.tasks.list({ createdByThis: true });
      const agentRunRead = await context.runs.get({ runId: agentRes.runId });
      const coordRunRead = await context.runs.get({ runId: coord1.runId });

      writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({
        preExistingTaskId: preExisting.taskId,
        afterCoordTaskId: afterCoord.taskId,
        existingTaskState: existingTaskDetail.task.state,
        agentRes,
        coord1,
        coord2,
        createdByThisIds: createdByThis.tasks.map(t => t.id),
        agentRunRead: agentRunRead.run,
        coordRunRead: coordRunRead.run,
      }));
      return { summary: 'Happy path done' };
    }
  `);

  const seedAt = new Date().toISOString();
  const seedRunNumber = await f.runNow(automationId, {
    kind: 'task.state_changed',
    ref: 'seed-prior-task',
    at: seedAt,
    manual: true,
    from: 'doing',
    to: 'done',
    task: { id: triggerTaskId, title: 'Trigger task from human', state: 'done', userRequested: false, origin: null },
    title: 'Done',
    description: 'Completed',
    descriptionTruncated: false,
  });
  const seedSettled = await f.finished(automationId, seedRunNumber);
  assert.equal(seedSettled.run.state, 'done', JSON.stringify(seedSettled.run));

  const at = new Date().toISOString();
  const runNumber = await f.runNow(automationId, {
    kind: 'task.state_changed',
    ref: 'trigger-ref-1',
    at,
    manual: true,
    from: 'doing',
    to: 'done',
    task: { id: triggerTaskId, title: 'Trigger task from human', state: 'done', userRequested: false, origin: null },
    title: 'Done',
    description: 'Completed',
    descriptionTruncated: false,
  });
  const settled = await f.finished(automationId, runNumber);
  assert.equal(settled.run.state, 'done', JSON.stringify(settled.run));

  const out = JSON.parse(readFileSync(resultFile, 'utf8'));
  const steps1 = JSON.parse(out.coord1.reply).steps;
  for (const stepName of ['readTrigger', 'listTasks', 'readFields', 'readConfig', 'createTask', 'assignNew', 'requestNew', 'commentNew', 'commentTrigger', 'readPreExisting', 'assignPreExisting', 'requestPreExisting']) {
    assert.equal(steps1[stepName].status, 200, `step ${stepName} failed: ${JSON.stringify(steps1[stepName])}`);
  }
  const newTaskId = steps1.createTask.body.task.id as string;
  assert.ok(Number(out.preExistingTaskId.slice(1)) < Number(newTaskId.slice(1)),
    `Expected prior task ${out.preExistingTaskId} to have lower number than newly created ${newTaskId}`);
  assert.equal(out.coord1.preview, false);
  assert.equal(out.coord1.refusedByLimit, 0);
  assert.match(out.coord1.runId, /^R\d+$/);
  assert.deepEqual(
    out.coord1.taskIds,
    [newTaskId, out.preExistingTaskId],
    `Expected chronological order (new task created before prior-run task requested): ${JSON.stringify(out.coord1.taskIds)}`,
  );

  // Verify origin & awaitReview on both newly created tasks.
  const newTaskGet = await f.get('task/get', { task: newTaskId }) as { task: { userRequested: boolean; origin: { automationId: string; runNumber: number } | null } };
  assert.equal(newTaskGet.task.userRequested, false);
  assert.equal(newTaskGet.task.origin?.automationId, automationId);
  assert.equal(newTaskGet.task.origin?.runNumber, runNumber);

  const steps2 = JSON.parse(out.coord2.reply).steps;
  assert.equal(steps2.createReviewed.status, 200);
  const reviewedTaskId = steps2.createReviewed.body.task.id as string;
  const reviewedTaskGet = await f.get('task/get', { task: reviewedTaskId }) as { task: { userRequested: boolean; origin: { automationId: string; runNumber: number } | null } };
  assert.equal(reviewedTaskGet.task.userRequested, true);
  assert.equal(reviewedTaskGet.task.origin?.automationId, automationId);
  assert.equal(reviewedTaskGet.task.origin?.runNumber, runNumber);

  assert.ok(out.createdByThisIds.includes(newTaskId));
  assert.ok(out.createdByThisIds.includes(reviewedTaskId));
  assert.ok(out.createdByThisIds.includes(out.preExistingTaskId));

  // Verify launch args carried project policy + automation coordinator constraints, and launch prompt carried data.
  const metaRows = readFileSync(metaLogFile, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { args: string[]; prompt: string });
  assert.equal(metaRows.length, 1);
  const sysIdx = metaRows[0]!.args.indexOf('--append-system-prompt-file');
  assert.ok(sysIdx >= 0, `Expected --append-system-prompt-file in ${JSON.stringify(metaRows[0]!.args)}`);
  const sysPrompt = readFileSync(metaRows[0]!.args[sysIdx + 1]!, 'utf8');
  assert.match(sysPrompt, /Always follow project policy Z99\./);
  assert.match(sysPrompt, /--from-user/);
  assert.match(sysPrompt, /--quote/);
  assert.match(metaRows[0]!.prompt, /happy-data-42/);

  // Verify runs.get returns automation metadata & taskId: null for both agent.run and coordinator.run Runs.
  assert.equal(out.agentRunRead.id, out.agentRes.runId);
  assert.equal(out.agentRunRead.taskId, null);
  assert.equal(out.agentRunRead.state, 'succeeded');
  assert.equal(out.agentRunRead.replyStatus, 'present');
  assert.equal(out.agentRunRead.reply, 'agent-check-reply');
  assert.deepEqual(out.agentRunRead.automation, { automationId, runNumber, kind: 'agent' });

  assert.equal(out.coordRunRead.id, out.coord1.runId);
  assert.equal(out.coordRunRead.taskId, null);
  assert.equal(out.coordRunRead.state, 'succeeded');
  assert.equal(out.coordRunRead.replyStatus, 'present');
  assert.deepEqual(out.coordRunRead.automation, { automationId, runNumber, kind: 'coordinator' });

  // Verify coordinator.run metadata stores awaitReview & triggerTaskId on the Run and omits prompt/data from operation data.
  const storedCoordMeta = f.store(runs => {
    const r1 = runs.runtimeGet(out.coord1.runId);
    const r2 = runs.runtimeGet(out.coord2.runId);
    const opRows = runs.connection.prepare(
      `SELECT d.data FROM automation_operations o JOIN automation_operation_data d ON d.operation_id = o.id
       WHERE o.name = 'coordinator.run' ORDER BY o.ordinal`,
    ).all() as { data: string }[];
    return {
      r1: r1 && isAutomationRun(r1) && r1.automation.kind === 'coordinator' ? r1.automation : null,
      r2: r2 && isAutomationRun(r2) && r2.automation.kind === 'coordinator' ? r2.automation : null,
      opInputs: opRows.map(row => (JSON.parse(row.data) as { input?: Record<string, unknown> }).input ?? {}),
    };
  });
  assert.equal(storedCoordMeta.r1?.awaitReview, false);
  assert.equal(storedCoordMeta.r1?.triggerTaskId, triggerTaskId);
  assert.equal(storedCoordMeta.r2?.awaitReview, true);
  assert.equal(storedCoordMeta.r2?.triggerTaskId, triggerTaskId);
  assert.equal(storedCoordMeta.opInputs.length, 2);
  for (const opInput of storedCoordMeta.opInputs) {
    assert.equal('prompt' in opInput, false, `coordinator.run must not persist prompt in operation data: ${JSON.stringify(opInput)}`);
    assert.equal('data' in opInput, false, `coordinator.run must not persist data in operation data: ${JSON.stringify(opInput)}`);
  }

  // Verify run list details include both code-created and AI-created tasks in chronological order.
  const listedRuns = await f.get('automation/run/list', { automation: automationId }) as {
    runs: Array<{ number: number; tasks: Array<{ id: string; title: string }> }>;
  };
  const listedRun = listedRuns.runs.find(r => r.number === runNumber);
  assert.ok(listedRun, `Expected run #${runNumber} in automation/run/list`);
  const listedTaskIds = listedRun.tasks.map(task => task.id);
  assert.deepEqual(
    listedTaskIds,
    [newTaskId, out.preExistingTaskId, reviewedTaskId, out.afterCoordTaskId],
    `Expected chronological order (prior-run task requested after new task) across code and coordinator tasks: ${JSON.stringify(listedRun.tasks)}`,
  );
  const listedSeedRun = listedRuns.runs.find(r => r.number === seedRunNumber);
  assert.deepEqual(listedSeedRun?.tasks.map(task => task.id), [out.preExistingTaskId]);

  // Verify pre-enable review Run and other-project automation Run return not_found via runs.get.
  const reviewRunId = f.store(runs => {
    const row = runs.connection.prepare(
      `SELECT id FROM runs WHERE json_extract(record,'$.role')='automation' AND json_extract(record,'$.automation.projectId') IS NULL ORDER BY id DESC LIMIT 1`,
    ).get() as { id: number } | undefined;
    return row ? `R${row.id}` : null;
  });
  assert.ok(reviewRunId, 'expected a pre-enable review automation Run');
  const scopeErrorFile = join(f.root, 'runs-get-scope.json');
  const otherAutoId = await f.enable('Other project reader', {
    on: scheduled, limits: { perDay: 5 },
  }, `
    import { writeFileSync } from 'node:fs';
    /** Verify runs.get refuses out-of-scope and review Runs. */
    export async function run(_event, context) {
      const errors = {};
      for (const [label, id] of [['otherProjectCoord', ${JSON.stringify(out.coord1.runId)}], ['reviewRun', ${JSON.stringify(reviewRunId)}]]) {
        try {
          await context.runs.get({ runId: id });
        } catch (err) {
          errors[label] = err.code;
        }
      }
      writeFileSync(${JSON.stringify(scopeErrorFile)}, JSON.stringify(errors));
      return { summary: 'Checked runs.get scope' };
    }
  `, otherProject);
  const otherSettled = await f.finished(otherAutoId, await f.runNow(otherAutoId, f.scheduleEvent('scope-check')));
  assert.equal(otherSettled.run.state, 'done');
  assert.deepEqual(JSON.parse(readFileSync(scopeErrorFile, 'utf8')), {
    otherProjectCoord: 'not_found',
    reviewRun: 'not_found',
  });
});

test('coordinator.run refuses every forbidden CLI operation, --quote, and stripped credentials, and -h Access matches', { timeout: 30_000 }, async t => {
  const f = await coordinatorRunFixture(t);
  const otherProject = (await f.post('task/new', { parent: 'none', kind: 'project', color: '#39659b', title: 'Other project' }) as { task: { id: string } }).task.id;
  const otherTask = (await f.post('task/new', { parent: otherProject, title: 'Other secret task' }) as { task: { id: string } }).task.id;
  const humanTask = (await f.post('task/new', { parent: f.project, title: 'Human task not trigger' }) as { task: { id: string; hash: string } }).task;
  // Create a task with a waiting question to test task/answer refusal, and a task with an owner to test handover/release/replace.
  const depTarget = (await f.post('task/new', { parent: f.project, title: 'Dep target' }) as { task: { id: string } }).task.id;
  const resultFile = join(f.root, 'access-boundary-probes.json');

  const automationId = await f.enable('Access boundary check', {
    on: scheduled,
    limits: { perDay: 10, tasksPerRun: 5, aiCallsPerDay: 20 },
    uses: { coordinator: true },
  }, `
    import { writeFileSync } from 'node:fs';
    /** Probe every forbidden operation from inside coordinator.run. */
    export async function run(_event, context) {
      const coord = await context.coordinator.run({
        prompt: 'STUB_PLAN:' + JSON.stringify({
          returnSteps: true,
          steps: [
            // Setup one automation-created task with a responsible so we can probe replace/handover/release/dependency/update/etc.
            { name: 'createOwn', method: 'POST', path: '/api/commands/task/new', body: { title: 'Own auto task' } },
            { name: 'assignOwn', method: 'POST', path: '/api/commands/agent/assign', body: {
              task: '{{createOwn.body.task.id}}', profile: 'claude', role: 'responsible',
              expectedTaskHash: '{{createOwn.body.task.hash}}',
            } },
            // 1. --quote on task/new, task/request, task/comment
            { name: 'quoteNew', method: 'POST', path: '/api/commands/task/new', body: { title: 'Quoted new', quote: 'user said' } },
            { name: 'quoteRequest', method: 'POST', path: '/api/commands/task/request', body: {
              task: '{{createOwn.body.task.id}}', instruction: 'Do it', quote: 'user said',
              expectedTaskHash: '{{assignOwn.body.task.hash}}', expectedPlacementRevision: '{{assignOwn.body.agent.placement.revision}}',
            } },
            { name: 'quoteComment', method: 'POST', path: '/api/commands/task/comment', body: {
              task: '{{createOwn.body.task.id}}', title: 'Quoted note', description: 'desc', quote: 'user said',
              expectedTaskHash: '{{assignOwn.body.task.hash}}',
            } },
            // 2. task/new variants: --from-user, --kind project, child under task, other project
            { name: 'newFromUser', method: 'POST', path: '/api/commands/task/new', body: { title: 'From user', fromUser: true } },
            { name: 'newProject', method: 'POST', path: '/api/commands/task/new', body: { parent: 'none', kind: 'project', color: '#39659b', title: 'Subproj' } },
            { name: 'newChild', method: 'POST', path: '/api/commands/task/new', body: { parent: '{{createOwn.body.task.id}}', title: 'Child task' } },
            { name: 'newOtherProject', method: 'POST', path: '/api/commands/task/new', body: { parent: ${JSON.stringify(otherProject)}, title: 'Foreign task' } },
            // 3. agent/assign variants: --replace, --role member, non-automation task
            { name: 'assignReplace', method: 'POST', path: '/api/commands/agent/assign', body: {
              task: '{{createOwn.body.task.id}}', profile: 'codex', role: 'responsible',
              replace: '{{assignOwn.body.agent.placement.id}}',
              expectedPlacementRevision: '{{assignOwn.body.agent.placement.revision}}',
              expectedTaskHash: '{{assignOwn.body.task.hash}}',
            } },
            { name: 'assignMember', method: 'POST', path: '/api/commands/agent/assign', body: {
              task: '{{createOwn.body.task.id}}', profile: 'codex', role: 'member',
              expectedResponsibleRevision: '{{assignOwn.body.agent.placement.revision}}',
              expectedTaskHash: '{{assignOwn.body.task.hash}}',
            } },
            { name: 'assignHumanTask', method: 'POST', path: '/api/commands/agent/assign', body: {
              task: ${JSON.stringify(humanTask.id)}, profile: 'claude', role: 'responsible',
              expectedTaskHash: ${JSON.stringify(humanTask.hash)},
            } },
            // 4. task/request & task/comment on non-automation non-trigger task
            { name: 'requestHumanTask', method: 'POST', path: '/api/commands/task/request', body: {
              task: ${JSON.stringify(humanTask.id)}, instruction: 'Unauthorized request',
              expectedTaskHash: ${JSON.stringify(humanTask.hash)},
              expectedPlacementRevision: 1,
            } },
            { name: 'commentHumanTask', method: 'POST', path: '/api/commands/task/comment', body: {
              task: ${JSON.stringify(humanTask.id)}, title: 'Unauthorized note', description: 'Nope',
              expectedTaskHash: ${JSON.stringify(humanTask.hash)},
            } },
            // 5. dependency set/clear, agent handover/release
            { name: 'depSet', method: 'POST', path: '/api/commands/dependency/set', body: {
              task: '{{createOwn.body.task.id}}', after: [${JSON.stringify(depTarget)}],
              expectedTaskHash: '{{assignOwn.body.task.hash}}',
            } },
            { name: 'depClear', method: 'POST', path: '/api/commands/dependency/clear', body: {
              task: '{{createOwn.body.task.id}}', expectedTaskHash: '{{assignOwn.body.task.hash}}',
            } },
            { name: 'handover', method: 'POST', path: '/api/commands/agent/handover', body: {
              task: '{{createOwn.body.task.id}}', agent: '{{assignOwn.body.agent.placement.id}}',
              expectedPlacementRevision: '{{assignOwn.body.agent.placement.revision}}',
              expectedTaskHash: '{{assignOwn.body.task.hash}}',
            } },
            { name: 'release', method: 'POST', path: '/api/commands/agent/release', body: {
              task: '{{createOwn.body.task.id}}', agent: '{{assignOwn.body.agent.placement.id}}',
              expectedPlacementRevision: '{{assignOwn.body.agent.placement.revision}}',
              expectedTaskHash: '{{assignOwn.body.task.hash}}',
            } },
            // 6. task update/report/decide/move, snippet/set
            { name: 'taskUpdate', method: 'POST', path: '/api/commands/task/update', body: {
              task: '{{createOwn.body.task.id}}', title: 'Renamed',
              expectedTaskHash: '{{assignOwn.body.task.hash}}',
            } },
            { name: 'taskReport', method: 'POST', path: '/api/commands/task/report', body: {
              task: '{{createOwn.body.task.id}}', state: 'stopped', title: 'Stop', description: 'Stop',
              expectedTaskHash: '{{assignOwn.body.task.hash}}',
            } },
            { name: 'taskDecide', method: 'POST', path: '/api/commands/task/decide', body: {
              task: '{{createOwn.body.task.id}}', decision: 'adopted', title: 'Ok', description: 'Ok',
              expectedTaskHash: '{{assignOwn.body.task.hash}}',
            } },
            { name: 'taskMove', method: 'POST', path: '/api/commands/task/move', body: {
              task: '{{createOwn.body.task.id}}', parent: ${JSON.stringify(humanTask.id)},
              expectedTaskHash: '{{assignOwn.body.task.hash}}',
            } },
            { name: 'snippetSet', method: 'POST', path: '/api/commands/snippet/set', body: {
              key: 'bad', text: 'no', expectedRevision: '0',
            } },
            // 7. Cross-project read and stripped Run credential
            { name: 'readOtherProject', method: 'GET', path: '/api/commands/task/get?task=' + ${JSON.stringify(otherTask)} },
            { name: 'strippedRead', method: 'GET', path: '/api/commands/task/list', stripAuth: true },
            { name: 'strippedWrite', method: 'POST', path: '/api/commands/task/new', body: { title: 'Stripped' }, stripAuth: true },
          ],
        }),
      });
      writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify(JSON.parse(coord.reply).steps));
      return { summary: 'Probed access boundaries' };
    }
  `);

  const settled = await f.finished(automationId, await f.runNow(automationId, f.scheduleEvent('access-boundaries')));
  assert.equal(settled.run.state, 'done', JSON.stringify(settled.run));

  const viewed = automationProgramViewResultSchema.parse(await f.get('automation/get', { automation: automationId }));
  const defaultAi = viewed.automation.latest.facts.ai.find(row => row.name === null);
  assert.ok(defaultAi, `Expected default AI entry in facts.ai: ${JSON.stringify(viewed.automation.latest.facts.ai)}`);
  assert.equal('default' in defaultAi, false);
  assert.deepEqual(defaultAi.uses, ['coordinator.run']);

  const steps = JSON.parse(readFileSync(resultFile, 'utf8'));
  assert.equal(steps.createOwn.status, 200);
  assert.equal(steps.assignOwn.status, 200);

  for (const quoteStep of ['quoteNew', 'quoteRequest', 'quoteComment'] as const) {
    assert.equal(steps[quoteStep].status, 400, `${quoteStep} must be rejected: ${JSON.stringify(steps[quoteStep])}`);
    assert.equal(steps[quoteStep].body?.error?.reason?.kind, 'only_coordinator_quotes_user');
  }
  const forbiddenSteps = [
    'newFromUser', 'newProject', 'newChild', 'newOtherProject',
    'assignReplace', 'assignMember', 'assignHumanTask',
    'requestHumanTask', 'commentHumanTask',
    'depSet', 'depClear', 'handover', 'release',
    'taskUpdate', 'taskReport', 'taskDecide', 'taskMove', 'snippetSet',
    'readOtherProject', 'strippedRead', 'strippedWrite',
  ] as const;
  for (const name of forbiddenSteps) {
    assert.equal(steps[name].status, 403, `${name} must be 403 forbidden, got ${JSON.stringify(steps[name])}`);
  }

  // Verify -h Access mentions automation coordinator on allowed write commands, automation AI Run on reads, and excludes both on disallowed writes.
  for (const cmd of ['task.new', 'agent.assign', 'task.request', 'task.comment'] as const) {
    assert.match(accessHelp(cmd), /automation coordinator/i, `Expected automation coordinator in ${cmd} help`);
  }
  assert.match(accessHelp('task.get'), /automation AI Run/i, `Expected automation AI Run in task.get help`);
  for (const cmd of ['dependency.set', 'dependency.clear', 'task.update', 'task.decide', 'agent.handover', 'agent.release'] as const) {
    assert.doesNotMatch(accessHelp(cmd), /automation coordinator|automation AI Run/i, `Unexpected automation AI seat in ${cmd} help`);
  }
  // Specifically check that agent.assign --replace does not grant automation coordinator.
  const assignHelp = accessHelp('agent.assign');
  const replaceLine = assignHelp.split('\n').find(line => line.includes('--replace'));
  assert.ok(replaceLine, `Expected --replace line in agent.assign help:\n${assignHelp}`);
  assert.doesNotMatch(replaceLine, /automation coordinator/i);
});

test('tasksPerRun is shared with code SDK writes, counts refusedByLimit, pre-checks limit before AI, and waitForPrevious waits on coordinator-requested tasks', { timeout: 30_000 }, async t => {
  const f = await coordinatorRunFixture(t);
  const resultFile = join(f.root, 'limits-result.json');
  const priorLimitTaskFile = join(f.root, 'limits-prior-task.json');
  const workerGate = join(f.root, 'worker-hold-gate');

  // Seed one untouched task in run #1 (created only, not requested -> waitForPrevious allows run #2).
  // Then run #2 with tasksPerRun: 2:
  //   - code creates Task A (1/2)
  //   - coordinator.run creates Task B (2/2), assigns & requests Task B (still 2/2!),
  //     then tries to create Task C (refused #1 -> refusedByLimit=1, replayed with same opId -> still 1),
  //     then tries to create Task D (refused #2 -> refusedByLimit=2),
  //     then assigns & tries to request the untouched prior-run task (refused #3 -> refusedByLimit=3, detail={ task }).
  //   - second coordinator.run in same run sees remaining === 0 -> throws 'limit' BEFORE launching AI!
  //   - while Task B's Run is still running (held on workerGate), trigger run #3 -> skipped for waitForPrevious!
  const automationId = await f.enable('Limit & waitForPrevious', {
    on: scheduled,
    limits: { perDay: 10, tasksPerRun: 2, aiCallsPerDay: 20, waitForPrevious: true },
    uses: { coordinator: true },
  }, `
    import { readFileSync, writeFileSync } from 'node:fs';
    /** Verify shared tasksPerRun, refusedByLimit, pre-check limit, and waitForPrevious. */
    export async function run(event, context) {
      if (event.ref === 'seed-limit-task') {
        const seeded = await context.tasks.create({ title: 'Prior run untouched task' });
        writeFileSync(${JSON.stringify(priorLimitTaskFile)}, JSON.stringify(seeded));
        return { summary: 'Seeded prior limit task' };
      }
      const priorTask = JSON.parse(readFileSync(${JSON.stringify(priorLimitTaskFile)}, 'utf8'));
      const codeTask = await context.tasks.create({ title: 'Code created task 1' });
      const coord = await context.coordinator.run({
        prompt: 'STUB_PLAN:' + JSON.stringify({
          returnSteps: true,
          steps: [
            { name: 'create2', method: 'POST', path: '/api/commands/task/new', body: { title: 'Coord task 2' } },
            { name: 'assign2', method: 'POST', path: '/api/commands/agent/assign', body: {
              task: '{{create2.body.task.id}}', profile: 'codex', role: 'responsible',
              expectedTaskHash: '{{create2.body.task.hash}}',
            } },
            { name: 'request2', method: 'POST', path: '/api/commands/task/request', body: {
              task: '{{create2.body.task.id}}',
              instruction: 'STUB_PLAN:' + JSON.stringify({ gate: ${JSON.stringify(workerGate)}, reply: 'worker-released' }),
              expectedTaskHash: '{{assign2.body.task.hash}}',
              expectedPlacementRevision: '{{assign2.body.agent.placement.revision}}',
            } },
            // Over-limit creation #1 (with explicit opId to also verify idempotent replay does not double-count refusedByLimit)
            { name: 'over1', opId: 'coord-limit-replay-1', method: 'POST', path: '/api/commands/task/new', body: { title: 'Over limit 1' } },
            { name: 'over1Replay', opId: 'coord-limit-replay-1', method: 'POST', path: '/api/commands/task/new', body: { title: 'Over limit 1' } },
            // Over-limit creation #2
            { name: 'over2', method: 'POST', path: '/api/commands/task/new', body: { title: 'Over limit 2' } },
            // Over-limit request on untouched prior-run task
            { name: 'readPrior', method: 'GET', path: '/api/commands/task/get?task=' + priorTask.taskId },
            { name: 'assignPrior', method: 'POST', path: '/api/commands/agent/assign', body: {
              task: priorTask.taskId, profile: 'codex', role: 'responsible',
              expectedTaskHash: '{{readPrior.body.task.hash}}',
            } },
            { name: 'overRequest', method: 'POST', path: '/api/commands/task/request', body: {
              task: priorTask.taskId,
              instruction: 'Must be refused by tasksPerRun',
              expectedTaskHash: '{{assignPrior.body.task.hash}}',
              expectedPlacementRevision: '{{assignPrior.body.agent.placement.revision}}',
            } },
          ],
        }),
      });
      let preCheckError = null;
      try {
        await context.coordinator.run({ prompt: 'Must not launch AI' });
      } catch (err) {
        preCheckError = { code: err.code, message: err.message };
      }
      writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ priorTask, codeTask, coord, preCheckError }));
      return { summary: 'Checked limits' };
    }
  `);

  try {
    const seedRun = await f.runNow(automationId, f.scheduleEvent('seed-limit-task'));
    const seedSettled = await f.finished(automationId, seedRun);
    assert.equal(seedSettled.run.state, 'done', JSON.stringify(seedSettled.run));

    const run1 = await f.runNow(automationId, f.scheduleEvent('limit-1'));
    const settled1 = await f.finished(automationId, run1);
    assert.equal(settled1.run.state, 'done', JSON.stringify(settled1.run));

    const out = JSON.parse(readFileSync(resultFile, 'utf8'));
    const steps = JSON.parse(out.coord.reply).steps;
    assert.equal(steps.create2.status, 200);
    assert.equal(steps.assign2.status, 200);
    assert.equal(steps.request2.status, 200);
    for (const stepName of ['over1', 'over1Replay', 'over2'] as const) {
      assert.equal(steps[stepName].status, 409, JSON.stringify(steps[stepName]));
      assert.equal(steps[stepName].body.error.code, 'automatic_limit');
      assert.equal(steps[stepName].body.error.retry, 'fix');
      assert.deepEqual(steps[stepName].body.error.reason, { kind: 'automation_tasks_per_run_limit', limit: 2 });
      assert.equal(steps[stepName].body.error.detail, undefined);
    }
    assert.equal(steps.assignPrior.status, 200, JSON.stringify(steps.assignPrior));
    assert.equal(steps.overRequest.status, 409, JSON.stringify(steps.overRequest));
    assert.equal(steps.overRequest.body.error.code, 'automatic_limit');
    assert.equal(steps.overRequest.body.error.retry, 'fix');
    assert.deepEqual(steps.overRequest.body.error.reason, { kind: 'automation_tasks_per_run_limit', limit: 2 });
    assert.deepEqual(steps.overRequest.body.error.detail, { task: out.priorTask.taskId });

    assert.equal(out.coord.refusedByLimit, 3, `over1=${JSON.stringify(steps.over1)} over1Replay=${JSON.stringify(steps.over1Replay)} over2=${JSON.stringify(steps.over2)} overRequest=${JSON.stringify(steps.overRequest)}`);
    assert.deepEqual(out.coord.taskIds, [steps.create2.body.task.id]);
    assert.equal(out.preCheckError?.code, 'limit');

    // Confirm the pre-check refused before launching AI: stub saw only coordinator prompt (never 'Must not launch AI').
    const prompts = f.stub.readPrompts();
    assert.ok(!prompts.some(p => p.includes('Must not launch AI')), 'pre-check limit must refuse before launching AI');

    // Now run #2 while Task 2 is still unfinished -> skipped by waitForPrevious!
    const run2 = await f.runNow(automationId, f.scheduleEvent('limit-2'));
    const settled2 = await f.finished(automationId, run2);
    assert.equal(settled2.run.state, 'skipped', JSON.stringify(settled2.run));
    assert.equal(settled2.run.reasonKind, 'previous_task_active');

    // Verify pruneBundleHistory retains run #1 while its AI-created task (create2) is active, and prunes once terminal.
    const oldFinishedAt = new Date(Date.now() - 120 * 86_400_000).toISOString();
    const coordTaskId = steps.create2.body.task.id as string;
    const control = new ControlStore(f.root);
    try {
      const keptWhileActive = control.write(db => {
        db.prepare(`UPDATE automation_runs SET finished_at = ? WHERE number = ?`).run(oldFinishedAt, run1);
        db.prepare(`UPDATE tasks SET base_state = 'done' WHERE external_id = ?`).run(out.codeTask.taskId);
        pruneBundleHistory(db, new Date());
        return db.prepare(`SELECT 1 FROM automation_runs WHERE number = ?`).get(run1) !== undefined;
      });
      assert.equal(keptWhileActive, true, 'pruneBundleHistory must retain runs that have an active AI-created/requested task');
      const prunedAfterDone = control.write(db => {
        db.prepare(`UPDATE tasks SET base_state = 'done' WHERE external_id = ?`).run(coordTaskId);
        pruneBundleHistory(db, new Date());
        return db.prepare(`SELECT 1 FROM automation_runs WHERE number = ?`).get(run1) === undefined;
      });
      assert.equal(prunedAfterDone, true, 'pruneBundleHistory must prune aged runs once AI-created/requested tasks are terminal');
    } finally {
      control.close();
    }
  } finally {
    // Release the held worker so server shutdown is fast and clean.
    writeFileSync(workerGate, 'go');
  }
});

test('coordinator.run falls back across ai array before writes, stops with temporary after writes, and serializes concurrent calls', { timeout: 30_000 }, async t => {
  const f = await coordinatorRunFixture(t);
  const resultFile = join(f.root, 'fallback-result.json');
  const logDir = join(f.root, 'coord-serial-log');
  const activeDir = join(f.root, 'coord-serial-active');

  const automationId = await f.enable('Coordinator fallback & serial', {
    on: scheduled,
    limits: { perDay: 10, tasksPerRun: 5, aiCallsPerDay: 20 },
    uses: {
      coordinator: true,
      ai: {
        first: { agent: 'claude', model: 'haiku', effort: 'low' },
        second: { agent: 'codex', model: null, effort: null },
      },
    },
  }, `
    import { writeFileSync } from 'node:fs';
    /** Verify AI fallback, no fallback after writes, and serial concurrency. */
    export async function run(_event, context) {
      // 1. First AI hits usage limit BEFORE any write -> falls back to second AI (codex) in a new Run.
      const fallbackOk = await context.coordinator.run({
        ai: ['first', 'second'],
        prompt: 'STUB_PLAN:' + JSON.stringify({
          byMode: {
            claude: { availabilityLimit: true },
            codex: { reply: 'second-ai-succeeded' },
          },
        }),
      });

      // 2. First AI writes a task, THEN hits usage limit -> does NOT fall back to second AI; throws temporary.
      let afterWriteError = null;
      try {
        await context.coordinator.run({
          ai: ['first', 'second'],
          prompt: 'STUB_PLAN:' + JSON.stringify({
            byMode: {
              claude: {
                steps: [
                  { name: 'createdBeforeLimit', method: 'POST', path: '/api/commands/task/new', body: { title: 'Created before limit' } },
                ],
                availabilityLimit: true,
              },
              codex: { reply: 'MUST_NOT_RUN_AFTER_WRITE' },
            },
          }),
        });
      } catch (err) {
        afterWriteError = { code: err.code, message: err.message, detail: err.detail };
      }

      // 3. Two concurrent coordinator.run calls in the same run execute serially (maxActive === 1).
      const serial = await Promise.all([1, 2].map(id => context.coordinator.run({
        ai: 'second',
        prompt: 'STUB_PLAN:' + JSON.stringify({
          id, delayMs: 250,
          activeDir: ${JSON.stringify(activeDir)},
          logDir: ${JSON.stringify(logDir)},
          reply: 'serial-' + id,
        }),
      })));

      writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ fallbackOk, afterWriteError, serial }));
      return { summary: 'Fallback & serial verified' };
    }
  `);

  const settled = await f.finished(automationId, await f.runNow(automationId, f.scheduleEvent('fallback')));
  assert.equal(settled.run.state, 'done', JSON.stringify(settled.run));

  const out = JSON.parse(readFileSync(resultFile, 'utf8'));
  assert.equal(out.fallbackOk.reply, 'second-ai-succeeded');
  assert.match(out.fallbackOk.runId, /^R\d+$/);

  const store = new RunStore(f.root, { busyTimeoutMs: 1_000 }, true);
  try {
    const secondRun = store.runtimeGet(out.fallbackOk.runId);
    assert.ok(secondRun && isAutomationRun(secondRun));
    assert.equal(secondRun.agent, 'codex');
    assert.equal(secondRun.automation.kind, 'coordinator');

    // Verify after-write failure did NOT launch codex, returned temporary + runId + taskIds.
    assert.equal(out.afterWriteError?.code, 'temporary');
    assert.equal(out.afterWriteError?.detail?.reason, 'ai_limit_after_write');
    assert.match(out.afterWriteError?.detail?.runId, /^R\d+$/);
    assert.equal(out.afterWriteError?.detail?.taskIds?.length, 1);

    const failedRun = store.runtimeGet(out.afterWriteError.detail.runId);
    assert.ok(failedRun && isAutomationRun(failedRun));
    assert.equal(failedRun.agent, 'claude');
    assert.equal(failedRun.state, 'failed');
    assert.ok(failedRun.availability !== undefined);
  } finally { store.close(); }

  // Count how many runs were created for the after-write operationId to prove no fallback Run launched.
  const afterWriteRuns = f.store(runs => {
    const failedRun = runs.connection.prepare(
      `SELECT json_extract(record,'$.automation.operationId') AS op_id FROM runs WHERE id=?`,
    ).get(Number(out.afterWriteError.detail.runId.slice(1))) as { op_id: string };
    return Number(runs.connection.prepare(
      `SELECT count(*) AS count FROM runs WHERE json_extract(record,'$.automation.operationId')=?`,
    ).get(failedRun.op_id)!.count);
  });
  assert.equal(afterWriteRuns, 1, 'After-write availability limit must not launch a fallback Run');

  // Verify serial execution (maxActive === 1).
  assert.deepEqual(out.serial.map((r: { reply: string }) => r.reply), ['serial-1', 'serial-2']);
  const events = readFileSync(join(logDir, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line) as { event: 'start' | 'end' });
  let active = 0, maxActive = 0;
  for (const ev of events) {
    active += ev.event === 'start' ? 1 : -1;
    if (active > maxActive) maxActive = active;
  }
  assert.equal(active, 0);
  assert.equal(maxActive, 1, `Expected serial coordinator.run execution (maxActive === 1), saw ${maxActive}`);
});

test('coordinator.run preview skips AI, enforces uses.coordinator/phase/projectId/ai/tasksPerRun, and runs.get reads preview Run', { timeout: 30_000 }, async t => {
  const f = await coordinatorRunFixture(t);
  const otherProject = (await f.post('task/new', { parent: 'none', kind: 'project', color: '#39659b', title: 'Other project' }) as { task: { id: string } }).task.id;
  const resultFile = join(f.root, 'preview-result.json');

  // 1. Preview with uses.coordinator: true
  const rawPreview = await f.post('automation/preview', {
    under: f.project,
    run: true,
    syntheticEvent: f.scheduleEvent('preview-1'),
    files: [{
      path: 'main.ts',
      source: `
        import { writeFileSync } from 'node:fs';
        export const config = ${JSON.stringify({
          on: scheduled,
          limits: { perDay: 5, tasksPerRun: 1, aiCallsPerDay: 5 },
          uses: { coordinator: true, ai: { fast: { agent: 'claude', model: 'haiku', effort: 'low' } } },
        })};
        /** Exercise preview behavior of coordinator.run. */
        export async function run(_event, context) {
          const out = {};
          out.previewCall = await context.coordinator.run({ prompt: 'Plan something', data: { k: 1 }, ai: 'fast' });
          out.previewRunRead = (await context.runs.get({ runId: out.previewCall.runId })).run;
          try { await context.coordinator.run({ prompt: 'Bad ai', ai: 'undeclared' }); }
          catch (err) { out.badAi = err.code; }
          try { await context.coordinator.run({ prompt: 'Bad proj', projectId: ${JSON.stringify(otherProject)} }); }
          catch (err) { out.badProject = err.code; }
          await context.tasks.create({ title: 'Consume single preview slot' });
          try { await context.coordinator.run({ prompt: 'Over preview limit' }); }
          catch (err) { out.overLimit = err.code; }
          writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify(out));
          return { summary: 'Preview done' };
        }
      `,
    }],
  });
  const preview = automationProgramPreviewSchema.parse(rawPreview.preview);
  assert.equal(preview.outcome.state, 'done', JSON.stringify(preview));
  assert.equal(preview.operations[0]?.name, 'coordinator.run');
  assert.deepEqual(preview.operations[0]?.input, { ai: 'fast', prompt: 'Plan something', data: { k: 1 } });
  const out = JSON.parse(readFileSync(resultFile, 'utf8'));
  assert.deepEqual(out.previewCall, {
    reply: '(preview) The coordinator was not run.',
    runId: 'preview-run-1',
    taskIds: [],
    refusedByLimit: 0,
    preview: true,
  });
  assert.equal(out.previewRunRead.id, 'preview-run-1');
  assert.equal(out.previewRunRead.taskId, null);
  assert.equal(out.previewRunRead.state, 'queued');
  assert.equal(out.previewRunRead.replyStatus, 'pending');
  assert.equal(out.previewRunRead.reply, null);
  assert.equal(out.previewRunRead.preview, true);
  assert.deepEqual(out.previewRunRead.automation, { automationId: null, runNumber: null, kind: 'coordinator' });
  assert.equal(out.badAi, 'forbidden');
  assert.equal(out.badProject, 'forbidden');
  assert.equal(out.overLimit, 'limit');

  // 1b. Trial preview populates intents[].input.instruction from coordinator.run prompt.
  const trialCreated = automationProgramSaveResultSchema.parse(await f.post('automation/new', {
    under: f.project,
    name: 'Coordinator trial preview',
    files: [{
      path: 'main.ts',
      source: `
        export const config = ${JSON.stringify({
          on: scheduled,
          limits: { perDay: 5, tasksPerRun: 1, aiCallsPerDay: 5 },
          uses: { coordinator: true, ai: { fast: { agent: 'claude', model: 'haiku', effort: 'low' } } },
        })};
        /** Trigger coordinator.run during trial preview. */
        export async function run(_event, context) {
          await context.coordinator.run({ prompt: 'Trial coordinator plan', data: { k: 2 }, ai: 'fast' });
          return { summary: 'Trial preview done' };
        }
      `,
    }],
  }));
  const rawTrialPreview = await f.post('automation/preview', {
    trial: true,
    automation: trialCreated.automation.id,
    version: trialCreated.automation.latest.digest,
    syntheticEvent: f.scheduleEvent('trial-preview-1'),
  });
  const trialPreview = automationTrialPreviewSchema.parse(rawTrialPreview.preview);
  assert.equal(trialPreview.outcome.state, 'done', JSON.stringify(trialPreview));
  assert.equal(trialPreview.intents[0]?.name, 'coordinator.run');
  assert.equal(trialPreview.intents[0]?.input.instruction, 'Trial coordinator plan');

  // 2. Without uses.coordinator -> forbidden; in trigger phase -> forbidden; global missing projectId -> invalid
  const guardFile = join(f.root, 'guard-result.json');
  const rawGuardPreview = await f.post('automation/preview', {
    under: f.project,
    run: true,
    syntheticEvent: f.scheduleEvent('preview-guards'),
    files: [{
      path: 'main.ts',
      source: `
        import { writeFileSync } from 'node:fs';
        export const config = ${JSON.stringify({ on: scheduled, limits: { perDay: 5, tasksPerRun: 2 } })};
        /** Check trigger lacks coordinator.run and run checks uses.coordinator. */
        export async function trigger(_event, context) {
          const triggerHasCoordinatorRun = typeof context.coordinator?.run;
          writeFileSync(${JSON.stringify(guardFile)}, JSON.stringify({ triggerHasCoordinatorRun }));
          return { run: true, reason: 'go' };
        }
        /** Check missing uses.coordinator in run. */
        export async function run(_event, context) {
          let runErr = null;
          try { await context.coordinator.run({ prompt: 'No grant' }); }
          catch (err) { runErr = err.code; }
          const prev = JSON.parse(await (await import('node:fs')).readFileSync(${JSON.stringify(guardFile)}, 'utf8'));
          writeFileSync(${JSON.stringify(guardFile)}, JSON.stringify({ ...prev, runErr }));
          return { summary: 'Guards checked' };
        }
      `,
    }],
  });
  const guardPreview = automationProgramPreviewSchema.parse(rawGuardPreview.preview);
  assert.equal(guardPreview.outcome.state, 'done', JSON.stringify(guardPreview));
  assert.deepEqual(JSON.parse(readFileSync(guardFile, 'utf8')), {
    triggerHasCoordinatorRun: 'undefined',
    runErr: 'forbidden',
  });

  // Confirm preview NEVER invoked the AI stub.
  assert.equal(f.stub.readPrompts().length, 0, 'Preview must never launch AI for coordinator.run');
});

test('dependency.write on a failed user-requested task stays restricted to user, and automation_ai seat covers agent.run reads', () => {
  const failedUserTask: TaskFacts = {
    id: 'T3',
    kind: 'task',
    parentId: 'T2',
    project: 'T1',
    state: 'error',
    baseState: 'error',
    hold: false,
    userRequested: true,
  };
  const parentRun: Caller = {
    kind: 'run',
    runId: 'R2',
    placementId: 'P2',
    taskId: 'T2',
    role: 'owner',
    responsible: true,
  };
  const human: Caller = { kind: 'human' };
  const agentRun: Caller = { kind: 'automation_agent_run', runId: 'R8', projectId: 'T1' };

  const parentDecision = decide(parentRun, { name: 'dependency.write' }, {
    task: failedUserTask,
    runProject: 'T1',
    runState: 'doing',
    quote: null,
  });
  assert.ok(parentDecision instanceof Problem, 'Parent responsible Run must be refused dependency.write on a failed user-requested task');
  assert.equal(parentDecision.code, 'forbidden');

  const humanDecision = decide(human, { name: 'dependency.write' }, {
    task: failedUserTask,
    runProject: null,
    runState: null,
    quote: null,
  });
  assert.ok(!(humanDecision instanceof Problem), 'Human must be allowed dependency.write on a failed user-requested task');

  for (const cmd of ['dependency.set', 'dependency.clear'] as const) {
    const help = accessHelp(cmd);
    const failedLine = help.split('\n').find(line => line.includes('failed user-requested Task'));
    assert.ok(failedLine, `Expected failed user-requested Task example in ${cmd} help:\n${help}`);
    assert.doesNotMatch(failedLine, /parent/i);
  }

  // Verify agent.run goes through the table's automation_ai seat (readOnly: true) and is refused writes.
  const readDecision = decide(agentRun, { name: 'task.read' }, {
    task: { ...failedUserTask, state: 'doing', baseState: 'doing', userRequested: false },
    runProject: 'T1',
    runState: null,
    quote: null,
  });
  assert.ok(!(readDecision instanceof Problem));
  assert.deepEqual(readDecision, { readOnly: true, readScope: 'T1' });

  const writeDecision = decide(agentRun, { name: 'task.new', kind: 'task', userRequested: false }, {
    task: { id: 'T1', kind: 'project', parentId: null, project: 'T1', state: 'doing', baseState: 'doing', hold: false, userRequested: false },
    runProject: 'T1',
    runState: null,
    quote: null,
  });
  assert.ok(writeDecision instanceof Problem);
  assert.equal(writeDecision.code, 'forbidden');
});

test('executeAutomationAiCandidates caps cumulative queue wait across fallback candidates at 60 s without sleeping', async () => {
  const seenMaxQueueWaitMs: Array<number | undefined> = [];
  const fakeLaunch = { kind: 'agent' as const, command: 'claude', args: [], values: { model: 'haiku', effort: 'low' } };
  const candidates = [
    { agent: 'claude', model: 'haiku', launch: fakeLaunch },
    { agent: 'codex', model: 'gpt-6.1', launch: fakeLaunch },
    { agent: 'claude', model: 'sonnet', launch: fakeLaunch },
  ];
  const waits = [35_000, AUTOMATION_QUEUE_WAIT_MAX_MS - 35_000, 1_000];
  let attempt = 0;

  const { resolved, refusal } = await executeAutomationAiCandidates<string>({
    root: '/unused-for-unit-test',
    operation: 'coordinator.run',
    label: 'coordinator AI run',
    candidates,
    promptText: 'Plan work',
    buildMeta: deadlineAt => ({
      automationId: 'A1',
      runNumber: 1,
      previewId: null,
      operationId: 'op-queue-cap',
      kind: 'coordinator',
      projectId: 'P1',
      deadlineAt,
      awaitReview: false,
      triggerTaskId: null,
    }),
    gate: new RunSlotGate(1),
    waitTracker: new AiWaitTracker(),
    clock: undefined,
    signal: new AbortController().signal,
    startedAt: Date.now(),
    phaseMarginMs: 5_000,
    detailFor: (runId, attemptedRunIds) => ({ runId, attempted: [...attemptedRunIds] }),
    onSucceeded: () => ({ resolved: 'unexpected' }),
    onCandidateFailed: (_outcome, hasNext) => (hasNext ? 'fallback' : null),
    runAttempt: async (_root, req) => {
      const idx = attempt++;
      seenMaxQueueWaitMs.push(req.maxQueueWaitMs);
      const runId = `R${idx + 1}`;
      req.onStarted?.(runId, true);
      const ended = {
        id: runId,
        role: 'automation',
        agent: req.agent,
        launch: req.launch,
        state: 'failed',
        reason: 'limit',
        availability: { kind: 'limit', until: new Date(Date.now() + 60_000).toISOString() },
      } as unknown as RuntimeRunRecord;
      return {
        runId,
        status: 'failed',
        startedRunning: true,
        queueWaitMs: waits[idx]!,
        ended,
        text: null,
      };
    },
  });

  assert.equal(resolved, null);
  assert.deepEqual(seenMaxQueueWaitMs, [AUTOMATION_QUEUE_WAIT_MAX_MS, AUTOMATION_QUEUE_WAIT_MAX_MS - 35_000]);
  assert.ok(refusal, 'Expected timeout refusal once cumulative queue wait hits 60 s');
  assert.equal(refusal.code, 'timeout');
  assert.equal(refusal.message, 'Timed out waiting for an automation AI slot');
  assert.deepEqual(refusal.detail, { runId: 'R2', attempted: ['R1', 'R2'] });
});

test('automationRunListTasks and coordinatorCallTaskIds break same-millisecond ties by tasks.number across digit boundaries and deleted tasks', async t => {
  const flow = await taskFlow(t);
  const control = new ControlStore(flow.root);
  try {
    const sameAt = '2026-12-15T12:00:00.000Z';
    const digest = 'a'.repeat(64);
    control.write(db => {
      db.prepare(`INSERT INTO automation_bundles(digest,contract_version,files) VALUES (?,1,'[]')`).run(digest);
      db.prepare(`INSERT INTO automations(id,number,project_task_id,name,latest_digest,revision) VALUES ('auto-tie',1,NULL,'Tie test',?,1)`).run(digest);
      db.prepare(`INSERT INTO automation_versions(automation_id,digest,saved_at,saved_by,config,docs,parts,ai_uses,direct_fetch,review)
        VALUES ('auto-tie',?,?, '{"kind":"human"}','{}','{}','[]','{"named":{},"default":[]}',0,'{}')`).run(digest, sameAt);
      db.prepare(`INSERT INTO automation_runs(automation_id,number,digest,mode,trigger_kind,trigger_ref,state,at,last_at,finished_at)
        VALUES ('auto-tie',1,?,'live','schedule','r1','done',?,?,?)`).run(digest, sameAt, sameAt, sameAt);
      db.prepare(`INSERT INTO automation_runs(automation_id,number,digest,mode,trigger_kind,trigger_ref,state,at,last_at,finished_at)
        VALUES ('auto-tie',2,?,'live','schedule','r2','done',?,?,?)`).run(digest, sameAt, sameAt, sameAt);

      const projectRow = db.prepare(`SELECT id FROM tasks WHERE external_id = ?`).get(flow.project) as { id: string };
      db.prepare(`INSERT INTO agents(id,created_at) VALUES ('agent-tie',?)`).run(sameAt);
      // Insert T9, T10 (deleted), T11 with identical timestamps: lexicographical order is T10, T11, T9; numeric order is T9, T10, T11.
      for (const [num, lifecycle] of [[9, 'active'], [10, 'deleted'], [11, 'active']] as const) {
        const uuid = `task-tie-${num}`;
        const ext = `T${num}`;
        db.prepare(`INSERT INTO tasks(id,kind,number,parent_id,project_task_id,title,lifecycle,base_state,hold,user_requested,revision,created_at,updated_at)
          VALUES (?,'task',?,?,?, ?,?,'todo',0,0,1,?,?)`)
          .run(uuid, num, projectRow.id, projectRow.id, `Task ${num}`, lifecycle, sameAt, sameAt);
        const logId = `log-tie-${num}`;
        db.prepare(`INSERT INTO task_log(id,task_id,ordinal,entry) VALUES (?,?,0,?)`).run(logId, uuid, JSON.stringify({
          id: logId,
          kind: 'created',
          at: sameAt,
          actor: { kind: 'automation', runId: 'R99' },
          origin: { automationId: 'A1', revision: 1, runNumber: 1, digest, name: 'Tie test' },
        }));
        db.prepare(`INSERT INTO placements(id,task_id,agent_id,profile_key,responsible,revision,started_at) VALUES (?,?, 'agent-tie','codex',1,1,?)`)
          .run(`pl-tie-${num}`, ext, sameAt);
        db.prepare(`INSERT INTO requests(id,task_id,placement_id,placement_revision,task_hash,mode,body,purpose,author,submitted_at,delivery_state)
          VALUES (?,?,?,1,'h','continue','do work','instruction',?,?,'queued')`)
          .run(`req-tie-${num}`, ext, `pl-tie-${num}`, JSON.stringify({ kind: 'automation', automationId: 'A1', runNumber: 2, runId: 'R100' }), sameAt);
      }
    });

    assert.deepEqual(coordinatorCallTaskIds(control.connection, ['R99']), ['T9', 'T10', 'T11']);
    assert.deepEqual(coordinatorCallTaskIds(control.connection, ['R100']), ['T9', 'T10', 'T11']);

    const run1Rows = automationRunListTasks(control.connection, [['auto-tie', 1]], true);
    assert.deepEqual(run1Rows.map(r => ({ id: r.task_id, title: r.title, state: r.base_state, hold: r.hold })), [
      { id: 'T9', title: 'Task 9', state: 'todo', hold: 0 },
      { id: 'T10', title: null, state: null, hold: null },
      { id: 'T11', title: 'Task 11', state: 'todo', hold: 0 },
    ]);
    const run2Rows = automationRunListTasks(control.connection, [['auto-tie', 2]], false);
    assert.deepEqual(run2Rows.map(r => r.task_id), ['T9', 'T10', 'T11']);
  } finally {
    control.close();
  }
});
