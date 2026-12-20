import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import {
  automationCalendarSchema, automationProgramListResultSchema, automationProgramPreviewResultSchema, automationProgramRunReceiptSchema, automationProgramRunViewSchema, automationProgramRunsViewSchema,
  automationProgramViewSchema, automationTrialCandidateDisplaySchema, automationTrialCandidatesResultSchema, automationTrialPreviewResultSchema, automationTrialReceiptSchema, automationWrittenEvent, type AutomationBundle, type AutomationConfig, type AutomationProgramView,
} from '@alpacawork/contract/automation-program';
import { readBundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { bundleNowRead, bundleNowWrite } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { pruneBundleHistory } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { taskEventTail } from '@alpacawork/backend/test-dist/control/task-history.js';
import { startServer, type ServerOptions } from '@alpacawork/backend/test-dist/receiver/server.js';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { installAutomationAiStub, type AutomationAiStubOptions } from './helpers/automation-ai-stub.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { taskFlow } from './task-flow.fixture.ts';

const schedule: AutomationConfig = {
  on: { event: 'schedule', where: { cron: '0 0 1 1 *' } }, timezone: 'UTC', limits: { perDay: 5 },
};
const completed: AutomationConfig = {
  on: { event: 'task.state_changed', where: { to: 'done' } }, timezone: 'UTC', limits: { perDay: 5 },
};
const bundle = (config: AutomationConfig, source: string): AutomationBundle => [{
  path: 'main.ts', source: `export const config = ${JSON.stringify(config)};\n${source}`,
}];
const summaryBundle = (config: AutomationConfig, summary: string) => bundle(config, `
  /** Report one result. */
  export async function run() { return { summary: ${JSON.stringify(summary)} }; }
`);

async function eventually<T>(read: () => T | Promise<T>, ready: (value: T) => boolean): Promise<T> {
  const deadline = performance.now() + 8_000;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (performance.now() >= deadline) assert.fail(`Expected the automation to progress. Last value: ${JSON.stringify(value)}`);
    await delay(25);
  }
}

async function fixture(t: TestContext, ai = false, options?: Partial<Pick<ServerOptions, 'verifyAutomationHttp'>> & Pick<AutomationAiStubOptions, 'review' | 'reviewGateFile'>) {
  const environment = new Map(['PATH', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'ALPACAWORK_MANAGED_RELEASES']
    .map(name => [name, process.env[name]]));
  const cleanups: (() => void)[] = [];
  let cache: string | undefined;
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    try { await server?.close(); }
    finally {
      try {
        // Materialized bundle directories are intentionally read-only while serving.
        if (cache && existsSync(cache)) {
          for (const entry of readdirSync(cache, { recursive: true, withFileTypes: true })) {
            if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o700);
          }
        }
        for (const clean of cleanups.reverse()) clean();
      } finally {
        for (const [name, value] of environment) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    }
  });
  const flow = await taskFlow({ after: clean => cleanups.push(clean) });
  cache = join(flow.root, '.automations');
  process.env.XDG_CONFIG_HOME = join(flow.root, 'config');
  process.env.XDG_STATE_HOME = join(flow.root, 'state');
  process.env.CLAUDE_CONFIG_DIR = join(flow.root, 'claude-settings');
  delete process.env.ALPACAWORK_MANAGED_RELEASES;
  const stub = installAutomationAiStub(flow.root, { reply: 'Yes', logPrompts: true,
    ...(options?.review ? { review: options.review } : {}), ...(options?.reviewGateFile ? { reviewGateFile: options.reviewGateFile } : {}) });
  process.env.PATH = stub.path;
  if (ai) {
    const fake = fixtureAgentSetting('claude');
    fake.params = Object.fromEntries(Object.keys(fake.params).map(key => [key, []]));
    writeFileSync(join(flow.root, 'config.yaml'), stringify({ agents: { fake, review: fixtureAgentSetting('claude') } }));
  }
  async function start() {
    server = await startServer(flow.root, 0, { hostSource: { supported: false, platform: 'test' }, ...(options?.verifyAutomationHttp ? { verifyAutomationHttp: options.verifyAutomationHttp } : {}) });
  }
  await start();
  function sendRaw(command: string, body: string | undefined, query: Record<string, string> = {}): Promise<Response> {
    const url = new URL('/api/commands/automation/' + command, server!.url);
    url.search = new URLSearchParams(query).toString();
    return commandFetch(url, body && {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    });
  }
  function send(command: string, input?: object, query: Record<string, string> = {}): Promise<Response> {
    return sendRaw(command, input && JSON.stringify(input), query);
  }
  async function request(command: string, input?: object, query?: Record<string, string>): Promise<unknown> {
    const response = await send(command, input, query);
    const body = await response.text();
    assert.equal(response.status, 200, body);
    return JSON.parse(body);
  }
  async function edit(command: string, input: object) {
    const result = await request(command, input);
    assert.ok(result && typeof result === 'object' && 'automation' in result);
    return automationProgramViewSchema.parse(result.automation);
  }
  const create = (name: string, files: AutomationBundle) => edit('new', { name, under: flow.project, files });
  const enable = (draft: AutomationProgramView) =>
    edit('enable', { automation: draft.id, expectedHash: draft.hash, acknowledgeReview: true });
  const save = (draft: AutomationProgramView, files: AutomationBundle) =>
    edit('save', { automation: draft.id, expectedHash: draft.hash, files });
  const setApproval = (draft: AutomationProgramView, approval: 'manual' | 'auto') =>
    edit('approval/set', { automation: draft.id, expectedHash: draft.hash, approval });
  const runs = async (automation: string) => automationProgramRunsViewSchema.parse(await request('run/list', undefined, { automation })).runs;
  const runNow = async (automation: string) => automationProgramRunReceiptSchema.parse(await request('run/now', { automation })).run;
  async function complete(title: string) {
    const seat = await flow.work(await flow.task(title));
    await flow.report(seat, 'done');
    flow.end(seat);
    return seat.id;
  }
  async function waitForEvents(automation: string) {
    // Wait for the event consumer to commit before asserting that nothing launched.
    const tail = bundleNowRead(flow.root, taskEventTail);
    await eventually(() => bundleNowRead(flow.root, db => readBundleAutomation(db, automation).eventAfter),
      current => current !== null && current >= tail);
  }
  async function restart() {
    await server!.close();
    await start();
  }
  return { ...flow, send, sendRaw, request, create, enable, edit, save, setApproval, runs, runNow, complete, waitForEvents, restart, get prompts() { return stub.readPrompts(); } };
}

