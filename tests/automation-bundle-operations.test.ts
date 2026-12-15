import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { readBundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { acceptSignal } from '@alpacawork/backend/test-dist/automations/signals.js';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { CLI_CONTRACT, CONTRACT_HEADER } from '@alpacawork/contract/client-contract';
import { RESTORE_HEADER } from '@alpacawork/contract/recovery';
import {
  automationProgramRunReceiptSchema, automationProgramRunViewSchema, automationProgramRunsViewSchema,
  automationProgramViewResultSchema, automationProgramSaveResultSchema, type AutomationConfig,
} from '@alpacawork/contract/automation-program';
import { ControlStore } from '@alpacawork/db';
import { parse, stringify } from 'yaml';
import { installAgentStub } from './helpers/agent-stub.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { taskFlow } from './task-flow.fixture.ts';

const scheduled = { event: 'schedule', where: { cron: '0 3 1 1 *' } } as const;
const reader = { agent: 'claude', model: 'haiku', effort: 'low' } as const;

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>, description: string): Promise<T> {
  const expires = performance.now() + 10_000;
  do {
    const result = await read();
    if (result !== undefined) return result;
    await sleep(40);
  } while (performance.now() < expires);
  assert.fail(`Timed out waiting for ${description}`);
}

async function operationFixture(t: TestContext) {
  const previousPath = process.env.PATH;
  const previousConfig = process.env.XDG_CONFIG_HOME;
  const fixture = await taskFlow(t);
  const executable = join(fixture.root, 'claude-fixture.sh');
  writeFileSync(executable, '#!/bin/sh\nif [ "$1" = --version ]; then printf "2.1.330 (Claude Code)\\n"; else exit 1; fi\n', { mode: 0o700 });
  process.env.PATH = installAgentStub(fixture.root, 'claude', [executable]);
  process.env.XDG_CONFIG_HOME = join(fixture.root, 'user-config');
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousConfig;
  });
  const config = join(fixture.root, 'config.yaml');
  const settings = parse(readFileSync(config, 'utf8'));
  writeFileSync(config, stringify({ ...settings, agents: { ...settings.agents, claude: {} } }));
  const aiCalls: string[] = [];
  const server = await startServer(fixture.root, 0, {
    hostSource: { supported: false, platform: 'test' },
    automationJudge: async (_executable, input) => {
      const material = JSON.parse(input);
      if (material.files) {
        return { kind: 'answer', model: 'synthetic-reviewer', text: JSON.stringify({ state: 'ok', summary: 'Reviewed', findings: [] }) };
      }
      aiCalls.push(material.prompt);
      return { kind: 'answer', model: 'synthetic-reader', text: 'Synthetic answer' };
    },
  });
  const url = (command: string, fields: Record<string, string> = {}) => {
    const target = new URL(`/api/commands/automation/${command}`, server.url);
    target.search = new URLSearchParams(fields).toString();
    return target;
  };
  const post = (command: string, fields: Record<string, unknown>, headers: Record<string, string> = {}) =>
    commandFetch(url(command), { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(fields) });
  const json = async (response: Promise<Response>) => {
    const result = await response;
    const body = await result.text();
    assert.equal(result.status, 200, body);
    return JSON.parse(body);
  };
  const getAutomation = (automation: string) => json(fetch(url('get', { automation }))).then(automationProgramViewResultSchema.parse);
  const recentRuns = (automation: string) => json(fetch(url('run/list', { automation }))).then(automationProgramRunsViewSchema.parse);
  const readRun = (automation: string, number: number) => json(fetch(url('run/get', { automation, number: String(number) })))
    .then(automationProgramRunViewSchema.parse);
  const enable = async (name: string, configuration: AutomationConfig, functions: string) => {
    const result = automationProgramSaveResultSchema.parse(await json(post('new', { under: fixture.project, name, files: [{ path: 'main.ts',
      source: `export const config = ${JSON.stringify(configuration)};\n${functions}`,
    }] })));
    const { id, hash } = result.automation;
    const enabled = automationProgramViewResultSchema.parse(await json(post('enable', { automation: id, expectedHash: hash, acknowledgeReview: true })));
    assert.equal(enabled.automation.enabled, true);
    return id;
  };
  const runNow = async (automation: string, ref: string) => {
    const at = new Date().toISOString();
    const receipt = await json(post('run/now', { automation, syntheticEvent: { kind: 'schedule', ref, at, manual: true, scheduledAt: at } }));
    return automationProgramRunReceiptSchema.parse(receipt).run.number;
  };
  const finished = (automation: string, number: number) => waitFor(async () => {
    const result = await readRun(automation, number);
    return result.run.finishedAt ? result : undefined;
  }, `automation ${automation} run ${number} to finish`);
  const close = async () => {
    try { await server.close(); }
    finally {
      // The production cache's immutable directories need to be writable for fixture cleanup.
      const cache = join(fixture.root, '.automations');
      if (existsSync(cache)) {
        for (const entry of readdirSync(cache, { recursive: true, withFileTypes: true })) {
          if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o700);
        }
      }
    }
  };
  return { ...fixture, aiCalls, close, post, json, getAutomation, recentRuns, readRun, enable, runNow, finished };
}

