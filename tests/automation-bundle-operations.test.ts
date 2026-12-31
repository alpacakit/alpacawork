import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, readdirSync, symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { authorize } from '@alpacawork/backend/test-dist/control/authorize.js';
import { FileJournal } from '@alpacawork/backend/test-dist/control/file-journal.js';
import { enqueueBundleRun } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { readBundleAutomation } from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { acceptSignal, automationTarget } from '@alpacawork/backend/test-dist/automations/signals.js';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { automationHookResultSchema } from '@alpacawork/contract/automation';
import { RUN_FILES, runFolder } from '@alpacawork/contract/run';
import { CLI_CONTRACT, CONTRACT_HEADER } from '@alpacawork/contract/client-contract';
import { mcpWriteTool } from '@alpacawork/contract/mcp';
import { RESTORE_HEADER } from '@alpacawork/contract/recovery';
import {
  automationProgramListResultSchema, automationProgramPreviewResultSchema, automationProgramRunReceiptSchema,
  automationProgramRunViewSchema, automationTrialPreviewResultSchema,
} from '@alpacawork/contract/automation-program';
import { tryLock } from '@alpacawork/core';
import { ControlStore } from '@alpacawork/db';
import { parse, stringify } from 'yaml';
import {
  automationServerFixture, DEFAULT_SCHEDULE_TRIGGER as scheduled, waitFor,
} from './helpers/automation-fixture.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { cliRun } from './helpers/http-cli.ts';
import { setScopedSettings } from './helpers/scoped-settings.ts';

const reader = { agent: 'claude', model: 'haiku', effort: 'low' } as const;

async function operationFixture(t: TestContext, options: { mcp?: boolean } = {}) {
  const f = await automationServerFixture(t, {
    ...(options.mcp ? { mcp: true } : {}),
    stub: { reply: 'Synthetic answer', logPrompts: true, includeCodex: false },
    writeConfig: root => {
      const config = join(root, 'config.yaml');
      const settings = parse(readFileSync(config, 'utf8'));
      writeFileSync(config, stringify({ ...settings, agents: { ...settings.agents, claude: {} } }));
    },
  });
  return { ...f, get aiCalls() { return f.stub.readPrompts(); }, post: f.postAutoRaw, json: f.parseJson };
}

test('uncaught SDK limits skip the condition or stop the run without making the automation fail', async t => {
  const f = await operationFixture(t);
  try {
    const conditionLimited = await f.enable('Limit before action', { on: scheduled, limits: { perDay: 10, aiCallsPerDay: 1 }, uses: { ai: { reader } } }, `
/** Read two answers before starting. */
export async function condition(_event, context) {
  await context.agent.run({ ai: 'reader', prompt: 'First answer' });
  await context.agent.run({ ai: 'reader', prompt: 'Second answer' });
  return { run: true, reason: 'Ready' };
}
/** Record the result. */
export function run() { return { summary: 'Ran' }; }
`);
    const { run: skipped } = await f.finished(conditionLimited, await f.runNow(conditionLimited, 'condition limit'));
    assert.equal(skipped.state, 'skipped', skipped.reason ?? undefined);
    assert.equal(skipped.reasonKind, 'limit:agent.run');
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
    for (const automation of [conditionLimited, runLimited]) {
      const view = (await f.getAutomation(automation)).automation;
      assert.equal(view.enabled, true);
      assert.deepEqual(view.attention, []);
    }
  } finally { await f.close(); }
});

