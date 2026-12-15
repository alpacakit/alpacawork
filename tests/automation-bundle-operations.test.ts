import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { authorize } from '@alpacawork/backend/test-dist/control/authorize.js';
import { FileJournal } from '@alpacawork/backend/test-dist/control/file-journal.js';
import { enqueueBundleRun } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { readBundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { acceptSignal } from '@alpacawork/backend/test-dist/automations/signals.js';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { CLI_CONTRACT, CONTRACT_HEADER } from '@alpacawork/contract/client-contract';
import { RESTORE_HEADER } from '@alpacawork/contract/recovery';
import {
  automationProgramPreviewResultSchema, automationProgramRunReceiptSchema, automationProgramRunViewSchema, automationProgramRunsViewSchema,
  automationProgramViewResultSchema, automationProgramSaveResultSchema, automationTrialPreviewResultSchema, type AutomationConfig,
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

async function operationFixture(t: TestContext, onAiCall?: () => void) {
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
      onAiCall?.();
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
  const enable = async (name: string, configuration: AutomationConfig, functions: string, under: string | null = fixture.project) => {
    const result = automationProgramSaveResultSchema.parse(await json(post('new', { ...(under === null ? {} : { under }), name, files: [{ path: 'main.ts',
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
  await context.tasks.create({ title: 'Beyond the allowance' });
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
  checks.push(String(context.tasks.create), String(context.tasks.request), String(context.tasks.createAndRequest),
    String(context.tasks.stop), String(context.tasks.comment),
    String(context.destinations.send), String(context.automation.disable));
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
    assert.equal(active.run.trigger?.reason, 'forbidden,undefined,undefined,undefined,undefined,undefined,undefined,undefined');
    assert.deepEqual(f.aiCalls, []);
    const list = await f.json(f.post('operate', { operation: 'tasks.list', input: {} }, headers));
    assert.ok(Array.isArray(list.tasks));
    assert.ok(!list.tasks.some((task: { title: string }) => task.title === 'Blocked during trigger'));
    const waitWithoutTimeout = await f.post('operate', { operation: 'tasks.wait', input: { taskId: 'T1' } }, headers);
    assert.equal(waitWithoutTimeout.status, 400);
    const waitErr = await waitWithoutTimeout.json() as { error: { code: string; detail?: { code?: string } } };
    assert.equal(waitErr.error.code, 'invalid_input');
    assert.equal(waitErr.error.detail?.code, 'invalid');

    const disabled = await f.json(f.post('disable', { automation }));
    assert.equal(disabled.automation.enabled, false);
    const denied = await f.post('operate', { operation: 'tasks.create', input: { title: 'Blocked after disabling' } }, headers);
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
    const task = await context.tasks.createAndRequest({ title: 'Review findings', ai: 'reader', instruction: 'Review the findings.' });
    return { summary: task.taskId };
  }
  const { tasks } = await context.tasks.list({ createdByThis: true, title: 'Findings' });
  const taskId = tasks[0]?.id ?? (await context.tasks.create({ title: 'Findings' })).taskId;
  await context.tasks.comment({ taskId, title: 'Finding', description: event.ref });
  return { summary: taskId };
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

test('trigger folder writes are conditional, atomic, scoped, and simulated during preview', async t => {
  const f = await operationFixture(t);
  try {
    const automation = await f.enable('Keep notes between triggers', { on: scheduled, limits: { perDay: 10 } }, `
/** Save and verify a note within this automation’s folder. */
export async function trigger(event, { folder }) {
  const { files } = await folder.list();
  const { content, digest } = await folder.get({ path: 'notes.md' });
  if (files.some(file => file.path === 'link.md')) throw Error('Listed a symbolic link');
  for (const path of ['../elsewhere.md', 'link.md']) {
    try {
      const result = await folder.get({ path });
      if (path !== 'link.md' || result.content !== null) throw Error('Read outside the folder');
    }
    catch (error) { if (!['forbidden', 'invalid'].includes(error.code)) throw error; }
  }
  if (digest === null) {
    try {
      await folder.put({ path: 'oversize.md', content: 'x'.repeat(65_537), expectedDigest: null });
      throw Error('Accepted a file over 64 KiB');
    } catch (error) { if (error.code !== 'limit') throw error; }
    await folder.put({ path: 'notes.md', content: 'note note', expectedDigest: null });
  } else {
    try {
      await folder.edit({ path: 'notes.md', expectedDigest: digest, edits: [
        { oldText: 'note note', newText: 'partial' }, { oldText: 'missing', newText: 'wrong' }
      ] });
      throw Error('Accepted an edit with no match');
    } catch (error) { if (error.code !== 'invalid') throw error; }
    try {
      await folder.edit({ path: 'notes.md', expectedDigest: digest, edits: [{ oldText: 'note', newText: 'ambiguous' }] });
      throw Error('Accepted an ambiguous edit');
    } catch (error) { if (error.code !== 'invalid') throw error; }
    await folder.edit({ path: 'notes.md', expectedDigest: digest, edits: [
      { oldText: 'note note', newText: 'updated' }, { oldText: '', newText: ' safely' }
    ] });
    try {
      await folder.put({ path: 'notes.md', content: 'stale', expectedDigest: digest });
      throw Error('Overwrote a changed file');
    } catch (error) { if (error.code !== 'conflict') throw error; }
  }
  const note = await folder.get({ path: 'notes.md' });
  return { run: event.ref !== 'skip', reason: note.content };
}
/** Record the accepted event. */
export function run() { return { summary: 'Ready' }; }
`);
    const journal = new FileJournal(f.root), path = `automations/${automation}/notes.md`;
    const { automation: view } = await f.getAutomation(automation);
    const version = view.latest.digest;
    const at = new Date().toISOString();
    const event = { kind: 'schedule', ref: 'preview', at, manual: true, scheduledAt: at };
    const preview = () => f.json(f.post('preview', { automation, version, trial: true, syntheticEvent: event }))
      .then(automationTrialPreviewResultSchema.parse);
    const first = (await preview()).preview!;
    assert.equal(first.trigger?.reason, 'note note');
    assert.equal(first.intents.some(intent => intent.name === 'folder.put' && intent.outcome === 'done'), true);
    assert.throws(() => journal.readTaskFile(f.project, path), { code: 'not_found' });
    const skipped = await f.finished(automation, await f.runNow(automation, 'skip'));
    assert.equal(skipped.run.state, 'skipped');
    assert.equal(skipped.run.operations.some(operation => operation.name === 'folder.put' && operation.outcome === 'done'), true);
    assert.equal((await f.post('try', { automation, previewHash: first.hash })).status, 409);

    const file = join(f.root, 'tasks', f.project, path);
    const listed = (await preview()).preview!;
    utimesSync(file, new Date(at), new Date(Date.parse(at) - 60_000));
    assert.equal((await f.post('try', { automation, previewHash: listed.hash })).status, 409);
    assert.equal(String(journal.readTaskFile(f.project, path)), 'note note');
    symlinkSync(file, join(file, '..', 'link.md'));
    const second = (await preview()).preview!;
    assert.equal(second.trigger?.reason, 'updated safely');
    assert.equal(String(journal.readTaskFile(f.project, path)), 'note note');

    const control = new ControlStore(f.root);
    t.after(() => control.close());
    const queued = control.write(db => {
      const owner = readBundleAutomation(db, automation);
      const snapshot = JSON.parse(String(db.prepare("SELECT result FROM automation_previews WHERE json_extract(result,'$.hash')=?")
        .get(second.hash)!.result)).folderSnapshot;
      return enqueueBundleRun(db, owner, version, event, 'trial', new Date(), null, snapshot);
    });
    writeFileSync(file, 'changed while queued');
    const stopped = await f.finished(automation, queued.number);
    assert.equal(stopped.run.state, 'skipped');
    assert.match(stopped.run.reason ?? '', /run the preview again/);
    assert.equal(String(journal.readTaskFile(f.project, path)), 'changed while queued');
    writeFileSync(file, 'note note');
    const saved = await f.finished(automation, await f.runNow(automation, 'skip'));
    assert.equal(String(journal.readTaskFile(f.project, path)), 'updated safely');
    assert.notEqual(skipped.run.number, saved.run.number);
    assert.equal((await f.readRun(automation, saved.run.number)).run.operations.some(row => row.name === 'folder.edit' && row.outcome === 'done'), true);
  } finally { await f.close(); }
});

test('automation.get reports live daily counts without counting trials, and task runs cannot write automation folders', async t => {
  const f = await operationFixture(t);
  try {
    const automation = await f.enable('Daily counts and task origin', {
      on: scheduled, limits: { perDay: 10, tasksPerRun: 1 }, uses: { ai: { reader } },
    }, `
/** Read today’s live counts. */
export async function trigger(_event, context) {
  const { today } = await context.automation.get();
  return { run: true, reason: JSON.stringify(today) };
}
/** Ask AI and create one task without selecting an AI. */
export async function run(_event, context) {
  await context.ai.ask({ ai: 'reader', prompt: 'Counted call' });
  const created = await context.tasks.create({ title: 'Synthetic' });
  return { summary: created.taskId };
}
`);
    const view = (await f.getAutomation(automation)).automation;
    const trial = (await f.json(f.post('preview', { automation, version: view.latest.digest, trial: true }))).preview;
    const receipt = await f.json(f.post('try', { automation, previewHash: trial.hash }));
    assert.equal((await f.finished(automation, receipt.run.number)).run.state, 'done');
    const first = await f.finished(automation, await f.runNow(automation, 'first live'));
    assert.deepEqual(JSON.parse(first.run.trigger!.reason), { runs: 0, tasksCreated: 0, aiCalls: 0 });
    assert.equal(first.run.state, 'done');
    const second = await f.finished(automation, await f.runNow(automation, 'second live'));
    assert.deepEqual(JSON.parse(second.run.trigger!.reason), { runs: 1, tasksCreated: 1, aiCalls: 1 });
    assert.equal(second.run.state, 'done');

    const unrelated = await f.task('Unrelated task');
    const store = new ControlStore(f.root);
    try {
      store.read(db => {
        const createdTaskId = first.run.summary!;
        const creator = { kind: 'run', role: 'owner', responsible: true, runId: 'R1', placementId: randomUUID(),
          taskId: createdTaskId } as const;
        const target = { task: f.project };
        const path = `automations/${automation}/memory.md`;
        assert.throws(() => authorize(db, creator, { name: 'file.write', path }, target), { code: 'forbidden' });
        assert.throws(() => authorize(db, { ...creator, taskId: unrelated.id }, { name: 'file.write', path }, target), { code: 'forbidden' });
        assert.throws(() => authorize(db, creator, { name: 'file.write', path: 'automations/A999/memory.md' }, target), { code: 'forbidden' });
      });
    } finally { store.close(); }
  } finally { await f.close(); }
});

test('folder operations honor projectId scoping across project, global task, global schedule, and unsaved previews', async t => {
  const f = await operationFixture(t);
  try {
    const secondProject = (await f.commands.create({ kind: 'project', color: '#39659b', parentId: null,
      tasks: [{ title: 'Second project', values: {} }] })).tasks[0]!.id;
    const taskInFirst = await f.plan('Task in first project');
    const journal = new FileJournal(f.root);

    // 1. Project-scoped automation: own projectId allowed, another project forbidden, non-project invalid.
    const scoped = await f.enable('Project-scoped folder check', { on: scheduled, limits: { perDay: 10 } }, `
/** Verify projectId rules for a project-scoped automation. */
export async function trigger(_event, { folder }) {
  const codes = [];
  const defaultList = await folder.list();
  const ownList = await folder.list({ projectId: ${JSON.stringify(f.project)} });
  if (defaultList.location?.projectId !== ${JSON.stringify(f.project)} || ownList.location?.projectId !== ${JSON.stringify(f.project)}) {
    throw Error('Unexpected project location');
  }
  await folder.put({ path: 'scoped.md', content: 'from own', expectedDigest: null, projectId: ${JSON.stringify(f.project)} });
  for (const [op, projectId] of [
    ['list', ${JSON.stringify(secondProject)}],
    ['get', ${JSON.stringify(secondProject)}],
    ['put', ${JSON.stringify(secondProject)}],
    ['list', ${JSON.stringify(taskInFirst)}],
  ]) {
    try {
      if (op === 'list') await folder.list({ projectId });
      else if (op === 'get') await folder.get({ path: 'scoped.md', projectId });
      else await folder.put({ path: 'scoped.md', content: 'bad', expectedDigest: null, projectId });
      throw Error('Accepted disallowed projectId: ' + projectId);
    } catch (error) { codes.push(op + ':' + error.code); }
  }
  return { run: false, reason: codes.join(',') };
}
/** Skip after trigger checks. */
export function run() {}
`);
    const scopedRun = await f.finished(scoped, await f.runNow(scoped, 'scoped'));
    assert.equal(scopedRun.run.state, 'skipped');
    assert.equal(scopedRun.run.trigger?.reason, 'list:forbidden,get:forbidden,put:forbidden,list:invalid');
    assert.equal(String(journal.readTaskFile(f.project, `automations/${scoped}/scoped.md`)), 'from own');

    // 2. Global automation on task event: omitted projectId uses task's project; explicit projectId accesses another project.
    const globalTask = await f.enable('Global task folder check', {
      on: { event: 'task.state_changed', where: { to: 'done' } }, limits: { perDay: 10 },
    }, `
/** Read and write both the event task’s project and an explicit project. */
export async function trigger(_event, { folder }) {
  const def = await folder.list();
  await folder.put({ path: 'from-task.md', content: 'in-first', expectedDigest: null });
  await folder.put({ path: 'other.md', content: 'in-second', expectedDigest: null, projectId: ${JSON.stringify(secondProject)} });
  let missingCode = 'none';
  try { await folder.list({ projectId: 'P999' }); }
  catch (error) { missingCode = error.code; }
  return { run: false, reason: [def.location?.projectId, missingCode].join(',') };
}
/** Skip after trigger checks. */
export function run() {}
`, null);
    const taskEvent = {
      kind: 'task.state_changed', ref: randomUUID(), at: new Date().toISOString(), manual: true,
      title: 'Finished', description: '', descriptionTruncated: false, from: 'doing', to: 'done',
      task: { id: taskInFirst, title: 'Task in first project', origin: null, state: 'done', userRequested: false },
    };
    const globalTaskNumber = automationProgramRunReceiptSchema.parse(
      await f.json(f.post('run/now', { automation: globalTask, syntheticEvent: taskEvent })),
    ).run.number;
    const globalTaskRun = await f.finished(globalTask, globalTaskNumber);
    assert.equal(globalTaskRun.run.trigger?.reason, `${f.project},not_found`);
    assert.equal(String(journal.readTaskFile(f.project, `automations/${globalTask}/from-task.md`)), 'in-first');
    assert.equal(String(journal.readTaskFile(secondProject, `automations/${globalTask}/other.md`)), 'in-second');

    // 3. Global schedule automation: omitted projectId throws invalid; explicit projectId works across multiple projects with multi-project preview & trial snapshot checks.
    const globalSchedule = await f.enable('Global schedule folder check', { on: scheduled, limits: { perDay: 10 } }, `
/** Access two projects explicitly in one global schedule run. */
export async function trigger(_event, { folder }) {
  let omittedCode = 'none';
  try { await folder.list(); }
  catch (error) { omittedCode = error.code; }
  const first = await folder.get({ path: 'state.md', projectId: ${JSON.stringify(f.project)} });
  const second = await folder.get({ path: 'state.md', projectId: ${JSON.stringify(secondProject)} });
  await folder.put({ path: 'state.md', content: (first.content ?? '') + 'A', expectedDigest: first.digest, projectId: ${JSON.stringify(f.project)} });
  await folder.put({ path: 'state.md', content: (second.content ?? '') + 'B', expectedDigest: second.digest, projectId: ${JSON.stringify(secondProject)} });
  const afterFirst = await folder.get({ path: 'state.md', projectId: ${JSON.stringify(f.project)} });
  const afterSecond = await folder.get({ path: 'state.md', projectId: ${JSON.stringify(secondProject)} });
  return { run: true, reason: [omittedCode, afterFirst.content, afterSecond.content].join(',') };
}
/** Finish cleanly. */
export function run() { return { summary: 'Done' }; }
`, null);
    const gsView = (await f.getAutomation(globalSchedule)).automation;
    const gsAt = new Date().toISOString();
    const gsEvent = { kind: 'schedule', ref: 'gs-preview', at: gsAt, manual: true, scheduledAt: gsAt };
    const gsPreview = automationTrialPreviewResultSchema.parse(
      await f.json(f.post('preview', { automation: globalSchedule, version: gsView.latest.digest, trial: true, syntheticEvent: gsEvent })),
    ).preview!;
    assert.equal(gsPreview.trigger?.reason, 'invalid,A,B');
    assert.throws(() => journal.readTaskFile(f.project, `automations/${globalSchedule}/state.md`), { code: 'not_found' });
    assert.throws(() => journal.readTaskFile(secondProject, `automations/${globalSchedule}/state.md`), { code: 'not_found' });

    // Modifying P2's folder expires the multi-project trial preview.
    const seedSecond = journal.putTaskFile({
      task: secondProject, name: `automations/${globalSchedule}/state.md`, opId: randomUUID(), bytes: Buffer.from('X'),
      result: null, grant: () => ({ actor: { kind: 'human' }, task: secondProject }),
    });
    assert.equal(seedSecond.state, 'published');
    assert.equal((await f.post('try', { automation: globalSchedule, previewHash: gsPreview.hash })).status, 409);

    const gsFresh = automationTrialPreviewResultSchema.parse(
      await f.json(f.post('preview', { automation: globalSchedule, version: gsView.latest.digest, trial: true, syntheticEvent: gsEvent })),
    ).preview!;
    assert.equal(gsFresh.trigger?.reason, 'invalid,A,XB');
    const gsTrial = await f.json(f.post('try', { automation: globalSchedule, previewHash: gsFresh.hash }));
    const gsTrialRun = await f.finished(globalSchedule, gsTrial.run.number);
    assert.equal(gsTrialRun.run.state, 'done');
    assert.equal(String(journal.readTaskFile(f.project, `automations/${globalSchedule}/state.md`)), 'A');
    assert.equal(String(journal.readTaskFile(secondProject, `automations/${globalSchedule}/state.md`)), 'XB');

    // 4. Unsaved automation preview: location is null, overlay works, project scope is enforced.
    const unsaved = automationProgramPreviewResultSchema.parse(await f.json(f.post('preview', {
      under: f.project,
      files: [{
        path: 'main.ts',
        source: `
export const config = ${JSON.stringify({ on: scheduled, limits: { perDay: 10 } })};
/** Check unsaved preview folder behavior. */
export async function trigger(_event, { folder }) {
  const before = await folder.list();
  await folder.put({ path: 'draft.md', content: 'temp', expectedDigest: null });
  const after = await folder.get({ path: 'draft.md' });
  let cross = 'none';
  try { await folder.list({ projectId: ${JSON.stringify(secondProject)} }); }
  catch (error) { cross = error.code; }
  return { run: false, reason: [String(before.location), after.content, cross].join(',') };
}
/** Unused. */
export function run() {}
`,
      }],
      syntheticEvent: gsEvent,
    }))).preview!;
    assert.equal(unsaved.trigger?.reason, 'null,temp,forbidden');
  } finally { await f.close(); }
});

for (const interruption of ['reserved', 'receipted', 'conflict'] as const) {
  test(`the folder write record follows publication after an interruption at ${interruption}`, async t => {
    const f = await operationFixture(t);
    const journal = new FileJournal(f.root);
    const original = FileJournal.prototype.putTaskFile;
    try {
      const automation = await f.enable('Save a recovery note', { on: scheduled, limits: { perDay: 10 } }, `
/** Save a note during the trigger. */
export async function trigger(_event, { folder }) {
  try {
    await folder.put({ path: 'notes.md', content: 'Saved note', expectedDigest: null });
    return { run: false, reason: 'Saved' };
  } catch (error) {
    if (!['temporary', 'conflict'].includes(error.code)) throw error;
    return { run: false, reason: error.code };
  }
}
/** Intentionally skips. */
export function run() {}
`);
      const file = `automations/${automation}/notes.md`;
      const absolute = join(f.root, 'tasks', f.project, file);
      const interrupted = t.mock.method(FileJournal.prototype, 'putTaskFile', function (this: FileJournal, input: Parameters<typeof original>[0]) {
        const writer = new FileJournal(this.root, phase => {
          if (interruption === 'conflict' && phase === 'renamed') writeFileSync(absolute, 'Changed during publication');
          if (phase === interruption) throw new Error('Synthetic interruption');
        });
        return original.call(writer, input);
      });
      const number = await f.runNow(automation, 'interrupted write');
      const { run } = await f.finished(automation, number);
      const operation = run.operations.find(row => row.name === 'folder.put');
      assert.equal(run.reason, interruption === 'reserved' ? 'temporary' : interruption === 'conflict' ? 'conflict' : 'Saved');
      assert.equal(operation?.outcome, interruption === 'receipted' ? 'done' : 'running');
      interrupted.mock.restore();
      if (interruption !== 'receipted') {
        await f.close();
        const recovered = await startServer(f.root, 0, { hostSource: { supported: false, platform: 'test' }, installBuiltinAutomations: false });
        try {
          const target = new URL('/api/commands/automation/run/get', recovered.url);
          target.search = new URLSearchParams({ automation, number: String(number) }).toString();
          const { run } = automationProgramRunViewSchema.parse(await f.json(fetch(target)));
          const operation = run.operations.find(row => row.name === 'folder.put');
          assert.equal(operation?.outcome, interruption === 'conflict' ? 'failed' : 'done');
          assert.equal(operation?.code, interruption === 'conflict' ? 'conflict' : null);
        } finally { await recovered.close(); }
      }
      if (interruption === 'conflict') assert.equal(readFileSync(absolute, 'utf8'), 'Changed during publication');
      else assert.equal(String(journal.readTaskFile(f.project, file)), 'Saved note');
    } finally { await f.close(); }
  });
}

test('a trial expires if previewed memory changes after the condition starts', async t => {
  let change: (() => void) | undefined;
  const f = await operationFixture(t, () => change?.());
  try {
    const automation = await f.enable('Review a note before saving', {
      on: scheduled, uses: { ai: { reader } }, limits: { perDay: 10, tasksPerRun: 1 },
    }, `
/** Read a note after checking the input. */
export async function trigger(_event, context) {
  await context.ai.ask({ ai: 'reader', prompt: 'Read the example' });
  try {
    const { digest } = await context.folder.get({ path: 'notes.md' });
    await context.folder.put({ path: 'notes.md', content: 'From the trial', expectedDigest: digest });
  } catch (error) {
    return { run: true, reason: error.operation + ': ' + error.code };
  }
  return { run: true, reason: 'Proceed' };
}
/** Create a follow-up task. */
export async function run(_event, context) {
  await context.tasks.create({ title: 'Follow-up' });
  return { summary: 'Created' };
}
`);
    const journal = new FileJournal(f.root), file = `automations/${automation}/notes.md`;
    const seed = journal.putTaskFile({ task: f.project, name: file, opId: randomUUID(), bytes: Buffer.from('Previewed'),
      result: null, grant: () => ({ actor: { kind: 'human' }, task: f.project }) });
    assert.ok(seed.state === 'published');
    const view = (await f.getAutomation(automation)).automation;
    const preview = (await f.json(f.post('preview', { automation, version: view.latest.digest, trial: true }))).preview;
    change = () => {
      change = undefined;
      writeFileSync(join(f.root, 'tasks', f.project, file), 'Changed after the trial started');
    };
    const saved = await f.json(f.post('try', { automation, previewHash: preview.hash }));
    const { run } = await f.finished(automation, saved.run.number);
    assert.equal(run.state, 'skipped');
    assert.match(run.reason ?? '', /run the preview again/);
    assert.equal(run.trigger?.reason, 'folder.get: conflict');
    assert.equal(run.operations.some(row => row.name === 'tasks.create'), false);
    assert.equal(String(journal.readTaskFile(f.project, file)), 'Changed after the trial started');
  } finally { await f.close(); }
});