test('uncaught SDK limits skip the trigger or stop the run without making the automation fail', async t => {
  const f = await operationFixture(t);
  try {
    const triggerLimited = await f.enable('Limit before action', { on: scheduled, limits: { perDay: 10, aiCallsPerDay: 1 }, uses: { ai: { reader } } }, `
/** Read two answers before starting. */
export async function trigger(_event, context) {
  await context.ai.ask({ ai: 'reader', prompt: 'First answer' });
  await context.ai.ask({ ai: 'reader', prompt: 'Second answer' });
  return { run: true, reason: 'Ready' };
}
/** Record the result. */
export function run() { return { summary: 'Ran' }; }
`);
    const { run: skipped } = await f.finished(triggerLimited, await f.runNow(triggerLimited, 'trigger limit'));
    assert.equal(skipped.state, 'skipped', skipped.reason ?? undefined);
    assert.equal(skipped.reasonKind, 'limit:ai.ask');
    assert.equal(skipped.runStartedAt, null);
    assert.deepEqual(f.aiCalls, ['First answer']);

    const runLimited = await f.enable('Limit during action', { on: scheduled, limits: { perDay: 10, tasksPerRun: 0 } }, `
/** Try to make a task beyond the allowance. */
export async function run(_event, context) {
  await context.tasks.create({ title: 'Beyond the allowance', request: false });
  return { summary: 'Ran' };
}
`);
    for (let number = 1; number <= 3; number++) {
      const { run } = await f.finished(runLimited, await f.runNow(runLimited, `run limit ${number}`));
      assert.equal(run.state, 'stopped', run.reason ?? undefined);
      assert.equal(run.reasonKind, 'limit:tasks.create');
      assert.notEqual(run.runStartedAt, null);
    }
    for (const automation of [triggerLimited, runLimited]) {
      const view = (await f.getAutomation(automation)).automation;
      assert.equal(view.enabled, true);
      assert.deepEqual(view.attention, []);
    }
  } finally { await f.close(); }
});

test('the SDK confines names and writes to the current grant and revokes it when the automation is disabled', async t => {
  const f = await operationFixture(t);
  try {
    const credential = join(f.root, 'synthetic-operation-credential.json');
    const automation = await f.enable('Check operation grants', { on: scheduled, limits: { perDay: 10, tasksPerRun: 1 } }, `
import { writeFile } from 'node:fs/promises';
/** Try an undeclared AI and check writes are absent from trigger context. */
export async function trigger(_event, context) {
  const checks = [];
  try { await context.ai.ask({ ai: 'undeclared', prompt: 'Unused' }); }
  catch (error) { checks.push(error.code); }
  checks.push(String(context.tasks.create), String(context.tasks.comment),
    String(context.destinations.send), String(context.automation));
  return { run: true, reason: checks.join(',') };
}
/** Lend the synthetic credential to the test while the action is active. */
export async function run(_event, context) {
  const credential = { token: process.env.ALPACAWORK_PROGRAM_TOKEN, restoreId: process.env.ALPACAWORK_PROGRAM_RESTORE_ID };
  await writeFile(${JSON.stringify(credential)}, JSON.stringify(credential), { mode: 0o600 });
  if (!context.abortSignal.aborted) await new Promise(resolve => context.abortSignal.addEventListener('abort', resolve, { once: true }));
  return { summary: 'Ran' };
}
`);
    const number = await f.runNow(automation, 'scope check');
    const { token, restoreId } = await waitFor(() => {
      if (!existsSync(credential)) return undefined;
      const raw = readFileSync(credential, 'utf8');
      return raw ? JSON.parse(raw) : undefined;
    }, 'the active operation credential');
    const headers = { Authorization: `Alpacawork-Program ${token}`, 'X-Alpacawork-Client': 'cli',
      [CONTRACT_HEADER]: String(CLI_CONTRACT), [RESTORE_HEADER]: restoreId };
    const active = await f.readRun(automation, number);
    assert.equal(active.run.trigger?.reason, 'forbidden,undefined,undefined,undefined,undefined');
    assert.deepEqual(f.aiCalls, []);
    const list = await f.json(f.post('operate', { operation: 'tasks.list', input: {} }, headers));
    assert.ok(Array.isArray(list.tasks));
    assert.ok(!list.tasks.some((task: { title: string }) => task.title === 'Blocked during trigger'));

    const disabled = await f.json(f.post('disable', { automation }));
    assert.equal(disabled.automation.enabled, false);
    const denied = await f.post('operate', { operation: 'tasks.create', input: { title: 'Blocked after disabling', request: false } }, headers);
    assert.equal(denied.status, 403, await denied.text());
    const { run } = await f.finished(automation, number);
    assert.equal(run.state, 'stopped', run.reason ?? undefined);
  } finally { await f.close(); }
});

