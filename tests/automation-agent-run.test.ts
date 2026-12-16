import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import {
  automationAiUseSchema, automationProgramListResultSchema, automationProgramPreviewSchema, automationProgramRunReceiptSchema,
  automationProgramRunViewSchema, automationProgramSaveResultSchema, automationProgramViewResultSchema,
  type AutomationConfig,
} from '@alpacawork/contract/automation-program';
import { CLI_CONTRACT, CONTRACT_HEADER } from '@alpacawork/contract/client-contract';
import { RESTORE_HEADER } from '@alpacawork/contract/recovery';
import { isAutomationRun, isRunEnded } from '@alpacawork/contract/run';
import { migrateExistingDatabase, packagedMigrationFiles, standardMigrationHistorySQL } from '@alpacawork/db';
import { RunStore, computeAutomationDeadline } from '@alpacawork/runs';
import { executeAutomationAiRun } from '@alpacawork/backend/test-dist/automations/automation-ai-run.js';
import { PhaseClock, type AutomationTimingOptions } from '@alpacawork/backend/test-dist/automations/bundle-ipc.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { AUTOMATION_AI_PARALLEL } from '@alpacawork/backend/test-dist/runs/scheduler.js';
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

async function agentRunFixture(
  t: TestContext,
  options: { automationTiming?: AutomationTimingOptions; stub?: AutomationAiStubOptions } = {},
) {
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
    reply: 'Default stub reply', logPrompts: true, includeCodex: true, ...options.stub,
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
    ...(options.automationTiming ? { automationTiming: options.automationTiming } : {}),
  });

  const url = (command: string, query: Record<string, string> = {}) => {
    const target = new URL(`/api/commands/automation/${command}`, server!.url);
    target.search = new URLSearchParams(query).toString();
    return target;
  };
  const post = async (command: string, body: Record<string, unknown>) => {
    const res = await commandFetch(url(command), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const text = await res.text();
    assert.equal(res.status, 200, text);
    return JSON.parse(text);
  };
  const enable = async (name: string, config: AutomationConfig, body: string, under: string | null = flow.project) => {
    const created = automationProgramSaveResultSchema.parse(await post('new', {
      ...(under === null ? {} : { under }),
      name,
      files: [{ path: 'main.ts', source: `export const config = ${JSON.stringify(config)};\n${body}` }],
    }));
    const enabled = automationProgramViewResultSchema.parse(await post('enable', {
      automation: created.automation.id, expectedHash: created.automation.hash, acknowledgeReview: true,
    }));
    assert.equal(enabled.automation.enabled, true);
    return created.automation.id;
  };
  const runNow = async (automation: string, ref: string) => {
    const at = new Date().toISOString();
    const receipt = automationProgramRunReceiptSchema.parse(await post('run/now', {
      automation, syntheticEvent: { kind: 'schedule', ref, at, manual: true, scheduledAt: at },
    }));
    return receipt.run.number;
  };
  const finished = (automation: string, number: number) => waitFor(async () => {
    const res = await fetch(url('run/get', { automation, number: String(number) }));
    assert.equal(res.status, 200);
    const parsed = automationProgramRunViewSchema.parse(await res.json());
    return parsed.run.finishedAt ? parsed : undefined;
  }, `automation ${automation} run ${number} to settle`);

  const get = async (command: string, query: Record<string, string> = {}) => {
    const res = await commandFetch(url(command, query));
    const text = await res.text();
    assert.equal(res.status, 200, text);
    return JSON.parse(text);
  };
  return { ...flow, server, stub, url, get, post, enable, runNow, finished };
}

