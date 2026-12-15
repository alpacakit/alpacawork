import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import {
  automationProgramRunReceiptSchema, automationProgramRunViewSchema, automationProgramSaveResultSchema,
  automationProgramViewResultSchema, type AutomationConfig,
} from '@alpacawork/contract/automation-program';
import { isAutomationRun, isRunEnded } from '@alpacawork/contract/run';
import { migrateExistingDatabase, packagedMigrationFiles, standardMigrationHistorySQL } from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { AUTOMATION_AI_PARALLEL } from '@alpacawork/backend/test-dist/runs/scheduler.js';
import type { AutomationTimingOptions } from '@alpacawork/backend/test-dist/automations/bundle-ipc.js';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { installAutomationAiStub } from './helpers/automation-ai-stub.ts';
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

async function agentRunFixture(t: TestContext, options: { automationTiming?: AutomationTimingOptions } = {}) {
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
  const stub = installAutomationAiStub(flow.root, { reply: 'Default stub reply', logPrompts: true, includeCodex: true });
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

  return { ...flow, server, stub, enable, runNow, finished };
}

test('agent.run returns reply and runId, reports detail.phase on schema errors, queues in the 2-slot pool, and stops on timeout/abort', { timeout: 30_000 }, async t => {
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

      // 1. Default AI (ai omitted) returns { reply, runId }.
      out.plain = await context.agent.run({ prompt: 'Plain check' });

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

      // 4. Schema output mismatch fails after AI runs with detail.phase === 'output' and detail.runId.
      try {
        await context.agent.run({
          prompt: 'STUB_PLAN:' + JSON.stringify({ reply: '{"ok":"not-a-boolean"}' }),
          schema: context.z.object({ ok: context.z.boolean() }),
        });
      } catch (error) {
        out.outputError = { code: error.code, detail: error.detail };
      }

      // 5. Three concurrent agent.run calls share the 2-slot automation AI pool and all succeed.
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
  assert.deepEqual(out.codex.reply, { ok: true, count: 2 });
  assert.match(out.codex.runId, /^R\d+$/);

  assert.deepEqual(out.inputError, { code: 'invalid', detail: { phase: 'input' } });
  assert.equal(out.outputError.code, 'invalid');
  assert.equal(out.outputError.detail.phase, 'output');
  assert.match(out.outputError.detail.runId, /^R\d+$/);

  assert.deepEqual(out.concurrent.map((item: { reply: string }) => item.reply), ['slot-1', 'slot-2', 'slot-3']);
  assert.equal(new Set(out.concurrent.map((item: { runId: string }) => item.runId)).size, 3);

  // Verify the 2-slot pool bound from the real process timeline.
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

test('agent.run AI is refused when attempting alpacawork write operations', { timeout: 25_000 }, async t => {
  const f = await agentRunFixture(t);
  const existing = await f.plan('Existing task for write-refusal test');
  const beforeTaskCount = f.store(runs => Number(runs.connection.prepare('SELECT count(*) AS count FROM tasks').get()!.count));
  const beforeLogCount = f.store(runs => Number(runs.connection.prepare('SELECT count(*) AS count FROM task_log').get()!.count));
  const resultFile = join(f.root, 'security-result.json');

  const automationId = await f.enable('Write refusal probe', { on: scheduled, limits: { perDay: 5 } }, `
    import { writeFileSync } from 'node:fs';
    /** Probe that agent.run AI cannot create or comment on tasks. */
    export async function run(_event, context) {
      const { reply, runId } = await context.agent.run({
        prompt: 'STUB_PLAN:' + JSON.stringify({
          probeWrite: [
            { name: 'taskNew', path: '/api/commands/task/new', body: { parent: ${JSON.stringify(f.project)}, title: 'Unauthorized task' } },
            { name: 'taskComment', path: '/api/commands/task/comment', body: { task: ${JSON.stringify(existing)}, title: 'Note', description: 'Unauthorized comment' } },
          ],
        }),
      });
      writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ runId, probe: JSON.parse(reply) }));
      return { summary: 'Probed write refusal' };
    }
  `);

  const settled = await f.finished(automationId, await f.runNow(automationId, 'security-probe'));
  assert.equal(settled.run.state, 'done', JSON.stringify(settled.run));

  const { runId, probe } = JSON.parse(readFileSync(resultFile, 'utf8'));
  assert.match(runId, /^R\d+$/);
  assert.equal(probe.hasRunEnv, true, 'automation AI Run should receive ALPACAWORK_SERVER, ALPACAWORK_RUN, ALPACAWORK_RUN_TOKEN');
  for (const name of ['taskNew', 'taskComment'] as const) {
    assert.equal(probe.results[name].withRun.status, 403, `${name} with Run credential must be refused`);
    assert.equal(probe.results[name].withRun.body?.error?.code, 'forbidden');
    assert.equal(probe.results[name].stripped.status, 403, `${name} with stripped conversation claim must be refused`);
    assert.equal(probe.results[name].stripped.body?.code ?? probe.results[name].stripped.body?.error?.code, 'forbidden');
  }

  const afterTaskCount = f.store(runs => Number(runs.connection.prepare('SELECT count(*) AS count FROM tasks').get()!.count));
  const afterLogCount = f.store(runs => Number(runs.connection.prepare('SELECT count(*) AS count FROM task_log').get()!.count));
  assert.equal(afterTaskCount, beforeTaskCount, 'no task may be created by agent.run AI');
  assert.equal(afterLogCount, beforeLogCount, 'no comment may be added by agent.run AI');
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
    seed.prepare(`INSERT INTO automations(id,number,project_task_id,name,latest_digest,revision) VALUES ('a1',1,NULL,'Legacy',?,1)`).run(digest);
    seed.prepare(`INSERT INTO automation_versions(automation_id,digest,saved_at,saved_by,config,docs,parts,ai_uses,direct_fetch,review)
      VALUES ('a1',?,'2026-12-12T00:00:00Z','{"kind":"human"}','{}','{}','[]',
        '{"judge":["trigger.ai.ask","run.ai.ask"],"legacy":["ai.ask"],"worker":["tasks.create"]}',0,'{}')`).run(digest);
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
    assert.deepEqual(JSON.parse(ver.ai_uses), {
      judge: ['trigger.agent.run', 'run.agent.run'],
      legacy: ['agent.run'],
      worker: ['tasks.create'],
    });
    const indexes = migrated.prepare(
      `SELECT name, sql FROM sqlite_master WHERE type='index' AND name IN ('automation_ai_cost','automation_ai_local_day') ORDER BY name`,
    ).all() as { name: string; sql: string }[];
    assert.equal(indexes.length, 2);
    assert.deepEqual(migrated.prepare('PRAGMA integrity_check').all().map(r => r.integrity_check), ['ok']);
    assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(), []);
    for (const idx of indexes) {
      assert.match(idx.sql, /"?name"? IN \('agent\.run',\s*'coordinator\.run'\)/);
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
  await waitFor(() => {
    const store = new RunStore(f.root, { busyTimeoutMs: 1_000 }, true);
    try {
      const running = store.readUnfinished().filter(run => isAutomationRun(run) && run.state === 'running');
      return running.length >= AUTOMATION_AI_PARALLEL ? running.length : undefined;
    } finally { store.close(); }
  }, `all ${AUTOMATION_AI_PARALLEL} automation AI slots to become running`);
  return { blockerRuns };
}

test('Trigger calling agent.run pauses its deadline while waiting for a full automation AI pool', { timeout: 30_000 }, async t => {
  const triggerMs = 1_200;
  const holdFullMs = 1_800; // Deliberately exceeds triggerMs so an unpaused parent or child clock must time out.
  const f = await agentRunFixture(t, {
    automationTiming: { triggerMs, queueWaitMs: 8_000, remainingGraceMs: 250 },
  });
  const gateFile = join(f.root, 'pool-release-gate');
  const { blockerRuns } = await fillAutomationAiPool(f, gateFile);

  const waiterId = await f.enable('Trigger waiter', {
    on: scheduled,
    limits: { perDay: 10, aiCallsPerDay: 10 },
  }, `
    /** Call agent.run inside trigger while the workspace AI pool is saturated. */
    export async function trigger(_event, context) {
      const { reply } = await context.agent.run({
        prompt: 'STUB_PLAN:' + JSON.stringify({ reply: 'approved-after-wait' }),
      });
      return { run: true, reason: 'Trigger got: ' + reply };
    }
    /** Complete normally once trigger passes. */
    export async function run() {
      return { summary: 'Completed after queued trigger AI call' };
    }
  `);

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
  assert.equal(settled.run.summary, 'Completed after queued trigger AI call');

  for (const blocker of blockerRuns) {
    const done = await f.finished(blocker.id, blocker.number);
    assert.equal(done.run.state, 'done');
  }
});

test('agent.run enforces queue-wait limit, explicit timeoutMs including wait, and pre-deadline timeout when timeoutMs is omitted', { timeout: 30_000 }, async t => {
  const f = await agentRunFixture(t, {
    automationTiming: { triggerMs: 3_000, queueWaitMs: 500, remainingGraceMs: 1_500 },
  });
  const poolGate = join(f.root, 'saturated-pool-gate');
  const hangGate = join(f.root, 'hang-after-start-gate');
  const waitResultsFile = join(f.root, 'wait-timeout-results.json');
  const graceResultFile = join(f.root, 'grace-timeout-result.json');
  const { blockerRuns } = await fillAutomationAiPool(f, poolGate);

  // 1. While pool is saturated, queueWaitMs (500ms) and shorter timeoutMs (200ms) both fail with timeout and no runId.
  const queueTimeoutId = await f.enable('Queue wait timeouts', {
    on: scheduled,
    limits: { perDay: 10, aiCallsPerDay: 10 },
  }, `
    import { writeFileSync } from 'node:fs';
    /** Verify queue-wait timeout and shorter explicit timeoutMs. */
    export async function run(_event, context) {
      const results = {};
      const t0 = Date.now();
      try {
        await context.agent.run({ prompt: 'Wait hits queueWaitMs' });
      } catch (error) {
        results.queueLimit = { code: error.code, detail: error.detail, elapsedMs: Date.now() - t0 };
      }
      const t1 = Date.now();
      try {
        await context.agent.run({ prompt: 'Wait hits explicit timeoutMs' }, { timeoutMs: 180 });
      } catch (error) {
        results.explicitShort = { code: error.code, detail: error.detail, elapsedMs: Date.now() - t1 };
      }
      writeFileSync(${JSON.stringify(waitResultsFile)}, JSON.stringify(results));
      return { summary: 'Checked queue wait timeouts' };
    }
  `);

  const queueRun = await f.finished(queueTimeoutId, await f.runNow(queueTimeoutId, 'queue-timeout-check'));
  assert.equal(queueRun.run.state, 'done', JSON.stringify(queueRun.run));
  const waitResults = JSON.parse(readFileSync(waitResultsFile, 'utf8'));
  assert.equal(waitResults.queueLimit.code, 'timeout');
  assert.equal(waitResults.queueLimit.detail, null);
  assert.ok(waitResults.queueLimit.elapsedMs >= 400, `expected >= 400ms, got ${waitResults.queueLimit.elapsedMs}`);
  assert.equal(waitResults.explicitShort.code, 'timeout');
  assert.equal(waitResults.explicitShort.detail, null);
  assert.ok(waitResults.explicitShort.elapsedMs < waitResults.queueLimit.elapsedMs,
    `expected explicit timeoutMs (${waitResults.explicitShort.elapsedMs}ms) to fire sooner than queueWaitMs (${waitResults.queueLimit.elapsedMs}ms)`);

  // Release pool blockers before testing post-start remaining-time grace timeout.
  writeFileSync(poolGate, 'release');
  for (const blocker of blockerRuns) {
    const done = await f.finished(blocker.id, blocker.number);
    assert.equal(done.run.state, 'done');
  }

  // 2. With timeoutMs omitted, a hanging AI times out remainingGraceMs (450ms) before Trigger's 1600ms limit so trigger can catch and settle.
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
});