test('an automation whose last enabled version has docs in an older shape can still be deleted', async t => {
  const f = await automationServerFixture(t);
  const id = await f.enable('Old docs', { on: { event: 'signal' }, limits: { perDay: 1 } },
    "/** Run handler. */\nexport function run() { return { summary: 'first' }; }\n");
  const current = async () => automationProgramListResultSchema.parse(await f.getAuto('list'))
    .automations.find(row => row.id === id)!;
  await f.postAuto('disable', { automation: id });
  await f.postAuto('save', { automation: id, expectedHash: (await current()).hash,
    files: [{ path: 'main.ts', source: "export const config = { on: { event: 'signal' }, limits: { perDay: 1 } };\n"
      + "/** Run handler. */\nexport function run() { return { summary: 'second' }; }\n" }] });
  f.store(store => store.write(() => store.connection.prepare(`UPDATE automation_versions SET docs=json_object('trigger', json('{}'))
    WHERE (automation_id,digest) IN (SELECT c.automation_id,c.digest FROM automation_changes c
      JOIN automations a ON a.id=c.automation_id WHERE a.external_id=? AND c.kind='enabled')`).run(id)));
  assert.deepEqual(await f.postAuto('delete', { automation: id, expectedHash: (await current()).hash }),
    { automation: { id } });
  assert.deepEqual(automationProgramListResultSchema.parse(await f.getAuto('list')).automations, []);
});