test('agent.run returns reply and runId, reports detail.phase on schema errors, queues in the 2-slot per-run gate, and stops on timeout/abort', { timeout: 30_000 }, async t => {
  const f = await agentRunFixture(t);
  const logDir = join(f.root, 'concurrency-log');
  const activeDir = join(f.root, 'concurrency-active');
  const hangGate = join(f.root, 'never-released-gate');
  const reportFile = join(f.root, 'flow-result.json');

  const automationId = await f.enable('Agent run flow', {
    on: scheduled,
    limits: { perDay: 10, aiCallsPerDay: 20 },
    uses: { ai: { codexRunner: { agent: 'codex', model: null, effort: null } } },
  }, `
    import { writeFileSync } from 'node:fs';
    /** Exercise agent.run replies, schema errors, pool queueing, and cancellation. */
    export async function run(_event, context) {
      const out = {};

      // 1. Default AI (ai omitted) returns { reply, runId }, readable via context.runs.get.
      out.plain = await context.agent.run({ prompt: 'Plain check' });
      out.plainRun = (await context.runs.get({ runId: out.plain.runId })).run;

      // 2. Non-Claude agent (codex) with schema matching returns parsed reply + runId.
      out.codex = await context.agent.run({
        ai: 'codexRunner',
        prompt: 'STUB_PLAN:' + JSON.stringify({ reply: JSON.stringify({ ok: true, count: 2 }) }),
        schema: context.z.object({ ok: context.z.boolean(), count: context.z.number() }),
      });

      // 3. Schema input error (>128 KiB) fails before launching AI with detail.phase === 'input'.
      try {
        await context.agent.run({ prompt: 'x'.repeat(140_000) });
      } catch (error) {
        out.inputError = { code: error.code, detail: error.detail };
      }

      // 4. Schema output mismatch fails after AI runs with detail.phase === 'output' and detail.runId, readable via runs.get.
      try {
        await context.agent.run({
          prompt: 'STUB_PLAN:' + JSON.stringify({ reply: '{"ok":"not-a-boolean"}' }),
          schema: context.z.object({ ok: context.z.boolean() }),
        });
      } catch (error) {
        out.outputError = { code: error.code, detail: error.detail };
        out.outputErrorRun = (await context.runs.get({ runId: error.detail.runId })).run;
      }

      // 5. Three concurrent agent.run calls share the 2-slot per-run gate and all succeed.
      out.concurrent = await Promise.all([1, 2, 3].map(id => context.agent.run({
        prompt: 'STUB_PLAN:' + JSON.stringify({
          id,
          delayMs: 350,
          activeDir: ${JSON.stringify(activeDir)},
          logDir: ${JSON.stringify(logDir)},
          reply: 'slot-' + id,
        }),
      })));

      // 6. timeoutMs stops a running AI Run and throws code === 'timeout' with detail.runId.
      try {
        await context.agent.run({
          prompt: 'STUB_PLAN:' + JSON.stringify({ gate: ${JSON.stringify(hangGate)} }),
        }, { timeoutMs: 800 });
      } catch (error) {
        out.timeoutError = { code: error.code, detail: error.detail };
      }

      // 7. abortSignal stops a running AI Run and throws code === 'aborted' with detail.runId.
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 800);
      try {
        await context.agent.run({
          prompt: 'STUB_PLAN:' + JSON.stringify({ gate: ${JSON.stringify(hangGate)} }),
        }, { abortSignal: controller.signal });
      } catch (error) {
        out.abortError = { code: error.code, detail: error.detail };
      }

      writeFileSync(${JSON.stringify(reportFile)}, JSON.stringify(out));
      return { summary: 'Flow checks completed' };
    }
  `);

  const runNumber = await f.runNow(automationId, 'flow-check');
  const settled = await f.finished(automationId, runNumber);
  assert.equal(settled.run.state, 'done', JSON.stringify(settled.run));

  const out = JSON.parse(readFileSync(reportFile, 'utf8'));
  assert.equal(out.plain.reply, 'Default stub reply');
  assert.match(out.plain.runId, /^R\d+$/);
  assert.equal(out.plainRun.id, out.plain.runId);
  assert.equal(out.plainRun.taskId, null);
  assert.deepEqual(out.plainRun.automation, { automationId, runNumber, kind: 'agent' });
  assert.equal(out.plainRun.reply, 'Default stub reply');
  assert.equal(out.plainRun.replyStatus, 'present');
  assert.deepEqual(out.codex.reply, { ok: true, count: 2 });
  assert.match(out.codex.runId, /^R\d+$/);

  assert.deepEqual(out.inputError, { code: 'invalid', detail: { phase: 'input' } });
  assert.equal(out.outputError.code, 'invalid');
  assert.equal(out.outputError.detail.phase, 'output');
  assert.match(out.outputError.detail.runId, /^R\d+$/);
  assert.equal(out.outputErrorRun.id, out.outputError.detail.runId);
  assert.deepEqual(out.outputErrorRun.automation, { automationId, runNumber, kind: 'agent' });
  assert.equal(out.outputErrorRun.reply, '{"ok":"not-a-boolean"}');

  assert.deepEqual(out.concurrent.map((item: { reply: string }) => item.reply), ['slot-1', 'slot-2', 'slot-3']);
  assert.equal(new Set(out.concurrent.map((item: { runId: string }) => item.runId)).size, 3);

  // Verify the 2-slot per-run concurrency bound from the real process timeline.
  const events = readFileSync(join(logDir, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line) as { event: 'start' | 'end'; id: number });
  let active = 0, maxActive = 0;
  for (const ev of events) {
    active += ev.event === 'start' ? 1 : -1;
    if (active > maxActive) maxActive = active;
  }
  assert.equal(active, 0);
  assert.ok(maxActive <= 2, `Expected at most 2 concurrent automation AI runs, saw ${maxActive}`);

  assert.equal(out.timeoutError.code, 'timeout');
  assert.match(out.timeoutError.detail.runId, /^R\d+$/);
  assert.equal(out.abortError.code, 'aborted');
  assert.match(out.abortError.detail.runId, /^R\d+$/);

  // Verify every created runId is recorded as an automation agent Run and stopped runs settled.
  const store = new RunStore(f.root, { busyTimeoutMs: 1_000 }, true);
  try {
    const plainRun = store.runtimeGet(out.plain.runId);
    assert.ok(plainRun && isAutomationRun(plainRun));
    assert.equal(plainRun.automation.kind, 'agent');
    assert.equal(plainRun.automation.automationId, automationId);
    assert.equal(plainRun.state, 'succeeded');

    const codexRun = store.runtimeGet(out.codex.runId);
    assert.ok(codexRun && isAutomationRun(codexRun));
    assert.equal(codexRun.agent, 'codex');
    assert.equal(codexRun.state, 'succeeded');

    const outputErrRun = store.runtimeGet(out.outputError.detail.runId);
    assert.ok(outputErrRun && isAutomationRun(outputErrRun) && outputErrRun.state === 'succeeded');

    for (const stoppedId of [out.timeoutError.detail.runId, out.abortError.detail.runId]) {
      const stoppedRun = store.runtimeGet(stoppedId);
      assert.ok(stoppedRun && isAutomationRun(stoppedRun));
      assert.ok(isRunEnded(stoppedRun.state), `Expected stopped run ${stoppedId} to end, saw ${stoppedRun.state}`);
    }
  } finally { store.close(); }

  // Global non-task automation omitting projectId rejects with detail.phase === 'input' before launching AI.
  const globalErrorFile = join(f.root, 'global-error.json');
  const globalId = await f.enable('Global missing project', { on: scheduled, limits: { perDay: 5 } }, `
    import { writeFileSync } from 'node:fs';
    /** Verify missing projectId fails with input phase. */
    export async function run(_event, context) {
      try {
        await context.agent.run({ prompt: 'No project' });
      } catch (error) {
        writeFileSync(${JSON.stringify(globalErrorFile)}, JSON.stringify({ code: error.code, detail: error.detail }));
      }
      return { summary: 'Checked global projectId' };
    }
  `, null);
  const globalRun = await f.finished(globalId, await f.runNow(globalId, 'global-check'));
  assert.equal(globalRun.run.state, 'done');
  assert.deepEqual(JSON.parse(readFileSync(globalErrorFile, 'utf8')), { code: 'invalid', detail: { phase: 'input' } });
});