test('trigger commands share the receipt limit and replay saved operations at capacity', async t => {
  const f = await fixture(t);
  const signal = await f.enable(await f.create('Receive updates', summaryBundle({
    ...schedule, on: { event: 'signal' },
  }, 'Received')));
  const other = await f.enable(await f.create('Scheduled check', summaryBundle(schedule, 'Checked')));
  const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
  bundleNowWrite(f.root, db => {
    const { uuid } = readBundleAutomation(db, signal.id);
    db.prepare(`WITH RECURSIVE seed(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seed WHERE n<2047)
      INSERT INTO cli_operations SELECT 'old-trigger-'||n,'automation/signal','fixture',200,'{}',? FROM seed`).run(old);
    db.prepare(`INSERT INTO automation_trigger_receipts(op_id,automation_id)
      SELECT op_id,? FROM cli_operations WHERE op_id LIKE 'old-trigger-%'`).run(uuid);
    db.prepare("INSERT INTO cli_operations VALUES ('old-unrelated','task/comment','fixture',200,'{}',?)").run(old);
  });
  const invalidTrial = await f.send('try', { automation: signal.id, previewHash: 'a'.repeat(64) });
  assert.equal(invalidTrial.status, 409);
  assert.equal((await invalidTrial.json()).error.code, 'conflict');

  const input = { automation: signal.id, key: 'delivery', opId: randomUUID() };
  const accepted = await f.request('signal', input);
  assert.deepEqual(await f.request('signal', input), accepted);
  for (const [command, values] of [
    ['signal', { key: input.key }],
    ['run/now', {}],
    ['try', { previewHash: 'a'.repeat(64) }],
  ] as const) {
    const blocked = await f.send(command, { automation: signal.id, ...values });
    assert.equal(blocked.status, 409);
    assert.equal((await blocked.json()).error.code, 'busy', command);
  }
  await f.runNow(other.id);

  bundleNowWrite(f.root, db => pruneBundleHistory(db, new Date()));
  bundleNowRead(f.root, db => {
    assert.equal(db.prepare("SELECT count(*) AS n FROM cli_operations WHERE op_id LIKE 'old-trigger-%'").get()!.n, 0);
    assert.ok(db.prepare("SELECT 1 FROM cli_operations WHERE op_id='old-unrelated'").get());
    assert.equal(db.prepare('SELECT count(*) AS n FROM automation_trigger_receipts').get()!.n, 2);
  });
  const duplicate = await f.request('signal', { automation: signal.id, key: input.key });
  assert.equal((duplicate as { duplicate: boolean }).duplicate, true);
  assert.equal(bundleNowRead(f.root, db => db.prepare('SELECT count(*) AS n FROM automation_trigger_receipts').get()!.n), 3);
});

test('the calendar shows the active schedule and past runs, then hides them when disabled', async t => {
  const f = await fixture(t);
  const hourInTokyo = (new Date().getUTCHours() + 6 + 9) % 24;
  const daily: AutomationConfig = { ...schedule, on: { event: 'schedule', where: { cron: `0 ${hourInTokyo} * * *` } }, timezone: 'Asia/Tokyo' };
  const clock = await f.enable(await f.create('Daily check', summaryBundle(daily, 'Checked')));
  const draft = await f.save(clock, summaryBundle(schedule, 'New draft'));
  await f.enable(await f.create('On completion', summaryBundle(completed, 'Checked')));
  await f.create('Draft schedule', summaryBundle(daily, 'Checked'));
  await f.runNow(clock.id);
  const runs = await eventually(() => f.runs(clock.id), rows => rows[0]?.state === 'done');

  const next = new Date(clock.nextAt!);
  const calendar = async () => automationCalendarSchema.parse(await f.request('calendar', undefined, {
    under: f.project, start: runs[0]!.at, end: new Date(next.getTime() + 86_400_000).toISOString(),
  }));
  const directory = automationProgramListResultSchema.parse(await f.request('list'));
  const listed = directory.automations.find(item => item.id === clock.id)!;
  assert.deepEqual(listed.live?.when, clock.live?.facts.when);
  assert.deepEqual(listed.latest.when, draft.latest.facts.when);
  assert.equal(listed.day.done, 1);

  const entry = { automationId: clock.id, name: clock.name };
  assert.deepEqual(await calendar(), { entries: [
    { ...entry, at: runs[0]!.at, state: 'done' },
    { ...entry, at: next.toISOString(), state: 'scheduled' },
  ], truncated: false });

  await f.edit('disable', { automation: clock.id });
  assert.deepEqual(await calendar(), { entries: [], truncated: false });
});

test('saving and listing a destination reveal its host without its credentials', async t => {
  const url = 'https://hooks.example.test:8443/private/token?key=sample';
  const f = await fixture(t, false, { verifyAutomationHttp: async destination => destination.href === url ? null : 'http_destination_unreachable' });
  const input = { under: f.project, name: 'chat', url, header: 'X-API-Key: sample' };
  const visible = { destinations: [{ name: 'chat', host: 'hooks.example.test', ready: true, usedBy: [] }] };
  assert.deepEqual(await f.request('destination/set', input), visible);
  assert.deepEqual(await f.request('destination/list', undefined, { under: f.project }), visible);
});

test('static misses and daily-limit skips start neither the program nor AI', { timeout: 20_000 }, async t => {
  const f = await fixture(t, true);
  const marker = join(f.root, 'program-loads');
  const release = join(f.root, 'allow-trigger');
  const config: AutomationConfig = {
    ...completed, limits: { perDay: 1 }, uses: { ai: { checker: { agent: 'review', model: 'sonnet', effort: 'high' } } },
  };
  const draft = await f.create('One completion per day', bundle(config, `
    import { appendFileSync } from 'node:fs';
    import { access } from 'node:fs/promises';
    import { setTimeout as delay } from 'node:timers/promises';
    appendFileSync(${JSON.stringify(marker)}, 'loaded\\n');
    /** Ask about the task. */
    export async function condition(_event, context) {
      for (let attempt = 0; attempt < 400; attempt++) {
        if (await access(${JSON.stringify(release)}).then(() => true, () => false)) break;
        await delay(25);
      }
      const { reply } = await context.agent.run({ ai: 'checker', prompt: 'Did the fixture finish?' });
      return { run: reply === 'Yes', reason: 'Checked the task' };
    }
    /** Report the selected task. */
    export async function run() { return { summary: 'Ran once' }; }
  `));
  const active = await f.enable(draft);
  const miss = await f.work(await f.task('Task not yet done'));
  await f.waitForEvents(active.id);
  assert.deepEqual(await f.runs(active.id), []);
  assert.equal(existsSync(marker), false);
  assert.deepEqual(f.prompts, []);

  await f.report(miss, 'done');
  f.end(miss);
  await eventually(() => existsSync(marker), Boolean);
  await f.complete('Another task finished while the first condition was running');
  await f.waitForEvents(active.id);
  writeFileSync(release, '');
  const rows = await eventually(() => f.runs(active.id), entries => entries[0]?.state === 'skipped');
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.reasonKind, 'daily_limit');
  assert.equal(rows[0]?.startedAt, null);
  assert.equal(rows[1]?.summary, 'Ran once');
  assert.equal(readFileSync(marker, 'utf8'), 'loaded\n');
  assert.deepEqual(f.prompts, ['Did the fixture finish?']);
  const updated = await f.request('get', undefined, { automation: active.id }) as { automation: AutomationProgramView };
  assert.equal(updated.automation.latest.facts.ai[0]?.costHint, null);
});