test('a waiting signal run receives the total count and only the twenty newest items', async t => {
  const f = await operationFixture(t);
  try {
    const automation = await f.enable('Collect signal deliveries', { on: { event: 'signal' }, limits: { perDay: 10 } }, `
/** Report the aggregate count and the delivered item order. */
export function run(event) {
  return { summary: String(event.count), report: JSON.stringify(event.items.map(item => item.data.number)) };
}
`);
    const store = new ControlStore(f.root);
    const now = Date.now();
    try {
      // Submit an already admitted batch so receiver rate limiting and the worker tick cannot split it.
      store.write(db => {
        const target = readBundleAutomation(db, automation);
        for (let number = 1; number <= 21; number++) {
          acceptSignal(db, target, { number }, { kind: 'human' }, randomUUID(), new Date(now - 21 + number), null);
        }
      });
    } finally { store.close(); }
    const number = await waitFor(async () => (await f.recentRuns(automation)).runs[0]?.number, 'the waiting signal run');
    const { run, event } = await f.finished(automation, number);
    const newest = Array.from({ length: 20 }, (_, index) => 21 - index);
    assert.equal(run.state, 'done', run.reason ?? undefined);
    assert.equal(run.summary, '21');
    assert.deepEqual(JSON.parse(run.report!), newest);
    assert.equal(event?.kind, 'signal');
    if (event?.kind !== 'signal') assert.fail('Expected a retained signal event');
    assert.equal(event.count, 21);
    assert.deepEqual(event.items.map(item => item.data), newest.map(value => ({ number: value })));
    assert.equal((await f.recentRuns(automation)).runs.length, 1);
  } finally { await f.close(); }
});

test('waiting for the previous run leaves unrequested rolling tasks usable and waits for requested tasks', async t => {
  const f = await operationFixture(t);
  try {
    const automation = await f.enable('Keep one findings task', {
      on: scheduled, limits: { perDay: 10, waitForPrevious: true, tasksPerRun: 1 }, uses: { ai: { reader } },
    }, `
/** Add findings to a rolling task or request a review. */
export async function run(event, context) {
  if (event.ref === 'request') {
    const task = await context.tasks.create({ title: 'Review findings', ai: 'reader', instruction: 'Review the findings.' });
    return { summary: task.id };
  }
  const { tasks } = await context.tasks.list({ createdByThis: true, title: 'Findings' });
  const task = tasks[0] ?? await context.tasks.create({ title: 'Findings', request: false });
  await context.tasks.comment({ taskId: task.id, title: 'Finding', description: event.ref });
  return { summary: task.id };
}
`);
    const { run: first } = await f.finished(automation, await f.runNow(automation, 'First finding'));
    assert.equal(first.state, 'done', first.reason ?? undefined);
    const rollingTask = first.summary!;
    assert.equal(await f.state(rollingTask), 'todo');
    const { run: second } = await f.finished(automation, await f.runNow(automation, 'Second finding'));
    assert.equal(second.state, 'done', second.reason ?? undefined);
    assert.equal(second.summary, rollingTask);
    const notes = (await f.get(rollingTask)).meta.log.flatMap(entry => entry.kind === 'reported' && entry.title === 'Finding' ? [entry.description] : []);
    assert.deepEqual(notes, ['First finding', 'Second finding']);

    const { run: requested } = await f.finished(automation, await f.runNow(automation, 'request'));
    assert.equal(requested.state, 'done', requested.reason ?? undefined);
    assert.notEqual(requested.summary, rollingTask);
    const { run: next } = await f.finished(automation, await f.runNow(automation, 'Third finding'));
    assert.equal(next.state, 'skipped');
    assert.ok(next.reasonKind === 'previous_task_active' || next.reasonKind === 'previous_task_failed', next.reasonKind ?? undefined);
    assert.equal(next.runStartedAt, null);
  } finally { await f.close(); }
});