test('agent.run AI can read within its project, is refused outside its project and on writes, and pre-enable review Run cannot read or write', { timeout: 30_000 }, async t => {
  const flowProbe = await agentRunFixture(t);
  const ownTask = await flowProbe.plan('Own project task for read/write probe');
  const ownTaskGetRes = await commandFetch(new URL(`/api/commands/task/get?task=${ownTask}`, flowProbe.server.url));
  assert.equal(ownTaskGetRes.status, 200);
  const ownTaskHash = ((await ownTaskGetRes.json()) as { task: { hash: string } }).task.hash;
  // Create a second active project with its own task to verify cross-project read isolation.
  const otherProjectRes = await commandFetch(new URL('/api/commands/task/new', flowProbe.server.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ parent: 'none', kind: 'project', color: '#39659b', title: 'Other project' }),
  });
  assert.equal(otherProjectRes.status, 200, await otherProjectRes.clone().text());
  const otherProject = ((await otherProjectRes.json()) as { task: { id: string } }).task.id;
  const otherTaskRes = await commandFetch(new URL('/api/commands/task/new', flowProbe.server.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ parent: otherProject, title: 'Other project secret task' }),
  });
  assert.equal(otherTaskRes.status, 200, await otherTaskRes.clone().text());
  const otherTask = ((await otherTaskRes.json()) as { task: { id: string } }).task.id;

  const beforeTaskCount = flowProbe.store(runs => Number(runs.connection.prepare('SELECT count(*) AS count FROM tasks').get()!.count));
  const beforeLogCount = flowProbe.store(runs => Number(runs.connection.prepare('SELECT count(*) AS count FROM task_log').get()!.count));
  const resultFile = join(flowProbe.root, 'security-result.json');

  const automationId = await flowProbe.enable('Read/write scope probe', { on: scheduled, limits: { perDay: 5 } }, `
    import { writeFileSync } from 'node:fs';
    /** Probe read and write boundaries for agent.run AI. */
    export async function run(_event, context) {
      const { reply, runId } = await context.agent.run({
        prompt: 'STUB_PLAN:' + JSON.stringify({
          probeWrite: [
            { name: 'readOwnTask', method: 'GET', path: '/api/commands/task/get?task=' + ${JSON.stringify(ownTask)} },
            { name: 'listOwnTasks', method: 'GET', path: '/api/commands/task/list' },
            { name: 'readOtherProjectTask', method: 'GET', path: '/api/commands/task/get?task=' + ${JSON.stringify(otherTask)} },
            { name: 'taskNew', method: 'POST', path: '/api/commands/task/new', body: { parent: ${JSON.stringify(flowProbe.project)}, title: 'Unauthorized task' } },
            { name: 'taskComment', method: 'POST', path: '/api/commands/task/comment', body: { task: ${JSON.stringify(ownTask)}, expectedTaskHash: ${JSON.stringify(ownTaskHash)}, title: 'Note', description: 'Unauthorized comment' } },
          ],
        }),
      });
      writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ runId, probe: JSON.parse(reply) }));
      return { summary: 'Probed read and write scope' };
    }
  `);

  const settled = await flowProbe.finished(automationId, await flowProbe.runNow(automationId, 'security-probe'));
  assert.equal(settled.run.state, 'done', JSON.stringify(settled.run));

  const { runId, probe } = JSON.parse(readFileSync(resultFile, 'utf8'));
  assert.match(runId, /^R\d+$/);
  assert.equal(probe.hasRunEnv, true, 'automation AI Run should receive ALPACAWORK_SERVER, ALPACAWORK_RUN, ALPACAWORK_RUN_TOKEN');

  // Reads within the agent.run project succeed with the Run credential and are refused when stripped.
  assert.equal(probe.results.readOwnTask.withRun.status, 200, JSON.stringify(probe.results.readOwnTask.withRun));
  assert.equal(probe.results.readOwnTask.withRun.body?.task?.id, ownTask);
  assert.equal(probe.results.readOwnTask.stripped.status, 403);

  assert.equal(probe.results.listOwnTasks.withRun.status, 200, JSON.stringify(probe.results.listOwnTasks.withRun));
  const listedIds = (probe.results.listOwnTasks.withRun.body?.tasks ?? []).map((item: { id: string }) => item.id);
  assert.ok(listedIds.includes(ownTask), 'own project task must appear in scoped task/list');
  assert.ok(!listedIds.includes(otherTask), 'other project task must not leak into scoped task/list');
  assert.equal(probe.results.listOwnTasks.stripped.status, 403);

  // Reading a task in another project is refused.
  assert.equal(probe.results.readOtherProjectTask.withRun.status, 403, JSON.stringify(probe.results.readOtherProjectTask.withRun));
  assert.equal(probe.results.readOtherProjectTask.withRun.body?.error?.code, 'forbidden');
  assert.equal(probe.results.readOtherProjectTask.stripped.status, 403);

  // Write operations are refused with both Run credential and stripped conversation claim.
  for (const name of ['taskNew', 'taskComment'] as const) {
    assert.equal(probe.results[name].withRun.status, 403, `${name} with Run credential must be refused`);
    assert.equal(probe.results[name].withRun.body?.error?.code, 'forbidden');
    assert.equal(probe.results[name].stripped.status, 403, `${name} with stripped conversation claim must be refused`);
    assert.equal(probe.results[name].stripped.body?.code ?? probe.results[name].stripped.body?.error?.code, 'forbidden');
  }

  const afterTaskCount = flowProbe.store(runs => Number(runs.connection.prepare('SELECT count(*) AS count FROM tasks').get()!.count));
  const afterLogCount = flowProbe.store(runs => Number(runs.connection.prepare('SELECT count(*) AS count FROM task_log').get()!.count));
  assert.equal(afterTaskCount, beforeTaskCount, 'no task may be created by agent.run AI');
  assert.equal(afterLogCount, beforeLogCount, 'no comment may be added by agent.run AI');

  // Verify pre-enable review runs through the standard automation Run path with projectId: null (refusing all reads & writes).
  const reviewProbeOutput = join(flowProbe.root, 'review-probe-result.json');
  const reviewFixture = await agentRunFixture(t, {
    stub: {
      reviewProbeFile: reviewProbeOutput,
      reviewProbePaths: [
        { name: 'readTaskList', method: 'GET', path: '/api/commands/task/list' },
        { name: 'writeTask', method: 'POST', path: '/api/commands/task/new', body: { parent: 'P1', title: 'Review write' } },
      ],
    },
  });
  const saved = automationProgramSaveResultSchema.parse(await reviewFixture.post('new', {
    under: reviewFixture.project,
    name: 'Review Run probe',
    files: [{ path: 'main.ts', source: `export const config = ${JSON.stringify({ on: scheduled, limits: { perDay: 5 } })};\n/** Do nothing. */\nexport function run() { return { summary: 'ok' }; }\n` }],
  }));
  await waitFor(async () => {
    const view = automationProgramViewResultSchema.parse(await reviewFixture.get('get', { automation: saved.automation.id }));
    return view.automation.latest.review.state === 'ok' ? view : undefined;
  }, 'pre-enable review Run to finish');
  const reviewProbe = JSON.parse(readFileSync(reviewProbeOutput, 'utf8'));
  assert.equal(reviewProbe.hasRunEnv, true);
  assert.equal(reviewProbe.results.readTaskList.withRun.status, 403, 'pre-enable review Run must not read alpacawork');
  assert.equal(reviewProbe.results.writeTask.withRun.status, 403, 'pre-enable review Run must not write alpacawork');

  const reviewStore = new RunStore(reviewFixture.root, { busyTimeoutMs: 1_000 }, true);
  try {
    const reviewRuns = reviewStore.connection.prepare(`SELECT id FROM runs WHERE json_extract(record,'$.role')='automation'`).all() as Array<{ id: number }>;
    const matched = reviewRuns
      .map(row => reviewStore.runtimeGet(`R${row.id}`))
      .find(run => run && isAutomationRun(run) && run.automation.automationId === saved.automation.id && run.automation.kind === 'review');
    assert.ok(matched && isAutomationRun(matched), 'pre-enable review must be recorded as an automation Run with kind: review');
    assert.equal(matched.automation.kind, 'review');
    assert.equal(matched.automation.runNumber, null);
    assert.equal(matched.automation.previewId, null);
    assert.equal(matched.automation.operationId, null);
    assert.equal(matched.automation.projectId, null);
    assert.equal(matched.state, 'succeeded');
  } finally { reviewStore.close(); }
});