test('a state-change event is dispatched once across save, off and on, and restart', { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const initial = await f.enable(await f.create('Follow up completion', summaryBundle(completed, 'First version')));
  const completedTask = await f.complete('Completed during first activation');
  const beforeSave = await eventually(() => f.runs(initial.id), entries => entries[0]?.state === 'done');
  assert.equal(beforeSave.length, 1);
  const scoped = automationProgramRunsViewSchema.parse(await f.request('run/list', undefined, { task: completedTask }));
  assert.deepEqual(scoped.runs, beforeSave);
  const byProject = automationProgramRunsViewSchema.parse(await f.request('run/list', undefined,
    { under: f.project, ids: initial.id }));
  assert.deepEqual(byProject.runs, beforeSave);

  const draft = await f.save(initial, summaryBundle(completed, 'Second version'));
  await f.complete('Completed immediately after saving');
  const afterSave = await eventually(() => f.runs(initial.id), entries =>
    entries.length > 1 && entries[0]?.state === 'done');
  assert.equal(afterSave.length, 2);
  assert.deepEqual(afterSave.map(run => run.summary), ['First version', 'First version']);
  assert.equal(afterSave[1]?.event.ref, beforeSave[0]?.event.ref);
  const disabled = await f.edit('disable', { automation: draft.id });
  await f.complete('Completed while automation was off');
  const active = await f.enable(disabled);
  await f.complete('Completed during second activation');
  const beforeRestart = await eventually(() => f.runs(active.id), entries => entries[0]?.summary === 'Second version');
  assert.equal(beforeRestart.length, 3);
  assert.deepEqual(beforeRestart.map(run => run.summary), ['Second version', 'First version', 'First version']);
  assert.equal(new Set(beforeRestart.map(run => run.event.ref)).size, 3);

  await f.restart();
  await f.plan('A task that does not match after restart');
  await f.waitForEvents(initial.id);
  assert.deepEqual((await f.runs(initial.id)).map(run => run.event.ref), beforeRestart.map(run => run.event.ref));
});

test('saving changes the draft and an in-flight run finishes on its original version', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const started = join(f.root, 'program-started');
  const release = join(f.root, 'allow-finish');
  const initial = await f.enable(await f.create('Versioned report', bundle(schedule, `
    import { writeFile, access } from 'node:fs/promises';
    import { setTimeout as delay } from 'node:timers/promises';
    /** Wait for the fixture before reporting. */
    export async function run() {
      await writeFile(${JSON.stringify(started)}, 'first');
      for (let attempt = 0; attempt < 400; attempt++) {
        if (await access(${JSON.stringify(release)}).then(() => true, () => false)) return { summary: 'First version' };
        await delay(25);
      }
      throw new Error('The test did not release the first version');
    }
  `)));
  const originalRun = await f.runNow(initial.id);
  await eventually(() => existsSync(started), Boolean);
  const draft = await f.save(initial, summaryBundle(schedule, 'Second version'));
  assert.equal(draft.awaitingEnable, true);
  assert.equal(draft.live?.digest, initial.latest.digest);
  assert.notEqual(draft.latest.digest, initial.latest.digest);
  const active = await f.enable(draft);
  assert.equal(active.awaitingEnable, false);
  assert.equal(active.live?.digest, draft.latest.digest);
  writeFileSync(release, '');
  const first = await eventually(() => f.runs(initial.id), rows => rows[0]?.state === 'done');
  assert.equal(first[0]?.number, originalRun.number);
  assert.equal(first[0]?.digest, initial.latest.digest);
  assert.equal(first[0]?.summary, 'First version');

  const next = await f.runNow(initial.id);
  const rows = await eventually(() => f.runs(initial.id), entries => entries[0]?.number === next.number && entries[0]?.state === 'done');
  assert.equal(rows[0]?.digest, draft.latest.digest);
  assert.equal(rows[0]?.summary, 'Second version');
});

test('a graceful restart records an interrupted automation and exposes its failure', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const started = join(f.root, 'interrupted-program-started');
  const automation = await f.enable(await f.create('Interrupted report', bundle(schedule, `
    import { writeFile } from 'node:fs/promises';
    import { setTimeout as delay } from 'node:timers/promises';
    /** Wait for the server to close. */
    export async function run(_event, context) {
      await writeFile(${JSON.stringify(started)}, '');
      await delay(60_000, undefined, { signal: context.abortSignal });
      return { summary: 'Completed' };
    }
  `)));
  const admitted = await f.runNow(automation.id);
  await eventually(() => existsSync(started), Boolean);

  await f.restart();

  const runs = await f.runs(automation.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.number, admitted.number);
  assert.equal(runs[0]?.state, 'failed');
  assert.equal(runs[0]?.reasonKind, 'interrupted');
  assert.ok(runs[0]?.finishedAt);
  const view = automationProgramViewSchema.parse(
    (await f.request('get', undefined, { automation: automation.id }) as { automation: unknown }).automation);
  const failure = view.attention.find(item => item.kind === 'failed');
  assert.equal(failure?.run, admitted.number);
  assert.equal(failure?.reasonKind, 'interrupted');
});

test('run history separates a program message from an unavailable AI and its failed operation', { timeout: 20_000 }, async t => {
  const f = await fixture(t, true);
  const ownMessage = 'The backup is unusually small';
  const custom = await f.enable(await f.create('Check the backup', bundle(schedule, `
    /** Check the backup size. */
    export async function run() {
      await new Promise(() => setTimeout(() => { throw ${JSON.stringify(ownMessage)}; }, 0));
    }
  `)));
  const unavailable = await f.enable(await f.create('Request a review', bundle({
    ...schedule, limits: { ...schedule.limits, tasksPerRun: 1 },
    uses: { ai: { reviewer: { agent: 'review', model: 'sonnet', effort: 'high' } } },
  }, `
    /** Ask an AI to review the backup. */
    export async function run(_event, context) {
      await context.tasks.createAndRequest({ title: 'Review the backup', ai: 'reviewer', instruction: 'Check the backup size.' });
      return { summary: 'The review was requested' };
    }
  `)));
  writeFileSync(join(f.root, 'config.yaml'), stringify({ agents: { fake: fixtureAgentSetting('claude') } }));

  for (const id of [custom.id, unavailable.id]) await f.runNow(id);

  const [withMessage] = await eventually(() => f.runs(custom.id), rows => rows[0]?.state === 'failed');
  assert.equal(withMessage?.reasonKind, 'program_failed');
  assert.equal(withMessage?.reason, ownMessage);
  assert.equal(withMessage?.error?.message, ownMessage);
  assert.equal(withMessage?.error?.code, null);

  const [withCode] = await eventually(() => f.runs(unavailable.id), rows => rows[0]?.state === 'failed');
  assert.equal(withCode?.reasonKind, 'ai_unavailable');
  assert.equal(withCode?.reason, null);
  assert.equal(withCode?.error?.code, 'ai_unavailable');
  assert.equal(withCode?.error?.message, null);
  const detail = automationProgramRunViewSchema.parse(await f.request('run/get', undefined,
    { automation: unavailable.id, number: String(withCode!.number) }));
  assert.deepEqual(detail.run.operations.map(({ name, code, outcome, result }) => ({ name, code, outcome, result })),
    [{ name: 'tasks.createAndRequest', code: 'ai_unavailable', outcome: 'failed', result: null }]);
});

test('turning an automation off after three failures keeps the last failure in its attention', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const automation = await f.enable(await f.create('Check the backup', bundle(schedule, `
    /** Check the backup. */
    export async function run() { throw new Error('The backup is unusually small'); }
  `)));
  for (const number of [1, 2, 3]) {
    await f.runNow(automation.id);
    await eventually(() => f.runs(automation.id), rows => rows[0]?.number === number && rows[0]?.state === 'failed');
  }
  const view = await f.request('get', undefined, { automation: automation.id }) as { automation: AutomationProgramView };
  assert.equal(view.automation.disabledReason, 'consecutive_failures');
  assert.equal(view.automation.enabled, false);
  const failure = view.automation.attention.find(item => item.kind === 'failed');
  assert.equal(failure?.run, 3);
  assert.equal(failure?.reason, 'The backup is unusually small');
});

