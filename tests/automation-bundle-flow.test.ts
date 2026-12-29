import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { stringify } from 'yaml';
import {
  automationCalendarSchema, automationProgramListResultSchema, automationProgramPreviewResultSchema, automationProgramRunReceiptSchema, automationProgramRunViewSchema, automationProgramRunsViewSchema,
  automationProgramViewResultSchema, automationProgramViewSchema, automationTrialCandidateDisplaySchema, automationTrialCandidatesResultSchema, automationTrialPreviewResultSchema, automationTrialReceiptSchema, automationWrittenEvent, type AutomationBundle, type AutomationConfig, type AutomationProgramView,
} from '@alpacawork/contract/automation-program';
import { readBundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { bundleNowRead, bundleNowWrite } from '@alpacawork/backend/test-dist/automations/bundle-runtime.js';
import { pruneBundleHistory } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { taskEventTail } from '@alpacawork/backend/test-dist/control/task-history.js';
import { startServer, type ServerOptions } from '@alpacawork/backend/test-dist/receiver/server.js';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { installAutomationAiStub } from './helpers/automation-ai-stub.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { postScopedSettings, setScopedSettings } from './helpers/scoped-settings.ts';
import { scopedSettingsResultSchema } from '@alpacawork/contract';
import { taskFlow } from './task-flow.fixture.ts';

const schedule: AutomationConfig = {
  on: { event: 'schedule', where: { cron: '0 0 1 1 *' } }, timezone: 'UTC', limits: { perDay: 5 },
};
const completed: AutomationConfig = {
  on: { event: 'task', where: { action: 'done' } }, timezone: 'UTC', limits: { perDay: 5 },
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

async function fixture(t: TestContext, ai = false, options?: Partial<Pick<ServerOptions, 'verifyAutomationHttp'>>) {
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
  const stub = installAutomationAiStub(flow.root, { reply: 'Yes', logPrompts: true });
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
  const create = (name: string, files: AutomationBundle) => edit('new', { name, under: flow.project, files, reason: 'Synthetic setup' });
  const enable = (draft: AutomationProgramView) =>
    edit('enable', { automation: draft.id, expectedHash: draft.hash, reason: 'Synthetic setup' });
  const save = (draft: AutomationProgramView, files: AutomationBundle) =>
    edit('save', { automation: draft.id, expectedHash: draft.hash, files, reason: 'Synthetic setup' });
  const setApproval = (draft: AutomationProgramView, approval: 'inherit' | 'manual' | 'auto') =>
    edit('approval/set', { automation: draft.id, expectedHash: draft.hash, approval, reason: 'Synthetic approval' });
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
  return { ...flow, get url() { return server!.url; }, send, sendRaw, request, create, enable, edit, save, setApproval, runs, runNow, complete, waitForEvents, restart, get prompts() { return stub.readPrompts(); } };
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

test('the calendar shows the active schedule and what past runs came to, and only the past once disabled', async t => {
  const f = await fixture(t);
  setScopedSettings(f.root, { 'automations.edit_approval': 'manual' });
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

  const entry = { automationId: clock.id, name: clock.name, count: 1, until: null, followed: [], received: null };
  const past = { ...entry, at: runs[0]!.at, outcome: 'quiet', text: 'Checked', run: { number: 1, state: 'done', tasks: [], recoveredAt: null } };
  assert.deepEqual(await calendar(), { entries: [
    past,
    { ...entry, at: next.toISOString(), outcome: 'scheduled', text: null, run: null },
  ], busyDays: [] });

  await f.edit('disable', { automation: clock.id, reason: 'Synthetic disable' });
  assert.deepEqual(await calendar(), { entries: [past], busyDays: [] });
});

test('an automation that names no time zone follows the setting, which an automation can read and change', async t => {
  const f = await fixture(t);
  const morning = (timezone?: string): AutomationConfig =>
    ({ on: { event: 'schedule', where: { cron: '0 9 * * *' } }, timezone, limits: { perDay: 5 } });
  const following = await f.enable(await f.create('Follows the setting', summaryBundle(morning(), 'Checked')));
  const fixed = await f.enable(await f.create('Names its own', summaryBundle(morning('UTC'), 'Checked')));
  const mover = await f.enable(await f.create('Moves the time zone', bundle(schedule, `
    /** Move the time zone. */
    export async function run(_event, aw) {
      const refused = await aw.settings.set({ timezone: 'Nowhere/Invalid' }).catch(error => error.code);
      const { language } = await aw.settings.get();
      const changed = await aw.settings.set({ timezone: 'Pacific/Honolulu' });
      const read = await aw.settings.get();
      return { summary: JSON.stringify({ refused, kept: changed.language === language, changed: changed.timezone, read: read.timezone, preview: changed.preview }) };
    }
  `)));
  const read = async (automation: string) =>
    automationProgramViewResultSchema.parse(await f.request('get', undefined, { automation })).automation;
  const before = await read(following.id);

  const tried = automationProgramPreviewResultSchema.parse(await f.request('preview', { automation: mover.id, run: true }));
  assert.match(JSON.stringify(tried), /Pacific\/Honolulu/);
  assert.equal((await read(following.id)).nextAt, before.nextAt, 'a preview leaves the setting alone');

  await f.runNow(mover.id);
  const [run] = await eventually(() => f.runs(mover.id), rows => rows[0]?.state === 'done' || rows[0]?.state === 'failed');
  assert.deepEqual(JSON.parse(String(run!.summary)),
    { refused: 'invalid', kept: true, changed: 'Pacific/Honolulu', read: 'Pacific/Honolulu', preview: false });
  const moved = await eventually(() => read(following.id), view => view.nextAt?.endsWith('T19:00:00.000Z') === true);
  assert.equal(moved.live?.facts.limits.timezone, 'Pacific/Honolulu');
  assert.equal((await read(fixed.id)).nextAt, fixed.nextAt);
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
  setScopedSettings(f.root, { 'automations.edit_approval': 'manual' });
  const initial = await f.enable(await f.create('Follow up completion', summaryBundle(completed, 'First version')));
  const completedTask = await f.complete('Completed during first activation');
  const beforeSave = await eventually(() => f.runs(initial.id), entries => entries[0]?.state === 'done');
  assert.equal(beforeSave.length, 1);
  const scoped = automationProgramRunsViewSchema.parse(await f.request('run/list', undefined, { task: completedTask }));
  assert.deepEqual(scoped.runs, beforeSave);
  const byProject = automationProgramRunsViewSchema.parse(await f.request('run/list', undefined,
    { under: f.project, automation: initial.id }));
  assert.deepEqual(byProject.runs, beforeSave);

  const draft = await f.save(initial, summaryBundle(completed, 'Second version'));
  await f.complete('Completed immediately after saving');
  const afterSave = await eventually(() => f.runs(initial.id), entries =>
    entries.length > 1 && entries[0]?.state === 'done');
  assert.equal(afterSave.length, 2);
  assert.deepEqual(afterSave.map(run => run.summary), ['First version', 'First version']);
  assert.equal(afterSave[1]?.event.ref, beforeSave[0]?.event.ref);
  const disabled = await f.edit('disable', { automation: draft.id, reason: 'Synthetic disable' });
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
  setScopedSettings(f.root, { 'automations.edit_approval': 'manual' });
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

test('what run() returns becomes the result, from nothing to a report', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const long = 'x'.repeat(20_000);
  const cases: [name: string, returned: string, expected: { summary: string | null; report: string | null; delivery: string | null }][] = [
    ['Nothing', 'undefined', { summary: null, report: null, delivery: null }],
    ['One line', `' Two tasks wait. '`, { summary: 'Two tasks wait.', report: null, delivery: null }],
    ['Several lines', `'Two tasks wait.\\n\\n- T1\\n- T2'`, { summary: 'Two tasks wait.', report: 'Two tasks wait.\n\n- T1\n- T2', delivery: 'list' }],
    ['Too long', JSON.stringify(long), { summary: 'x'.repeat(299) + '…', report: 'x'.repeat(16_381) + '…', delivery: 'list' }],
  ];
  await Promise.all(cases.map(async ([name, returned, expected]) => {
    const automation = await f.enable(await f.create(name, bundle(schedule, `
      /** Return one result. */
      export const run = () => ${returned};
    `)));
    const { number } = await f.runNow(automation.id);
    await eventually(() => f.runs(automation.id), rows => rows[0]?.finishedAt != null);
    const { run } = automationProgramRunViewSchema.parse(await f.request('run/get', undefined, { automation: automation.id, number: String(number) }));
    assert.equal(run.state, 'done', name);
    assert.deepEqual({ summary: run.summary, report: run.report, delivery: run.delivery }, expected, name);
  }));
});

test('work a program did not await goes on after its result without holding a slot', { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  const gate = join(f.root, 'finish-background');
  const waiting = `
    import { existsSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    const opened = async () => { while (!existsSync(${JSON.stringify(gate)})) await delay(20); };
  `;
  const background = await f.enable(await f.create('Go on in the background', bundle({ ...schedule, limits: { perDay: 20 } }, `${waiting}
    async function later(context) {
      await opened();
      const { tasks } = await context.tasks.list({ limit: 1 });
      console.log('listed ' + tasks.length);
    }
    /** Return first and look at the tasks later. */
    export async function run(_event, context) {
      void later(context);
      void Promise.reject(new Error('A stray failure'));
      return 'Returned';
    }
  `)));
  const read = async (number: number) => automationProgramRunViewSchema.parse(
    await f.request('run/get', undefined, { automation: background.id, number: String(number) })).run;
  const goesOn = (number: number) => eventually(() => read(number), run => run.phase === 'background');

  // Four would fill every slot, and one automation runs one at a time, unless going on gives both back.
  const numbers: number[] = [];
  for (let index = 0; index < 8; index++) {
    const { number } = await f.runNow(background.id);
    const run = await goesOn(number);
    assert.deepEqual([run.state, run.summary, run.finishedAt !== null], ['done', 'Returned', true]);
    numbers.push(number);
  }
  const refused = await f.runNow(background.id);
  const over = await eventually(() => read(refused.number), run => run.finishedAt !== null && run.phase === null);
  assert.deepEqual([over.state, over.summary, over.reasonKind], ['done', 'Returned', 'background_limit']);

  const [stopped, ...rest] = numbers;
  const current = await read(stopped!);
  await f.request('run/stop', { automation: background.id, number: stopped, expectedRunVersion: current.version });
  const cancelled = await eventually(() => read(stopped!), run => run.phase === null);
  assert.deepEqual([cancelled.state, cancelled.summary, cancelled.reasonKind], ['done', 'Returned', 'background_cancelled']);

  writeFileSync(gate, '');
  for (const number of rest) {
    const run = await eventually(() => read(number), run => run.phase === null);
    assert.deepEqual([run.state, run.summary, run.reasonKind, run.error?.message], ['done', 'Returned', 'background_failed', 'A stray failure']);
    assert.deepEqual(run.operations.map(({ name, outcome }) => [name, outcome]), [['tasks.list', 'done']]);
    assert.match(run.output.map(({ text }) => text).join(''), /listed 0/);
  }
  const view = automationProgramViewSchema.parse((await f.request('get', undefined, { automation: background.id }) as { automation: unknown }).automation);
  assert.deepEqual([view.enabled, view.attention], [true, []], 'failures after a result neither ask for attention nor turn it off');
});

test('a restart keeps the result of a run whose work was still going on', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const automation = await f.enable(await f.create('Restart in the background', bundle(schedule, `
    /** Leave a timer behind. */
    export const run = () => { setTimeout(() => {}, 60_000); return 'Returned'; };
  `)));
  await f.runNow(automation.id);
  await eventually(() => f.runs(automation.id), rows => rows[0]?.phase === 'background');
  await f.restart();
  const [run] = await f.runs(automation.id);
  assert.deepEqual([run?.state, run?.phase, run?.summary, run?.reasonKind], ['done', null, 'Returned', 'background_interrupted']);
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

test('a finished run does not ask for attention while its process is being stopped', { timeout: 20_000, skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  // The child outlives the program for a moment, as any cleanup may: stopping it takes about a second.
  const automation = await f.enable(await f.create('Leave a child behind', bundle(schedule, `
    import { spawn } from 'node:child_process';
    import { once } from 'node:events';
    /** Leave a child that ignores the first stop request. */
    export async function run() {
      const child = spawn('/bin/sh', ['-c', "trap '' TERM; echo ready; sleep 1"], { stdio: ['ignore', 'pipe', 'ignore'] });
      await once(child.stdout, 'data');
      child.unref();
      child.stdout.destroy();
      return { summary: 'Done' };
    }
  `)));
  await f.runNow(automation.id);
  const seen: { phase: string | null; attention: string[] }[] = [];
  await eventually(async () => {
    const view = await f.request('get', undefined, { automation: automation.id }) as { automation: AutomationProgramView };
    const [run] = await f.runs(automation.id);
    seen.push({ phase: run?.phase ?? null, attention: view.automation.attention.map(item => item.kind) });
    return run;
  }, run => run?.state === 'done');
  assert.ok(seen.some(read => read.phase === 'stopping'), 'the stop was observed while it was still going on');
  assert.deepEqual(seen.flatMap(read => read.attention), []);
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
  const stoppedReason = () => f.store(({ connection: db }) => ({
    ...db.prepare(`SELECT h.action,r.source,r.body FROM change_history h JOIN change_reasons r ON r.id=h.reason_id
      WHERE h.kind='automation' AND h.target_id=? AND h.action='deactivated' ORDER BY h.seq DESC LIMIT 1`).get(automation.id)!,
  }));
  assert.deepEqual(stoppedReason(), { action: 'deactivated', source: 'system', body: 'consecutive_failures' });
  await f.request('enable', {
    automation: automation.id, expectedHash: view.automation.hash, reason: 'Recheck the backup',
  });
  assert.deepEqual(stoppedReason(), { action: 'deactivated', source: 'system', body: 'consecutive_failures' });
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
  const disabled = await f.edit('disable', { automation: signal.id, reason: 'Synthetic disable' });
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

test('a skipped run someone started by hand stays apart from the skips its trigger caused', async t => {
  const f = await fixture(t);
  const signal = await f.enable(await f.create('Skips every run', bundle({ ...schedule, on: { event: 'signal' } }, `
    /** Never act. */
    export async function condition() { return { run: false, reason: 'Nothing to do' }; }
    /** Unused. */
    export async function run() { return { summary: 'Ran' }; }
  `)));
  const at = new Date().toISOString();
  const event = { kind: 'signal', ref: 'by-hand', at, manual: true, count: 1, firstAt: at, lastAt: at, items: [] };
  const byHand = () => f.request('run/now', { automation: signal.id, syntheticEvent: event });
  const byTrigger = (key: string) => f.request('signal', { automation: signal.id, key });
  const skips = async (total: number) => (await eventually(() => f.runs(signal.id), rows =>
    rows.every(row => row.state === 'skipped') && rows.reduce((sum, row) => sum + row.count, 0) === total))
    .map(row => [row.number, row.count]).sort(([a], [b]) => a! - b!);

  await byHand();
  await skips(1);
  await byTrigger('first');
  await skips(2);
  await byHand();
  await skips(3);
  await byTrigger('second');
  assert.deepEqual(await skips(4), [[1, 1], [2, 2], [3, 1]]);
  const starters = new Map((await f.runs(signal.id)).map(row => [row.number, row.startedBy?.kind ?? null]));
  assert.deepEqual([1, 2, 3].map(number => starters.get(number)), ['user', null, 'user']);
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

test('needsBeforeEnable stays consistent across list and detail through pause, resume, and new versions', async t => {
  const f = await fixture(t);
  setScopedSettings(f.root, { 'automations.edit_approval': 'manual' });
  const listEntry = async (id: string) => {
    const listed = await f.request('list', undefined, { under: f.project }) as {
      automations: Array<{ id: string; needsBeforeEnable: boolean; awaitingEnable: boolean; attention: Array<{ kind: string }> }>;
    };
    return listed.automations.find(entry => entry.id === id);
  };
  const draft = await f.create('Toggleable report', summaryBundle(schedule, 'Ran'));
  assert.equal(draft.needsBeforeEnable, true);
  assert.equal((await listEntry(draft.id))?.needsBeforeEnable, true);


  const enabled = await f.enable(draft);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.needsBeforeEnable, false);

  const disabled = await f.edit('disable', { automation: enabled.id, reason: 'Synthetic disable' });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.needsBeforeEnable, false);
  assert.equal((await listEntry(disabled.id))?.needsBeforeEnable, false);

  const reenabled = await f.edit('enable', { automation: disabled.id, expectedHash: disabled.hash, reason: 'Synthetic enable' });
  assert.equal(reenabled.enabled, true);

  const updated = await f.save(reenabled, summaryBundle(schedule, 'Ran v2'));
  assert.equal(updated.needsBeforeEnable, true);
  assert.equal((await listEntry(updated.id))?.needsBeforeEnable, true);
  const pausedWithNewer = await f.edit('disable', { automation: updated.id, reason: 'Synthetic disable' });
  assert.equal(pausedWithNewer.needsBeforeEnable, true);
  assert.equal(pausedWithNewer.awaitingEnable, true);
  assert.deepEqual(pausedWithNewer.lastEnabled, { digest: enabled.latest.digest, docs: enabled.latest.docs });
  assert.equal(pausedWithNewer.attention.some(item => item.kind === 'awaiting_enable'), false);
  const listedPaused = await listEntry(pausedWithNewer.id);
  assert.equal(listedPaused?.needsBeforeEnable, true);
  assert.equal(listedPaused?.awaitingEnable, true);
  assert.equal(listedPaused?.attention.some(item => item.kind === 'awaiting_enable'), false);
});

test('edits wait for a person where review is chosen, and automatic setting applies only a running latest edit', async t => {
  const f = await fixture(t);
  setScopedSettings(f.root, { 'automations.edit_approval': 'manual' });
  const v1 = await f.create('Apply edits', summaryBundle(schedule, 'v1'));
  assert.deepEqual(v1.editApproval, {
    setting: null, effective: 'manual',
    source: { kind: 'global' },
    inherited: { value: 'manual', source: { kind: 'global' } },
  });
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
  assert.equal(auto.editApproval.setting, 'auto');
  assert.equal(auto.editApproval.effective, 'auto');
  assert.deepEqual(auto.editApproval.source, { kind: 'automation' });
  assert.equal(auto.live?.digest, v1.latest.digest);
  assert.deepEqual(auto.editStatus, { state: 'awaiting', reason: 'unapplied' });

  const v3 = await f.save(auto, summaryBundle(schedule, 'v3'));
  assert.equal(v3.live?.digest, v3.latest.digest);
  assert.equal(v3.awaitingEnable, false);
  assert.deepEqual(v3.editStatus, { state: 'applied', by: 'auto' });

  const changes = bundleNowRead(f.root, db => db.prepare(`SELECT c.kind,c.actor,c.digest,c.acknowledgement
    FROM automation_changes c JOIN automations a ON a.id=c.automation_id WHERE a.external_id=? ORDER BY c.revision`).all(v1.id));
  const last = changes.at(-1) as Record<string, unknown>;
  assert.equal(last.kind, 'enabled');
  assert.equal(last.actor, 'system');
  assert.equal(last.digest, v3.latest.digest);
  assert.deepEqual(JSON.parse(String(last.acknowledgement)), { source: 'auto' });
  assert.ok(changes.some(row => row.kind === 'approval_changed'));
  const history = bundleNowRead(f.root, db => db.prepare(`SELECT h.action,h.actor FROM change_history h WHERE h.kind='automation' AND h.target_id=? ORDER BY h.seq DESC LIMIT 1`).get(v1.id));
  assert.deepEqual({ ...history }, { action: 'activated', actor: 'system' });
});

test('automatic edit approval leaves initial enable, stopped edits and restore waiting, and applies an edit that adds access', async t => {
  const f = await fixture(t, false, { verifyAutomationHttp: async () => null });
  const draft = await f.create('Initial enable', summaryBundle(schedule, 'v1'));
  const autoDraft = await f.setApproval(draft, 'auto');
  assert.equal(autoDraft.enabled, false);
  assert.equal(autoDraft.live, null);
  assert.deepEqual(autoDraft.editStatus, { state: 'awaiting', reason: 'not_running' });
  const draft2 = await f.save(autoDraft, summaryBundle(schedule, 'v2'));
  assert.equal(draft2.enabled, false);
  assert.equal(draft2.live, null);
  assert.deepEqual(draft2.editStatus, { state: 'awaiting', reason: 'not_running' });
  const initiallyEnabled = await f.edit('enable', { automation: draft2.id, expectedHash: draft2.hash, reason: 'Synthetic enable' });
  assert.equal(initiallyEnabled.enabled, true);
  assert.equal(initiallyEnabled.live?.digest, draft2.latest.digest);
  assert.deepEqual(initiallyEnabled.editStatus, { state: 'applied', by: 'person' });

  const disabled = await f.edit('disable', { automation: initiallyEnabled.id, reason: 'Synthetic disable' });
  const stoppedEdit = await f.save(disabled, summaryBundle(schedule, 'v3'));
  assert.equal(stoppedEdit.enabled, false);
  assert.equal(stoppedEdit.live, null);
  assert.deepEqual(stoppedEdit.editStatus, { state: 'awaiting', reason: 'not_running' });
  assert.equal(stoppedEdit.needsBeforeEnable, true);
  const resumed = await f.edit('enable', { automation: stoppedEdit.id, expectedHash: stoppedEdit.hash, reason: 'Synthetic resume' });
  assert.equal(resumed.enabled, true);
  assert.equal(resumed.live?.digest, stoppedEdit.latest.digest);
  assert.deepEqual(resumed.editStatus, { state: 'applied', by: 'person' });

  // Restoring an older version while running leaves it awaiting manual confirmation even under auto.
  const restored = await f.edit('restore', {
    automation: resumed.id, expectedHash: resumed.hash, version: draft.latest.digest, reason: 'Synthetic restore',
  });
  assert.equal(restored.latest.digest, draft.latest.digest);
  assert.equal(restored.live?.digest, stoppedEdit.latest.digest);
  assert.deepEqual(restored.editStatus, { state: 'awaiting', reason: 'unapplied' });

  // An edit that adds coordinator access or a destination applies like any other; one whose destination is not registered waits.
  await f.request('destination/set', { under: f.project, name: 'alerts', url: 'https://alerts.example.test/hook' });
  const runWith = (uses: object, summary: string) => bundle({ ...schedule, uses },
    `/** Report one result. */\nexport async function run() { return { summary: ${JSON.stringify(summary)} }; }`);
  const v1 = await f.enable(await f.create('Added access', summaryBundle(schedule, 'v1')));
  const v2 = await f.save(v1, runWith({ coordinator: true, destinations: ['alerts'] }, 'v2'));
  assert.equal(v2.live?.digest, v2.latest.digest);
  assert.deepEqual(v2.editStatus, { state: 'applied', by: 'auto' });
  const v3 = await f.save(v2, runWith({ destinations: ['alerts', 'updates'] }, 'v3'));
  assert.equal(v3.live?.digest, v2.latest.digest);
  assert.equal(v3.needsBeforeEnable, true);
  assert.deepEqual(v3.editStatus, { state: 'awaiting', reason: 'unapplied' });

  // Global & project inheritance propagates to automations without individual override, and individual override wins.
  const saved = async (response: Promise<Response>) => {
    const answer = await response;
    assert.equal(answer.status, 200, await answer.clone().text());
    return scopedSettingsResultSchema.parse(await answer.json());
  };
  const globalSet = await saved(postScopedSettings(f.url, { 'automations.edit_approval': 'auto' }, { reason: 'Enable global auto' }));
  assert.equal(globalSet.project, null);
  assert.equal(globalSet.settings['automations.edit_approval']!.effective, 'auto');

  const inherited = await f.enable(await f.create('Inherits global auto', summaryBundle(schedule, 'g1')));
  assert.equal(inherited.editApproval.setting, null);
  assert.equal(inherited.editApproval.effective, 'auto');
  assert.deepEqual(inherited.editApproval.source, { kind: 'global' });
  const inheritedEdit = await f.save(inherited, summaryBundle(schedule, 'g2'));
  assert.equal(inheritedEdit.live?.digest, inheritedEdit.latest.digest);
  assert.deepEqual(inheritedEdit.editStatus, { state: 'applied', by: 'auto' });

  // Project override to manual blocks auto-apply for inheriting automations in that project.
  const projectSet = await saved(postScopedSettings(f.url, { 'automations.edit_approval': 'manual' },
    { project: f.project, reason: 'Require project review' }));
  assert.equal(projectSet.project, f.project);
  assert.deepEqual(projectSet.settings['automations.edit_approval'], { setting: 'manual', effective: 'manual',
    source: { kind: 'project', project: f.project }, inherited: { value: 'auto', source: { kind: 'global' } } });

  const blockedByProject = await f.save(inheritedEdit, summaryBundle(schedule, 'g3'));
  assert.equal(blockedByProject.live?.digest, inheritedEdit.latest.digest);
  assert.deepEqual(blockedByProject.editStatus, { state: 'awaiting', reason: 'manual' });

  // Individual override to auto overrides project manual.
  const individualOverride = await f.setApproval(blockedByProject, 'auto');
  const appliedByOverride = await f.save(individualOverride, summaryBundle(schedule, 'g4'));
  assert.equal(appliedByOverride.live?.digest, appliedByOverride.latest.digest);
  assert.deepEqual(appliedByOverride.editStatus, { state: 'applied', by: 'auto' });
});