test('migration 20261215200000_automation_agent_run renames ai.ask records and recreates partial indexes', async t => {
  const flow = await taskFlow(t);
  const root = join(flow.root, 'legacy-migrate');
  const dbDir = join(root, '.alpacawork');
  const dbPath = join(dbDir, 'alpacawork.sqlite');
  const digest = 'd'.repeat(64);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(dbDir, { recursive: true });
  const seed = new DatabaseSync(dbPath);
  try {
    seed.exec('PRAGMA foreign_keys = ON');
    seed.exec(standardMigrationHistorySQL('control'));
    const migrations = packagedMigrationFiles('control');
    const prior = migrations.filter(m => m.name !== '20261215200000_automation_agent_run');
    assert.ok(prior.length < migrations.length, 'expected 20261215200000_automation_agent_run migration to exist');
    for (const [index, m] of prior.entries()) {
      for (const statement of m.sql) seed.exec(statement);
      seed.prepare('INSERT INTO __drizzle_migrations(id, hash, created_at, name) VALUES (?, ?, ?, ?)')
        .run(index + 1, m.hash, m.folderMillis, m.name);
    }
    seed.exec('BEGIN');
    seed.exec('PRAGMA defer_foreign_keys = ON');
    seed.prepare(`INSERT INTO automation_bundles(digest,contract_version,files) VALUES (?,1,'[]')`).run(digest);
    const emptyDigest = 'e'.repeat(64);
    seed.prepare(`INSERT INTO automation_bundles(digest,contract_version,files) VALUES (?,1,'[]')`).run(emptyDigest);
    seed.prepare(`INSERT INTO automations(id,number,project_task_id,name,latest_digest,revision) VALUES ('a1',1,NULL,'Legacy',?,1)`).run(digest);
    seed.prepare(`INSERT INTO automations(id,number,project_task_id,name,latest_digest,revision) VALUES ('a2',2,NULL,'Empty',?,1)`).run(emptyDigest);
    seed.prepare(`INSERT INTO automation_versions(automation_id,digest,saved_at,saved_by,config,docs,parts,ai_uses,direct_fetch,review)
      VALUES ('a1',?,'2026-12-12T00:00:00Z','{"kind":"human"}','{}','{}','[]',
        '{"judge":["trigger.ai.ask","run.ai.ask"],"legacy":["ai.ask"],"worker":["tasks.create"]}',0,'{}')`).run(digest);
    seed.prepare(`INSERT INTO automation_versions(automation_id,digest,saved_at,saved_by,config,docs,parts,ai_uses,direct_fetch,review)
      VALUES ('a2',?,'2026-12-12T00:00:00Z','{"kind":"human"}','{}','{}','[]','{}',0,'{}')`).run(emptyDigest);
    seed.prepare(`INSERT INTO automation_runs(automation_id,number,digest,mode,trigger_kind,trigger_ref,state,at,last_at,finished_at,reason_kind)
      VALUES ('a1',1,?,'live','schedule','r1','skipped','2026-12-12T00:00:00Z','2026-12-12T00:00:00Z','2026-12-12T00:00:01Z','limit:ai.ask')`).run(digest);
    seed.prepare(`INSERT INTO automation_operations(id,automation_id,run_number,ordinal,name,at,local_day,workspace_day,outcome,call_id,trial)
      VALUES ('op1','a1',1,1,'ai.ask','2026-12-12T00:00:00Z','2026-12-12','2026-12-12','done','c1',0)`).run();
    seed.exec('COMMIT');
  } finally { seed.close(); }

  migrateExistingDatabase(dbPath, 'control', { busyTimeoutMs: 1000 });
  const migrated = new DatabaseSync(dbPath);
  try {
    const op = migrated.prepare('SELECT name FROM automation_operations WHERE id=?').get('op1') as { name: string };
    assert.equal(op.name, 'agent.run');
    const run = migrated.prepare('SELECT reason_kind FROM automation_runs WHERE automation_id=? AND number=1').get('a1') as { reason_kind: string };
    assert.equal(run.reason_kind, 'limit:agent.run');
    const ver = migrated.prepare('SELECT ai_uses FROM automation_versions WHERE automation_id=?').get('a1') as { ai_uses: string };
    const parsedUses = JSON.parse(ver.ai_uses) as { named: Record<string, string[]>; default: string[] };
    assert.deepEqual(parsedUses, {
      named: {
        judge: ['trigger.agent.run', 'run.agent.run'],
        legacy: ['agent.run'],
        worker: ['tasks.createAndRequest'],
      },
      default: [],
    });
    for (const uses of Object.values(parsedUses.named)) {
      for (const use of uses) automationAiUseSchema.parse(use);
    }
    const emptyVer = migrated.prepare('SELECT ai_uses FROM automation_versions WHERE automation_id=?').get('a2') as { ai_uses: string };
    assert.deepEqual(JSON.parse(emptyVer.ai_uses), { named: {}, default: [] });
    const indexes = migrated.prepare(
      `SELECT name, sql FROM sqlite_master WHERE type='index' AND name IN (
        'automation_ai_cost',
        'automation_operations_local_day',
        'automation_task_origin',
        'task_log_automation_run',
        'requests_automation_run',
        'requests_automation_actor_run'
      ) ORDER BY name`,
    ).all() as { name: string; sql: string }[];
    assert.equal(indexes.length, 6);
    assert.deepEqual(migrated.prepare('PRAGMA integrity_check').all().map(r => r.integrity_check), ['ok']);
    assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(), []);
    assert.match(indexes.find(row => row.name === 'automation_ai_cost')!.sql, /"?name"? IN \('agent\.run',\s*'coordinator\.run'\)/);
    assert.match(
      indexes.find(row => row.name === 'automation_operations_local_day')!.sql,
      /\bWHERE\s+"?preview_id"?\s+IS\s+NULL\s+AND\s+"?trial"?\s*=\s*0\s*$/i,
    );
    for (const idx of indexes.filter(row => row.name === 'requests_automation_run' || row.name === 'requests_automation_actor_run')) {
      assert.match(idx.sql, /"task_id",\s*"submitted_at"/);
    }
  } finally { migrated.close(); }
});

/** Helper: occupy all workspace automation AI slots until `gateFile` is created, then return a cleanup stopper. */
async function fillAutomationAiPool(
  f: Awaited<ReturnType<typeof agentRunFixture>>,
  gateFile: string,
): Promise<{ blockerRuns: Array<{ id: string; number: number }> }> {
  const perBlocker = 2;
  const blockerCount = Math.ceil(AUTOMATION_AI_PARALLEL / perBlocker);
  const blockerRuns: Array<{ id: string; number: number }> = [];
  let remaining = AUTOMATION_AI_PARALLEL;
  for (let i = 0; i < blockerCount; i++) {
    const count = Math.min(perBlocker, remaining);
    remaining -= count;
    const id = await f.enable(`Pool blocker ${i + 1}`, {
      on: scheduled,
      limits: { perDay: 10, aiCallsPerDay: 10 },
    }, `
      /** Occupy automation AI slots until the gate file appears. */
      export async function run(_event, context) {
        await Promise.all(Array.from({ length: ${count} }, (_, idx) => context.agent.run({
          prompt: 'STUB_PLAN:' + JSON.stringify({ gate: ${JSON.stringify(gateFile)}, reply: 'blocker-' + idx }),
        })));
        return { summary: 'Released blockers' };
      }
    `);
    const number = await f.runNow(id, `block-${i + 1}`);
    blockerRuns.push({ id, number });
  }
  const blockerIds = new Set(blockerRuns.map(b => b.id));
  await waitFor(() => {
    const store = new RunStore(f.root, { busyTimeoutMs: 1_000 }, true);
    try {
      const running = store.readUnfinished().filter(run =>
        isAutomationRun(run) && blockerIds.has(run.automation.automationId) && run.automation.projectId !== null && run.state === 'running');
      return running.length >= AUTOMATION_AI_PARALLEL ? running.length : undefined;
    } finally { store.close(); }
  }, `all ${AUTOMATION_AI_PARALLEL} automation AI slots to become running`);
  return { blockerRuns };
}