test('trial candidates send one example and previews show only the chosen input', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const signal = await f.create('Signal check', bundle({ ...schedule, on: { event: 'signal' } }, `
    /** Explain whether to act on the supplied signal. */
    export async function condition(event) {
      const service = event.items.at(-1)?.data.service;
      return { run: service !== 'ignore', reason: service ?? 'no service' };
    }
    /** Record the signal. */
    export async function run() { return { summary: 'Received', report: 'Full report for history' }; }
  `));
  const read = (view: AutomationProgramView) => f.request('trial-candidates', undefined, { automation: view.id, version: view.latest.digest });
  const zero = automationTrialCandidatesResultSchema.parse(await read(signal));
  assert.deepEqual([zero.candidates, zero.example], [[], null]);
  await f.enable(signal);
  const data = (service: string) => ({ service, payload: 'x'.repeat(8_192) + service,
    ...Object.fromEntries(Array.from({ length: 11 }, (_, index) => ['field' + index, index])), title: 'Deployment ' + service });
  await f.request('signal', { automation: signal.id, key: 'first', data: data('first') });
  await eventually(() => f.runs(signal.id), rows => rows[0]?.state === 'done');
  await f.request('signal', { automation: signal.id, key: 'second', data: data('second') });
  await eventually(() => f.runs(signal.id), rows => rows.length === 2 && rows[0]?.state === 'done');

  const opened = automationTrialCandidatesResultSchema.parse(await read(signal));
  assert.deepEqual(opened.candidates.map(({ title }) => title), ['Deployment second', 'Deployment first']);
  assert.deepEqual(opened.example, data('second'));
  assert.ok(opened.candidates.every(candidate => candidate.fields.every(([, value]) => value.length <= 240)));
  assert.ok(opened.candidates.every(candidate => candidate.hasMore && !candidate.fields.some(([key]) => key === 'title')));
  const details = [];
  for (const candidate of opened.candidates) {
    details.push(automationTrialCandidateDisplaySchema.parse(await f.request('trial-candidate-detail', undefined, {
      automation: signal.id, version: signal.latest.digest, event: candidate.ref,
    })));
  }
  assert.deepEqual(details.map(choice => choice.fields.find(([key]) => key === 'payload')?.[1]), [data('second').payload, data('first').payload]);
  const input = { automation: signal.id, version: signal.latest.digest, trial: true };
  const inspect = async (choice: object) => automationTrialPreviewResultSchema.parse(await f.request('preview', { ...input, ...choice }));
  const hashes: string[] = [];
  for (const [at, service] of ['second', 'first'].entries()) {
    const selected = await inspect({ event: opened.candidates[at]!.ref });
    assert.equal(selected.preview?.condition?.reason, service);
    assert.equal(selected.preview?.outcome.summary, 'Received');
    assert.equal(Object.hasOwn(selected.preview!.outcome, 'report'), false);
    hashes.push(selected.preview!.hash);
  }
  const syntheticEvent = automationWrittenEvent('signal', new Date().toISOString(), { service: 'ignore' });
  const manual = await inspect({ syntheticEvent });
  assert.equal(manual.preview?.condition?.run, false);
  assert.equal(manual.preview?.condition?.reason, 'ignore');
  const nested = (depth: number) => {
    let value: unknown = 1;
    for (let index = 0; index < depth; index++) value = [value];
    return value;
  };
  const atLimit = automationWrittenEvent('signal', new Date().toISOString(), nested(64));
  const limited = await inspect({ syntheticEvent: atLimit });
  assert.equal(limited.preview?.condition?.run, true);
  assert.equal(limited.preview?.condition?.reason, 'no service');
  const overLimit = await f.send('preview', {
    ...input, syntheticEvent: automationWrittenEvent('signal', new Date().toISOString(), nested(65)),
  });
  assert.equal(overLimit.status, 400);
  assert.equal((await overLimit.json()).error.code, 'invalid_input');
  const veryDeep = automationWrittenEvent('signal', new Date().toISOString(), '__DEEP__');
  const rawVeryDeep = JSON.stringify({ ...input, syntheticEvent: veryDeep })
    .replace('"__DEEP__"', '['.repeat(5000) + '1' + ']'.repeat(5000));
  const tooDeep = await f.sendRaw('preview', rawVeryDeep);
  assert.equal(tooDeep.status, 400);
  assert.equal((await tooDeep.json()).error.code, 'invalid_input');
  assert.equal((await f.send('try', { automation: signal.id, previewHash: manual.preview!.hash })).status, 409);
  assert.equal((await f.send('preview', { ...input, event: 'nonexistent' })).status, 404);
  bundleNowWrite(f.root, db => {
    db.prepare("UPDATE automation_previews SET at=? WHERE json_extract(result,'$.hash')=?")
      .run(new Date(Date.now() - 8 * 86_400_000).toISOString(), hashes[0]!);
  });
  const expired = await f.send('try', { automation: signal.id, previewHash: hashes[0], receipt: 'start' });
  assert.equal(expired.status, 409);
  assert.deepEqual((await expired.json()).error.detail, { kind: 'automation_preview_expired' });
  const refreshed = await inspect({ event: opened.candidates[0]!.ref });
  assert.equal(refreshed.preview?.condition?.reason, 'second');
  assert.notEqual(refreshed.preview?.hash, hashes[0]);
  const action = { automation: signal.id, previewHash: refreshed.preview!.hash, receipt: 'start', opId: randomUUID() };
  const receipt = automationTrialReceiptSchema.parse(await f.request('try', action));
  assert.deepEqual(await f.request('try', action), receipt);
  await eventually(() => f.runs(signal.id), rows => rows[0]?.number === receipt.number && rows[0].state === 'done');
  const detail = automationProgramRunViewSchema.parse(await f.request('run/get', undefined, { automation: signal.id, number: String(receipt.number) }));
  assert.equal(detail.run.report, 'Full report for history');
  assert.equal(detail.event?.ref, opened.candidates[0]!.ref);
  const disabled = await f.edit('disable', { automation: signal.id });
  const changed = await f.save(disabled, summaryBundle({ ...schedule, on: { event: 'signal' } }, 'Updated'));
  assert.notEqual(changed.latest.digest, input.version);
  assert.equal((await f.send('preview', { ...input, syntheticEvent })).status, 409);

  const task = await f.create('Completed tasks', summaryBundle(completed, 'Checked'));
  await f.complete('Finished the first task');
  const latestTask = await f.complete('Finished the second task');
  const completedChoices = automationTrialCandidatesResultSchema.parse(await read(task));
  assert.equal(completedChoices.candidates.length, 2);
  assert.equal(completedChoices.candidates[0]?.fields.find(([key]) => key === 'task')?.[1], latestTask);
  assert.match(JSON.stringify(completedChoices.example), /Finished the second task/);
});