test('coordinator.getContext requires uses.coordinator and reads memo and messages in trigger and run', async t => {
  const f = await operationFixture(t);
  try {
    const memoAt = '2026-12-15T01:00:00.000Z';
    const messageAt = '2026-12-15T01:05:00.000Z';
    const store = new ControlStore(f.root);
    try {
      store.write(db => {
        const existing = db.prepare('SELECT id FROM coordinator_conversations WHERE cleared_at IS NULL').get();
        const conversationId = existing ? String(existing.id) : randomUUID();
        if (existing) {
          db.prepare('UPDATE coordinator_conversations SET memo_text=?,memo_updated_at=?,memo_through_turn_no=? WHERE id=?')
            .run('Secret coordinator memo', memoAt, 1, conversationId);
        } else {
          db.prepare('INSERT INTO coordinator_conversations(id,started_at,memo_text,memo_updated_at,memo_through_turn_no) VALUES (?,?,?,?,?)')
            .run(conversationId, memoAt, 'Secret coordinator memo', memoAt, 1);
        }
        db.prepare(`INSERT INTO requests(id,task_id,placement_id,conversation_id,head_run_id,mode,purpose,author,body,delivery_state,submitted_at,coordinator_turn_no)
          VALUES (?,NULL,NULL,?,NULL,'new','instruction',?,'First turn covered by memo','queued',?,1)`)
          .run(randomUUID(), conversationId, JSON.stringify({ kind: 'human' }), memoAt);
        db.prepare(`INSERT INTO requests(id,task_id,placement_id,conversation_id,head_run_id,mode,purpose,author,body,delivery_state,submitted_at,coordinator_turn_no)
          VALUES (?,NULL,NULL,?,NULL,'new','instruction',?,'Follow-up from user','queued',?,2)`)
          .run(randomUUID(), conversationId, JSON.stringify({ kind: 'human' }), messageAt);
      });
    } finally { store.close(); }

    const allowed = await f.enable('Read coordinator context', {
      on: scheduled, limits: { perDay: 10 }, uses: { coordinator: true },
    }, `
/** Inspect coordinator context before running. */
export async function trigger(_event, context) {
  const ctx = await context.coordinator.getContext();
  return { run: ctx.memo?.text === 'Secret coordinator memo', reason: 'Read context', data: ctx };
}
/** Return the context read in run. */
export async function run(_event, context) {
  const ctx = await context.coordinator.getContext();
  return { summary: 'Read coordinator context', report: JSON.stringify({ trigger: context.triggerData, run: ctx }) };
}
`);
    assert.equal((await f.getAutomation(allowed)).automation.latest.facts.coordinator, true);
    const { run: succeeded } = await f.finished(allowed, await f.runNow(allowed, 'coord-ok'));
    assert.equal(succeeded.state, 'done', succeeded.reason ?? undefined);
    const expected = {
      memo: { text: 'Secret coordinator memo', updatedAt: memoAt },
      messages: [{ at: messageAt, text: 'Follow-up from user' }],
      truncated: false,
    };
    assert.deepEqual(JSON.parse(succeeded.report!), { trigger: expected, run: expected });
    const recorded = succeeded.operations.filter(op => op.name === 'coordinator.getContext');
    assert.equal(recorded.length, 2);
    assert.deepEqual(recorded[0]!.result, { hasMemo: true, messageCount: 1, truncated: false });

    const denied = await f.enable('Missing coordinator declaration', {
      on: scheduled, limits: { perDay: 10 },
    }, `
/** Try to read coordinator context without declaring uses.coordinator. */
export async function run(_event, context) {
  try {
    await context.coordinator.getContext();
    return { summary: 'Unexpectedly allowed' };
  } catch (error) {
    return { summary: \`\${error.code}:\${error.operation}\` };
  }
}
`);
    assert.equal((await f.getAutomation(denied)).automation.latest.facts.coordinator, false);
    const { run: refused } = await f.finished(denied, await f.runNow(denied, 'coord-denied'));
    assert.equal(refused.state, 'done', refused.reason ?? undefined);
    assert.equal(refused.summary, 'forbidden:coordinator.getContext');
  } finally { await f.close(); }
});