test('Trigger calling agent.run pauses PhaseClock while waiting for a full pool, then resets PhaseClock for the run phase', { timeout: 30_000 }, async t => {
  const triggerMs = 1_200;
  const phaseMarginMs = 400; // Post-wait trigger call has ~800 ms to run via the single test timing override.
  const holdFullMs = 1_500; // Deliberately exceeds triggerMs so an unpaused parent or child clock must time out.
  const runCallDelayMs = 1_000; // Exceeds triggerMs - phaseMarginMs (800 ms), so it only succeeds if PhaseClock reset for run().
  const f = await agentRunFixture(t, {
    automationTiming: { triggerMs, phaseMarginMs },
  });
  const gateFile = join(f.root, 'pool-release-gate');
  // Create & enable waiter before saturating the pool because automation/new waits for pre-enable review on the same pool.
  const waiterId = await f.enable('Trigger waiter', {
    on: scheduled,
    limits: { perDay: 10, aiCallsPerDay: 10, timeoutMinutes: 1 },
  }, `
    /** Call agent.run inside trigger while the workspace AI pool is saturated. */
    export async function trigger(_event, context) {
      const { reply } = await context.agent.run({
        prompt: 'STUB_PLAN:' + JSON.stringify({ reply: 'approved-after-wait' }),
      });
      return { run: true, reason: 'Trigger got: ' + reply };
    }
    /** Run agent.run under the reset run-phase PhaseClock budget. */
    export async function run(_event, context) {
      const { reply } = await context.agent.run({
        prompt: 'STUB_PLAN:' + JSON.stringify({ delayMs: ${runCallDelayMs}, reply: 'ran-under-run-clock' }),
      });
      return { summary: 'Completed: ' + reply };
    }
  `);
  const { blockerRuns } = await fillAutomationAiPool(f, gateFile);

  const waiterNumber = await f.runNow(waiterId, 'wait-while-full');
  // Confirm the trigger's automation AI Run is actually queued behind the saturated pool.
  await waitFor(() => {
    const store = new RunStore(f.root, { busyTimeoutMs: 1_000 }, true);
    try {
      const queued = store.readUnfinished().find(run =>
        isAutomationRun(run) && run.automation.automationId === waiterId && run.state === 'queued');
      return queued?.id;
    } finally { store.close(); }
  }, 'trigger agent.run to enter queued state');

  await delay(holdFullMs);
  writeFileSync(gateFile, 'go');

  const settled = await f.finished(waiterId, waiterNumber);
  assert.equal(settled.run.state, 'done', JSON.stringify(settled.run));
  assert.equal(settled.run.trigger?.reason, 'Trigger got: approved-after-wait');
  assert.equal(settled.run.summary, 'Completed: ran-under-run-clock');

  for (const blocker of blockerRuns) {
    const done = await f.finished(blocker.id, blocker.number);
    assert.equal(done.run.state, 'done');
  }
});

test('agent.run enforces explicit timeoutMs including wait via Run-layer deadline, and caps both omitted and oversized timeoutMs at the phase margin before deadline', { timeout: 30_000 }, async t => {
  const f = await agentRunFixture(t, {
    automationTiming: { triggerMs: 2_300, phaseMarginMs: 1_500 },
  });
  const poolGate = join(f.root, 'saturated-pool-gate');
  const hangGate = join(f.root, 'hang-after-start-gate');
  const waitResultsFile = join(f.root, 'wait-timeout-results.json');
  const graceResultFile = join(f.root, 'grace-timeout-result.json');
  const cappedResultFile = join(f.root, 'capped-timeout-result.json');

  // 1. While the workspace pool (4 slots) is saturated, explicit timeoutMs counts queue wait and fails with timeout and no runId.
  const queueTimeoutId = await f.enable('Queue wait timeouts', {
    on: scheduled,
    limits: { perDay: 10, aiCallsPerDay: 10 },
  }, `
    import { writeFileSync } from 'node:fs';
    /** Verify explicit timeoutMs counts queue wait and settles via Run-layer deadline. */
    export async function run(_event, context) {
      const results = {};
      const t0 = Date.now();
      try {
        await context.agent.run({ prompt: 'Wait hits explicit timeoutMs' }, { timeoutMs: 250 });
      } catch (error) {
        results.explicitShort = { code: error.code, detail: error.detail, elapsedMs: Date.now() - t0 };
      }
      writeFileSync(${JSON.stringify(waitResultsFile)}, JSON.stringify(results));
      return { summary: 'Checked queue wait timeout' };
    }
  `);
  const { blockerRuns } = await fillAutomationAiPool(f, poolGate);

  const queueRun = await f.finished(queueTimeoutId, await f.runNow(queueTimeoutId, 'queue-timeout-check'));
  assert.equal(queueRun.run.state, 'done', JSON.stringify(queueRun.run));
  const waitResults = JSON.parse(readFileSync(waitResultsFile, 'utf8'));
  assert.equal(waitResults.explicitShort.code, 'timeout');
  assert.equal(waitResults.explicitShort.detail, null);
  assert.ok(waitResults.explicitShort.elapsedMs >= 200, `expected >= 200ms, got ${waitResults.explicitShort.elapsedMs}`);

  // Release pool blockers before testing post-start remaining-time grace timeout.
  writeFileSync(poolGate, 'release');
  for (const blocker of blockerRuns) {
    const done = await f.finished(blocker.id, blocker.number);
    assert.equal(done.run.state, 'done');
  }

  // 2. With timeoutMs omitted, a hanging AI times out 5 s before Trigger's limit so trigger can catch and settle.
  const graceId = await f.enable('Omitted timeoutMs grace', {
    on: scheduled,
    limits: { perDay: 10, aiCallsPerDay: 10 },
  }, `
    import { writeFileSync } from 'node:fs';
    /** Catch pre-deadline timeout before trigger itself expires. */
    export async function trigger(_event, context) {
      try {
        await context.agent.run({
          prompt: 'STUB_PLAN:' + JSON.stringify({ gate: ${JSON.stringify(hangGate)} }),
        });
        return { run: true, reason: 'unexpected success' };
      } catch (error) {
        writeFileSync(${JSON.stringify(graceResultFile)}, JSON.stringify({ code: error.code, detail: error.detail }));
        return { run: false, reason: 'caught:' + error.code };
      }
    }
    /** Unused when trigger catches timeout and skips. */
    export async function run() { return { summary: 'unreachable' }; }
  `);

  const graceRun = await f.finished(graceId, await f.runNow(graceId, 'grace-timeout-check'));
  assert.equal(graceRun.run.state, 'skipped', JSON.stringify(graceRun.run));
  assert.equal(graceRun.run.trigger?.reason, 'caught:timeout');
  const graceResult = JSON.parse(readFileSync(graceResultFile, 'utf8'));
  assert.equal(graceResult.code, 'timeout');
  assert.match(graceResult.detail.runId, /^R\d+$/);

  // 3. Explicit timeoutMs longer than remaining phase time is also capped at remaining - 5 s (same as tasks.wait).
  const cappedId = await f.enable('Oversized timeoutMs cap', {
    on: scheduled,
    limits: { perDay: 10, aiCallsPerDay: 10 },
  }, `
    import { writeFileSync } from 'node:fs';
    /** Verify oversized timeoutMs caps at 5 s before trigger deadline. */
    export async function trigger(_event, context) {
      const t0 = Date.now();
      try {
        await context.agent.run({
          prompt: 'STUB_PLAN:' + JSON.stringify({ gate: ${JSON.stringify(hangGate)} }),
        }, { timeoutMs: 30_000 });
        return { run: true, reason: 'unexpected success' };
      } catch (error) {
        writeFileSync(${JSON.stringify(cappedResultFile)}, JSON.stringify({
          code: error.code, detail: error.detail, elapsedMs: Date.now() - t0,
        }));
        return { run: false, reason: 'caught:' + error.code };
      }
    }
    /** Unused when trigger catches timeout and skips. */
    export async function run() { return { summary: 'unreachable' }; }
  `);

  const cappedRun = await f.finished(cappedId, await f.runNow(cappedId, 'capped-timeout-check'));
  assert.equal(cappedRun.run.state, 'skipped', JSON.stringify(cappedRun.run));
  assert.equal(cappedRun.run.trigger?.reason, 'caught:timeout');
  const cappedResult = JSON.parse(readFileSync(cappedResultFile, 'utf8'));
  assert.equal(cappedResult.code, 'timeout');
  assert.match(cappedResult.detail.runId, /^R\d+$/);
  assert.ok(cappedResult.elapsedMs < 3_500, `Expected oversized timeoutMs to cap at remaining - 5 s, got ${cappedResult.elapsedMs}ms`);
});