test('two-stage previews substitute task creation and follow the exact inspected files into the saved version',
  { timeout: 20_000 }, async t => {
    const f = await fixture(t, true);
    const files = bundle({ ...schedule, limits: { ...schedule.limits, tasksPerRun: 1 },
      uses: { ai: { checker: { agent: 'review', model: 'sonnet', effort: 'high' } } } }, `
      /** Select one example. */
      export async function condition() { return { run: true, reason: 'Selected the example' }; }
      /** Create a follow-up task. */
      export async function run(_event, context) {
        await context.tasks.list({ limit: 1 });
        const task = await context.tasks.create({ title: 'Preview-only task' });
        await context.agent.run({ ai: 'checker', prompt: 'Check the synthetic trial' });
        return { summary: task.preview ? 'Would create ' + task.taskId : 'Created a task', report: 'Synthetic preview report' };
      }
    `);
    const taskCount = () => bundleNowRead(f.root, db => db.prepare('SELECT count(*) AS count FROM tasks').get()!.count);
    const before = taskCount();
    const inspect = async (run: boolean) => automationProgramPreviewResultSchema.parse(await f.request('preview', {
      under: f.project, files, run,
    })).preview;
    const conditionOnly = await inspect(false);
    assert.equal(conditionOnly?.condition?.reason, 'Selected the example');
    assert.deepEqual(conditionOnly?.operations, []);
    const full = await inspect(true);
    assert.ok(full);
    assert.equal(full.outcome.summary, 'Would create Preview-only task');
    assert.equal(full.outcome.report, 'Synthetic preview report');
    const [list, create, ask] = full.operations;
    assert.deepEqual([list?.name, list?.replaced], ['tasks.list', false]);
    assert.deepEqual([create?.name, create?.replaced, create?.result], ['tasks.create', true, { taskId: 'preview-1', preview: true }]);
    assert.deepEqual([ask?.name, ask?.input, ask?.result], ['agent.run', { ai: 'checker' }, null]);
    assert.equal(taskCount(), before);

    const globalPreview = automationProgramPreviewResultSchema.parse(await f.request('preview', { files, run: true })).preview;
    assert.equal(globalPreview?.outcome.state, 'failed');
    const globalCreate = globalPreview?.operations.find(operation => operation.name === 'tasks.create');
    assert.deepEqual([globalCreate?.outcome, globalCreate?.code], ['failed', 'invalid']);

    const saved = await f.create('Previewed follow-up', files);
    const intent = { name: 'tasks.create', code: null, outcome: 'done', target: null,
      input: { title: 'Preview-only task', instruction: null, ai: null }, httpStatus: null };
    assert.deepEqual(saved.latest.preview, { intents: [intent] });
    assert.equal(taskCount(), before);

    const trial = automationTrialPreviewResultSchema.parse(await f.request('preview', { automation: saved.id, trial: true, version: saved.latest.digest }));
    assert.ok(trial.preview);
    const [judgment] = trial.preview.judgments;
    assert.ok(judgment && typeof judgment.durationMs === 'number');
    assert.deepEqual(trial, {
      trial: { dailyLimit: false, directEffects: false },
      preview: { hash: trial.preview.hash, ran: true, condition: { run: true, reason: 'Selected the example' },
        intents: [{ ...intent, request: false }],
        judgments: [{ result: null, usage: { model: 'sonnet', costUsd: null }, durationMs: judgment.durationMs }],
        outcome: { state: 'done', summary: 'Would create Preview-only task', error: null } },
    });
    assert.equal(taskCount(), before);
    const admitted = automationProgramRunReceiptSchema.parse(await f.request('try', { automation: saved.id, previewHash: trial.preview.hash }));
    assert.deepEqual([admitted.run.state, admitted.run.operations, admitted.run.output, admitted.run.report], ['running', [], [], null]);
    const rows = await eventually(() => f.runs(saved.id), entries => entries[0]?.state === 'done');
    assert.equal(rows[0]?.mode, 'trial');
    const detail = automationProgramRunViewSchema.parse(await f.request('run/get', undefined, { automation: saved.id, number: '1' }));
    assert.equal(detail.run.report, 'Synthetic preview report');
    assert.deepEqual(detail.run.operations.map(operation => operation.name), ['tasks.list', 'tasks.create', 'agent.run']);
    const result = await f.request('get', undefined, { automation: saved.id }) as { automation: unknown };
    const after = automationProgramViewSchema.parse(result.automation);
    assert.deepEqual(after.latest.preview, { intents: [intent] });
    assert.equal(after.lastRun, null);
    assert.equal(taskCount(), Number(before) + 1);
  });

test('preview and trial reject versions saved with an older SDK contract', async t => {
  const f = await fixture(t);
  const saved = await f.create('Outdated SDK', summaryBundle(schedule, 'Ran'));
  const trial = automationTrialPreviewResultSchema.parse(await f.request('preview', {
    automation: saved.id, trial: true, version: saved.latest.digest,
  }));
  assert.ok(trial.preview);
  bundleNowWrite(f.root, db => {
    db.prepare('UPDATE automation_bundles SET contract_version=1 WHERE digest=?').run(saved.latest.digest);
  });
  for (const [command, input] of [
    ['preview', { automation: saved.id, run: true }],
    ['preview', { automation: saved.id, trial: true, version: saved.latest.digest }],
    ['try', { automation: saved.id, previewHash: trial.preview.hash }],
  ] as const) {
    const response = await f.send(command, input);
    assert.equal(response.status, 409, `${command} should reject an older SDK version`);
    assert.match(await response.text(), /Save with the current SDK/);
  }

  const direct = await f.create('Outdated SDK with direct fetch', bundle(schedule, `
    /** Call fetch directly. */
    export async function run() {
      await fetch('https://example.invalid');
      return { summary: 'Ran' };
    }
  `));
  bundleNowWrite(f.root, db => {
    db.prepare('UPDATE automation_bundles SET contract_version=1 WHERE digest=?').run(direct.latest.digest);
  });
  const directTrial = await f.send('preview', { automation: direct.id, trial: true, version: direct.latest.digest });
  assert.equal(directTrial.status, 409);
  assert.match(await directTrial.text(), /Save with the current SDK/);
});

