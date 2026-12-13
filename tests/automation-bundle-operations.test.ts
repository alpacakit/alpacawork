import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AutomationJudgeTransport } from '@alpacawork/backend/test-dist/agents/adapters/judge-claude.js';
import { authorize } from '@alpacawork/backend/test-dist/control/authorize.js';
import { FileJournal } from '@alpacawork/backend/test-dist/control/file-journal.js';
import { enqueueBundleRun } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { readBundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { acceptSignal } from '@alpacawork/backend/test-dist/automations/signals.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { CLI_CONTRACT, CONTRACT_HEADER } from '@alpacawork/contract/client-contract';
import { RESTORE_HEADER } from '@alpacawork/contract/recovery';
import {
  automationProgramRunReceiptSchema, automationProgramRunViewSchema, automationProgramRunsViewSchema,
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

async function operationFixture(t: TestContext, builtinJudge?: AutomationJudgeTransport, onAiCall?: () => void) {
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
  writeFileSync(config, stringify({ ...settings, agents: { ...settings.agents, claude: builtinJudge ? { command: '/usr/bin/false' } : {} } }));
  const aiCalls: string[] = [];
  const server = await startServer(fixture.root, 0, {
    hostSource: { supported: false, platform: 'test' },
    installBuiltinAutomations: builtinJudge !== undefined,
    automationJudge: builtinJudge ?? (async (_executable, input) => {
      const material = JSON.parse(input);
      if (material.files) {
        return { kind: 'answer', model: 'synthetic-reviewer', text: JSON.stringify({ state: 'ok', summary: 'Reviewed', findings: [] }) };
      }
      aiCalls.push(material.prompt);
      onAiCall?.();
      return { kind: 'answer', model: 'synthetic-reader', text: 'Synthetic answer' };
    }),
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
  if (digest === null) await folder.put({ path: 'notes.md', content: 'note note', expectedDigest: null });
  else {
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
    const { symlinkSync } = await import('node:fs');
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

test('daily task allowance uses saved live creations and does not count trials', async t => {
  const f = await operationFixture(t);
  try {
    const automation = await f.enable('One task each day', { on: scheduled, limits: { perDay: 10, tasksPerRun: 1, tasksPerDay: 1 } }, `
/** Read today’s live task count. */
export async function trigger(_event, context) {
  const { today } = await context.automation.get();
  return { run: true, reason: String(today.tasksCreated) };
}
/** Create one task without selecting an AI. */
export async function run(_event, context) {
  await context.tasks.create({ title: 'Synthetic', request: false });
  return { summary: 'Created' };
}
`);
    const view = (await f.getAutomation(automation)).automation;
    const trial = (await f.json(f.post('preview', { automation, version: view.latest.digest, trial: true }))).preview;
    const receipt = await f.json(f.post('try', { automation, previewHash: trial.hash }));
    assert.equal((await f.finished(automation, receipt.run.number)).run.state, 'done');
    const first = await f.finished(automation, await f.runNow(automation, 'first live'));
    assert.equal(first.run.trigger?.reason, '0');
    assert.equal(first.run.state, 'done');
    const second = await f.finished(automation, await f.runNow(automation, 'second live'));
    assert.equal(second.run.trigger?.reason, '1');
    assert.equal(second.run.reasonKind, 'limit:tasks.create');
  } finally { await f.close(); }
});

test('the built-in registers repeated guidance and uses only its authorized folder tools', async t => {
  let closed: (() => Promise<Response>) | undefined;
  const f = await operationFixture(t, async (_executable, input, _signal, _model, _language, options) => {
    const { data } = JSON.parse(input);
    const reply = (value: unknown) => ({ kind: 'answer' as const, model: 'synthetic',
      text: JSON.stringify(value), usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 } });
    if (!options?.folder) return reply({ found: 'check', lasting: false, quote: data.text, why: 'Reusable' });
    const grant = options.folder.open();
    try {
      const { mcpServers: { folder } } = JSON.parse(readFileSync(grant.configPath, 'utf8'));
      const rpc = (id: number, method: string, params?: unknown) => fetch(folder.url, { method: 'POST',
        headers: { ...folder.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
      const call = (id: number, name: string, args: unknown) => rpc(id, 'tools/call', { name, arguments: args }).then(r => r.json());
      const list = await rpc(1, 'tools/list').then(r => r.json());
      assert.deepEqual(list.result.tools.map((tool: { name: string }) => tool.name), ['list', 'get', 'put', 'edit']);
      const get = { path: 'memory.md' };
      assert.equal((await call(2, 'get', get)).result.isError, true);
      grant.verified();
      assert.equal((await call(3, 'tasks.list', {})).error.code, -32602);
      const current = JSON.parse((await call(4, 'get', get)).result.content[0].text);
      if (current.digest === null) {
        const content = '# 指示から拾った決まりの候補\n\n## check-headers\n- 種類: check\n- 状態: 基準待ち\n- 明示: いいえ\n'
          + '- 出た所: ' + data.occurrence + '\n- 最後に出た日時: ' + data.at + '\n- 内容: Check heading order\n- 引用: Heading order\n';
        assert.equal((await call(5, 'put', { ...get, content, expectedDigest: null })).result.isError, undefined);
      } else if (!current.content.includes(data.occurrence)) {
        const oldText = /^- 出た所: .*$/m.exec(current.content)![0];
        const edit = { ...get, expectedDigest: current.digest, edits: [{ oldText, newText: oldText + ', ' + data.occurrence }] };
        const saved = await call(5, 'edit', edit);
        assert.equal(saved.result.isError, undefined);
        assert.deepEqual(await call(5, 'edit', edit), saved);
      }
      closed = () => rpc(6, 'tools/call', { name: 'get', arguments: get });
      return reply({ saved: false });
    } finally { await grant.close(); }
  });
  try {
    const automation = 'A1';
    const first = await f.task('First synthetic source'), second = await f.task('Second synthetic source');
    const description = 'Check the heading order and include the result in the evidence of the completed document.';
    const submit = async (taskId: string, ref: string) => {
      const at = new Date().toISOString();
      const syntheticEvent = { kind: 'task.message', type: 'instruction', role: 'user', by: 'human', ref, at, manual: true,
        title: 'Synthetic instruction', description, descriptionTruncated: false,
        task: { id: taskId, title: 'Synthetic source', origin: null, state: 'doing', userRequested: true } };
      const saved = await f.json(f.post('run/now', { automation, syntheticEvent }));
      const { run } = await f.finished(automation, saved.run.number);
      return run;
    };
    const ref = randomUUID();
    assert.equal((await submit(first.id, ref)).state, 'skipped');
    assert.equal((await closed!()).status, 403);
    assert.equal((await submit(first.id, ref)).state, 'skipped');
    assert.equal((await submit(first.id, randomUUID())).state, 'skipped');
    const ready = await submit(second.id, randomUUID());
    assert.equal(ready.state, 'done', ready.reason ?? undefined);
    assert.equal(ready.operations.filter(operation => operation.name === 'tasks.create' && operation.outcome === 'done').length, 1);
    const store = new ControlStore(f.root);
    try {
      store.read(db => {
        const creation = db.prepare("SELECT requested_task_id FROM automation_operations WHERE name='tasks.create' AND outcome='done'").get()!;
        const registration = { kind: 'run', role: 'owner', responsible: true, runId: 'R1', placementId: randomUUID(),
          taskId: String(creation.requested_task_id) } as const;
        const target = { task: f.project };
        const path = 'automations/A1/memory.md';
        assert.equal(authorize(db, registration, { name: 'file.write', path }, target).task, f.project);
        assert.throws(() => authorize(db, { ...registration, taskId: first.id }, { name: 'file.write', path }, target), { code: 'forbidden' });
        assert.throws(() => authorize(db, registration, { name: 'file.write', path: 'automations/A2/memory.md' }, target), { code: 'forbidden' });
      });
    } finally { store.close(); }
    const blocked = await submit(second.id, randomUUID());
    assert.equal(blocked.state, 'skipped');
    assert.match(blocked.reason ?? '', /registration task is in progress|登録のタスクが動いています/);
    const content = String(new FileJournal(f.root).readTaskFile(f.project, 'automations/A1/memory.md'));
    assert.equal(content.split(ref).length, 2);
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
  const f = await operationFixture(t, undefined, () => change?.());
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
  await context.tasks.create({ title: 'Follow-up', request: false });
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