test('agent.run through HTTP automation/operate shares the same PhaseClock and enforces timeoutMs', { timeout: 30_000 }, async t => {
  const triggerMs = 1_200;
  const phaseMarginMs = 400;
  const holdFullMs = 1_500; // Exceeds triggerMs so HTTP automation/operate must pause the same PhaseClock.
  const f = await agentRunFixture(t, {
    automationTiming: { triggerMs, phaseMarginMs },
  });
  const gateFile = join(f.root, 'http-operate-pool-gate');
  const resultFile = join(f.root, 'http-operate-result.json');

  const waiterId = await f.enable('HTTP operate clock waiter', {
    on: scheduled,
    limits: { perDay: 10, aiCallsPerDay: 10 },
  }, `
    import { writeFileSync } from 'node:fs';
    const callOperate = async (input, timeoutMs) => {
      const res = await fetch(new URL('/api/commands/automation/operate', process.env.ALPACAWORK_SERVER), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Alpacawork-Program ' + process.env.ALPACAWORK_PROGRAM_TOKEN,
          'x-alpacawork-client': 'cli',
          ${JSON.stringify(CONTRACT_HEADER)}: ${JSON.stringify(String(CLI_CONTRACT))},
          ${JSON.stringify(RESTORE_HEADER)}: process.env.ALPACAWORK_PROGRAM_RESTORE_ID,
          'x-alpacawork-op-id': 'http-op-' + Math.random().toString(36).slice(2),
        },
        body: JSON.stringify({ operation: 'agent.run', input, ...(timeoutMs === undefined ? {} : { timeoutMs }) }),
      });
      return { status: res.status, body: await res.json() };
    };
    /** Call agent.run via HTTP automation/operate while the pool is saturated. */
    export async function trigger() {
      const timedOut = await callOperate({ prompt: 'Short timeout via HTTP operate' }, 180);
      const ok = await callOperate({ prompt: 'STUB_PLAN:' + JSON.stringify({ reply: 'http-ok' }) });
      writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ timedOut, ok }));
      return { run: true, reason: 'HTTP operate got: ' + (ok.body?.reply ?? 'none') };
    }
    /** Finish once trigger succeeds. */
    export async function run() {
      return { summary: 'HTTP operate passed' };
    }
  `);
  const { blockerRuns } = await fillAutomationAiPool(f, gateFile);

  const waiterNumber = await f.runNow(waiterId, 'http-operate-wait');
  // Wait for the second (non-timed-out) HTTP agent.run to enter queued state after the 180ms timeout completes.
  await waitFor(() => {
    const store = new RunStore(f.root, { busyTimeoutMs: 1_000 }, true);
    try {
      const queued = store.readUnfinished().find(run =>
        isAutomationRun(run) && run.automation.automationId === waiterId && run.automation.projectId !== null && run.state === 'queued');
      return queued?.id;
    } finally { store.close(); }
  }, 'HTTP automation/operate agent.run to enter queued state');

  await delay(holdFullMs);
  writeFileSync(gateFile, 'go');

  const settled = await f.finished(waiterId, waiterNumber);
  assert.equal(settled.run.state, 'done', JSON.stringify(settled.run));
  assert.equal(settled.run.trigger?.reason, 'HTTP operate got: http-ok');

  const out = JSON.parse(readFileSync(resultFile, 'utf8'));
  assert.notEqual(out.timedOut.status, 200, 'explicit timeoutMs via HTTP automation/operate must time out');
  assert.equal(out.ok.status, 200, JSON.stringify(out.ok));
  assert.equal(out.ok.body?.reply, 'http-ok');

  for (const blocker of blockerRuns) {
    assert.equal((await f.finished(blocker.id, blocker.number)).run.state, 'done');
  }
});

test('per-run 2-slot gate delays creating the 3rd Run until a slot frees, avoiding the 60s workspace queue-wait cap', { timeout: 25_000 }, async t => {
  const f = await agentRunFixture(t);
  const gateFile = join(f.root, 'per-run-gate-release');
  const resultFile = join(f.root, 'per-run-gate-result.json');

  const id = await f.enable('Per-run gate queue', { on: scheduled, limits: { perDay: 5, aiCallsPerDay: 10 } }, `
    import { writeFileSync } from 'node:fs';
    /** Launch 3 parallel calls; the 3rd waits at the per-run gate. */
    export async function run(_event, context) {
      const replies = await Promise.all([1, 2, 3].map(n => context.agent.run({
        prompt: 'STUB_PLAN:' + JSON.stringify({
          ...(n <= 2 ? { gate: ${JSON.stringify(gateFile)} } : { delayMs: 50 }),
          reply: 'item-' + n,
        }),
      }, n === 3 ? { timeoutMs: 8_000 } : undefined)));
      writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify(replies));
      return { summary: 'All 3 succeeded' };
    }
  `);

  const runNumber = await f.runNow(id, 'per-run-gate');
  await waitFor(() => {
    const store = new RunStore(f.root, { busyTimeoutMs: 1_000 }, true);
    try {
      const active = store.readUnfinished().filter(run =>
        isAutomationRun(run) && run.automation.automationId === id && run.automation.projectId !== null);
      return active.filter(run => run.state === 'running').length === 2 ? active : undefined;
    } finally { store.close(); }
  }, 'first two per-run agent.run calls to become running');

  // While the first two calls are running, the 3rd call must NOT have created a queued Run yet (so no 60s queue-wait clock starts).
  const midStore = new RunStore(f.root, { busyTimeoutMs: 1_000 }, true);
  try {
    const midRuns = midStore.readUnfinished().filter(run =>
      isAutomationRun(run) && run.automation.automationId === id && run.automation.projectId !== null);
    assert.equal(midRuns.length, 2, `Expected only 2 Runs while 3rd waits at per-run gate, saw ${midRuns.length}`);
  } finally { midStore.close(); }

  await delay(450);
  writeFileSync(gateFile, 'release');
  const settled = await f.finished(id, runNumber);
  assert.equal(settled.run.state, 'done', JSON.stringify(settled.run));
  const replies = JSON.parse(readFileSync(resultFile, 'utf8')) as Array<{ reply: string; runId: string }>;
  assert.deepEqual(replies.map(r => r.reply), ['item-1', 'item-2', 'item-3']);
  // Explicit timeoutMs counts time spent waiting at the per-run gate: Run deadlineAt must be reduced by the wait.
  const afterStore = new RunStore(f.root, { busyTimeoutMs: 1_000 }, true);
  try {
    const thirdRun = afterStore.runtimeGet(replies[2]!.runId);
    assert.ok(thirdRun && isAutomationRun(thirdRun));
    const budgetMs = Date.parse(thirdRun.automation.deadlineAt) - Date.parse(thirdRun.created_at);
    assert.ok(budgetMs < 7_700, `Expected per-run gate wait to be subtracted from explicit 8000ms timeoutMs, saw ${budgetMs}ms`);
  } finally { afterStore.close(); }
});