test('needsBeforeEnable and typed review refusal stay consistent across list and detail through pause, resume, and new versions', async t => {
  const f = await fixture(t, false, { review: { state: 'fix', summary: 'Check before enabling', findings: [] } });
  const listEntry = async (id: string) => {
    const listed = await f.request('list', undefined, { under: f.project }) as { automations: Array<{ id: string; needsBeforeEnable: boolean }> };
    return listed.automations.find(entry => entry.id === id);
  };
  const draft = await f.create('Toggleable report', summaryBundle(schedule, 'Ran'));
  assert.equal(draft.latest.review.state, 'fix');
  assert.equal(draft.needsBeforeEnable, true);
  assert.equal((await listEntry(draft.id))?.needsBeforeEnable, true);
  const rejected = await f.send('enable', { automation: draft.id, expectedHash: draft.hash });
  assert.equal(rejected.status, 409);
  const rejectedBody = await rejected.json() as { error?: { reason?: { kind?: string } } };
  assert.equal(rejectedBody.error?.reason?.kind, 'automation_review_unacknowledged');

  const enabled = await f.enable(draft);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.needsBeforeEnable, false);
  assert.ok(enabled.latest.review.acknowledged);

  const disabled = await f.edit('disable', { automation: enabled.id });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.needsBeforeEnable, false);
  assert.equal((await listEntry(disabled.id))?.needsBeforeEnable, false);

  const reenabled = await f.edit('enable', { automation: disabled.id, expectedHash: disabled.hash });
  assert.equal(reenabled.enabled, true);
  assert.deepEqual(reenabled.latest.review.acknowledged, enabled.latest.review.acknowledged);

  const updated = await f.save(reenabled, summaryBundle(schedule, 'Ran v2'));
  assert.equal(updated.needsBeforeEnable, true);
  assert.equal((await listEntry(updated.id))?.needsBeforeEnable, true);
  const rejectedUpdate = await f.send('enable', { automation: updated.id, expectedHash: updated.hash });
  assert.equal(rejectedUpdate.status, 409);

  // Even when a newer version has an ok review, pausing and re-enabling still requires confirmation before switching to the never-enabled version.
  const okFixture = await fixture(t);
  const v1 = await okFixture.enable(await okFixture.create('Ok versioned report', summaryBundle(schedule, 'v1')));
  const v2Saved = await okFixture.save(v1, summaryBundle(schedule, 'v2'));
  const pausedWithNewer = await okFixture.edit('disable', { automation: v2Saved.id });
  assert.equal(pausedWithNewer.needsBeforeEnable, true);
  assert.equal(pausedWithNewer.awaitingEnable, true);
  assert.equal(pausedWithNewer.lastEnabledDigest, v1.latest.digest);
  assert.equal(pausedWithNewer.attention.some(item => item.kind === 'awaiting_enable'), false);
  const okListed = await okFixture.request('list', undefined, { under: okFixture.project }) as {
    automations: Array<{ id: string; needsBeforeEnable: boolean; awaitingEnable: boolean; attention: Array<{ kind: string }> }>;
  };
  const listedPaused = okListed.automations.find(entry => entry.id === pausedWithNewer.id);
  assert.equal(listedPaused?.needsBeforeEnable, true);
  assert.equal(listedPaused?.awaitingEnable, true);
  assert.equal(listedPaused?.attention.some(item => item.kind === 'awaiting_enable'), false);
});

test('edits require a person by default, and automatic review applies only a running latest edit', async t => {
  const f = await fixture(t);
  const v1 = await f.create('Apply edits', summaryBundle(schedule, 'v1'));
  assert.equal(v1.editApproval, 'manual');
  assert.deepEqual(v1.editStatus, { state: 'awaiting', reason: 'manual' });
  const enabled = await f.enable(v1);
  assert.equal(enabled.live?.digest, v1.latest.digest);
  assert.deepEqual(enabled.editStatus, { state: 'applied', by: 'person' });

  const v2 = await f.save(enabled, summaryBundle(schedule, 'v2'));
  assert.notEqual(v2.latest.digest, v1.latest.digest);
  assert.equal(v2.live?.digest, v1.latest.digest);
  assert.equal(v2.awaitingEnable, true);
  assert.deepEqual(v2.editStatus, { state: 'awaiting', reason: 'manual' });

  const auto = await f.setApproval(v2, 'auto');
  assert.equal(auto.editApproval, 'auto');
  assert.equal(auto.live?.digest, v1.latest.digest);
  assert.deepEqual(auto.editStatus, { state: 'awaiting', reason: 'unapplied' });

  const v3 = await f.save(auto, summaryBundle(schedule, 'v3'));
  assert.equal(v3.live?.digest, v3.latest.digest);
  assert.equal(v3.awaitingEnable, false);
  assert.deepEqual(v3.editStatus, { state: 'applied', by: 'review' });

  const changes = bundleNowRead(f.root, db => db.prepare(`SELECT c.kind,c.actor,c.digest,c.acknowledgement
    FROM automation_changes c JOIN automations a ON a.id=c.automation_id WHERE a.external_id=? ORDER BY c.revision`).all(v1.id));
  const last = changes.at(-1) as Record<string, unknown>;
  assert.equal(last.kind, 'enabled');
  assert.equal(last.actor, 'system');
  assert.equal(last.digest, v3.latest.digest);
  assert.equal((JSON.parse(String(last.acknowledgement)) as { source?: string }).source, 'review');
  assert.ok(changes.some(row => row.kind === 'approval_changed'));
  const history = bundleNowRead(f.root, db => db.prepare(`SELECT h.action,h.actor FROM change_history h WHERE h.kind='automation' AND h.target_id=? ORDER BY h.seq DESC LIMIT 1`).get(v1.id));
  assert.deepEqual({ ...history }, { action: 'activated', actor: 'system' });
});

test('automatic review falls back to people for fix, unavailable, initial, and stopped edits', async t => {
  const fixF = await fixture(t, false, {
    review: { state: 'ok', summary: 'Needs a look', findings: [{ level: 'must', file: 'missing.ts', line: 999, title: 'Fix it', text: 'Needs a fix.' }] },
  });
  const fixDraft = await fixF.create('Fix review', summaryBundle(schedule, 'v1'));
  assert.equal(fixDraft.latest.review.state, 'fix');
  assert.deepEqual(fixDraft.latest.review.findings.map(finding => [finding.level, finding.title]), [['must', 'Fix it']]);
  const fixEnabled = await fixF.enable(fixDraft);
  const fixAuto = await fixF.setApproval(fixEnabled, 'auto');
  const fixEdit = await fixF.save(fixAuto, summaryBundle(schedule, 'v2'));
  assert.equal(fixEdit.live?.digest, fixEnabled.latest.digest);
  assert.equal(fixEdit.latest.review.state, 'fix');
  assert.deepEqual(fixEdit.editStatus, { state: 'awaiting', reason: 'review_fix' });
  assert.equal(fixEdit.awaitingEnable, true);
  assert.equal(fixEdit.needsBeforeEnable, true);
  const refused = await fixF.send('enable', { automation: fixEdit.id, expectedHash: fixEdit.hash });
  assert.equal(refused.status, 409);
  const confirmed = await fixF.edit('enable', { automation: fixEdit.id, expectedHash: fixEdit.hash, acknowledgeReview: true });
  assert.equal(confirmed.live?.digest, fixEdit.latest.digest);
  assert.deepEqual(confirmed.editStatus, { state: 'applied', by: 'person' });

  const unavailableF = await fixture(t);
  const unavailableBase = await unavailableF.enable(await unavailableF.create('Unavailable review', summaryBundle(schedule, 'v1')));
  const unavailableAuto = await unavailableF.setApproval(unavailableBase, 'auto');
  writeFileSync(join(unavailableF.root, 'config.yaml'), stringify({ agents: {} }));
  const unavailableEdit = await unavailableF.save(unavailableAuto, summaryBundle(schedule, 'v2'));
  assert.equal(unavailableEdit.latest.review.state, 'unavailable');
  assert.equal(unavailableEdit.live?.digest, unavailableBase.latest.digest);
  assert.deepEqual(unavailableEdit.editStatus, { state: 'awaiting', reason: 'review_unavailable' });
  assert.equal(unavailableEdit.awaitingEnable, true);
  assert.equal(unavailableEdit.needsBeforeEnable, true);

  const f = await fixture(t);
  const draft = await f.create('Initial enable', summaryBundle(schedule, 'v1'));
  const autoDraft = await f.setApproval(draft, 'auto');
  assert.equal(autoDraft.enabled, false);
  assert.equal(autoDraft.live, null);
  assert.deepEqual(autoDraft.editStatus, { state: 'awaiting', reason: 'not_running' });
  const draft2 = await f.save(autoDraft, summaryBundle(schedule, 'v2'));
  assert.equal(draft2.enabled, false);
  assert.equal(draft2.live, null);
  assert.deepEqual(draft2.editStatus, { state: 'awaiting', reason: 'not_running' });
  const initiallyEnabled = await f.edit('enable', { automation: draft2.id, expectedHash: draft2.hash });
  assert.equal(initiallyEnabled.enabled, true);
  assert.equal(initiallyEnabled.live?.digest, draft2.latest.digest);
  assert.deepEqual(initiallyEnabled.editStatus, { state: 'applied', by: 'person' });

  const disabled = await f.edit('disable', { automation: initiallyEnabled.id });
  const stoppedEdit = await f.save(disabled, summaryBundle(schedule, 'v3'));
  assert.equal(stoppedEdit.enabled, false);
  assert.equal(stoppedEdit.live, null);
  assert.equal(stoppedEdit.latest.review.state, 'ok');
  assert.deepEqual(stoppedEdit.editStatus, { state: 'awaiting', reason: 'not_running' });
  assert.equal(stoppedEdit.needsBeforeEnable, true);
  const resumed = await f.edit('enable', { automation: stoppedEdit.id, expectedHash: stoppedEdit.hash });
  assert.equal(resumed.enabled, true);
  assert.equal(resumed.live?.digest, stoppedEdit.latest.digest);
  assert.deepEqual(resumed.editStatus, { state: 'applied', by: 'person' });
});