test('the SDK confines names and writes to the current grant and revokes it when the automation is disabled', async t => {
  const f = await operationFixture(t);
  try {
    const credential = join(f.root, 'synthetic-operation-credential.json');
    const automation = await f.enable('Check operation grants', { on: scheduled, limits: { perDay: 10, tasksPerRun: 1 } }, `
import { writeFile } from 'node:fs/promises';
/** Try an undeclared AI and check writes are absent from condition context. */
export async function condition(_event, context) {
  const checks = [];
  try { await context.agent.run({ ai: 'undeclared', prompt: 'Unused' }); }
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
    assert.equal(active.run.condition?.reason, 'forbidden,undefined,undefined,undefined,undefined,undefined,undefined,undefined');
    assert.deepEqual(f.aiCalls, []);
    const list = await f.json(f.post('operate', { operation: 'tasks.list', input: {} }, headers));
    assert.ok(Array.isArray(list.tasks));
    assert.ok(!list.tasks.some((task: { title: string }) => task.title === 'Blocked during condition'));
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
          acceptSignal(db, f.root, target, { number }, { kind: 'user' }, randomUUID(), new Date(now - 21 + number), null);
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

test('coordinator.getContext requires uses.coordinator and reads memo and messages in condition and run', async t => {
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
export async function condition(_event, context) {
  const ctx = await context.coordinator.getContext();
  return { run: ctx.memo?.text === 'Secret coordinator memo', reason: 'Read context', data: ctx };
}
/** Return the context read in run. */
export async function run(_event, context) {
  const ctx = await context.coordinator.getContext();
  return { summary: 'Read coordinator context', report: JSON.stringify({ condition: context.conditionData, run: ctx }) };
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
    assert.deepEqual(JSON.parse(succeeded.report!), { condition: expected, run: expected });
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

/** A working Run of a task as a caller. Its lock is held for the test, or the server would end it as an abandoned Run. */
async function runCaller(t: TestContext, f: Awaited<ReturnType<typeof operationFixture>>, title: string) {
  const seat = await f.work(await f.task(title));
  mkdirSync(runFolder(f.root, seat.runId), { recursive: true });
  const lock = openSync(join(runFolder(f.root, seat.runId), RUN_FILES.managerLock), constants.O_RDWR | constants.O_CREAT, 0o600);
  assert.equal(tryLock(lock), true);
  t.after(() => closeSync(lock));
  return { seat, headers: { Authorization: `Alpacawork-Run ${seat.runId}:${issueRunCredential(f.root, seat.runId)}` } };
}

test('the coordinator and a Run test an automation, and a Run of the task it created cannot start one', async t => {
  const f = await operationFixture(t);
  try {
    const automation = await f.enable('Create a follow-up', { on: scheduled, limits: { perDay: 10, tasksPerRun: 1 } }, `
/** Create one task. */
export async function run(_event, context) {
  const task = await context.tasks.create({ title: 'Made by a test run' });
  return { summary: String(task.taskId) };
}
`);
    const coordinator = { 'x-alpacawork-provider': 'codex', 'x-alpacawork-conversation': 'outside-tester' };
    const { preview } = await f.json(f.post('preview', { automation, run: true }, coordinator));
    const { run } = await f.json(f.post('try', { automation, previewHash: preview.hash }, coordinator));
    const { run: ended } = await f.finished(automation, run.number);
    assert.deepEqual([ended.mode, ended.state], ['trial', 'done'], ended.reason ?? undefined);
    assert.deepEqual(ended.startedBy, { kind: 'coordinator', runId: null });

    const next = await f.json(f.post('preview', { automation, run: true }, coordinator));
    const { seat, headers: asRun } = await runCaller(t, f, 'Try the follow-up');
    const tried = await f.json(f.post('try', { automation, previewHash: next.preview.hash }, asRun));
    assert.deepEqual((await f.finished(automation, tried.run.number)).run.startedBy,
      { kind: 'ai', runId: seat.runId, taskId: seat.id, role: 'owner' });

    const startAs = (taskId: string) => {
      const store = new ControlStore(f.root);
      try {
        return store.read(db => automationTarget(db, f.project,
          { kind: 'run', runId: 'R1', placementId: 'P1', taskId, role: 'owner', responsible: true }, 'automation.enable'));
      } finally { store.close(); }
    };
    assert.equal(startAs((await f.task('Check the automation')).id), f.project);
    assert.throws(() => startAs(ended.summary!), /automation-created task cannot create, change or start an automation/);
  } finally { await f.close(); }
});

test('a Run creates, enables, edits, runs and turns off an automation, and only a person enables a new version under manual', async t => {
  const f = await operationFixture(t);
  try {
    const files = (summary: string) => [{ path: 'main.ts', source: `
export const config = ${JSON.stringify({ on: scheduled, limits: { perDay: 10 } })};
/** Report one result. */
export function run() { return { summary: ${JSON.stringify(summary)} }; }
` }];
    const { headers: asRun } = await runCaller(t, f, 'Look after the automation');
    const act = async (command: string, input: Record<string, unknown>) => (await f.json(f.post(command, input, asRun))).automation;
    const reason = 'Asked for in the task';

    const draft = await act('new', { under: f.project, name: 'Daily report', files: files('v1'), reason });
    const first = await act('enable', { automation: draft.id, expectedHash: draft.hash, reason });
    assert.deepEqual([first.enabled, first.editStatus], [true, { state: 'applied', by: 'ai' }]);
    const edited = await act('save', { automation: draft.id, expectedHash: first.hash, files: files('v2'), reason });
    assert.deepEqual([edited.live.digest, edited.editStatus], [edited.latest.digest, { state: 'applied', by: 'auto' }]);
    const { run } = await f.json(f.post('run/now', { automation: draft.id }, asRun));
    assert.equal((await f.finished(draft.id, run.number)).run.summary, 'v2');
    assert.equal((await act('disable', { automation: draft.id, reason })).enabled, false);

    setScopedSettings(f.root, { 'automations.edit_approval': 'manual' });
    const stopped = (await f.getAutomation(draft.id)).automation;
    const back = await act('enable', { automation: draft.id, expectedHash: stopped.hash, reason });
    assert.equal(back.enabled, true, 'the version enabled last needs no new approval');
    const waiting = await act('save', { automation: draft.id, expectedHash: back.hash, files: files('v3'), reason });
    const refused = await f.post('enable', { automation: draft.id, expectedHash: waiting.hash, reason }, asRun);
    assert.equal(refused.status, 403);
    assert.match(await refused.text(), /Only a person enables a new version/);

    const reader = await act('new', { under: f.project, name: 'Conversation reader', reason, files: [{ path: 'main.ts', source: `
export const config = ${JSON.stringify({ on: scheduled, limits: { perDay: 10 }, uses: { coordinator: true } })};
/** Report the conversation when it can be read. */
export async function run(_event, context) {
  return { summary: await context.coordinator.getContext().then(() => 'read', () => 'refused') };
}
` }] });
    const { preview } = await f.json(f.post('preview', { automation: reader.id, run: true }, asRun));
    const test = { automation: reader.id, previewHash: preview.hash };
    const leaked = await f.post('try', test, asRun);
    assert.equal(leaked.status, 403, 'a Run cannot read the conversation through a version no person approved');
    assert.match(await leaked.text(), /Only a person tests a new version/);
    const byPerson = await f.json(f.post('try', test));
    assert.equal((await f.finished(reader.id, byPerson.run.number)).run.summary, 'read');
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

    const nested = (depth: number) => {
      let value: unknown = 0;
      for (let index = 0; index < depth; index++) value = [value];
      return value;
    };
    const body = nested(64);
    const destinationPreview = automationProgramPreviewResultSchema.parse(await f.json(f.post('preview', {
      under: f.project,
      run: true,
      files: [{
        path: 'main.ts',
        source: `export const config = ${JSON.stringify({ on: scheduled, limits: { perDay: 10 }, uses: { destinations: ['slow'] } })};
/** Send a payload at the JSON value limit. */
export async function run(_event, context) {
  return { summary: JSON.stringify(await context.destinations.send({ to: 'slow', body: ${JSON.stringify(body)} })) };
}
`,
      }],
    })));
    assert.equal(destinationPreview.preview?.outcome.state, 'done');
    assert.deepEqual(destinationPreview.preview?.operations[0]?.input, { to: 'slow', method: 'POST', body });
  } finally { await f.close(); }
});

test('condition folder writes are conditional, atomic, scoped, and simulated during preview', async t => {
  const f = await operationFixture(t);
  try {
    const automation = await f.enable('Keep notes between conditions', { on: scheduled, limits: { perDay: 10 } }, `
/** Save and verify a note within this automation’s folder. */
export async function condition(event, { folder }) {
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
    assert.equal(first.condition?.reason, 'note note');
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
    assert.equal(second.condition?.reason, 'updated safely');
    assert.equal(String(journal.readTaskFile(f.project, path)), 'note note');

    const control = new ControlStore(f.root);
    t.after(() => control.close());
    const queued = control.write(db => {
      const owner = readBundleAutomation(db, automation);
      const snapshot = JSON.parse(String(db.prepare("SELECT result FROM automation_previews WHERE json_extract(result,'$.hash')=?")
        .get(second.hash)!.result)).folderSnapshot;
      return enqueueBundleRun(db, f.root, owner, version, event, 'trial', new Date(), null, snapshot, { kind: 'user' });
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
export async function condition(_event, context) {
  const { today } = await context.automation.get();
  return { run: true, reason: JSON.stringify(today) };
}
/** Run AI and create one task without selecting an AI. */
export async function run(_event, context) {
  await context.agent.run({ ai: 'reader', prompt: 'Counted call' });
  const created = await context.tasks.create({ title: 'Synthetic' });
  return { summary: created.taskId };
}
`);
    const view = (await f.getAutomation(automation)).automation;
    const trial = (await f.json(f.post('preview', { automation, version: view.latest.digest, trial: true }))).preview;
    const receipt = await f.json(f.post('try', { automation, previewHash: trial.hash }));
    assert.equal((await f.finished(automation, receipt.run.number)).run.state, 'done');
    const first = await f.finished(automation, await f.runNow(automation, 'first live'));
    assert.deepEqual(JSON.parse(first.run.condition!.reason), { runs: 0, tasksCreated: 0, aiCalls: 0 });
    assert.equal(first.run.state, 'done');
    const second = await f.finished(automation, await f.runNow(automation, 'second live'));
    assert.deepEqual(JSON.parse(second.run.condition!.reason), { runs: 1, tasksCreated: 1, aiCalls: 1 });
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
export async function condition(_event, { folder }) {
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
/** Skip after condition checks. */
export function run() {}
`);
    const scopedRun = await f.finished(scoped, await f.runNow(scoped, 'scoped'));
    assert.equal(scopedRun.run.state, 'skipped');
    assert.equal(scopedRun.run.condition?.reason, 'list:forbidden,get:forbidden,put:forbidden,list:invalid');
    assert.equal(String(journal.readTaskFile(f.project, `automations/${scoped}/scoped.md`)), 'from own');

    // 2. Global automation on task event: omitted projectId uses task's project; explicit projectId accesses another project.
    const globalTask = await f.enable('Global task folder check', {
      on: { event: 'task', where: { action: 'done' } }, limits: { perDay: 10 },
    }, `
/** Read and write both the event task’s project and an explicit project. */
export async function condition(_event, { folder }) {
  const def = await folder.list();
  await folder.put({ path: 'from-task.md', content: 'in-first', expectedDigest: null });
  await folder.put({ path: 'other.md', content: 'in-second', expectedDigest: null, projectId: ${JSON.stringify(secondProject)} });
  let missingCode = 'none';
  try { await folder.list({ projectId: 'P999' }); }
  catch (error) { missingCode = error.code; }
  return { run: false, reason: [def.location?.projectId, missingCode].join(',') };
}
/** Skip after condition checks. */
export function run() {}
`, null);
    const taskEvent = {
      kind: 'task', ref: randomUUID(), at: new Date().toISOString(), manual: true,
      title: 'Finished', description: '', descriptionTruncated: false, action: 'done', change: { from: 'doing', to: 'done' }, by: { kind: 'user' },
      task: { id: taskInFirst, title: 'Task in first project', projectId: 'P1', parentId: null, origin: null, state: 'done', userRequested: false },
    };
    const globalTaskNumber = automationProgramRunReceiptSchema.parse(
      await f.json(f.post('run/now', { automation: globalTask, syntheticEvent: taskEvent })),
    ).run.number;
    const globalTaskRun = await f.finished(globalTask, globalTaskNumber);
    assert.equal(globalTaskRun.run.condition?.reason, `${f.project},not_found`);
    assert.equal(String(journal.readTaskFile(f.project, `automations/${globalTask}/from-task.md`)), 'in-first');
    assert.equal(String(journal.readTaskFile(secondProject, `automations/${globalTask}/other.md`)), 'in-second');

    // 3. Global schedule automation: omitted projectId throws invalid; explicit projectId works across multiple projects with multi-project preview & trial snapshot checks.
    const globalSchedule = await f.enable('Global schedule folder check', { on: scheduled, limits: { perDay: 10 } }, `
/** Access two projects explicitly in one global schedule run. */
export async function condition(_event, { folder }) {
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
    assert.equal(gsPreview.condition?.reason, 'invalid,A,B');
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
    assert.equal(gsFresh.condition?.reason, 'invalid,A,XB');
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
export async function condition(_event, { folder }) {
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
    assert.equal(unsaved.condition?.reason, 'null,temp,forbidden');
  } finally { await f.close(); }
});

for (const interruption of ['reserved', 'receipted', 'conflict'] as const) {
  test(`the folder write record follows publication after an interruption at ${interruption}`, async t => {
    const f = await operationFixture(t);
    const journal = new FileJournal(f.root);
    const original = FileJournal.prototype.putTaskFile;
    try {
      const automation = await f.enable('Save a recovery note', { on: scheduled, limits: { perDay: 10 } }, `
/** Save a note during the condition. */
export async function condition(_event, { folder }) {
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
        const recovered = await startServer(f.root, 0, { hostSource: { supported: false, platform: 'test' } });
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
  const f = await operationFixture(t);
  try {
    const activeDir = join(f.root, 'trial-ai-active');
    const gateFile = join(f.root, 'trial-ai-gate');
    writeFileSync(gateFile, 'preview-go');
    const automation = await f.enable('Review a note before saving', {
      on: scheduled, uses: { ai: { reader } }, limits: { perDay: 10, tasksPerRun: 1 },
    }, `
/** Read a note after checking the input. */
export async function condition(_event, context) {
  await context.agent.run({
    ai: 'reader',
    prompt: 'STUB_PLAN:' + JSON.stringify({ activeDir: ${JSON.stringify(activeDir)}, gate: ${JSON.stringify(gateFile)}, reply: 'checked' }),
  });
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
    unlinkSync(gateFile);
    const saved = await f.json(f.post('try', { automation, previewHash: preview.hash }));
    await waitFor(() => (existsSync(activeDir) && readdirSync(activeDir).length > 0 ? true : undefined),
      'trial condition agent.run to start');
    writeFileSync(join(f.root, 'tasks', f.project, file), 'Changed after the trial started');
    writeFileSync(gateFile, 'trial-go');
    const { run } = await f.finished(automation, saved.run.number);
    assert.equal(run.state, 'skipped');
    assert.match(run.reason ?? '', /run the preview again/);
    assert.equal(run.condition?.reason, 'folder.get: conflict');
    assert.equal(run.operations.some(row => row.name === 'tasks.create'), false);
    assert.equal(String(journal.readTaskFile(f.project, file)), 'Changed after the trial started');
  } finally { await f.close(); }
});

test('deep external JSON inputs fail validation on every JSON route and MCP', { timeout: 45_000 }, async t => {
  const f = await operationFixture(t, { mcp: true });
  const credentialFile = join(f.root, 'deep-input-credential.json');
  const automation = await f.enable('Deep JSON input boundaries', { on: { event: 'signal' }, limits: { perDay: 10 } }, `
import { writeFile } from 'node:fs/promises';
/** Offer the active program credential while the run is active. */
export async function run(_event, context) {
  await writeFile(${JSON.stringify(credentialFile)}, JSON.stringify({
    token: process.env.ALPACAWORK_PROGRAM_TOKEN,
    restoreId: process.env.ALPACAWORK_PROGRAM_RESTORE_ID,
  }), { mode: 0o600 });
  if (!context.abortSignal.aborted) {
    await new Promise(resolve => context.abortSignal.addEventListener('abort', resolve, { once: true }));
  }
  return { summary: 'Boundary run finished' };
}
`);
  try {
    const at = new Date().toISOString();
    const signalEvent = { kind: 'signal', ref: 'deep-check', at, manual: true, count: 1, firstAt: at, lastAt: at, items: [] };
    await f.runNow(automation, signalEvent);
    const credential = await waitFor(() => {
      if (!existsSync(credentialFile)) return undefined;
      const raw = readFileSync(credentialFile, 'utf8');
      return raw ? JSON.parse(raw) as { token: string; restoreId: string } : undefined;
    }, 'the active program credential');
    const view = (await f.getAutomation(automation)).automation;
    await f.json(f.post('hook/new', { automation, expectedHash: view.hash }));
    const hook = automationHookResultSchema.parse(await (await fetch(
      new URL(`/api/automations/${automation}/hook`, f.server.url))).json());

    const deep = '['.repeat(5000) + '1' + ']'.repeat(5000);
    const deepBody = (value: unknown) => JSON.stringify(value).replace('"__DEEP__"', deep);
    const post = async (path: string, value: unknown, headers: Record<string, string> = {}) => {
      const response = await commandFetch(new URL(path, f.server.url), {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: deepBody(value),
      });
      const text = await response.text();
      return { status: response.status, body: JSON.parse(text) as { error?: { code?: string } } };
    };
    const rows: Array<{ name: string; expectedStatus: number; expectedCode: string; run: () => Promise<{ status: number; code: string | undefined }> }> = [
      {
        name: '/api/commands/sdk/task/request', expectedStatus: 400, expectedCode: 'invalid_input',
        run: async () => {
          const response = await post('/api/commands/sdk/task/request', {
            taskId: 'T1', instruction: 'Run', data: '__DEEP__',
          });
          return { status: response.status, code: response.body.error?.code };
        },
      },
      {
        name: '/api/commands/task/update (values)', expectedStatus: 400, expectedCode: 'invalid_input',
        run: async () => {
          const response = await post('/api/commands/task/update', {
            task: 'T1', expectedTaskHash: 'a'.repeat(64), values: { goal: '__DEEP__' },
          });
          return { status: response.status, code: response.body.error?.code };
        },
      },
      {
        name: '/api/commands/automation/operate', expectedStatus: 400, expectedCode: 'invalid_input',
        run: async () => {
          const response = await post('/api/commands/automation/operate', {
            operation: 'tasks.request', input: { taskId: 'T1', instruction: 'Run', data: '__DEEP__' },
          }, {
            authorization: `Alpacawork-Program ${credential.token}`, [RESTORE_HEADER]: credential.restoreId,
            'x-alpacawork-client': 'cli', [CONTRACT_HEADER]: String(CLI_CONTRACT),
          });
          return { status: response.status, code: response.body.error?.code };
        },
      },
      {
        name: '/api/commands/automation/signal', expectedStatus: 400, expectedCode: 'too_deep',
        run: async () => {
          const response = await post('/api/commands/automation/signal', { automation, data: '__DEEP__' });
          return { status: response.status, code: response.body.error?.code };
        },
      },
      {
        name: '/hooks/<token>', expectedStatus: 400, expectedCode: 'too_deep',
        run: async () => {
          const response = await fetch(hook.url, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: deep,
          });
          return { status: response.status, code: (await response.json() as { error?: { code?: string } }).error?.code };
        },
      },
      {
        name: '/api/commands/automation/preview (syntheticEvent)', expectedStatus: 400, expectedCode: 'invalid_input',
        run: async () => {
          const response = await post('/api/commands/automation/preview', {
            under: f.project, run: false,
            syntheticEvent: {
              kind: 'signal', ref: 'synthetic-deep', at, manual: true, count: 1, firstAt: at, lastAt: at,
              items: [{ at, by: { kind: 'human' }, key: null, data: '__DEEP__' }],
            },
          });
          return { status: response.status, code: response.body.error?.code };
        },
      },
      {
        name: 'MCP tools/call', expectedStatus: 200, expectedCode: 'invalid_input',
        run: async () => {
          const body = deepBody({
            jsonrpc: '2.0', id: 'deep-mcp', method: 'tools/call',
            params: {
              name: mcpWriteTool,
              arguments: {
                command: 'automation signal', input: { automation, data: '__DEEP__' },
                restoreId: credential.restoreId, opId: randomUUID(),
              },
            },
          });
          const response = await fetch(new URL('/mcp', f.server.url), {
            method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body,
          });
          const payload = await response.json() as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
          if (payload.result?.isError) {
            const error = JSON.parse(payload.result.content?.[0]?.text ?? '{}') as { error?: { code?: string } };
            return { status: response.status, code: error.error?.code };
          }
          return { status: response.status, code: undefined };
        },
      },
      {
        name: 'CLI --data', expectedStatus: 2, expectedCode: 'invalid_input',
        run: async () => {
          const result = await cliRun(f.server.url, ['automation', 'signal', '--automation', automation, '--data', deep]);
          const error = JSON.parse(result.stderr) as { error?: { code?: string } };
          return { status: result.code ?? 1, code: error.error?.code };
        },
      },
    ];
    for (const row of rows) {
      const outcome = await row.run();
      assert.notEqual(outcome.status, 503, row.name);
      assert.equal(outcome.status, row.expectedStatus, row.name + ' status');
      assert.equal(outcome.code, row.expectedCode, row.name + ' code');
    }
  } finally {
    try { await f.json(f.post('disable', { automation })); } catch { /* run may already have ended */ }
    await f.close();
  }
});