test('unsaved preview refuses agent.run targeting another project and records own-project Runs with previewId only', { timeout: 25_000 }, async t => {
  const f = await agentRunFixture(t);
  const otherProjectRes = await commandFetch(new URL('/api/commands/task/new', f.server.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ parent: 'none', kind: 'project', color: '#39659b', title: 'Preview other project' }),
  });
  assert.equal(otherProjectRes.status, 200, await otherProjectRes.clone().text());
  const otherProject = ((await otherProjectRes.json()) as { task: { id: string } }).task.id;
  const resultFile = join(f.root, 'preview-cross-project.json');
  const at = new Date().toISOString();

  const rawPreview = await f.post('preview', {
    under: f.project,
    run: true,
    files: [{
      path: 'main.ts',
      source: `
        import { writeFileSync } from 'node:fs';
        export const config = ${JSON.stringify({ on: scheduled, limits: { perDay: 5 } })};
        /** Attempt cross-project and own-project agent.run in an unsaved preview. */
        export async function run(_event, context) {
          let crossCode = null;
          try {
            await context.agent.run({ projectId: ${JSON.stringify(otherProject)}, prompt: 'Cross-project' });
          } catch (error) {
            crossCode = error.code;
          }
          const own = await context.agent.run({ prompt: 'STUB_PLAN:' + JSON.stringify({ reply: 'preview-ok' }) });
          writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ crossCode, own }));
          return { summary: 'Checked preview scope' };
        }
      `,
    }],
    syntheticEvent: { kind: 'schedule', ref: 'preview-scope', at, manual: true, scheduledAt: at },
  });
  const preview = automationProgramPreviewSchema.parse(rawPreview.preview);

  assert.equal(preview.outcome.state, 'done', JSON.stringify(preview));
  const previewOut = JSON.parse(readFileSync(resultFile, 'utf8')) as { crossCode: string; own: { reply: string; runId: string } };
  assert.equal(previewOut.crossCode, 'forbidden');
  assert.equal(previewOut.own.reply, 'preview-ok');

  const store = new RunStore(f.root, { busyTimeoutMs: 1_000 }, true);
  try {
    const previewRun = store.runtimeGet(previewOut.own.runId);
    assert.ok(previewRun && isAutomationRun(previewRun));
    assert.equal(previewRun.automation.automationId, null);
    assert.equal(previewRun.automation.runNumber, null);
    assert.ok(typeof previewRun.automation.previewId === 'string' && previewRun.automation.previewId.length > 0);
    assert.equal(previewRun.automation.projectId, f.project);
  } finally { store.close(); }
});

test('agent.run reports detail.reason on failed Run, exposes default AI in facts.ai, stops Run on post-create throw, and preserves paused PhaseClock on reset', { timeout: 25_000 }, async t => {
  const f = await agentRunFixture(t);
  const errorFile = join(f.root, 'failed-run-reason.json');

  // 1. Default AI (name: null) coexists without colliding with a user-declared AI alias named "default",
  // and failed Run includes detail.reason.
  const created = automationProgramSaveResultSchema.parse(await f.post('new', {
    under: f.project,
    name: 'Default AI and failure reason',
    files: [{
      path: 'main.ts',
      source: `
        import { writeFileSync } from 'node:fs';
        export const config = ${JSON.stringify({
          on: scheduled,
          limits: { perDay: 5 },
          uses: { ai: { default: { agent: 'codex', model: null, effort: null } } },
        })};
        /** Run default AI and capture temporary failure reason. */
        export async function run(_event, context) {
          if (false) await context.agent.run({ ai: 'default', prompt: 'Named alias' });
          try {
            await context.agent.run({ prompt: 'STUB_PLAN:' + JSON.stringify({ exitCode: 1 }) });
          } catch (error) {
            writeFileSync(${JSON.stringify(errorFile)}, JSON.stringify({ code: error.code, detail: error.detail }));
          }
          return { summary: 'Captured failure' };
        }
      `,
    }],
  }));
  const namedDefaultRow = created.automation.latest.facts.ai.find(row => row.name === 'default');
  assert.ok(namedDefaultRow, `expected user alias "default" row, got ${JSON.stringify(created.automation.latest.facts.ai)}`);
  assert.equal(namedDefaultRow.agent, 'codex');
  assert.deepEqual(namedDefaultRow.uses, ['run.agent.run']);
  const defaultAiRow = created.automation.latest.facts.ai.find(row => row.name === null);
  assert.ok(defaultAiRow, `expected workspace default AI row (name: null) in facts.ai, got ${JSON.stringify(created.automation.latest.facts.ai)}`);
  assert.equal('default' in defaultAiRow, false);
  assert.equal(defaultAiRow.agent, 'claude');
  assert.equal(defaultAiRow.model, 'haiku');
  assert.equal(defaultAiRow.effort, 'low');
  assert.deepEqual(defaultAiRow.uses, ['run.agent.run']);

  const listed = automationProgramListResultSchema.parse(await f.get('list', { under: f.project }));
  const listedRow = listed.automations.find(item => item.id === created.automation.id);
  assert.equal(listedRow?.latest.hasAi, true);

  await f.post('enable', {
    automation: created.automation.id, expectedHash: created.automation.hash, acknowledgeReview: true,
  });
  const settled = await f.finished(created.automation.id, await f.runNow(created.automation.id, 'fail-reason'));
  assert.equal(settled.run.state, 'done', JSON.stringify(settled.run));
  const failOut = JSON.parse(readFileSync(errorFile, 'utf8'));
  assert.equal(failOut.code, 'temporary');
  assert.match(failOut.detail.runId, /^R\d+$/);
  assert.equal(typeof failOut.detail.reason, 'string');
  assert.ok(failOut.detail.reason.length > 0);

  // 2. executeAutomationAiRun stops its created Run if an exception occurs after creation.
  let createdRunId: string | null = null;
  await assert.rejects(
    executeAutomationAiRun(f.root, {
      agent: 'claude',
      launch: { adapter: 'claude', argv: ['claude'], path: process.env.PATH ?? '', values: { model: 'haiku', effort: 'low' }, env: [] },
      automation: {
        automationId: created.automation.id,
        runNumber: 1,
        previewId: null,
        operationId: 'post-create-throw',
        kind: 'agent',
        projectId: f.project,
        deadlineAt: computeAutomationDeadline(Date.now(), { timeoutMs: 5_000 }),
      },
      prompt: 'STUB_PLAN:' + JSON.stringify({ delayMs: 200, reply: 'never' }),
      signal: new AbortController().signal,
      onStarted: () => { throw new Error('boom-after-create'); },
      remainingMs: () => 5_000,
    }),
    /boom-after-create/,
  );
  const store = new RunStore(f.root, { busyTimeoutMs: 1_000 }, true);
  try {
    const row = store.connection.prepare(
      `SELECT id FROM runs WHERE json_extract(record,'$.role')='automation' AND json_extract(record,'$.automation.operationId')='post-create-throw'`,
    ).get() as { id: number } | undefined;
    assert.ok(row, 'expected automation Run to be created before throw');
    createdRunId = `R${row.id}`;
    const run = store.runtimeGet(createdRunId);
    assert.ok(run && isRunEnded(run.state), `expected Run ${createdRunId} to be stopped on post-create throw, saw ${run?.state}`);
  } finally { store.close(); }

  // 3. PhaseClock keeps paused state across reset() and emits the paused snapshot.
  const clock = new PhaseClock();
  clock.attach({ onExpire: () => {} });
  clock.reset(5_000);
  const release = clock.handle().hold();
  const next = clock.reset(60_000);
  assert.equal(next.state, 'paused');
  assert.equal(next.remainingMs, 60_000);
  assert.equal(clock.snapshot().state, 'paused');
  assert.equal(clock.snapshot().remainingMs, 60_000);
  release();
  assert.equal(clock.snapshot().state, 'running');
  clock.stop();
});