test('automatic review leaves edits that add coordinator access or destinations for a person', async t => {
  const f = await fixture(t, false, { verifyAutomationHttp: async () => null });
  const v1 = await f.enable(await f.create('Coordinator access', summaryBundle(schedule, 'v1')));
  const auto = await f.setApproval(v1, 'auto');
  const v2 = await f.save(auto, bundle({ ...schedule, uses: { coordinator: true } }, `
    /** Report one result. */
    export async function run() { return { summary: 'v2' }; }
  `));
  assert.equal(v2.latest.facts.coordinator, true);
  assert.equal(v2.live?.digest, v1.latest.digest);
  assert.equal(v2.latest.review.state, 'ok');
  assert.equal(v2.awaitingEnable, true);
  assert.equal(v2.needsBeforeEnable, true);
  assert.deepEqual(v2.editStatus, { state: 'awaiting', reason: 'permission_change' });
  const listed = await f.request('list', undefined, { under: f.project }) as { automations: Array<{ id: string; needsBeforeEnable: boolean }> };
  assert.equal(listed.automations.find(entry => entry.id === v2.id)?.needsBeforeEnable, true);

  const confirmed = await f.edit('enable', { automation: v2.id, expectedHash: v2.hash });
  assert.equal(confirmed.live?.digest, v2.latest.digest);
  assert.deepEqual(confirmed.editStatus, { state: 'applied', by: 'person' });
  const v3 = await f.save(confirmed, summaryBundle(schedule, 'v3'));
  assert.equal(v3.live?.digest, v3.latest.digest);
  assert.deepEqual(v3.editStatus, { state: 'applied', by: 'review' });

  await f.request('destination/set', { under: f.project, name: 'alerts', url: 'https://alerts.example.test/hook' });
  await f.request('destination/set', { under: f.project, name: 'updates', url: 'https://updates.example.test/hook' });
  const runWith = (destinations: string[], summary: string) => bundle({
    ...schedule, uses: { destinations },
  }, `/** Report one result. */\nexport async function run() { return { summary: ${JSON.stringify(summary)} }; }`);
  const d1 = await f.enable(await f.create('Destination access', runWith(['alerts'], 'd1')));
  const dAuto = await f.setApproval(d1, 'auto');
  const d2 = await f.save(dAuto, runWith(['alerts', 'updates'], 'd2'));
  assert.equal(d2.live?.digest, d1.latest.digest);
  assert.equal(d2.latest.review.state, 'ok');
  assert.equal(d2.awaitingEnable, true);
  assert.equal(d2.needsBeforeEnable, true);
  assert.deepEqual(d2.editStatus, { state: 'awaiting', reason: 'permission_change' });
  const dListed = await f.request('list', undefined, { under: f.project }) as { automations: Array<{ id: string; needsBeforeEnable: boolean }> };
  assert.equal(dListed.automations.find(entry => entry.id === d2.id)?.needsBeforeEnable, true);
  const dConfirmed = await f.edit('enable', { automation: d2.id, expectedHash: d2.hash });
  assert.equal(dConfirmed.live?.digest, d2.latest.digest);
  assert.deepEqual(dConfirmed.editStatus, { state: 'applied', by: 'person' });
  const d3 = await f.save(dConfirmed, runWith(['alerts'], 'd3'));
  assert.equal(d3.live?.digest, d3.latest.digest);
  assert.deepEqual(d3.editStatus, { state: 'applied', by: 'review' });
});