test('previewing unsaved files with uses.coordinator enforces human-only coordinator context access', async t => {
  const f = await operationFixture(t);
  try {
    const memoAt = '2026-12-15T02:00:00.000Z';
    const messageAt = '2026-12-15T02:05:00.000Z';
    const store = new ControlStore(f.root);
    try {
      store.write(db => {
        const existing = db.prepare('SELECT id FROM coordinator_conversations WHERE cleared_at IS NULL').get();
        const conversationId = existing ? String(existing.id) : randomUUID();
        if (existing) {
          db.prepare('UPDATE coordinator_conversations SET memo_text=?,memo_updated_at=?,memo_through_turn_no=? WHERE id=?')
            .run('Private preview memo', memoAt, 0, conversationId);
        } else {
          db.prepare('INSERT INTO coordinator_conversations(id,started_at,memo_text,memo_updated_at,memo_through_turn_no) VALUES (?,?,?,?,?)')
            .run(conversationId, memoAt, 'Private preview memo', memoAt, 0);
        }
        db.prepare(`INSERT INTO requests(id,task_id,placement_id,conversation_id,head_run_id,mode,purpose,author,body,delivery_state,submitted_at,coordinator_turn_no)
          VALUES (?,NULL,NULL,?,NULL,'new','instruction',?,'Private preview message','queued',?,1)`)
          .run(randomUUID(), conversationId, JSON.stringify({ kind: 'human' }), messageAt);
      });
    } finally { store.close(); }

    const task = await f.task('Preview caller task');
    const run = await f.work(task);
    const runHeaders = {
      Authorization: `Alpacawork-Run ${run.runId}:${issueRunCredential(f.root, run.runId)}`,
    };
    const coordinatorHeaders = {
      'x-alpacawork-provider': 'codex',
      'x-alpacawork-conversation': 'outside-preview-caller',
    };
    const previewBody = {
      under: f.project,
      run: true,
      files: [{
        path: 'main.ts',
        source: `export const config = ${JSON.stringify({ on: scheduled, limits: { perDay: 10 }, uses: { coordinator: true } })};
/** Try to read coordinator context during preview. */
export async function run(_event, context) {
  try {
    const ctx = await context.coordinator.getContext();
    return { summary: 'allowed', report: JSON.stringify(ctx) };
  } catch (error) {
    return { summary: \`\${error.code}:\${error.operation}\` };
  }
}
`,
      }],
    };

    const runPreview = await f.json(f.post('preview', previewBody, runHeaders));
    assert.equal(runPreview.preview.outcome.state, 'done');
    assert.equal(runPreview.preview.outcome.summary, 'forbidden:coordinator.getContext');
    assert.equal(runPreview.preview.outcome.report, null);
    assert.equal(runPreview.preview.operations[0]?.outcome, 'failed');
    assert.equal(runPreview.preview.operations[0]?.code, 'forbidden');

    const coordinatorPreview = await f.json(f.post('preview', previewBody, coordinatorHeaders));
    assert.equal(coordinatorPreview.preview.outcome.state, 'done');
    assert.equal(coordinatorPreview.preview.outcome.summary, 'forbidden:coordinator.getContext');
    assert.equal(coordinatorPreview.preview.outcome.report, null);
    assert.equal(coordinatorPreview.preview.operations[0]?.outcome, 'failed');
    assert.equal(coordinatorPreview.preview.operations[0]?.code, 'forbidden');

    const humanPreview = await f.json(f.post('preview', previewBody));
    assert.equal(humanPreview.preview.outcome.state, 'done');
    assert.equal(humanPreview.preview.outcome.summary, 'allowed');
    assert.deepEqual(JSON.parse(humanPreview.preview.outcome.report), {
      memo: { text: 'Private preview memo', updatedAt: memoAt },
      messages: [{ at: messageAt, text: 'Private preview message' }],
      truncated: false,
    });
  } finally { await f.close(); }
});