test('migration 20261215200000_automation_agent_run backfills missing descriptionTruncated on legacy task events so automation run get succeeds', async t => {
  const flow = await taskFlow(t);
  const root = join(flow.root, 'legacy-event-migrate');
  const dbDir = join(root, '.alpacawork');
  const dbPath = join(dbDir, 'alpacawork.sqlite');
  const digest = 'f'.repeat(64);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(dbDir, { recursive: true });
  writeFileSync(join(root, 'config.yaml'), stringify({ limits: { automatic_per_placement: 0 }, agents: {} }));
  const seed = new DatabaseSync(dbPath);
  try {
    seed.exec('PRAGMA foreign_keys = ON');
    seed.exec(standardMigrationHistorySQL('control'));
    const migrations = packagedMigrationFiles('control');
    const prior = migrations.filter(m => m.name !== '20261215200000_automation_agent_run');
    for (const [index, m] of prior.entries()) {
      for (const statement of m.sql) seed.exec(statement);
      seed.prepare('INSERT INTO __drizzle_migrations(id, hash, created_at, name) VALUES (?, ?, ?, ?)')
        .run(index + 1, m.hash, m.folderMillis, m.name);
    }
    seed.exec('BEGIN');
    seed.exec('PRAGMA defer_foreign_keys = ON');
    seed.prepare(`INSERT INTO automation_bundles(digest,contract_version,files) VALUES (?,2,'[]')`).run(digest);
    seed.prepare(`INSERT INTO automations(id,number,project_task_id,name,latest_digest,revision) VALUES ('a1',1,NULL,'Legacy A1',?,1)`).run(digest);
    seed.prepare(`INSERT INTO automation_versions(automation_id,digest,saved_at,saved_by,config,docs,parts,ai_uses,direct_fetch,review)
      VALUES ('a1',?,'2026-12-12T00:00:00Z','{"kind":"human"}','{}','{}','[]','{}',0,'{}')`).run(digest);
    const taskObj = { id: 'T1', title: 'Sample', state: 'doing', userRequested: true, origin: null };
    const legacyMissing = {
      kind: 'task.message', ref: 'm-1', at: '2026-12-12T00:00:00Z', manual: false,
      task: taskObj, title: 'Instruction', description: 'Legacy instruction without descriptionTruncated',
      by: 'human', type: 'instruction', role: 'user',
    };
    const alreadyTruncated = { ...legacyMissing, ref: 'm-2', descriptionTruncated: true };
    const scheduleEvent = {
      kind: 'schedule', ref: '2026-12-12T03:00:00Z', at: '2026-12-12T03:00:00Z', manual: false,
      scheduledAt: '2026-12-12T03:00:00Z',
    };
    for (const [num, kind, ref, event] of [
      [1, 'task.message', 'm-1', legacyMissing],
      [2, 'task.message', 'm-2', alreadyTruncated],
      [3, 'schedule', '2026-12-12T03:00:00Z', scheduleEvent],
    ] as const) {
      seed.prepare(`INSERT INTO automation_runs(automation_id,number,digest,mode,trigger_kind,trigger_ref,state,at,last_at,finished_at)
        VALUES ('a1',?,?,'live',?,?,'done','2026-12-12T00:00:00Z','2026-12-12T00:00:00Z','2026-12-12T00:00:01Z')`).run(num, digest, kind, ref);
      seed.prepare(`INSERT INTO automation_run_data(automation_id,run_number,event,saved_at)
        VALUES ('a1',?,?,'2026-12-12T00:00:00Z')`).run(num, JSON.stringify(event));
    }
    seed.prepare(`INSERT INTO automation_previews(id,project_task_id,automation_id,digest,event,at)
      VALUES ('p1',NULL,'a1',?,?,'2026-12-12T00:00:00Z')`).run(digest, JSON.stringify(legacyMissing));
    seed.exec('COMMIT');
  } finally { seed.close(); }

  migrateExistingDatabase(dbPath, 'control', { busyTimeoutMs: 1000 });

  const dbCheck = new DatabaseSync(dbPath);
  try {
    const previewRow = dbCheck.prepare('SELECT event FROM automation_previews WHERE id=?').get('p1') as { event: string };
    assert.equal(JSON.parse(previewRow.event).descriptionTruncated, false);
  } finally { dbCheck.close(); }

  const server = await startServer(root, 0, { hostSource: { supported: false, platform: 'test' } });
  try {
    const readRun = async (number: number) => {
      const url = new URL('/api/commands/automation/run/get', server.url);
      url.search = new URLSearchParams({ automation: 'A1', number: String(number) }).toString();
      const res = await fetch(url);
      assert.equal(res.status, 200, await res.clone().text());
      return automationProgramRunViewSchema.parse(await res.json());
    };
    const r1 = await readRun(1);
    assert.ok(r1.event && r1.event.kind === 'task.message');
    assert.equal(r1.event.descriptionTruncated, false);

    const r2 = await readRun(2);
    assert.ok(r2.event && r2.event.kind === 'task.message');
    assert.equal(r2.event.descriptionTruncated, true);

    const r3 = await readRun(3);
    assert.ok(r3.event && r3.event.kind === 'schedule');
    assert.equal('descriptionTruncated' in r3.event, false);
  } finally { await server.close(); }
});