test('stale automatic reviews never replace a stopped, superseded, manually configured, or retried version', { timeout: 30_000 }, async t => {
  const gateRoot = mkdtempSync(join(tmpdir(), 'alpacawork-review-gate-'));
  const gate = join(gateRoot, 'open');
  writeFileSync(gate, '');
  t.after(() => rmSync(gateRoot, { recursive: true, force: true }));
  const f = await fixture(t, false, { reviewGateFile: gate });
  const viewOf = async (id: string) => automationProgramViewSchema.parse(
    (await f.request('get', undefined, { automation: id }) as { automation: unknown }).automation);
  const waitReviewing = async (id: string, previous: string) => {
    const state = await eventually(() => bundleNowRead(f.root, db => {
      const automation = readBundleAutomation(db, id);
      const row = db.prepare('SELECT review FROM automation_versions WHERE automation_id=? AND digest=?').get(automation.uuid, automation.latest);
      return { latest: automation.latest, review: typeof row?.review === 'string' ? String((JSON.parse(row.review) as { state?: unknown }).state) : null };
    }), value => value.latest !== previous && value.review === 'running');
    return state.latest;
  };
  const parsed = async (response: Promise<Response>) => {
    const answer = await response;
    const text = await answer.text();
    assert.equal(answer.status, 200, text);
    return automationProgramViewSchema.parse((JSON.parse(text) as { automation: unknown }).automation);
  };

  const stoppedTarget = await f.enable(await f.create('Stop during review', summaryBundle(schedule, 'v1')));
  const stoppedAuto = await f.setApproval(stoppedTarget, 'auto');
  rmSync(gate);
  const stoppedSave = f.send('save', { automation: stoppedAuto.id, expectedHash: stoppedAuto.hash, files: summaryBundle(schedule, 'v2') });
  const stoppedDigest = await waitReviewing(stoppedAuto.id, stoppedAuto.latest.digest);
  await f.edit('disable', { automation: stoppedAuto.id });
  writeFileSync(gate, '');
  const stoppedView = await parsed(stoppedSave);
  assert.equal(stoppedView.latest.digest, stoppedDigest);
  assert.equal(stoppedView.latest.review.state, 'ok');
  assert.equal(stoppedView.enabled, false);
  assert.equal(stoppedView.live, null);
  assert.deepEqual(stoppedView.editStatus, { state: 'awaiting', reason: 'not_running' });

  const settingTarget = await f.enable(await f.create('Setting during review', summaryBundle(schedule, 'v1')));
  const settingAuto = await f.setApproval(settingTarget, 'auto');
  rmSync(gate);
  const settingSave = f.send('save', { automation: settingAuto.id, expectedHash: settingAuto.hash, files: summaryBundle(schedule, 'v2') });
  const settingDigest = await waitReviewing(settingAuto.id, settingAuto.latest.digest);
  const settingCurrent = await viewOf(settingAuto.id);
  const manual = await f.setApproval(settingCurrent, 'manual');
  assert.equal(manual.editApproval, 'manual');
  writeFileSync(gate, '');
  const settingView = await parsed(settingSave);
  assert.equal(settingView.latest.digest, settingDigest);
  assert.equal(settingView.latest.review.state, 'ok');
  assert.equal(settingView.editApproval, 'manual');
  assert.equal(settingView.live?.digest, settingTarget.latest.digest);
  assert.deepEqual(settingView.editStatus, { state: 'awaiting', reason: 'manual' });

  const nextTarget = await f.enable(await f.create('New version during review', summaryBundle(schedule, 'v1')));
  const nextAuto = await f.setApproval(nextTarget, 'auto');
  rmSync(gate);
  const saveV2 = f.send('save', { automation: nextAuto.id, expectedHash: nextAuto.hash, files: summaryBundle(schedule, 'v2') });
  const v2Digest = await waitReviewing(nextAuto.id, nextAuto.latest.digest);
  const currentV2 = await viewOf(nextAuto.id);
  const saveV3 = f.send('save', { automation: currentV2.id, expectedHash: currentV2.hash, files: summaryBundle(schedule, 'v3') });
  const v3Digest = await waitReviewing(nextAuto.id, v2Digest);
  assert.notEqual(v3Digest, v2Digest);
  writeFileSync(gate, '');
  await Promise.all([parsed(saveV2), parsed(saveV3)]);
  const nextView = await viewOf(nextAuto.id);
  assert.equal(nextView.latest.digest, v3Digest);
  assert.equal(nextView.live?.digest, v3Digest);
  assert.deepEqual(nextView.editStatus, { state: 'applied', by: 'review' });

  const restoreTarget = await f.enable(await f.create('Restore during review', summaryBundle(schedule, 'v1')));
  const restoreAuto = await f.setApproval(restoreTarget, 'auto');
  rmSync(gate);
  const restoreSave = f.send('save', { automation: restoreAuto.id, expectedHash: restoreAuto.hash, files: summaryBundle(schedule, 'v2') });
  const restoreDigest = await waitReviewing(restoreAuto.id, restoreAuto.latest.digest);
  const restoreCurrent = await viewOf(restoreAuto.id);
  const restoredV1 = await f.request('restore', {
    automation: restoreAuto.id, expectedHash: restoreCurrent.hash, version: restoreTarget.latest.digest,
  }) as { automation: unknown };
  assert.equal(automationProgramViewSchema.parse(restoredV1.automation).latest.digest, restoreTarget.latest.digest);
  const restoreV1View = await viewOf(restoreAuto.id);
  const restoredV2 = await f.request('restore', {
    automation: restoreAuto.id, expectedHash: restoreV1View.hash, version: restoreDigest,
  }) as { automation: unknown };
  assert.equal(automationProgramViewSchema.parse(restoredV2.automation).latest.digest, restoreDigest);
  writeFileSync(gate, '');
  const restoredView = await parsed(restoreSave);
  assert.equal(restoredView.latest.digest, restoreDigest);
  assert.equal(restoredView.latest.review.state, 'ok');
  assert.equal(restoredView.live?.digest, restoreTarget.latest.digest);
  assert.deepEqual(restoredView.editStatus, { state: 'awaiting', reason: 'unapplied' });

  const retryTarget = await f.enable(await f.create('Retry the same save', summaryBundle(schedule, 'v1')));
  const opId = randomUUID();
  const retryInput = { automation: retryTarget.id, expectedHash: retryTarget.hash, files: summaryBundle(schedule, 'v2'), opId };
  const retrySaved = automationProgramViewSchema.parse(
    (await f.request('save', retryInput) as { automation: unknown }).automation);
  assert.equal(retrySaved.live?.digest, retryTarget.latest.digest);
  assert.equal(retrySaved.latest.review.state, 'ok');
  assert.deepEqual(retrySaved.editStatus, { state: 'awaiting', reason: 'manual' });
  const retryAuto = await f.setApproval(retrySaved, 'auto');
  assert.equal(retryAuto.live?.digest, retryTarget.latest.digest);
  assert.deepEqual(retryAuto.editStatus, { state: 'awaiting', reason: 'unapplied' });
  const replay = await f.request('save', retryInput) as { automation: unknown };
  assert.equal(automationProgramViewSchema.parse(replay.automation).latest.digest, retrySaved.latest.digest);
  const retryView = await viewOf(retryTarget.id);
  assert.equal(retryView.latest.digest, retrySaved.latest.digest);
  assert.equal(retryView.live?.digest, retryTarget.latest.digest);
  assert.equal(retryView.latest.review.state, 'ok');
  assert.equal(retryView.editApproval, 'auto');
  assert.deepEqual(retryView.editStatus, { state: 'awaiting', reason: 'unapplied' });

  const atomicTarget = await f.enable(await f.create('Atomic review commit', summaryBundle(schedule, 'v1')));
  const atomicAuto = await f.setApproval(atomicTarget, 'auto');
  const atomicOpId = randomUUID();
  const atomicInput = { automation: atomicAuto.id, expectedHash: atomicAuto.hash, files: summaryBundle(schedule, 'v2'), opId: atomicOpId };
  rmSync(gate);
  const firstAttempt = f.send('save', atomicInput);
  const atomicDigest = await waitReviewing(atomicAuto.id, atomicAuto.latest.digest);
  bundleNowWrite(f.root, db => db.exec(`CREATE TRIGGER fail_review_apply BEFORE UPDATE ON automations
    WHEN NEW.live_digest IS NOT NULL AND OLD.live_digest IS NOT NEW.live_digest
    BEGIN SELECT RAISE(ABORT, 'forced review apply failure'); END`));
  writeFileSync(gate, '');
  const failed = await firstAttempt;
  assert.notEqual(failed.status, 200);
  await failed.text();
  const afterFailed = bundleNowRead(f.root, db => {
    const automation = readBundleAutomation(db, atomicAuto.id);
    const version = db.prepare('SELECT review FROM automation_versions WHERE automation_id=? AND digest=?').get(automation.uuid, automation.latest);
    return { live: automation.live, review: JSON.parse(String(version?.review)).state as string };
  });
  assert.equal(afterFailed.live, atomicTarget.latest.digest);
  assert.equal(afterFailed.review, 'running');
  bundleNowWrite(f.root, db => db.exec('DROP TRIGGER fail_review_apply'));
  const retried = await parsed(f.send('save', atomicInput));
  assert.equal(retried.latest.digest, atomicDigest);
  assert.equal(retried.live?.digest, atomicDigest);
  assert.equal(retried.latest.review.state, 'ok');
  assert.deepEqual(retried.editStatus, { state: 'applied', by: 'review' });
});
